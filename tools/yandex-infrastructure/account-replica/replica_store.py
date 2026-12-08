"""YDB storage for one full snapshot per Mezfit account."""

from pathlib import Path
from secrets import randbits

TABLE = "account_replica"
ACCOUNT_LOOKUP_INDEXES = {
    "account_external_telegram_idx": "external_telegram_id",
    "account_login_idx": "login",
}
SCHEMA = Path(__file__).with_name("schema.yql")
UPSERT = """
DECLARE $telegram_id AS Utf8;
DECLARE $revision AS Uint64;
DECLARE $snapshot AS Utf8;
UPSERT INTO account_replica (telegram_id, revision, snapshot)
VALUES ($telegram_id, $revision, $snapshot);
"""


# Preserve the physical PK name to upgrade populated databases in place.
# For existing accounts the key is already the immutable Mezfit user_id.
YANDEX_PASSWORD_REVISION = 0  # Signed D1 snapshots always have a strictly positive revision.

IDENTITY_COLUMNS = {
    "external_telegram_id": "Utf8", "login": "Utf8", "pass_hash": "Utf8",
    "identity_state": "Utf8", "browser_pin_hash": "Utf8",
}

SELECT_CURRENT = """
DECLARE $telegram_id AS Utf8;
SELECT revision, snapshot, external_telegram_id, login, pass_hash, identity_state
FROM account_replica WHERE telegram_id = $telegram_id;
"""

WRITE_FULL = """
DECLARE $telegram_id AS Utf8;
DECLARE $revision AS Uint64;
DECLARE $snapshot AS Utf8;
DECLARE $external_telegram_id AS Utf8?;
DECLARE $login AS Utf8?;
DECLARE $pass_hash AS Utf8?;
DECLARE $identity_state AS Utf8;
UPSERT INTO account_replica
  (telegram_id, revision, snapshot, external_telegram_id, login, pass_hash, identity_state)
VALUES
  ($telegram_id, $revision, $snapshot, $external_telegram_id, $login, $pass_hash, $identity_state);
"""

CLEAR_BROWSER_PIN = """
DECLARE $telegram_id AS Utf8;
UPDATE account_replica SET browser_pin_hash = NULL WHERE telegram_id = $telegram_id;
"""

FIND_CONFLICT = """
DECLARE $telegram_id AS Utf8;
DECLARE $external_telegram_id AS Utf8?;
DECLARE $login AS Utf8?;
SELECT telegram_id FROM account_replica
WHERE telegram_id != $telegram_id AND (
    ($external_telegram_id IS NOT NULL AND external_telegram_id = $external_telegram_id)
    OR ($login IS NOT NULL AND login = $login)
)
LIMIT 1;
"""


FIND_YANDEX_LOGIN = """
DECLARE $login AS Utf8;
SELECT telegram_id FROM account_replica VIEW account_login_idx
WHERE login = $login AND revision = 0 LIMIT 1;
"""


class ReplicaWriteError(Exception):
    def __init__(self, stage):
        super().__init__(stage)
        self.stage = stage


def connect(endpoint, database, credentials, *, timeout=5):
    import ydb

    driver = ydb.Driver(endpoint=endpoint, database=database, credentials=credentials)
    try:
        driver.wait(timeout=timeout, fail_fast=False)
    except Exception:
        driver.stop()
        raise
    return ydb.SessionPool(driver, size=4), driver, database


def verify_schema(store, *, create=False):
    import ydb

    pool, _, database = store
    table_path = f"{database}/{TABLE}"
    settings = ydb.BaseRequestSettings().with_timeout(5).with_operation_timeout(4)

    def check(session):
        if create:
            session.execute_scheme(SCHEMA.read_text(encoding="utf-8"), settings=settings)
        table = session.describe_table(table_path, settings=settings)
        baseline = {"telegram_id": "Utf8?", "revision": "Uint64?", "snapshot": "Utf8?"}
        expected = baseline | {name: kind + "?" for name, kind in IDENTITY_COLUMNS.items()}

        def check(table, *, complete):
            columns = {column.name: str(column.type) for column in table.columns}
            if (any(expected.get(name) != kind for name, kind in columns.items())
                    or not baseline.keys() <= columns.keys() or list(table.primary_key) != ["telegram_id"]
                    or table.ttl_settings or (complete and columns != expected)):
                raise ValueError("Unexpected account replica table schema.")
            return columns

        def check_indexes(table, *, complete):
            indexes = {}
            for index in table.indexes:
                column = ACCOUNT_LOOKUP_INDEXES.get(index.name)
                if (column is None or index.name in indexes
                        or list(index.index_columns) != [column] or index.status != ydb.IndexStatus.READY):
                    raise ValueError("Unexpected account replica lookup index.")
                indexes[index.name] = column
            if complete and indexes != ACCOUNT_LOOKUP_INDEXES:
                raise ValueError("Missing account replica lookup index.")
            return indexes

        columns = check(table, complete=not create)
        indexes = check_indexes(table, complete=not create)
        missing = [f"ADD COLUMN {name} {kind}" for name, kind in IDENTITY_COLUMNS.items() if name not in columns]
        if create and missing:
            session.execute_scheme(f"ALTER TABLE {TABLE} " + ", ".join(missing) + ";", settings=settings)
        if create:
            for index, column in ACCOUNT_LOOKUP_INDEXES.items():
                if index not in indexes:
                    session.execute_scheme(
                        f"ALTER TABLE {TABLE} ADD INDEX {index} GLOBAL SYNC ON ({column});",
                        settings=ydb.BaseRequestSettings().with_timeout(90).with_operation_timeout(85),
                    )
        if create:
            current = session.describe_table(table_path, settings=settings)
            check(current, complete=True)
            check_indexes(current, complete=True)

    pool.retry_operation_sync(check, retry_settings=ydb.RetrySettings(max_retries=2, idempotent=True))


def save(store, telegram_id, revision, snapshot, identity=None):
    import ydb

    pool, _, _ = store
    settings = ydb.BaseRequestSettings().with_timeout(3).with_operation_timeout(2)

    stage = "SESSION"

    def transaction(session):
        nonlocal stage
        def prepare(query, step):
            nonlocal stage
            stage = step
            return session.prepare(query, settings=settings)

        select = prepare(SELECT_CURRENT, "PREPARE_READ")
        upsert = prepare(WRITE_FULL if identity else UPSERT, "PREPARE_WRITE")
        check_owners = identity and (identity[0] is not None or identity[1] is not None)
        conflict = prepare(FIND_CONFLICT, "PREPARE_READ") if check_owners else None
        params = {"$telegram_id": telegram_id, "$revision": revision, "$snapshot": snapshot}

        with session.transaction(ydb.SerializableReadWrite()) as tx:
            effective = identity
            if identity and identity[0] is not None and identity[1] is not None and identity[2] is None:
                # A Telegram username without a verifier is an optional login hint.
                # A newer Telegram account may choose a username already used in
                # YDB. Keep its replicated profile and roles without claiming that login.
                yandex_login = prepare(FIND_YANDEX_LOGIN, "PREPARE_READ")
                stage = "READ_LOGIN_OWNER"
                if tx.execute(yandex_login, {"$login": identity[1]}, settings=settings)[0].rows:
                    effective = (identity[0], None, None, identity[3])

            def finish(outcome, stored_revision):
                nonlocal stage
                stage = "COMMIT_READ"
                tx.commit(settings=settings)
                return outcome, stored_revision

            stage = "READ"
            rows = tx.execute(select, {"$telegram_id": telegram_id}, settings=settings)[0].rows
            if rows:
                row = rows[0]
                if row.revision == YANDEX_PASSWORD_REVISION:
                    return finish("identity_conflict", row.revision)
                if row.revision > revision:
                    return finish("stale", row.revision)
                stored_identity = (row.external_telegram_id, row.login, row.pass_hash, row.identity_state)
                if not effective and row.identity_state is not None:
                    return finish("conflict", row.revision)
                if row.identity_state == "deleted" and effective[-1] != "deleted":
                    return finish("identity_conflict", row.revision)
                if row.revision == revision:
                    if not effective or row.identity_state is not None:
                        same = row.snapshot == snapshot and (effective is None or stored_identity == effective)
                        return finish("duplicate" if same else "conflict", row.revision)
                    # During rollout an older Worker may have delivered the profile at
                    # this exact revision before the full snapshot reached the receiver.
                    if row.snapshot != snapshot and effective[-1] != "deleted":
                        return finish("conflict", row.revision)

            if effective:
                external, login, verifier, state = effective
                params.update({
                    "$external_telegram_id": external, "$login": login,
                    "$pass_hash": verifier, "$identity_state": state,
                })
                if conflict is not None:
                    owners = tx.execute(conflict, {
                        "$telegram_id": telegram_id, "$external_telegram_id": external, "$login": login,
                    }, settings=settings)[0].rows
                    if owners:
                        return finish("identity_conflict", revision)
                if rows and (rows[0].pass_hash != verifier or rows[0].login != login or state == "deleted"):
                    clear_pin = prepare(CLEAR_BROWSER_PIN, "PREPARE_CLEAR_BROWSER_PIN")
                    stage = "CLEAR_BROWSER_PIN"
                    tx.execute(clear_pin, {"$telegram_id": telegram_id}, settings=settings)

            stage = "WRITE_COMMIT"
            tx.execute(upsert, params, commit_tx=True, settings=settings)
            return "applied", revision

    try:
        return pool.retry_operation_sync(
            transaction,
            retry_settings=ydb.RetrySettings(max_retries=2, idempotent=True, max_session_acquire_timeout=2),
        )
    except Exception as exc:
        raise ReplicaWriteError(stage) from exc


def register_password_account(store, login, verifier, snapshot):
    """Reserve the login and permanent user ID in one serializable YDB transaction."""
    import ydb

    pool, _, _ = store
    settings = ydb.BaseRequestSettings().with_timeout(3).with_operation_timeout(2)
    lookup = """
        DECLARE $login AS Utf8;
        SELECT telegram_id FROM account_replica VIEW account_login_idx WHERE login = $login LIMIT 1;
    """
    insert = WRITE_FULL.replace("UPSERT INTO", "INSERT INTO", 1)

    def transaction(session):
        find_login = session.prepare(lookup, settings=settings)
        find_id = session.prepare(SELECT_CURRENT, settings=settings)
        write = session.prepare(insert, settings=settings)
        with session.transaction(ydb.SerializableReadWrite()) as tx:
            if tx.execute(find_login, {"$login": login}, settings=settings)[0].rows:
                tx.commit(settings=settings)
                return None
            for _ in range(4):
                user_id = str((1 << 52) + randbits(52))
                if not tx.execute(find_id, {"$telegram_id": user_id}, settings=settings)[0].rows:
                    break
            else:
                raise RuntimeError("PASSWORD_ID_ALLOCATION_FAILED")
            tx.execute(write, {
                "$telegram_id": user_id, "$revision": YANDEX_PASSWORD_REVISION,
                "$snapshot": snapshot, "$external_telegram_id": None, "$login": login,
                "$pass_hash": verifier, "$identity_state": "active",
            }, commit_tx=True, settings=settings)
            return user_id

    return pool.retry_operation_sync(
        transaction, retry_settings=ydb.RetrySettings(max_retries=2, idempotent=False,
                                                      max_session_acquire_timeout=2),
    )


def replace_browser_password(store, user_id, login, expected_hash, pin_hash):
    """Update the browser credential only if the verified password still applies."""
    import ydb

    query = """
    DECLARE $id AS Utf8;
    DECLARE $login AS Utf8;
    DECLARE $expected_hash AS Utf8;
    DECLARE $pin_hash AS Utf8;
    UPDATE account_replica SET browser_pin_hash = $pin_hash
    WHERE telegram_id = $id AND login = $login AND identity_state = "active"u
      AND pass_hash = $expected_hash AND browser_pin_hash IS NULL;
    """
    lookup = """
    DECLARE $id AS Utf8;
    SELECT login, pass_hash, identity_state, browser_pin_hash
    FROM account_replica WHERE telegram_id = $id;
    """
    pool, _, _ = store
    settings = ydb.BaseRequestSettings().with_timeout(3).with_operation_timeout(2)

    def transaction(session):
        read_account = session.prepare(lookup, settings=settings)
        write_pin = session.prepare(query, settings=settings)
        with session.transaction(ydb.SerializableReadWrite()) as tx:
            rows = tx.execute(read_account, {"$id": user_id}, settings=settings)[0].rows
            row = rows[0] if rows else None
            if (not row or row.login != login or row.identity_state != "active"
                    or row.pass_hash != expected_hash):
                tx.commit(settings=settings)
                return False
            if row.browser_pin_hash is not None:
                tx.commit(settings=settings)
                return row.browser_pin_hash == pin_hash
            tx.execute(write_pin, {
                "$id": user_id, "$login": login, "$expected_hash": expected_hash, "$pin_hash": pin_hash,
            }, commit_tx=True, settings=settings)
            return True

    return pool.retry_operation_sync(
        transaction, retry_settings=ydb.RetrySettings(max_retries=2, idempotent=True,
                                                      max_session_acquire_timeout=2),
    )
