"""Publish immutable Base 1 GIFs from the approved GitHub revision to Yandex only."""

import hashlib
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
from pathlib import Path
from urllib.parse import quote

from publish_base2_media import YANDEX, request

RAW = "https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/"
ORIGINS = ("https://mezfit.online", "https://mezfit.ru")
ROOT = Path(__file__).resolve().parents[2]
MAX_GIF_BYTES = 8 * 1024 * 1024


def source_rows(revision):
    _, data, _ = request("GET", RAW + revision + "/data/exercises.json", {})
    rows = json.loads(data)
    if not isinstance(rows, list) or len(rows) != 1324:
        raise RuntimeError("Incomplete Base 1 source")
    result = {}
    for row in rows:
        ident, path = row["id"], row["gif_url"]
        if (not isinstance(ident, str) or not re.fullmatch(r"[0-9]{4}", ident)
                or ident in result or not isinstance(path, str)
                or not re.fullmatch(r"videos/[a-zA-Z0-9_. -]+\.gif", path)
                or any(part in ("", ".", "..") for part in path.split("/"))):
            raise RuntimeError("Invalid Base 1 media identity")
        result[ident] = path
    return result


def verify_public(key, data, mime, origins=ORIGINS):
    for origin in origins:
        _, stored, headers = request("GET", YANDEX + key, {"Origin": origin})
        if stored != data or headers.get_content_type() != mime:
            raise RuntimeError(f"Yandex readback mismatch for {key}")
        if headers.get("Access-Control-Allow-Origin") not in (origin, "*"):
            raise RuntimeError(f"Yandex CORS does not allow {origin} for {key}")


def publish_one(revision, ident, path, auth):
    _, data, _ = request("GET", RAW + revision + "/" + quote(path, safe="/"), {})
    if not 12 <= len(data) <= MAX_GIF_BYTES or data[:6] not in (b"GIF87a", b"GIF89a"):
        raise RuntimeError(f"Invalid source GIF {ident}")
    key = f"exercises/base1/{revision}/{ident}.gif"
    headers = {**auth, "Content-Type": "image/gif", "If-None-Match": "*",
               "Cache-Control": "public, max-age=31536000, immutable"}
    request("PUT", YANDEX + key, headers, data, allowed=(412,))
    verify_public(key, data, "image/gif")


def verify_base2():
    # Verify a real content-addressed GIF and its preview from both browser origins.
    path = next(iter(sorted((ROOT / "assets/media").glob("*.gif"))))
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    prefix = f"exercises/base2/v1/{digest}"
    verify_public(prefix + ".gif", data, "image/gif")
    for origin in ORIGINS:
        _, preview, headers = request("GET", YANDEX + prefix + ".webp", {"Origin": origin})
        if (len(preview) < 12 or preview[:4] != b"RIFF" or preview[8:12] != b"WEBP"
                or headers.get_content_type() != "image/webp"
                or headers.get("Access-Control-Allow-Origin") not in (origin, "*")):
            raise RuntimeError(f"Base 2 preview/CORS verification failed for {origin}")


def main():
    revision = json.loads((ROOT / "shared/approved-exercise-media.json").read_text())["datasetGitRevision"]
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise RuntimeError("Invalid approved media revision")
    rows = source_rows(revision)
    verify_base2()
    auth = {"Authorization": "Bearer " + os.environ["YC_IAM_TOKEN"]}
    entries = iter(rows.items())
    publish_one(revision, *next(entries), auth)
    with ThreadPoolExecutor(max_workers=4) as pool:
        while batch := list(islice(entries, 24)):
            list(pool.map(lambda item: publish_one(revision, *item, auth), batch))
            print(f"Verified through {batch[-1][0]}", flush=True)
    print("Verified 1324 Base 1 GIFs and representative Base 2 media from both browser origins.")


if __name__ == "__main__":
    main()
