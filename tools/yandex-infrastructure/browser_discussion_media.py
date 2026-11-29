"""Deployment state and owner-only commissioning for browser discussion media."""

from functools import partial
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener

from activate_browser_discussion_media import KEY_ENV, KEY_NAME, activate, candidate_fields, private_key_binding
from browser_discussion_media_storage import verify_storage
from browser_auth_bootstrap import IAM_SERVICE_ACCOUNTS, LOCKBOX, RUNTIME_ACCOUNT_NAME, RUNTIME_PAYLOAD_ROLE, access_bindings
from deploy_account_replica import (
    configure_route, ensure, find, gateway_state, matches_browser_version, prepare_browser_version,
)
from deploy_browser_auth import (
    VERSIONS, function_bindings, function_version_list, has_gateway_invoker, request_api,
    select_tagged_version, source_package,
)
from smoke_browser_release import expect_contract
from web_hosting import (
    DEXIE_TOKEN_TAG, DISCUSSION_MEDIA_PATH, DISCUSSION_MEDIA_TAG, FUNCTIONS, NAME_BROWSER_AUTH_FUNCTION,
    NoRedirect, WebHostingError, await_operation, browser_discussion_media_route,
    resource_id, verified_gateway_domains,
)

SOURCE = Path(__file__).parent
BOOTSTRAP = "mezfit-browser-discussion-key-bootstrap"
BOOTSTRAP_DESCRIPTION = "Mezfit managed browser media key bootstrap"
ORIGINS = ("https://mezfit.online", "https://mezfit.ru")
PROBE_TAG = "browser-discussion-media-probe"
STATE_LABEL = "browser-media-client"
PUBLIC_KEY = "MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY"
FLAG = "VITE_DISCUSSION_BROWSER_MEDIA_ENABLED"
CONFIRM = {"enable": "ACTIVATE_BROWSER_DISCUSSION_MEDIA", "rollback": "ROLLBACK_BROWSER_DISCUSSION_MEDIA"}


def read_secret(api, folder):
    return find(api, LOCKBOX, folder, "secrets", KEY_NAME)


def state(secret):
    if not secret:
        return "", False
    version = secret.get("currentVersion")
    marker = version.get("description") if isinstance(version, dict) else None
    if (not resource_id(secret.get("id")) or secret.get("status") != "ACTIVE"
            or secret.get("deletionProtection") is not True or not isinstance(marker, str)
            or not re.fullmatch(r"spki:MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9_-]{86}", marker)
            or not resource_id(version.get("id")) or version.get("secretId") != secret["id"]
            or version.get("status") != "ACTIVE" or version.get("payloadEntryKeys") != ["private_key"]):
        raise WebHostingError(
            "Existing discussion-media Lockbox secret is incompatible: expected a protected active "
            "private_key version with its P-256 SPKI metadata. No key will be generated or replaced.")
    labels = secret.get("labels", {})
    if not isinstance(labels, dict) or labels.get(STATE_LABEL, "disabled") not in ("enabled", "disabled"):
        raise WebHostingError("Unexpected discussion-media release label in Lockbox.")
    return marker.removeprefix("spki:"), labels.get(STATE_LABEL) == "enabled"


def configuration(secret):
    key, enabled = state(secret)
    old_key = os.environ.get(PUBLIC_KEY, "")
    if old_key and old_key != key:
        raise WebHostingError("Legacy GitHub public key differs from the managed Lockbox key.")
    if not key and os.environ.get(FLAG) == "true":
        raise WebHostingError("Legacy browser media feature flag is active without a managed Lockbox secret.")
    return key, enabled


def serving(api, folder, deploy_sa):
    gateway, spec = gateway_state(api, folder)
    runtime = find(api, IAM_SERVICE_ACCOUNTS, folder, "serviceAccounts", RUNTIME_ACCOUNT_NAME)
    function = find(api, FUNCTIONS, folder, "functions", NAME_BROWSER_AUTH_FUNCTION)
    if (not runtime or not resource_id(runtime.get("id")) or runtime["id"] == deploy_sa
            or not function or function.get("status") != "ACTIVE" or not resource_id(function.get("id"))
            or not has_gateway_invoker(function_bindings(api, function["id"]), deploy_sa)):
        raise WebHostingError("A private Browser Auth runtime and its existing Gateway invocation grant are required.")
    return gateway, spec, function["id"], runtime["id"]


def invoke(opener, token, function_id, tag, expected=None, *, probe=None):
    query = {"tag": tag}
    label = tag
    if probe is not None:
        query["probe"] = probe
        label = f"{tag}/{probe}"
    url = f"https://functions.yandexcloud.net/{function_id}?{urlencode(query)}"
    try:
        with opener.open(Request(url), timeout=15):
            raise WebHostingError(f"Private media operator {label} unexpectedly allows anonymous invocation.")
    except HTTPError as error:
        with error:
            if error.code not in (401, 403):
                raise WebHostingError(f"Private media operator {label}: anonymous invocation returned HTTP {error.code}.") from None
    except (URLError, OSError):
        raise WebHostingError(f"Private media operator {label}: could not verify private invocation.") from None
    req = Request(url, data=b"", method="POST", headers={"Authorization": "Bearer " + token})
    try:
        try:
            response = opener.open(req, timeout=55)
        except HTTPError as error:
            response = error
        with response:
            status = response.code
            raw = response.read(8193)
            if len(raw) > 8192:
                raise WebHostingError(f"Private media operator {label} response exceeds the safe limit.")
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = None
        value = parsed.get("status") if isinstance(parsed, dict) else None
    except (URLError, OSError):
        raise WebHostingError(f"Private discussion-media operator {label} did not respond.") from None
    if status != 200:
        detail = " (" + value + ")" if isinstance(value, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{2,60}", value) else ""
        raise WebHostingError(f"Private discussion-media operator {label}: HTTP {status}{detail}; check required IAM or probe stage.")
    if not isinstance(value, str) or (expected is not None and value != expected):
        raise WebHostingError(f"Private discussion-media operator {label} returned an unexpected result.")
    return parsed


def private_tag(api, folder, function_id, tag, fields, content):
    versions = function_version_list(api, function_id)
    previous = select_tagged_version(versions, tag)
    candidate, _ = prepare_browser_version(api, function_id, fields, content, tag, versions, folder=folder)
    if (previous or {}).get("id") != candidate["id"]:
        label = f"Set private operator tag {tag}"
        await_operation(api, api(f"{VERSIONS}/{candidate['id']}:setTag", label, {"tag": tag}), label)
    actual = select_tagged_version(function_version_list(api, function_id), tag)
    if not actual or actual.get("id") != candidate["id"] or not matches_browser_version(actual, fields, folder):
        raise WebHostingError("Private media operator tag failed readback.")


def provision_key(api, opener, token, folder, deploy_sa):
    function = ensure(api, FUNCTIONS, folder, "functions", BOOTSTRAP, description=BOOTSTRAP_DESCRIPTION)
    if (function.get("status") != "ACTIVE" or not resource_id(function.get("id"))
            or function_bindings(api, function["id"])):
        raise WebHostingError("Expected a private managed key bootstrap with no direct IAM grants.")
    content, description = source_package(SOURCE / "browser-media-bootstrap" / "index.js")
    fields = {
        "functionId": function["id"], "runtime": "nodejs22", "entrypoint": "index.handler",
        "serviceAccountId": deploy_sa, "resources": {"memory": "134217728"}, "executionTimeout": "25s",
        "environment": {"YC_FOLDER_ID": folder}, "secrets": [], "description": description,
    }
    private_tag(api, folder, function["id"], "bootstrap", fields, content)
    result = invoke(opener, token, function["id"], "bootstrap")["status"]
    if result != "EXISTS":
        if not resource_id(result):
            raise WebHostingError("Private key bootstrap did not return a valid operation ID.")
        await_operation(api, {"id": result}, "Create protected discussion-media Lockbox secret")
    secret = read_secret(api, folder)
    if not secret:
        raise WebHostingError("Discussion-media Lockbox secret was not found after bootstrap.")
    configuration(secret)
    return secret


def retire_bootstrap(api, folder):
    function = find(api, FUNCTIONS, folder, "functions", BOOTSTRAP)
    if not function:
        return
    if (function.get("description") != BOOTSTRAP_DESCRIPTION or not resource_id(function.get("id"))
            or function_bindings(api, function["id"])):
        raise WebHostingError("Unexpected media key bootstrap configuration; cannot retire it safely.")
    label = "Retire one-time private media key bootstrap function"
    await_operation(api, api(f"{FUNCTIONS}/{function['id']}", label, method="DELETE"), label)
    if find(api, FUNCTIONS, folder, "functions", BOOTSTRAP):
        raise WebHostingError("Media key bootstrap function is still present after retirement.")


def checked_grants(api, secret, runtime_id):
    allowed = {"roleId": RUNTIME_PAYLOAD_ROLE, "subject": {"type": "serviceAccount", "id": runtime_id}}
    grants = access_bindings(api, secret["id"])
    if any(grant != allowed for grant in grants) or len(grants) > 1:
        raise WebHostingError("Unexpected direct IAM grant on the discussion-media key. No grants changed.")
    return grants, allowed


def grant_runtime(api, secret, runtime_id, *, apply=False):
    grants, allowed = checked_grants(api, secret, runtime_id)
    if not grants and not apply:
        raise WebHostingError("The dedicated Browser Auth payloadViewer grant is missing.")
    if not grants:
        label = "Grant only Browser Auth runtime payloadViewer on the discussion-media key"
        await_operation(api, api(f"{LOCKBOX}/{secret['id']}:updateAccessBindings", label, {
            "accessBindingDeltas": [{"action": "ADD", "accessBinding": allowed}],
        }), label)
    if access_bindings(api, secret["id"]) != [allowed]:
        raise WebHostingError("Browser Auth payloadViewer grant failed exact readback.")
    return private_key_binding(secret, runtime_id, api)


def set_enabled(api, secret, enabled):
    if state(secret)[1] == enabled:
        return
    labels = {**secret.get("labels", {}), STATE_LABEL: "enabled" if enabled else "disabled"}
    label = "Persist verified browser media client release state"
    await_operation(api, api(f"{LOCKBOX}/{secret['id']}", label, {
        "updateMask": "labels", "labels": labels,
    }, method="PATCH"), label)
    result = api(f"{LOCKBOX}/{secret['id']}", label + " readback")
    if result.get("labels") != labels or result.get("currentVersion") != secret.get("currentVersion"):
        raise WebHostingError("Discussion-media release state failed exact readback.")


def require_owner(action):
    if (os.environ.get("GITHUB_REPOSITORY") != "buropotok/mezfit"
            or os.environ.get("GITHUB_REF") != "refs/heads/main"
            or os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
            or os.environ.get("GITHUB_ACTOR") != "buropotok"
            or os.environ.get("GITHUB_TRIGGERING_ACTOR") != "buropotok"
            or os.environ.get("CONFIRMATION") != CONFIRM.get(action)):
        raise WebHostingError("Explicit repository owner confirmation on current main is required.")


def verify(api, opener, token, folder, deploy_sa, signer_url, secret):
    gateway, spec, function_id, runtime_id = serving(api, folder, deploy_sa)
    domains = verified_gateway_domains(gateway, folder, api)
    if "mezfit.online" not in domains or not set(domains) <= {"mezfit.online", "mezfit.ru"}:
        raise WebHostingError("Unexpected browser Gateway domain configuration.")
    key, _ = configuration(secret)
    versions = function_version_list(api, function_id)
    production = select_tagged_version(versions, DISCUSSION_MEDIA_TAG)
    binding = grant_runtime(api, secret, runtime_id)
    _, fingerprint = source_package()
    baseline = select_tagged_version(versions, DEXIE_TOKEN_TAG)
    fields = candidate_fields(baseline, function_id, runtime_id, binding, signer_url, fingerprint)
    if (not production or not matches_browser_version(production, fields, folder)
            or spec["paths"].get(DISCUSSION_MEDIA_PATH) != browser_discussion_media_route(function_id, deploy_sa)):
        raise WebHostingError("Installed Browser Auth version or Gateway route differs from the approved configuration.")
    for host in domains:
        expect_contract(opener, DISCUSSION_MEDIA_PATH, 401,
                        {"error": {"code": "UNAUTHORIZED", "message": "Browser authentication required"}},
                        post=True, origin="https://" + host)
        expect_contract(opener, DISCUSSION_MEDIA_PATH, 403,
                        {"error": {"code": "ORIGIN_MISMATCH", "message": "Forbidden origin"}},
                        post=True, origin="https://" + host, request_origin="https://example.invalid")

    content, description = source_package(extra_files=(SOURCE / "browser-auth" / "media_probe.js",))
    probe = {
        "functionId": function_id, "runtime": "nodejs22", "entrypoint": "media_probe.handler",
        "serviceAccountId": runtime_id, "resources": fields["resources"], "executionTimeout": "45s",
        "secrets": [binding], "description": description,
        "environment": {
            PUBLIC_KEY: key, "MEZFIT_YANDEX_MEDIA_SIGNER_URL": signer_url,
            "CLOUDFLARE_ACCOUNT_ID": os.environ["CLOUDFLARE_ACCOUNT_ID"],
        },
    }
    private_tag(api, folder, function_id, PROBE_TAG, probe, content)
    tickets = invoke(opener, token, function_id, PROBE_TAG, "KEY_SIGNERS_OK", probe="sign")
    print("Verified Lockbox key and both signers. Checking storage from the release runner.", flush=True)
    verify_storage(opener, tickets, key, os.environ["CLOUDFLARE_ACCOUNT_ID"], ORIGINS)
    print("Verified CORS, conditional PUT, R2 privacy and Yandex Range. Checking the stored R2 object.", flush=True)
    invoke(opener, token, function_id, PROBE_TAG, "R2_FIXTURE_VERIFIED", probe="verify")
    print("Verified the stored fixture through the R2 signer.", flush=True)


def main():
    command = sys.argv[1]
    folder, deploy_sa, token = (os.environ.get(name, "") for name in ("YC_FOLDER_ID", "YC_DEPLOY_SA_ID", "YC_IAM_TOKEN"))
    if not resource_id(folder) or not token:
        raise WebHostingError("Missing existing YC_FOLDER_ID or OIDC deployment token.")
    opener = build_opener(NoRedirect())
    api = partial(request_api, opener, token)
    secret = read_secret(api, folder)
    key, enabled = configuration(secret)
    if command == "read":
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            print(f"public_key={key}", f"enabled={str(enabled).lower()}", sep="\n", file=output)
        return

    action = "rollback" if command == "rollback" else "enable"
    require_owner(action)
    if not resource_id(deploy_sa):
        raise WebHostingError("Missing existing YC_DEPLOY_SA_ID.")
    gateway, spec, function_id, runtime_id = serving(api, folder, deploy_sa)
    patch = lambda url, label, payload: api(url, label, payload, method="PATCH")
    if command == "rollback":
        if secret:
            set_enabled(api, secret, False)
        configure_route(api, patch, folder, gateway, spec, None, path=DISCUSSION_MEDIA_PATH)
        return

    signer_url = os.environ.get("MEZFIT_YANDEX_MEDIA_SIGNER_URL", "")
    media_id = os.environ.get("YC_FUNCTION_ID", "")
    if not resource_id(media_id) or signer_url != f"https://functions.yandexcloud.net/{media_id}":
        raise WebHostingError("Existing browser media signer URL must target exactly YC_FUNCTION_ID.")
    if not re.fullmatch(r"[a-f0-9]{32}", os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")):
        raise WebHostingError("Missing or invalid existing CLOUDFLARE_ACCOUNT_ID.")
    if command in ("preflight", "prepare"):
        baseline = select_tagged_version(function_version_list(api, function_id), DEXIE_TOKEN_TAG)
        candidate_fields(baseline, function_id, runtime_id, {}, signer_url, "")
        if command == "preflight":
            domains = verified_gateway_domains(gateway, folder, api)
            if "mezfit.online" not in domains or not set(domains) <= {"mezfit.online", "mezfit.ru"}:
                raise WebHostingError("Unexpected browser Gateway domain configuration.")
            if secret:
                checked_grants(api, secret, runtime_id)
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print("origins=" + ",".join(ORIGINS), file=output)
            return
        secret = secret or provision_key(api, opener, token, folder, deploy_sa)
        grant_runtime(api, secret, runtime_id, apply=True)
        retire_bootstrap(api, folder)
    elif command == "activate":
        activate(api, patch, folder, deploy_sa, signer_url)
    elif command == "verify":
        verify(api, opener, token, folder, deploy_sa, signer_url, secret)
        check = subprocess.run(
            ["gh", "api", "repos/buropotok/mezfit/branches/main", "--jq", ".commit.sha"],
            capture_output=True, text=True, timeout=30, check=False,
        )
        if check.returncode or not check.stdout.strip() or check.stdout.strip() != os.environ.get("GITHUB_SHA"):
            raise WebHostingError("Main changed or could not be verified before enabling the client. Repeat from current main.")
        if read_secret(api, folder) != secret:
            raise WebHostingError("Discussion-media Lockbox metadata changed during verification.")
        set_enabled(api, secret, True)
    else:
        raise WebHostingError("Unknown browser discussion media operation.")


if __name__ == "__main__":
    try:
        main()
    except (WebHostingError, URLError, ValueError, KeyError, OSError, subprocess.TimeoutExpired) as error:
        print(str(error) if isinstance(error, WebHostingError) else "Malformed or unavailable browser media infrastructure.", file=sys.stderr)
        sys.exit(1)
