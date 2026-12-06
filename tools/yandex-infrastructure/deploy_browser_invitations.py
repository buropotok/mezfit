"""Deploy the private browser invitations package and its exact Gateway route."""

from functools import partial
import json
import os
from pathlib import Path
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener

from browser_auth_bootstrap import LOCKBOX, RUNTIME_PAYLOAD_ROLE, access_bindings
from browser_discussion_media import serving
from deploy_account_replica import BROWSER_FINGERPRINT, BROWSER_VERSION_OPTIONS, configure_route, find, prepare_browser_version
from deploy_browser_auth import VERSIONS, function_version_list, request_api, select_tagged_version, source_package
from web_hosting import (
    DEXIE_TOKEN_TAG, NoRedirect, WEB_INVITATION_PATH, WEB_INVITATION_TAG, WebHostingError,
    await_operation, browser_invitation_route, resource_id, verified_gateway_domains,
)

SECRET_NAME = "mezfit-browser-invitation-membership"
SECRET_KEYS = {
    "client_id": "DEXIE_CLOUD_MEMBERSHIP_CLIENT_ID",
    "client_secret": "DEXIE_CLOUD_MEMBERSHIP_CLIENT_SECRET",
}
CONFIRM = {"enable": "ENABLE_BROWSER_INVITATIONS", "rollback": "ROLLBACK_BROWSER_INVITATIONS"}
BOOTSTRAP_REQUIRED = (
    "Missing invitation membership credentials. Configure the existing GitHub Actions secrets "
    "DEXIE_CLOUD_MEMBERSHIP_CLIENT_ID and DEXIE_CLOUD_MEMBERSHIP_CLIENT_SECRET."
)


def membership_secret(api, folder, runtime_id, *, apply, expected=None):
    secret = find(api, LOCKBOX, folder, "secrets", SECRET_NAME)
    if not secret:
        if not apply:
            return None
        if expected is not None:
            raise WebHostingError("Invitation membership secret changed during deployment.")
        entries = [{"key": key, "textValue": os.environ.get(name, "")}
                   for key, name in SECRET_KEYS.items()]
        if not all(entry["textValue"].strip() for entry in entries):
            raise WebHostingError(BOOTSTRAP_REQUIRED)
        label = "Create protected invitation membership Lockbox secret"
        created = await_operation(api, api(LOCKBOX, label, {
            "folderId": folder, "name": SECRET_NAME, "deletionProtection": True,
            "createVersion": True, "versionPayloadEntries": entries,
        }), label)
        secret = find(api, LOCKBOX, folder, "secrets", SECRET_NAME)
        if not secret or not resource_id(created.get("id")) or secret.get("id") != created["id"]:
            raise WebHostingError("New invitation membership Lockbox secret failed metadata readback.")

    current = secret.get("currentVersion")
    keys = current.get("payloadEntryKeys") if isinstance(current, dict) else None
    if (not resource_id(secret.get("id")) or secret.get("status") != "ACTIVE"
            or secret.get("deletionProtection") is not True or not isinstance(current, dict)
            or not resource_id(current.get("id")) or current.get("status") != "ACTIVE"
            or current.get("secretId") != secret["id"] or not isinstance(keys, list)
            or len(keys) != len(SECRET_KEYS) or any(key not in keys for key in SECRET_KEYS)):
        raise WebHostingError("Expected a protected active mezfit-browser-invitation-membership Lockbox secret.")
    bindings = [{"id": secret["id"], "versionId": current["id"], "key": key, "environmentVariable": env}
                for key, env in SECRET_KEYS.items()]
    if apply and expected is not None and bindings != expected:
        raise WebHostingError("Invitation membership secret changed during deployment.")
    binding = {"roleId": RUNTIME_PAYLOAD_ROLE, "subject": {"type": "serviceAccount", "id": runtime_id}}
    current_bindings = access_bindings(api, secret["id"])
    if current_bindings not in ([], [binding]):
        raise WebHostingError("Unexpected direct IAM grants on the invitation membership secret.")
    if apply and not current_bindings:
        label = "Grant Browser Auth payload access on the invitation membership secret"
        await_operation(api, api(f"{LOCKBOX}/{secret['id']}:updateAccessBindings", label, {
            "accessBindingDeltas": [{"action": "ADD", "accessBinding": binding}],
        }), label)
    if apply and access_bindings(api, secret["id"]) != [binding]:
        raise WebHostingError("Invitation membership secret grant failed exact readback.")
    return bindings


def invitation_version(baseline, function_id, runtime_id, bindings, fingerprint):
    required = {"MEZFIT_BROWSER_SESSION_SECRET", "DEXIE_CLOUD_CLIENT_ID", "DEXIE_CLOUD_CLIENT_SECRET"}
    environment = baseline.get("environment") if baseline else None
    secrets = baseline.get("secrets") if baseline else None
    if (not baseline or not resource_id(baseline.get("id")) or baseline.get("status") != "ACTIVE"
            or baseline.get("functionId") != function_id or baseline.get("serviceAccountId") != runtime_id
            or baseline.get("runtime") != "nodejs22" or baseline.get("entrypoint") != "index.handler"
            or not str(baseline.get("description")).startswith(BROWSER_FINGERPRINT)
            or not isinstance(environment, dict) or environment.get("MEZFIT_PASSWORD_AUTH_ENABLED") != "true"
            or environment.get("MEZFIT_BROWSER_PASSWORD_ONLY") != "true"
            or not isinstance(secrets, list) or not all(isinstance(item, dict) for item in secrets)
            or {item.get("environmentVariable") for item in secrets} != required or len(secrets) != len(required)):
        raise WebHostingError("Expected an active password-only Browser Auth Dexie token version.")
    if {binding["id"] for binding in bindings}.intersection(secret["id"] for secret in secrets):
        raise WebHostingError("Invitation membership and user tokens require distinct Lockbox credentials.")
    return {
        **{key: baseline[key] for key in BROWSER_VERSION_OPTIONS if baseline.get(key)},
        "functionId": function_id, "serviceAccountId": runtime_id, "runtime": "nodejs22",
        "entrypoint": "index.handler", "environment": environment,
        "secrets": [*secrets, *bindings], "description": fingerprint,
        "resources": {"memory": "268435456"}, "executionTimeout": "40s",
    }


def verify_route(opener):
    url = "https://mezfit.online" + WEB_INVITATION_PATH
    for origin, payload, status, code in (
        ("https://example.invalid", {"action": "preview"}, 403, "ORIGIN_MISMATCH"),
        ("https://mezfit.online", {"action": "create"}, 401, "WEB_INVITE_SIGN_IN_REQUIRED"),
        ("https://mezfit.online", {"action": "preview", "token": "A" * 43}, 404, "WEB_INVITE_INVALID"),
    ):
        request = Request(url, method="POST", data=json.dumps(payload).encode(), headers={
            "Content-Type": "application/json", "Origin": origin,
        })
        try:
            with opener.open(request, timeout=18):
                raise WebHostingError("Invitation smoke probe returned an unexpected success.")
        except HTTPError as error:
            with error:
                try:
                    if (error.code == status and error.headers.get("Cache-Control") == "no-store"
                            and json.loads(error.read(1024)) == {"error": code}):
                        continue
                except (OSError, ValueError):
                    pass
        except (URLError, OSError, ValueError):
            pass
        raise WebHostingError("Invitation smoke probe did not return the expected error.")


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else ""
    if (action not in ("preview", *CONFIRM)
            or os.environ.get("GITHUB_REPOSITORY") != "buropotok/mezfit"
            or os.environ.get("GITHUB_REF") != "refs/heads/main"
            or os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch"
            or os.environ.get("GITHUB_ACTOR") != "buropotok"
            or os.environ.get("GITHUB_TRIGGERING_ACTOR") != "buropotok"
            or (action != "preview" and os.environ.get("CONFIRMATION") != CONFIRM[action])):
        raise WebHostingError("Explicit repository owner dispatch on main is required.")
    folder, deploy_sa, token = (os.environ.get(name, "") for name in ("YC_FOLDER_ID", "YC_DEPLOY_SA_ID", "YC_IAM_TOKEN"))
    if not resource_id(folder) or not resource_id(deploy_sa) or not token:
        raise WebHostingError("Missing existing Yandex deployment configuration.")
    opener = build_opener(NoRedirect())
    api = partial(request_api, opener, token)
    patch = lambda url, label, payload: api(url, label, payload, method="PATCH")
    gateway, spec, function_id, runtime_id = serving(api, folder, deploy_sa)
    if "mezfit.online" not in verified_gateway_domains(gateway, folder, api):
        raise WebHostingError("Expected verified mezfit.online Gateway domain.")
    if action == "rollback":
        configure_route(api, patch, folder, gateway, spec, None, path=WEB_INVITATION_PATH)
        print("Browser invitation route disabled. Links and relationships are retained.")
        return
    versions = function_version_list(api, function_id)
    baseline = select_tagged_version(versions, DEXIE_TOKEN_TAG)
    bindings = membership_secret(api, folder, runtime_id, apply=False)
    bundle = Path(os.environ["RUNNER_TEMP"]) / "web-invitations.cjs"
    content, fingerprint = source_package(extra_files=(bundle,))
    fields = invitation_version(baseline, function_id, runtime_id, bindings or [], fingerprint)
    if action == "preview":
        if bindings is None:
            if os.environ.get("INVITATION_MEMBERSHIP_BOOTSTRAP_READY") != "true":
                raise WebHostingError(BOOTSTRAP_REQUIRED)
            print("Enable will create the protected membership secret using the existing GitHub Actions secrets.")
        else:
            print("Enable will reuse the validated invitation membership Lockbox secret.")
        print("Verified Browser Auth baseline. No Yandex changes applied.")
        return
    current_bindings = membership_secret(api, folder, runtime_id, apply=True, expected=bindings)
    if bindings is None:
        fields = invitation_version(baseline, function_id, runtime_id, current_bindings, fingerprint)
    previous = select_tagged_version(versions, WEB_INVITATION_TAG)
    candidate, _ = prepare_browser_version(api, function_id, fields, content, WEB_INVITATION_TAG, versions, folder=folder)
    fresh = function_version_list(api, function_id)
    if (select_tagged_version(fresh, DEXIE_TOKEN_TAG) != baseline
            or select_tagged_version(fresh, WEB_INVITATION_TAG) != previous):
        raise WebHostingError("Browser Auth tag changed during invitation deployment.")
    route = browser_invitation_route(function_id, deploy_sa)
    if not previous or previous["id"] != candidate["id"]:
        label = "Set private browser invitations tag"
        await_operation(api, api(f"{VERSIONS}/{candidate['id']}:setTag", label, {"tag": WEB_INVITATION_TAG}), label)
    active = select_tagged_version(function_version_list(api, function_id), WEB_INVITATION_TAG)
    if not active or active["id"] != candidate["id"]:
        raise WebHostingError("Browser invitation tag failed readback.")
    try:
        configure_route(api, patch, folder, gateway, spec, route, path=WEB_INVITATION_PATH)
        verify_route(opener)
    except WebHostingError:
        current_gateway, current_spec, _, _ = serving(api, folder, deploy_sa)
        current_tag = select_tagged_version(function_version_list(api, function_id), WEB_INVITATION_TAG)
        if not current_tag or current_tag["id"] != candidate["id"]:
            raise WebHostingError("Invitation tag changed concurrently after a failed activation.") from None
        if WEB_INVITATION_PATH not in spec["paths"]:
            configure_route(api, patch, folder, current_gateway, current_spec, None, path=WEB_INVITATION_PATH)
        elif previous and previous["id"] != candidate["id"]:
            label = "Restore previous browser invitation tag after a failed activation"
            await_operation(api, api(f"{VERSIONS}/{previous['id']}:setTag", label, {"tag": WEB_INVITATION_TAG}), label)
            restored = select_tagged_version(function_version_list(api, function_id), WEB_INVITATION_TAG)
            if not restored or restored["id"] != previous["id"]:
                raise WebHostingError("Previous browser invitation tag failed readback.") from None
        raise
    print("Verified invitation route, same-origin rejection and Dexie Cloud preview.")


if __name__ == "__main__":
    try:
        main()
    except (WebHostingError, OSError, ValueError) as error:
        print(f"Browser invitations deployment stopped: {error}", file=sys.stderr)
        sys.exit(1)
