"""One-time Actions control-plane handoff from the retired D1 password writer."""

import json
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener

from web_hosting import NoRedirect, WebHostingError

API = "https://api.cloudflare.com/client/v4"
MIGRATION = Path(__file__).resolve().parents[2] / "migrations" / "0039_close_d1_password_registration.sql"
PENDING_LOGINS = """
SELECT COUNT(*) AS pending, (SELECT COUNT(*) FROM sqlite_schema
    WHERE type = 'trigger' AND name = 'password_credentials_no_new_password_only_accounts') AS closed
FROM password_credentials AS c
LEFT JOIN account_replication_outbox AS o ON o.telegram_user_id = CAST(c.user_id AS TEXT)
WHERE c.login IS NOT NULL AND (o.full_ack_revision IS NULL OR o.full_ack_revision != o.revision);
"""


def close_legacy_password_registration():
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    if not token:
        raise WebHostingError("First password cutover requires the existing Cloudflare deployment API token.")
    opener = build_opener(NoRedirect())

    def api(path, label, sql=None):
        request = Request(API + path, headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                          data=json.dumps({"sql": sql}).encode("utf-8") if sql is not None else None)
        try:
            with opener.open(request, timeout=20) as response:
                result = json.load(response)
        except (URLError, OSError, ValueError) as exc:
            detail = f"HTTP {exc.code}" if isinstance(exc, HTTPError) else type(exc).__name__
            raise WebHostingError(f"Password cutover {label}: {detail}.") from None
        if not isinstance(result, dict) or result.get("success") is not True or not isinstance(result.get("result"), list):
            raise WebHostingError(f"Password cutover {label}: unexpected Cloudflare response.")
        return result["result"]

    # Use the same Cloudflare account discovery as the legacy Wrangler deploy.
    # Fail on ambiguous database ownership before making any write.
    database_paths = []
    for account in api("/accounts?per_page=50", "list deployment accounts"):
        account_id = account.get("id", "")
        if not re.fullmatch(r"[a-f0-9]{32}", account_id):
            continue
        base = f"/accounts/{account_id}/d1/database"
        for database in api(base + "?name=mezfit", "find legacy D1"):
            database_id = database.get("uuid", "")
            if database.get("name") == "mezfit" and re.fullmatch(r"[a-f0-9-]{36}", database_id):
                database_paths.append(f"{base}/{database_id}/query")
    if len(database_paths) != 1:
        raise WebHostingError("Password cutover needs exactly one legacy D1 database named mezfit.")
    query_path = database_paths[0]
    applied = api(query_path, "close legacy registration", MIGRATION.read_text(encoding="utf-8"))
    if not applied or any(result.get("success") is not True for result in applied):
        raise WebHostingError("Password cutover could not close the old writer in D1.")
    for attempt in range(13):
        values = api(query_path, "verify pending credential replicas", PENDING_LOGINS)
        try:
            row = values[0]["results"][0]
            pending, closed = row["pending"], row["closed"]
        except (IndexError, KeyError, TypeError):
            raise WebHostingError("Password cutover: malformed credential replica count.") from None
        if closed != 1:
            raise WebHostingError("Password cutover: D1 trigger failed readback.")
        if type(pending) is not int or pending < 0:
            raise WebHostingError("Password cutover: invalid credential replica count.")
        if pending == 0:
            print("Password cutover: D1 new password inserts closed; existing login snapshots acknowledged.", flush=True)
            return
        print(f"Password cutover: waiting for {pending} existing login snapshots.", flush=True)
        if attempt < 12:
            time.sleep(30)
    raise WebHostingError("Password cutover: existing login snapshots are still pending; inspect legacy replication before enabling YDB registration.")
