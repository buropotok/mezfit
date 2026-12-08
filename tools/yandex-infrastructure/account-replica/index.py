"""Private Cloud Function receiving verified account snapshots from D1."""

import base64
import binascii
from functools import lru_cache
import hmac
import json
import os
import re
from time import time
from uuid import uuid4

from replica_store import (ReplicaWriteError, connect, register_password_account,
                           replace_browser_password, save, verify_schema)

PASSWORD_REGISTER_PATH = "/auth/password/register"
PIN_KEY_ENV = "MEZFIT_BROWSER_PIN_KEY"
PIN_HASH_PREFIX = "pin-v1:"
SECRET_ENV = "MEZFIT_ACCOUNT_REPLICATION_SECRET"
SECRET_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
MAX_SAFE_INTEGER = 2**53 - 1
MAX_BODY_BYTES = 32768
PASSWORD_ID_MIN = 2**52
LOGIN_PATTERN = re.compile(r"[a-z0-9_]{1,32}")
VERIFIER_PATTERN = re.compile(
    r"\$argon2id\$v=19\$m=[1-9][0-9]{0,8},t=[1-9][0-9]{0,8},p=[1-9][0-9]{0,8}"
    r"\$[A-Za-z0-9+/]{11,128}\$[A-Za-z0-9+/]{22,256}"
)
ROLE_NAMES = ("client", "coach")
STRING_LIMITS = {
    "username": 256, "firstName": 256, "lastName": 256,
    "languageCode": 64, "photoUrl": 4096,
}
USER_FIELDS = {*STRING_LIMITS, "id", "telegramUserId", "isPremium"}
REQUEST_ID_HEADER = "x-mezfit-replica-request-id"
DETAIL_HEADER = "x-mezfit-replica-error-detail"
REQUEST_ID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
YDB_ERROR_KINDS = {
    "Unauthenticated": "AUTHENTICATION", "Unauthorized": "PERMISSION",
    "ConnectionFailure": "CONNECTION", "ConnectionLost": "CONNECTION", "ConnectionError": "CONNECTION",
    "DeadlineExceed": "TIMEOUT", "Timeout": "TIMEOUT",
    "Unavailable": "UNAVAILABLE", "Overloaded": "OVERLOADED", "SchemeError": "SCHEMA",
    "BadRequest": "BAD_QUERY", "PreconditionFailed": "PRECONDITION", "Aborted": "ABORTED",
    "SessionPoolEmpty": "SESSION_POOL_EMPTY", "BadSession": "BAD_SESSION",
    "Undetermined": "COMMIT_UNKNOWN", "InternalError": "INTERNAL",
}


class SnapshotError(ValueError):
    pass


def request_id(event):
    headers = event.get("headers")
    if isinstance(headers, dict):
        values = [value for name, value in headers.items() if name.lower() == REQUEST_ID_HEADER]
        if len(values) == 1 and isinstance(values[0], str) and REQUEST_ID.fullmatch(values[0]):
            return values[0]
    return str(uuid4())


def failure(status, body, correlation_id, detail=None):
    response = reply(status, body)
    response["headers"][REQUEST_ID_HEADER] = correlation_id
    if detail:
        response["headers"][DETAIL_HEADER] = detail
    print(json.dumps({
        "event": "ACCOUNT_REPLICA_FAILURE", "request_id": correlation_id,
        "http_status": status, "code": body["error"]["code"], "detail": detail,
    }))
    return response


def ydb_error_kind(exc):
    if isinstance(exc, TimeoutError):
        return "TIMEOUT"
    return YDB_ERROR_KINDS.get(type(exc).__name__, "UNCLASSIFIED")


def reply(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"},
        "isBase64Encoded": False,
        "body": json.dumps(body, separators=(",", ":")),
    }


def error(status, code):
    return reply(status, {"error": {"code": code}})


def authorization(event, secret):
    headers = event.get("headers")
    if not isinstance(headers, dict):
        return False
    values = [value for name, value in headers.items() if name.lower() == "authorization"]
    if len(values) != 1 or not isinstance(values[0], str):
        return False
    scheme, _, token = values[0].partition(" ")
    return (scheme.lower() == "bearer" and SECRET_PATTERN.fullmatch(token)
            and hmac.compare_digest(secret, token))


def positive_safe_integer(value):
    return type(value) is int and 1 <= value <= MAX_SAFE_INTEGER


def unique_fields(items):
    value = {}
    for name, field in items:
        if name in value:
            raise SnapshotError("DUPLICATE_FIELD")
        value[name] = field
    return value


def read_snapshot(event):
    body = event.get("body")
    if not isinstance(body, str) or len(body) > 4 * ((MAX_BODY_BYTES + 2) // 3):
        raise SnapshotError("BODY_TYPE_OR_SIZE")
    raw = base64.b64decode(body, validate=True) if event.get("isBase64Encoded") is True else body.encode("utf-8")
    if len(raw) > MAX_BODY_BYTES:
        raise SnapshotError("BODY_TOO_LARGE")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
    base = {"revision", "user", "roles"}
    if not isinstance(value, dict) or value.keys() not in (base, base | {"identity"}):
        raise SnapshotError("SNAPSHOT_SHAPE")

    user, roles, revision = value["user"], value["roles"], value["revision"]
    modern = "identity" in value
    if not positive_safe_integer(revision):
        raise SnapshotError("REVISION")
    if not isinstance(roles, list) or len(roles) > 2 or any(role not in ROLE_NAMES for role in roles):
        raise SnapshotError("ROLES")
    if user is not None or not modern:
        validate_user(user)
    snapshot = json.dumps({"user": user, "roles": [role for role in ROLE_NAMES if role in roles]},
                          sort_keys=True, separators=(",", ":"))
    if not modern:
        return user["telegramUserId"], revision, snapshot

    ident = value["identity"]
    if not isinstance(ident, dict) or ident.keys() != {"userId", "telegramId", "login", "passHash", "state"}:
        raise SnapshotError("IDENTITY_SHAPE")
    key, external, login, verifier, state = (ident[name] for name in
                                             ("userId", "telegramId", "login", "passHash", "state"))
    if (not canonical_id(key, MAX_SAFE_INTEGER)
            or (external is not None and not canonical_id(external, PASSWORD_ID_MIN - 1))
            or state not in ("active", "deleted")
            or (login is not None and (not isinstance(login, str) or not LOGIN_PATTERN.fullmatch(login)))
            or (verifier is not None and (login is None or not isinstance(verifier, str)
                                          or not VERIFIER_PATTERN.fullmatch(verifier)))):
        raise SnapshotError("IDENTITY_SHAPE")
    if state == "deleted":
        if any(field is not None for field in (user, external, login, verifier)) or roles:
            raise SnapshotError("IDENTITY_SHAPE")
    elif ((user is None) != (external is None)
          or (user is None and len(roles) > 1)
          or (user is not None and user["telegramUserId"] != external)
          or (int(key) < PASSWORD_ID_MIN and key != external)
          or (user is None and (login is None or verifier is None))):
        raise SnapshotError("IDENTITY_SHAPE")
    return key, revision, snapshot, (external, login, verifier, state)


def canonical_id(value, limit):
    return isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,15}", value) and int(value) <= limit


def validate_user(user):
    if not isinstance(user, dict) or user.keys() != USER_FIELDS:
        raise SnapshotError("USER_SHAPE")
    telegram_id = user["telegramUserId"]
    if (not isinstance(telegram_id, str) or not re.fullmatch(r"[1-9][0-9]{0,15}", telegram_id)
            or int(telegram_id) > MAX_SAFE_INTEGER):
        raise SnapshotError("TELEGRAM_ID")
    if not positive_safe_integer(user["id"]):
        raise SnapshotError("D1_ID")
    if type(user["isPremium"]) is not bool:
        raise SnapshotError("IS_PREMIUM")
    for key, limit in STRING_LIMITS.items():
        field = user[key]
        if field is None and key != "firstName":
            continue
        if not isinstance(field, str) or len(field) > limit:
            raise SnapshotError(key)
        try:
            field.encode("utf-8")  # Reject escaped lone surrogates.
        except UnicodeError:
            raise SnapshotError(key) from None


@lru_cache(maxsize=1)
def runtime_store():
    import ydb.iam

    return connect(os.environ["YDB_ENDPOINT"], os.environ["YDB_DATABASE"],
                   ydb.iam.MetadataUrlCredentials())


def password_registration(event):
    if os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED") != "true":
        return error(404, "PASSWORD_AUTH_DISABLED")
    if event.get("httpMethod") != "POST":
        return error(405, "METHOD_NOT_ALLOWED")
    headers = event.get("headers")
    if not isinstance(headers, dict):
        return error(403, "ORIGIN_MISMATCH")
    def header(name):
        values = [value for key, value in headers.items() if key.lower() == name]
        return values[0] if len(values) == 1 and isinstance(values[0], str) else ""
    host = header("host").lower()
    hosts = os.environ.get("MEZFIT_PASSWORD_HOSTS", "").split(",")
    if host not in hosts or not host or header("origin") != f"https://{host}":
        return error(403, "ORIGIN_MISMATCH")

    try:
        body = event.get("body")
        if not isinstance(body, str) or len(body) > 1400 or header("content-type").split(";")[0].lower() != "application/json":
            return error(400, "INVALID_REGISTRATION")
        raw = base64.b64decode(body, validate=True) if event.get("isBase64Encoded") is True else body.encode("utf-8")
        if len(raw) > 1024:
            return error(400, "INVALID_REGISTRATION")
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        if not isinstance(data, dict) or data.keys() not in (
                {"login", "password", "role"}, {"login", "pin", "role"}):
            return error(400, "INVALID_REGISTRATION")
        login, role = data["login"], data["role"]
        if (not isinstance(login, str) or not re.fullmatch(r"[A-Za-z0-9_]{1,32}", login)
                or role not in ROLE_NAMES):
            return error(400, "INVALID_REGISTRATION")
        if "pin" in data:
            pin = data["pin"]
            if not isinstance(pin, str) or not re.fullmatch(r"[0-9]{4}", pin):
                return error(400, "INVALID_REGISTRATION")
        else:
            password = data["password"]
            if not isinstance(password, str) or not 8 <= len(password.encode("utf-16-le")) // 2 <= 128:
                return error(400, "INVALID_REGISTRATION")
            password_bytes = password.encode("utf-8")
    except (ValueError, RecursionError):
        return error(400, "INVALID_REGISTRATION")

    try:
        from argon2.low_level import Type, hash_secret
        from secrets import token_bytes

        prefix = ""
        if "pin" in data:
            key = os.environ.get(PIN_KEY_ENV, "")
            if not SECRET_PATTERN.fullmatch(key):
                return error(503, "REGISTRATION_UNAVAILABLE")
            # A copy of the database alone must not disclose the short PIN.
            password_bytes = hmac.digest(key.encode("ascii"), b"mezfit-pin-v1:" + pin.encode("ascii"), "sha256")
            prefix = PIN_HASH_PREFIX
        verifier = prefix + hash_secret(password_bytes, token_bytes(16), time_cost=2,
                               memory_cost=19456, parallelism=1, hash_len=32, type=Type.ID).decode("ascii")
        snapshot = json.dumps({"user": None, "roles": [role]}, sort_keys=True, separators=(",", ":"))
        account_id = register_password_account(runtime_store(), login.lower(), verifier, snapshot)
    except Exception as exc:
        print(json.dumps({"event": "PASSWORD_REGISTRATION_FAILURE", "detail": ydb_error_kind(exc)}))
        return error(503, "REGISTRATION_UNAVAILABLE")
    if account_id is None:
        return error(409, "LOGIN_TAKEN")
    return reply(201, {"userId": account_id})


def change_browser_pin(event, signature):
    key = os.environ.get(PIN_KEY_ENV, "")
    if os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED") != "true" or not SECRET_PATTERN.fullmatch(key):
        return error(503, "PIN_CHANGE_UNAVAILABLE")
    body = event.get("body")
    if event.get("httpMethod") != "POST" or not isinstance(body, str) or len(body) > 2048:
        return error(400, "INVALID_PIN_CHANGE")
    try:
        raw = base64.b64decode(body, validate=True) if event.get("isBase64Encoded") is True else body.encode("utf-8")
    except (ValueError, UnicodeError):
        return error(400, "INVALID_PIN_CHANGE")
    expected = hmac.digest(key.encode("ascii"), b"mezfit-pin-change-v1:" + raw, "sha256").hex()
    if not isinstance(signature, str) or not re.fullmatch(r"[a-f0-9]{64}", signature) or not hmac.compare_digest(signature, expected):
        return error(401, "UNAUTHORIZED")
    try:
        data = json.loads(raw, object_pairs_hook=unique_fields)
    except (ValueError, RecursionError):
        return error(400, "INVALID_PIN_CHANGE")
    if not isinstance(data, dict) or data.keys() != {"userId", "login", "expectedHash", "pinHash", "iat"}:
        return error(400, "INVALID_PIN_CHANGE")
    user_id, login, old, new, iat = (data[key] for key in ("userId", "login", "expectedHash", "pinHash", "iat"))
    if (not canonical_id(user_id, MAX_SAFE_INTEGER)
            or not isinstance(login, str) or not LOGIN_PATTERN.fullmatch(login)
            or not isinstance(old, str) or not VERIFIER_PATTERN.fullmatch(old)
            or not isinstance(new, str) or not new.startswith(PIN_HASH_PREFIX)
            or not VERIFIER_PATTERN.fullmatch(new[len(PIN_HASH_PREFIX):])
            or type(iat) is not int or not -5 <= int(time()) - iat <= 30):
        return error(400, "INVALID_PIN_CHANGE")
    try:
        changed = replace_browser_password(runtime_store(), user_id, login, old, new)
    except Exception as exc:
        print(json.dumps({"event": "PIN_CHANGE_FAILURE", "detail": ydb_error_kind(exc)}))
        return error(503, "PIN_CHANGE_UNAVAILABLE")
    return reply(200, {"changed": True}) if changed else error(409, "PASSWORD_CHANGED")


def handler(event, context):
    if event.get("path") == PASSWORD_REGISTER_PATH:
        return password_registration(event)
    headers = event.get("headers")
    if event.get("path") == "/api/internal/account-replication" and isinstance(headers, dict):
        signatures = [value for name, value in headers.items() if name.lower() == "x-mezfit-pin-change"]
        if signatures:
            return change_browser_pin(event, signatures[0] if len(signatures) == 1 else None)
    correlation_id = request_id(event)
    secret = os.environ.get(SECRET_ENV, "")
    if not SECRET_PATTERN.fullmatch(secret):
        return failure(503, {"error": {"code": "REPLICATION_NOT_CONFIGURED"}}, correlation_id)
    # A direct IAM-authorized Cloud Functions invocation checks only schema.
    # The public gateway has no GET integration for this function.
    query = event.get("queryStringParameters")
    if event.get("httpMethod") == "GET" and isinstance(query, dict) and query.get("readiness") == "1":
        try:
            if (os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED") == "true"
                    and not SECRET_PATTERN.fullmatch(os.environ.get(PIN_KEY_ENV, ""))):
                return error(503, "REPLICA_NOT_READY")
            verify_schema(runtime_store())
        except Exception:
            return error(503, "REPLICA_NOT_READY")
        return reply(200, {"status": "ready"})
    if event.get("httpMethod") != "POST":
        return error(405, "METHOD_NOT_ALLOWED")
    if not authorization(event, secret):
        response = error(401, "UNAUTHORIZED")
        response["headers"][REQUEST_ID_HEADER] = correlation_id
        return response
    try:
        snapshot = read_snapshot(event)
    except (ValueError, RecursionError) as exc:
        if isinstance(exc, SnapshotError):
            detail = str(exc)
        elif isinstance(exc, binascii.Error):
            detail = "BODY_BASE64"
        elif isinstance(exc, UnicodeError):
            detail = "BODY_ENCODING"
        else:
            detail = "BODY_JSON"
        return failure(400, {"error": {"code": "INVALID_SNAPSHOT"}}, correlation_id, detail)

    unavailable = {"error": {"code": "REPLICA_UNAVAILABLE"}}
    try:
        store = runtime_store()
    except KeyError:
        return failure(503, unavailable, correlation_id, "CONNECT:CONFIG_MISSING")
    except Exception as exc:
        return failure(503, unavailable, correlation_id, f"CONNECT:{ydb_error_kind(exc)}")
    try:
        outcome, stored_revision = save(store, *snapshot)
    except ReplicaWriteError as exc:
        return failure(503, unavailable, correlation_id, f"{exc.stage}:{ydb_error_kind(exc.__cause__)}")
    except Exception as exc:
        return failure(503, unavailable, correlation_id, f"WRITE:{ydb_error_kind(exc)}")
    if outcome == "identity_conflict":
        return failure(409, {"error": {"code": "IDENTITY_CONFLICT"}}, correlation_id)
    if outcome == "conflict":
        return failure(409, {"error": {"code": "REVISION_CONFLICT"}, "revision": stored_revision}, correlation_id)
    return reply(200, {"status": outcome, "revision": stored_revision})
