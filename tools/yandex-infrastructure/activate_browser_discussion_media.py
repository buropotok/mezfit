"""Owner-only activation of the existing private Browser Auth media route.

No secrets are created/read, no IAM grants are changed. The operator requires a
pre-provisioned, protected Lockbox key and existing scoped runtime access.
"""
from functools import partial
import os
import re
import sys
from urllib.request import build_opener

from browser_auth_bootstrap import LOCKBOX, RUNTIME_ACCOUNT_NAME, IAM_SERVICE_ACCOUNTS, access_bindings, validate_access
from deploy_account_replica import (
    BROWSER_FINGERPRINT, BROWSER_VERSION_OPTIONS, find, gateway_state,
    prepare_browser_version, configure_route,
)
from deploy_browser_auth import (
    VERSIONS, function_bindings, function_version_list, has_gateway_invoker,
    request_api, select_tagged_version, source_package,
)
from web_hosting import (
    DEXIE_TOKEN_TAG, DISCUSSION_MEDIA_PATH, DISCUSSION_MEDIA_TAG, FUNCTIONS,
    NAME_BROWSER_AUTH_FUNCTION, NoRedirect, WebHostingError, await_operation,
    browser_discussion_media_route, resource_id,
)

KEY_NAME = "mezfit-browser-discussion-media"
KEY_ENTRY = "private_key"
KEY_ENV = "MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY"


def private_key_binding(secret, runtime_id, api):
    version = secret.get("currentVersion") if secret else None
    if (not secret or not resource_id(secret.get("id")) or secret.get("status") != "ACTIVE"
            or secret.get("deletionProtection") is not True
            or not isinstance(version, dict) or not resource_id(version.get("id"))
            or version.get("secretId") != secret["id"] or version.get("status") != "ACTIVE"
            or version.get("payloadEntryKeys") != [KEY_ENTRY]
            or not validate_access(access_bindings(api, secret["id"]), runtime_id)):
        raise WebHostingError("Protected media key and scoped runtime access must already exist.")
    return {"id": secret["id"], "versionId": version["id"], "key": KEY_ENTRY,
            "environmentVariable": KEY_ENV}


def candidate_fields(baseline, function_id, runtime_id, binding, signer_url, fingerprint):
    if (not baseline or baseline.get("functionId") != function_id
            or baseline.get("serviceAccountId") != runtime_id
            or baseline.get("status") != "ACTIVE" or baseline.get("runtime") != "nodejs22"
            or baseline.get("entrypoint") != "index.handler"
            or not re.fullmatch(re.escape(BROWSER_FINGERPRINT) + r"[0-9a-f]{64}", baseline.get("description", ""))
            or not isinstance(baseline.get("environment"), dict)
            or not isinstance(baseline.get("secrets"), list)
            or baseline["environment"].get("MEZFIT_BROWSER_YDB_IDENTITY_ENABLED") != "true"):
        raise WebHostingError("Existing verified Browser Auth identity runtime is required.")
    if not re.fullmatch(r"https://functions\.yandexcloud\.net/[a-z0-9]+", signer_url):
        raise WebHostingError("Invalid approved Yandex media signer URL.")
    session_bindings = [item for item in baseline["secrets"]
                        if item.get("environmentVariable") == "MEZFIT_BROWSER_SESSION_SECRET"]
    if len(session_bindings) != 1 or not resource_id(session_bindings[0].get("versionId")):
        raise WebHostingError("Expected pinned Browser Auth session secret.")
    fields = {key: baseline[key] for key in ("functionId", "runtime", "entrypoint", "resources", "serviceAccountId")}
    fields.update({key: baseline[key] for key in BROWSER_VERSION_OPTIONS if baseline.get(key)})
    allowed = ("MEZFIT_AUTH_HOSTS", "MEZFIT_PASSWORD_HOSTS", "MEZFIT_PASSWORD_AUTH_ENABLED",
               "MEZFIT_BROWSER_YDB_IDENTITY_ENABLED", "MEZFIT_BROWSER_ACCOUNT_YDB_PATH")
    fields.update(
        executionTimeout="28s",
        environment={**{key: baseline["environment"][key] for key in allowed if key in baseline["environment"]},
                     "MEZFIT_BROWSER_MEDIA_ENABLED": "true", "MEZFIT_YANDEX_MEDIA_SIGNER_URL": signer_url},
        secrets=[*session_bindings, binding], description=fingerprint,
    )
    return fields


def activate(api, patch, folder, deploy_sa, signer_url):
    gateway, spec = gateway_state(api, folder)
    runtime = find(api, IAM_SERVICE_ACCOUNTS, folder, "serviceAccounts", RUNTIME_ACCOUNT_NAME)
    function = find(api, FUNCTIONS, folder, "functions", NAME_BROWSER_AUTH_FUNCTION)
    if (not runtime or not resource_id(runtime.get("id")) or runtime["id"] == deploy_sa
            or not function or function.get("status") != "ACTIVE" or not resource_id(function.get("id"))):
        raise WebHostingError("Expected existing private Browser Auth runtime.")
    runtime_id, function_id = runtime["id"], function["id"]
    if not has_gateway_invoker(function_bindings(api, function_id), deploy_sa):
        raise WebHostingError("Missing existing private Gateway invocation binding.")
    secret = find(api, LOCKBOX, folder, "secrets", KEY_NAME)
    binding = private_key_binding(secret, runtime_id, api)
    versions = function_version_list(api, function_id)
    baseline = select_tagged_version(versions, DEXIE_TOKEN_TAG)
    serving = select_tagged_version(versions, DISCUSSION_MEDIA_TAG)
    content, fingerprint = source_package()
    fields = candidate_fields(baseline, function_id, runtime_id, binding, signer_url, fingerprint)
    candidate, _ = prepare_browser_version(api, function_id, fields, content, DISCUSSION_MEDIA_TAG, versions)
    fresh, fresh_spec = gateway_state(api, folder)
    active = function_version_list(api, function_id)
    if (fresh["id"] != gateway["id"] or fresh_spec != spec
            or (select_tagged_version(active, DEXIE_TOKEN_TAG) or {}).get("id") != baseline["id"]
            or (select_tagged_version(active, DISCUSSION_MEDIA_TAG) or {}).get("id") != (serving or {}).get("id")
            or private_key_binding(find(api, LOCKBOX, folder, "secrets", KEY_NAME), runtime_id, api) != binding
            or not has_gateway_invoker(function_bindings(api, function_id), deploy_sa)):
        raise WebHostingError("Browser Auth, key or Gateway changed during preparation.")
    if (serving or {}).get("id") != candidate["id"]:
        label = "Activate dedicated browser discussion media version"
        await_operation(api, api(f"{VERSIONS}/{candidate['id']}:setTag", label, {"tag": DISCUSSION_MEDIA_TAG}), label)
    if (select_tagged_version(function_version_list(api, function_id), DISCUSSION_MEDIA_TAG) or {}).get("id") != candidate["id"]:
        raise WebHostingError("Browser media version failed readback.")
    configure_route(api, patch, folder, gateway, spec,
                    browser_discussion_media_route(function_id, deploy_sa), path=DISCUSSION_MEDIA_PATH)


def main():
    if (os.environ.get("GITHUB_REPOSITORY") != "buropotok/mezfit"
            or os.environ.get("GITHUB_REF") != "refs/heads/main"
            or os.environ.get("GITHUB_ACTOR") != os.environ.get("GITHUB_REPOSITORY_OWNER")
            or os.environ.get("GITHUB_TRIGGERING_ACTOR") != os.environ.get("GITHUB_REPOSITORY_OWNER")
            or os.environ.get("CONFIRMATION") != "ACTIVATE_BROWSER_DISCUSSION_MEDIA"):
        raise WebHostingError("Explicit owner activation on main is required.")
    folder, deploy_sa = os.environ.get("YC_FOLDER_ID", ""), os.environ.get("YC_DEPLOY_SA_ID", "")
    token = os.environ.get("YC_IAM_TOKEN", "")
    if not resource_id(folder) or not resource_id(deploy_sa) or not token:
        raise WebHostingError("Missing deployment identity.")
    request = partial(request_api, build_opener(NoRedirect()), token)
    activate(request, lambda url, label, payload: request(url, label, payload, method="PATCH"),
             folder, deploy_sa, os.environ.get("MEZFIT_YANDEX_MEDIA_SIGNER_URL", ""))
    print("Dedicated browser media version and exact Gateway route verified. Client rollout remains separate.")


if __name__ == "__main__":
    try:
        main()
    except WebHostingError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Browser media activation failed; inspect the managed resources.", file=sys.stderr)
        sys.exit(1)
