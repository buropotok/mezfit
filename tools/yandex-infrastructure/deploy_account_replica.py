"""Apply the account writer, Browser Auth and exact Gateway routes on trusted main."""

import base64
from email.utils import parsedate_to_datetime
from functools import partial
import hashlib
import io
import json
import os
from pathlib import Path
import re
from secrets import token_urlsafe
import sys
import time
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from browser_auth_bootstrap import IAM_SERVICE_ACCOUNTS, LOCKBOX, RUNTIME_ACCOUNT_NAME, access_bindings
from deploy_browser_auth import (
    RUNTIME_IAM_TOKEN_URL, TAG as BROWSER_AUTH_TAG, VERSIONS, YandexHttpError, function_bindings,
    function_version_list, has_gateway_invoker, nonce_bucket_name, request_api, select_tagged_version, source_package,
)
from password_cutover import close_legacy_password_registration
from web_hosting import (
    ACCOUNT_REPLICA_PATH, ACCOUNT_REPLICA_TAG, DEXIE_TOKEN_PATH, DEXIE_TOKEN_TAG, FUNCTIONS, GATEWAYS, PASSWORD_LOGIN_PATH, PASSWORD_REGISTER_PATH,
    DISCUSSION_MEDIA_PATH, DISCUSSION_MEDIA_TAG, browser_discussion_media_route,
    ENTRY_HEALTH_PATH, entry_health_route,
    LOGIN_URL_PATH, LOGIN_URL_TAG, NAME_ACCOUNT_REPLICA_FUNCTION, NAME_BROWSER_AUTH_FUNCTION,
    NAME_GATEWAY, OPERATIONS, WebHostingError, NoRedirect, account_replica_route, await_operation, bucket_name,
    browser_login_url_route, browser_password_login_route, checked_gateway_spec, choose, normalize_gateway_readback, paged_list, resource_id, verified_gateway_domains,
)

SITE = "ACCOUNT_REPLICA"
DATABASES = "https://ydb.api.cloud.yandex.net/ydb/v1/databases"
YDB_GRPC = "ydb.api.cloud.yandex.net:443"
NAME = NAME_ACCOUNT_REPLICA_FUNCTION
RUNTIME_NAME = "mezfit-account-replica-runtime"
REGION = "ru-central1"
MANAGED = "Mezfit managed account replica (D1 to YDB)"
FINGERPRINT = "Mezfit account replica SHA256:"
SOURCE = Path(__file__).with_name("account-replica")
FILES = ("index.py", "replica_store.py", "requirements.txt", "schema.yql")
SECRET_ENV = "MEZFIT_ACCOUNT_REPLICATION_SECRET"
SECRET_KEY = "replication_secret"
PIN_SECRET_NAME = "mezfit-browser-pin"
PIN_SECRET_KEY = "pin_key"
PIN_SECRET_ENV = "MEZFIT_BROWSER_PIN_KEY"
BROWSER_FINGERPRINT = "MezFit browser OIDC code SHA256:"
LEGACY_IDENTITY_TAG = re.compile(r"identity-[0-2]-[0-9a-f]{20}")
BROWSER_VERSION_OPTIONS = ("connectivity", "logOptions", "concurrency", "metadataOptions", "storageMounts", "mounts")
MEMORY = str(256 * 1024 * 1024)
TIMEOUT = "28s"


def find(api, endpoint, folder, field, name):
    return choose(paged_list(api, endpoint, folder, field, f"List {field}"), name, folder, name)


def ensure(api, endpoint, folder, field, name, *, description=MANAGED, **config):
    resource = find(api, endpoint, folder, field, name)
    if not resource:
        label = f"Create {name}"
        result = await_operation(api, api(endpoint, label, {
            "folderId": folder, "name": name, "description": description, **config,
        }), label)
        resource = find(api, endpoint, folder, field, name)
        if not resource or resource.get("id") != result.get("id"):
            raise WebHostingError(f"{name}: creation failed readback.")
    if not resource_id(resource.get("id")) or resource.get("description") != description:
        raise WebHostingError(f"{name}: unexpected existing resource; inspect ownership.")
    return resource


def database_config(database):
    endpoint = database.get("endpoint")
    url = urlsplit(endpoint) if isinstance(endpoint, str) else urlsplit("")
    match = re.fullmatch(r"database=(/ru-central1/[a-z0-9]+/[a-z0-9]+)", url.query)
    options = database.get("serverlessDatabase")
    if (database.get("status") != "RUNNING" or database.get("locationId") != REGION
            or not isinstance(options, dict) or database.get("deletionProtection") is not True
            or options.get("storageSizeLimit") != str(1024**3)
            or options.get("enableThrottlingRcuLimit") not in (None, False)
            or options.get("provisionedRcuLimit") not in (None, "0", 0)
            or url.scheme != "grpcs" or url.netloc != "ydb.serverless.yandexcloud.net:2135"
            or url.path not in ("", "/") or url.fragment or not match
            or match[1].rsplit("/", 1)[-1] != database["id"]):
        raise WebHostingError("Account replica YDB differs from the approved serverless database configuration.")
    return f"{url.scheme}://{url.netloc}", match[1]


def wait_database(api, database):
    for _ in range(40):
        if database.get("status") not in {"PROVISIONING", "STARTING"}:
            return database
        time.sleep(3)
        current = api(f"{DATABASES}/{database['id']}", "Read account replica YDB readiness")
        if any(current.get(key) != database.get(key) for key in ("id", "name", "folderId", "description")):
            raise WebHostingError("Account replica YDB identity changed.")
        database = current
    raise WebHostingError("Account replica YDB did not become ready.")


def pinned_secret(secret, key=SECRET_KEY, environment_variable=SECRET_ENV):
    version = secret.get("currentVersion")
    if (secret.get("status") != "ACTIVE" or secret.get("deletionProtection") is not True
            or not isinstance(version, dict) or version.get("secretId") != secret["id"]
            or not resource_id(version.get("id")) or version.get("status") != "ACTIVE"
            or version.get("payloadEntryKeys") != [key]):
        raise WebHostingError("Account replica Lockbox version or keys differ from the expected configuration.")
    return [{"id": secret["id"], "versionId": version["id"], "key": key,
             "environmentVariable": environment_variable}]


def binding(role, account):
    return {"roleId": role, "subject": {"type": "serviceAccount", "id": account}}


def ensure_binding(api, endpoint, observe, wanted, label):
    ensure_bindings(api, endpoint, observe, [wanted], label)


def ensure_bindings(api, endpoint, observe, wanted, label):
    before = observe()
    if len(before) != len(set(json.dumps(item, sort_keys=True) for item in before)) or any(
            item not in wanted for item in before):
        raise WebHostingError(f"{label}: unexpected access bindings.")
    missing = [item for item in wanted if item not in before]
    if not missing:
        return
    if observe() != before:
        raise WebHostingError(f"{label}: access bindings changed concurrently.")
    await_operation(api, api(endpoint, label, {
        "accessBindingDeltas": [{"action": "ADD", "accessBinding": item} for item in missing],
    }), label)
    confirmed = observe()
    if len(confirmed) != len(wanted) or any(item not in confirmed for item in wanted):
        raise WebHostingError(f"{label}: access bindings failed readback.")


def ensure_ydb_binding(api, database_id, runtime_id, token, *, browser_runtime_id=None):
    # The YDB management API exposes access-binding methods over gRPC.
    import grpc
    from yandex.cloud.access.access_pb2 import ADD, ListAccessBindingsRequest, UpdateAccessBindingsRequest
    from yandex.cloud.ydb.v1.database_service_pb2_grpc import DatabaseServiceStub

    credentials = grpc.composite_channel_credentials(
        grpc.ssl_channel_credentials(), grpc.access_token_call_credentials(token))
    try:
        with grpc.secure_channel(YDB_GRPC, credentials) as channel:
            client = DatabaseServiceStub(channel)

            def inspect():
                result = client.ListAccessBindings(
                    ListAccessBindingsRequest(resource_id=database_id, page_size=1000), timeout=20)
                if result.next_page_token:
                    raise WebHostingError("Unexpected quantity of YDB access bindings.")
                return [(item.role_id, item.subject.type, item.subject.id) for item in result.access_bindings]

            expected = {("ydb.editor", "serviceAccount", runtime_id)}
            if browser_runtime_id is not None:
                if browser_runtime_id == runtime_id or not resource_id(browser_runtime_id):
                    raise WebHostingError("Browser identity reader must use its own service account.")
                expected.add(("ydb.viewer", "serviceAccount", browser_runtime_id))
            current = inspect()
            if not set(current) <= expected or len(current) != len(set(current)):
                raise WebHostingError("YDB account replica has unexpected access bindings.")
            missing = expected - set(current)
            if not missing:
                return
            if set(inspect()) != set(current):
                raise WebHostingError("YDB account replica access bindings changed before Apply.")
            request = UpdateAccessBindingsRequest(resource_id=database_id)
            for role, subject_type, subject_id in sorted(missing):
                delta = request.access_binding_deltas.add(action=ADD)
                delta.access_binding.role_id = role
                delta.access_binding.subject.type = subject_type
                delta.access_binding.subject.id = subject_id
            operation = client.UpdateAccessBindings(request, timeout=20)
            if operation.done:
                if operation.HasField("error"):
                    raise WebHostingError("YDB access binding operation failed.")
            else:
                if not resource_id(operation.id):
                    raise WebHostingError("YDB access binding operation has no valid ID.")
                url = f"{OPERATIONS}/{operation.id}"
                await_operation(api, api(url, "Read YDB access binding operation"),
                                "Grant the runtime access to the replica YDB")
            confirmed = inspect()
            if set(confirmed) != expected or len(confirmed) != len(expected):
                raise WebHostingError("YDB account replica access bindings failed readback.")
    except grpc.RpcError as exc:
        raise WebHostingError(f"YDB account replica access bindings: gRPC {exc.code().name}.") from None


def package():
    archive = io.BytesIO()
    with ZipFile(archive, "w", ZIP_DEFLATED) as writer:
        for name in FILES:
            item = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            item.compress_type = ZIP_DEFLATED
            item.external_attr = 0o644 << 16
            writer.writestr(item, (SOURCE / name).read_bytes())
    content = archive.getvalue()
    return content, hashlib.sha256(content).hexdigest()


def ensure_version(api, function_id, runtime_id, environment, secrets):
    contents, digest = package()
    fingerprint = FINGERPRINT + digest
    configuration = json.dumps([environment, secrets], sort_keys=True, separators=(",", ":")).encode()
    candidate_tag = "account-" + hashlib.sha256(contents + configuration).hexdigest()[:24]

    def versions():
        return function_version_list(api, function_id)

    def verify(version, *, serving=False):
        if (not resource_id(version.get("id")) or version.get("functionId") != function_id
                or version.get("status") != "ACTIVE" or version.get("runtime") != "python312"
                or version.get("entrypoint") != "index.handler" or version.get("serviceAccountId") != runtime_id
                or (version.get("environment") != environment and (
                    not serving or not isinstance(version.get("environment"), dict)
                    or any(version["environment"].get(key) != environment[key] for key in ("YDB_ENDPOINT", "YDB_DATABASE"))))
                or (version.get("secrets") != secrets and not (
                    serving and len(secrets) == 2 and secrets[1]["environmentVariable"] == PIN_SECRET_ENV
                    and version.get("secrets") == secrets[:1]))
                or version.get("resources", {}).get("memory") != MEMORY
                or version.get("executionTimeout") != TIMEOUT):
            raise WebHostingError("Account replica function version differs from the approved configuration.")

    before = versions()
    old = select_tagged_version(before, ACCOUNT_REPLICA_TAG)
    if old:
        verify(old, serving=True)
        if not re.fullmatch(re.escape(FINGERPRINT) + r"[0-9a-f]{64}", old.get("description", "")):
            raise WebHostingError("Unexpected serving account replica version.")
    candidate = old if (old and old.get("description") == fingerprint and old.get("environment") == environment
                        and old.get("secrets") == secrets) else None
    if candidate:
        readiness_tag = ACCOUNT_REPLICA_TAG
    else:
        readiness_tag = candidate_tag
        candidate = select_tagged_version(before, candidate_tag)
    if not candidate:
        label = "Publish private account replica function version"
        result = await_operation(api, api(VERSIONS, label, {
            "functionId": function_id, "runtime": "python312", "entrypoint": "index.handler",
            "resources": {"memory": MEMORY}, "executionTimeout": TIMEOUT, "serviceAccountId": runtime_id,
            "content": base64.b64encode(contents).decode("ascii"), "environment": environment,
            "secrets": secrets, "description": fingerprint, "tag": [candidate_tag],
        }), label)
        candidate = select_tagged_version(versions(), candidate_tag)
        if not candidate or candidate.get("id") != result.get("id"):
            raise WebHostingError("Account replica function version failed readback.")
    verify(candidate)
    if candidate.get("description") != fingerprint:
        raise WebHostingError("Account replica function package differs from the approved revision.")

    url = f"https://functions.yandexcloud.net/{function_id}?tag={readiness_tag}&readiness=1"
    for attempt in range(5):
        try:
            if api(url, "Verify private account replica function and schema") != {"status": "ready"}:
                raise WebHostingError("Account replica function readiness did not match.")
            break
        except YandexHttpError as exc:
            if exc.status != 503 or attempt == 4:
                raise
            time.sleep(3)

    serving = select_tagged_version(versions(), ACCOUNT_REPLICA_TAG)
    if (serving or {}).get("id") != (old or {}).get("id"):
        raise WebHostingError("Serving version changed concurrently.")
    if (old or {}).get("id") != candidate["id"]:
        label = "Activate verified account replica function version"
        await_operation(api, api(f"{VERSIONS}/{candidate['id']}:setTag", label,
                                 {"tag": ACCOUNT_REPLICA_TAG}), label)
    active = select_tagged_version(versions(), ACCOUNT_REPLICA_TAG)
    if not active or active.get("id") != candidate["id"]:
        raise WebHostingError("Serving account replica version failed readback.")
    verify(active)
    if candidate_tag in active.get("tags", []):
        label = "Remove temporary account replica version tag"
        await_operation(api, api(f"{VERSIONS}/{active['id']}:removeTag", label, {"tag": candidate_tag}), label)
        if select_tagged_version(versions(), candidate_tag):
            raise WebHostingError("Account replica temporary tag removal failed readback.")


def gateway_state(api, folder):
    gateway = find(api, GATEWAYS, folder, "apiGateways", NAME_GATEWAY)
    if (not gateway or gateway.get("status") != "ACTIVE" or not isinstance(gateway.get("domain"), str)
            or not re.fullmatch(r"[a-z0-9.]+\.apigw\.yandexcloud\.net", gateway["domain"])):
        raise WebHostingError("Existing active Mezfit Gateway is required.")
    spec = checked_gateway_spec(gateway, folder, bucket_name(folder), api)
    if not {"/auth/session", DEXIE_TOKEN_PATH} <= spec["paths"].keys():
        raise WebHostingError("Gateway must already serve the browser session and Dexie token routes.")
    return gateway, spec


def configure_route(api, patch, folder, gateway, original, route, *, path=ACCOUNT_REPLICA_PATH):
    fresh, specification = gateway_state(api, folder)
    if fresh["id"] != gateway["id"] or fresh["domain"] != gateway["domain"] or specification != original:
        raise WebHostingError("Gateway changed concurrently; retry after inspection.")
    domains = verified_gateway_domains(fresh, folder, api)
    specification = normalize_gateway_readback(specification, fresh["domain"], domains)
    if specification["paths"].get(path) == route:
        return
    if route is None:
        del specification["paths"][path]
    else:
        specification["paths"][path] = route
    label = f"{'Remove' if route is None else 'Add'} exact {path} route"
    await_operation(api, patch(f"{GATEWAYS}/{gateway['id']}", label, {
        "updateMask": "openapiSpec", "openapiSpec": json.dumps(specification, separators=(",", ":")),
    }), label)
    after, readback = gateway_state(api, folder)
    normalized_readback = normalize_gateway_readback(readback, after["domain"], domains)
    if (after["id"] != gateway["id"] or after["domain"] != gateway["domain"]
            or normalized_readback["paths"].get(path) != route):
        raise WebHostingError(f"Gateway route {path} failed readback.")
    # The service may enrich the OpenAPI metadata after an update.
    if (verified_gateway_domains(after, folder, api) != domains
            or normalized_readback != specification):
        raise WebHostingError("An existing Gateway route changed during Apply.")


def verify_unsigned_post(opener, gateway, folder, api):
    # Check the same host that receives replication traffic. Bootstrap may run
    # before the custom domain is attached to the gateway.
    domains = verified_gateway_domains(gateway, folder, api)
    domain = "mezfit.online" if "mezfit.online" in domains else gateway["domain"]
    req = Request(f"https://{domain}{ACCOUNT_REPLICA_PATH}", data=b"{}",
                  headers={"Content-Type": "application/json"}, method="POST")
    try:
        with opener.open(req, timeout=15):
            pass
    except HTTPError as exc:
        try:
            if exc.code == 401 and json.loads(exc.read(1024)) == {"error": {"code": "UNAUTHORIZED"}}:
                return
        except (OSError, ValueError):
            pass
        raise WebHostingError(f"Unexpected receiver response for unsigned POST: HTTP {exc.code}.") from None
    except (URLError, OSError) as exc:
        cause = exc.reason if isinstance(exc, URLError) else exc
        raise WebHostingError(f"Unsigned replica POST to {domain} failed: {type(cause).__name__}.") from None
    raise WebHostingError("Account replica Gateway did not reject the unsigned POST.")


def remove_legacy_identity_tags(api, function_id, versions):
    removed = set()
    for version in versions:
        version_id = version.get("id")
        if (version.get("functionId") != function_id or not resource_id(version_id)
                or not re.fullmatch(re.escape(BROWSER_FINGERPRINT) + r"[0-9a-f]{64}",
                                    version.get("description") or "")):
            continue
        for tag in tuple(version.get("tags", [])):
            if not LEGACY_IDENTITY_TAG.fullmatch(tag):
                continue
            label = f"Remove obsolete browser deployment tag {tag}"
            await_operation(api, api(f"{VERSIONS}/{version_id}:removeTag", label, {"tag": tag}), label)
            removed.add(tag)
    if not removed:
        return versions

    remaining = function_version_list(api, function_id)
    if any(removed.intersection(version.get("tags", [])) for version in remaining):
        raise WebHostingError("Obsolete browser deployment tag removal failed readback.")
    print(f"Removed {len(removed)} obsolete browser deployment tags.", flush=True)
    return remaining


def default_browser_version_option(key, value, folder):
    if not value:
        return True
    if key == "concurrency":
        return value in ("0", "1")
    if key == "metadataOptions" and isinstance(value, dict):
        defaults = {"gceHttpEndpoint": "ENABLED", "awsV1HttpEndpoint": "DISABLED"}
        return all(option in defaults and defaults[option] == setting for option, setting in value.items())
    if key == "logOptions" and isinstance(value, dict):
        defaults = {"disabled": False, "minLevel": "LEVEL_UNSPECIFIED"}
        if folder:
            defaults["folderId"] = folder
        return all(option in defaults and defaults[option] == setting for option, setting in value.items())
    return False


def browser_version_differences(version, fields, folder=None):
    differences = []
    for key, expected in fields.items():
        # An empty repeated protobuf field can be omitted in the REST response.
        actual = version.get(key, []) if key == "secrets" else version.get(key)
        if actual != expected:
            differences.append(key)
    for key in BROWSER_VERSION_OPTIONS:
        if key not in fields and not default_browser_version_option(key, version.get(key), folder):
            differences.append(key)
    return differences


def matches_browser_version(version, fields, folder=None):
    return (resource_id(version.get("id")) and version.get("status") == "ACTIVE"
            and not browser_version_differences(version, fields, folder))


def readback_browser_version(api, function_id, version_id, fields, tag, folder):
    if not resource_id(version_id):
        raise WebHostingError(f"Browser candidate readback for {tag}: missing published version ID.")
    for delay in (0, 2, 4, 8):
        if delay:
            time.sleep(delay)
        versions = function_version_list(api, function_id)
        candidate = next((version for version in versions if version.get("id") == version_id), None)
        if candidate is None or candidate.get("status") == "CREATING":
            continue
        if candidate.get("status") != "ACTIVE":
            raise WebHostingError(f"Browser candidate readback for {tag}: version is not ACTIVE.")
        differences = browser_version_differences(candidate, fields, folder)
        if differences:
            raise WebHostingError(f"Browser candidate readback for {tag}: mismatched fields: {', '.join(differences)}.")
        return candidate, versions
    raise WebHostingError(f"Browser candidate readback for {tag}: published version did not appear as ACTIVE.")


def version_retry_delay(retry_after, attempt):
    try:
        seconds = int(retry_after) if retry_after and retry_after.isascii() and retry_after.isdecimal() else (
            parsedate_to_datetime(retry_after).timestamp() - time.time() if retry_after else 0)
    except (ValueError, TypeError, OverflowError):
        seconds = 0
    return max(2 ** (attempt + 1), seconds)


def prepare_browser_version(api, function_id, fields, content, tag, versions, *, folder=None):
    label = f"Publish verified browser identity candidate for {tag}"
    for attempt in range(4):
        candidate = next((version for version in versions if matches_browser_version(version, fields, folder)), None)
        if candidate:
            return candidate, versions
        # An accepted operation may appear in the list before it is active.
        # Wait rather than issuing another create for the same configuration.
        pending = any(resource_id(version.get("id")) and version.get("status") == "CREATING"
                      and not browser_version_differences(version, fields, folder) for version in versions)
        delay = version_retry_delay(None, attempt)
        if not pending:
            try:
                operation = api(VERSIONS, label, {
                    **fields, "content": base64.b64encode(content).decode("ascii"), "tag": [],
                })
            except YandexHttpError as exc:
                if exc.status not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise
                delay = version_retry_delay(exc.retry_after, attempt)
                if delay > 30:
                    raise WebHostingError(f"{label}: HTTP {exc.status}; Retry-After exceeds the release retry budget.") from None
                print(f"{label}: HTTP {exc.status}; checking versions again in {delay:.0f}s.", flush=True)
            else:
                published = await_operation(api, operation, label)
                return readback_browser_version(api, function_id, published.get("id"), fields, tag, folder)
        if attempt < 3:
            time.sleep(delay)
            versions = function_version_list(api, function_id)
    raise WebHostingError(f"{label}: existing candidate is still pending.")


def verify_pin_attempt_storage(bucket, token):
    marker = hashlib.sha256(token_urlsafe(32).encode("ascii")).hexdigest()
    url = f"https://storage.yandexcloud.net/{bucket}/used/{marker}"
    headers = {"Authorization": f"Bearer {token}", "If-None-Match": "*"}
    opener = build_opener(NoRedirect())
    try:
        with opener.open(Request(url, method="PUT", data=b"", headers=headers), timeout=5) as response:
            if response.status != 200:
                raise WebHostingError("PIN attempt storage did not accept the readiness marker.")
        try:
            with opener.open(Request(url, method="PUT", data=b"", headers=headers), timeout=5):
                raise WebHostingError("PIN attempt storage allowed a duplicate readiness marker.")
        except HTTPError as exc:
            if exc.code != 412:
                raise
    except (URLError, TimeoutError):
        raise WebHostingError("Browser runtime could not verify conditional PIN attempt storage.") from None


def activate_browser_identity(api, folder, gateway, spec, deploy_sa, browser_sa, endpoint, database_path, *, domains=(), pin_secret=None):
    browser = find(api, FUNCTIONS, folder, "functions", NAME_BROWSER_AUTH_FUNCTION)
    if not browser or browser.get("status") != "ACTIVE" or not resource_id(browser.get("id")):
        raise WebHostingError("Existing active browser auth function is required.")
    function_id = browser["id"]
    tags = [BROWSER_AUTH_TAG, DEXIE_TOKEN_TAG]
    paths = normalize_gateway_readback(spec, gateway.get("domain"), domains)["paths"]
    if paths.get(DISCUSSION_MEDIA_PATH) == browser_discussion_media_route(function_id, deploy_sa):
        tags.append(DISCUSSION_MEDIA_TAG)
    if paths.get(LOGIN_URL_PATH) == browser_login_url_route(function_id, deploy_sa):
        tags.append(LOGIN_URL_TAG)

    # Check data access with the browser account before publishing or moving any serving tag.
    token = api(RUNTIME_IAM_TOKEN_URL, "Request browser runtime token for YDB readback",
                {"serviceAccountId": browser_sa}).get("iamToken")
    if not isinstance(token, str) or not token:
        raise WebHostingError("Browser runtime IAM token missing from YDB probe response.")
    import ydb
    from replica_store import connect, verify_schema

    try:
        store = connect(endpoint, database_path, ydb.AccessTokenCredentials(token), timeout=10)
        try:
            verify_schema(store)
            pool, _, _ = store
            query = (
                "SELECT COUNT(*) AS total, "
                "COUNT_IF(COALESCE(identity_state = 'active' AND external_telegram_id = telegram_id, false)) AS ready "
                "FROM account_replica WHERE CAST(telegram_id AS Uint64) < 4503599627370496 "
                "AND (identity_state IS NULL OR identity_state != 'deleted');"
            )
            settings = ydb.BaseRequestSettings().with_timeout(5).with_operation_timeout(4)

            def coverage(session):
                with session.transaction(ydb.SerializableReadWrite()) as tx:
                    row = tx.execute(query, settings=settings)[0].rows[0]
                    tx.execute(
                        "SELECT telegram_id FROM account_replica VIEW account_external_telegram_idx "
                        "WHERE external_telegram_id = '' LIMIT 2;",
                        commit_tx=True, settings=settings,
                    )
                    return row.total, row.ready

            total, ready = pool.retry_operation_sync(
                coverage, retry_settings=ydb.RetrySettings(max_retries=1, idempotent=True),
            )
            print(f"Browser identity readiness: {ready}/{total} Telegram-first replicas.", flush=True)
            if ready != total:
                raise WebHostingError("Incomplete account identities in YDB; finish existing account backfill.")
        finally:
            pool, driver, _ = store
            pool.stop()
            driver.stop()
    except WebHostingError:
        raise
    except Exception:
        raise WebHostingError("Browser runtime could not verify schema or read an account mapping in YDB.") from None

    content, fingerprint = source_package()
    initial = function_version_list(api, function_id)
    if not has_gateway_invoker(function_bindings(api, function_id), deploy_sa):
        raise WebHostingError("Browser auth function does not have the approved private invocation binding.")
    serving = {tag: select_tagged_version(initial, tag) for tag in tags}
    candidates = {}
    password_enabled = os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED", "") or "false"
    if password_enabled not in {"true", "false"}:
        raise WebHostingError("MEZFIT_PASSWORD_AUTH_ENABLED must be true or false.")
    pin_bucket = nonce_bucket_name(folder) if pin_secret else None
    if pin_bucket and password_enabled == "true":
        verify_pin_attempt_storage(pin_bucket, token)
    versions = remove_legacy_identity_tags(api, function_id, initial)
    for tag, current in serving.items():
        if (not current or not resource_id(current.get("id")) or current.get("status") != "ACTIVE"
                or current.get("runtime") != "nodejs22" or current.get("entrypoint") != "index.handler"
                or current.get("functionId") != function_id or current.get("serviceAccountId") != browser_sa
                or not isinstance(current.get("description"), str)
                or not current["description"].startswith(BROWSER_FINGERPRINT)
                or not isinstance(current.get("environment"), dict)
                or not isinstance(current.get("resources"), dict) or not isinstance(current.get("secrets"), list)
                or not isinstance(current.get("executionTimeout"), str)):
            raise WebHostingError(f"Unexpected browser auth baseline for {tag}.")
        environment = {**current["environment"], "MEZFIT_BROWSER_YDB_IDENTITY_ENABLED": "true",
                       "MEZFIT_BROWSER_ACCOUNT_YDB_PATH": database_path,
                       "MEZFIT_PASSWORD_AUTH_ENABLED": password_enabled,
                       "MEZFIT_BROWSER_PASSWORD_ONLY": "true",
                       "MEZFIT_PASSWORD_HOSTS": ",".join(sorted(domains))}
        secrets = current["secrets"]
        if pin_secret and tag == BROWSER_AUTH_TAG:
            if environment.get("MEZFIT_BROWSER_CHALLENGE_BUCKET", pin_bucket) != pin_bucket:
                raise WebHostingError("The browser-login tag points to an unexpected PIN attempt bucket.")
            environment["MEZFIT_BROWSER_CHALLENGE_BUCKET"] = pin_bucket
            previous_pin = [item for item in secrets if item.get("environmentVariable") == PIN_SECRET_ENV]
            if previous_pin and previous_pin != [pin_secret]:
                raise WebHostingError("The browser PIN key binding changed; credential migration is required.")
            if not previous_pin:
                secrets = [*secrets, pin_secret]
        if (current.get("description") == fingerprint and current["environment"] == environment
                and current["secrets"] == secrets):
            candidates[tag] = current
            continue
        fields = {key: current[key] for key in ("functionId", "runtime", "entrypoint", "resources",
                                                "executionTimeout", "serviceAccountId", "secrets")}
        # Preserve version-level settings that may differ between the serving tags.
        fields.update({key: current[key] for key in BROWSER_VERSION_OPTIONS if current.get(key)})
        fields.update(environment=environment, secrets=secrets, description=fingerprint)
        candidate, versions = prepare_browser_version(api, function_id, fields, content, tag, versions, folder=folder)
        candidates[tag] = candidate

    fresh_gateway, fresh_spec = gateway_state(api, folder)
    versions = function_version_list(api, function_id)
    if (fresh_gateway["id"] != gateway["id"] or fresh_spec != spec
            or not has_gateway_invoker(function_bindings(api, function_id), deploy_sa)
            or any((select_tagged_version(versions, tag) or {}).get("id") != current["id"]
                   for tag, current in serving.items())):
        raise WebHostingError("Serving browser version or Gateway changed during deployment.")
    for tag, candidate in candidates.items():
        if serving[tag]["id"] != candidate["id"]:
            print(f"Browser identity previous version for {tag}: {serving[tag]['id']}", flush=True)
            label = f"Activate browser account identity for {tag}"
            await_operation(api, api(f"{VERSIONS}/{candidate['id']}:setTag", label, {"tag": tag}), label)
    active = function_version_list(api, function_id)
    if any((select_tagged_version(active, tag) or {}).get("id") != candidate["id"]
           for tag, candidate in candidates.items()):
        raise WebHostingError("Browser account identity serving tags failed readback.")
    print("Browser account identity: read-only YDB lookup enabled on the serving versions.", flush=True)
    return function_id


def prepare_replica_database(endpoint, database_path, credentials):
    import ydb
    from replica_store import connect, verify_schema

    def check_credentials(session):
        query = """
            SELECT COUNT(*) AS duplicate_count FROM (
                SELECT login FROM account_replica WHERE login IS NOT NULL
                GROUP BY login HAVING COUNT(*) > 1
            ) AS duplicates;
        """
        with session.transaction(ydb.SerializableReadWrite()) as tx:
            return tx.execute(query, commit_tx=True,
                              settings=ydb.BaseRequestSettings().with_timeout(10))[0].rows[0].duplicate_count

    stage = "connect to YDB"
    try:
        store = connect(endpoint, database_path, credentials, timeout=15)
        pool, driver, _ = store
        try:
            stage = "create or verify the replica schema"
            verify_schema(store, create=True)
            stage = "check for duplicate reserved logins"
            if pool.retry_operation_sync(check_credentials):
                raise WebHostingError("YDB contains duplicate reserved logins; resolve before releasing password registration.")
        finally:
            pool.stop()
            driver.stop()
    except WebHostingError:
        raise
    except Exception as exc:
        raise WebHostingError(f"Account replica deployment could not {stage} ({type(exc).__name__}).") from None


def main():
    folder = os.environ.get("YC_FOLDER_ID", "")
    deploy_sa = os.environ.get("YC_DEPLOY_SA_ID", "")
    token = os.environ.get("YC_IAM_TOKEN", "")
    if not resource_id(folder) or not resource_id(deploy_sa) or not token:
        raise WebHostingError("Missing Yandex deployment identity.")
    opener = build_opener(NoRedirect())
    request = partial(request_api, opener, token)

    def api(url, label, payload=None):
        return request(url, label, payload)

    def patch(url, label, payload):
        return request(url, label, payload, method="PATCH")

    password_enabled = os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED", "") or "false"
    if password_enabled not in {"true", "false"}:
        raise WebHostingError("MEZFIT_PASSWORD_AUTH_ENABLED must be true or false.")
    gateway, baseline = gateway_state(api, folder)
    domains = verified_gateway_domains(gateway, folder, api)
    if "mezfit.online" not in domains:
        raise WebHostingError("Production Gateway is missing the verified mezfit.online domain.")
    secret = find(api, LOCKBOX, folder, "secrets", NAME)
    if secret:
        if secret.get("description") != MANAGED or not resource_id(secret.get("id")):
            raise WebHostingError("Unexpected existing account replica Lockbox secret.")
        pinned_secret(secret)
    else:
        value = os.environ.get(SECRET_ENV, "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
            raise WebHostingError(f"Set {SECRET_ENV} to a base64url value from secrets.token_urlsafe(32).")
        secret = ensure(api, LOCKBOX, folder, "secrets", NAME, deletionProtection=True, createVersion=True,
                        versionPayloadEntries=[{"key": SECRET_KEY, "textValue": value}])
    secrets = pinned_secret(secret)

    database = ensure(api, DATABASES, folder, "databases", NAME, locationId=REGION,
                      deletionProtection=True, serverlessDatabase={"storageSizeLimit": str(1024**3)})
    endpoint, database_path = database_config(wait_database(api, database))
    runtime = ensure(api, IAM_SERVICE_ACCOUNTS, folder, "serviceAccounts", RUNTIME_NAME)
    runtime_id = runtime["id"]
    if runtime_id == deploy_sa:
        raise WebHostingError("Deployment and runtime identities must differ.")
    browser_runtime = find(api, IAM_SERVICE_ACCOUNTS, folder, "serviceAccounts", RUNTIME_ACCOUNT_NAME)
    browser_runtime_id = browser_runtime.get("id") if browser_runtime else None
    if not resource_id(browser_runtime_id) or browser_runtime_id == deploy_sa:
        raise WebHostingError("Unexpected existing browser auth runtime identity.")
    ensure_ydb_binding(api, database["id"], runtime_id, token, browser_runtime_id=browser_runtime_id)
    if browser_runtime_id:
        print("Account replica YDB: browser runtime read access verified.", flush=True)
    ensure_binding(api, f"{LOCKBOX}/{secret['id']}:updateAccessBindings",
                   lambda: access_bindings(api, secret["id"]),
                   binding("lockbox.payloadViewer", runtime_id), "Grant the runtime access to its Lockbox secret")

    pin_key = find(api, LOCKBOX, folder, "secrets", PIN_SECRET_NAME)
    if not pin_key:
        pin_key = ensure(api, LOCKBOX, folder, "secrets", PIN_SECRET_NAME, deletionProtection=True,
                         createVersion=True, versionPayloadEntries=[{
                             "key": PIN_SECRET_KEY, "textValue": token_urlsafe(32),
                         }])
    if pin_key.get("description") != MANAGED or not resource_id(pin_key.get("id")):
        raise WebHostingError("Unexpected existing browser PIN Lockbox secret.")
    pin_secrets = pinned_secret(pin_key, PIN_SECRET_KEY, PIN_SECRET_ENV)
    ensure_bindings(api, f"{LOCKBOX}/{pin_key['id']}:updateAccessBindings",
                    lambda: access_bindings(api, pin_key["id"]),
                    [binding("lockbox.payloadViewer", account) for account in (runtime_id, browser_runtime_id)],
                    "Grant the registration and browser runtimes access to the PIN key")

    sys.path.insert(0, str(SOURCE))
    import ydb

    prepare_replica_database(endpoint, database_path, ydb.AccessTokenCredentials(token))

    function = ensure(api, FUNCTIONS, folder, "functions", NAME)
    if function.get("status") != "ACTIVE":
        raise WebHostingError("Account replica function is not active.")
    function_id = function["id"]
    ensure_binding(api, f"{FUNCTIONS}/{function_id}:updateAccessBindings",
                   lambda: function_bindings(api, function_id),
                   binding("functions.functionInvoker", deploy_sa), "Grant the Gateway private function invocation")
    ensure_version(api, function_id, runtime_id, {
        "YDB_ENDPOINT": endpoint, "YDB_DATABASE": database_path,
        "MEZFIT_PASSWORD_AUTH_ENABLED": password_enabled, "MEZFIT_PASSWORD_HOSTS": ",".join(sorted(domains)),
    }, [*secrets, *pin_secrets])
    if function_bindings(api, function_id) != [binding("functions.functionInvoker", deploy_sa)]:
        raise WebHostingError("Function invocation bindings changed before Gateway activation.")
    current_secret = find(api, LOCKBOX, folder, "secrets", NAME)
    if not current_secret or pinned_secret(current_secret) != secrets:
        raise WebHostingError("Pinned Lockbox version changed before Gateway activation.")
    current_pin_key = find(api, LOCKBOX, folder, "secrets", PIN_SECRET_NAME)
    if not current_pin_key or pinned_secret(current_pin_key, PIN_SECRET_KEY, PIN_SECRET_ENV) != pin_secrets:
        raise WebHostingError("Pinned PIN key version changed before Gateway activation.")
    configure_route(api, patch, folder, gateway, baseline, account_replica_route(function_id, deploy_sa))
    gateway, active_spec = gateway_state(api, folder)
    verify_unsigned_post(opener, gateway, folder, api)
    print("Account replica: schema and private runtime ready; exact Gateway POST verified (401 without caller secret).")
    browser_id = activate_browser_identity(
        api, folder, gateway, active_spec, deploy_sa, browser_runtime_id, endpoint, database_path,
        domains=domains, pin_secret=pin_secrets[0],
    )
    configure_route(api, patch, folder, gateway, active_spec,
                    browser_password_login_route(browser_id, deploy_sa), path=PASSWORD_LOGIN_PATH)
    gateway, active_spec = gateway_state(api, folder)
    if PASSWORD_REGISTER_PATH not in active_spec["paths"]:
        close_legacy_password_registration()
    configure_route(api, patch, folder, gateway, active_spec,
                    account_replica_route(function_id, deploy_sa), path=PASSWORD_REGISTER_PATH)
    gateway, active_spec = gateway_state(api, folder)
    if ENTRY_HEALTH_PATH not in active_spec["paths"]:
        configure_route(api, patch, folder, gateway, active_spec,
                        entry_health_route(), path=ENTRY_HEALTH_PATH)


if __name__ == "__main__":
    try:
        main()
    except WebHostingError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print(f"{SITE}: unexpected deployment failure.", file=sys.stderr)
        sys.exit(1)
