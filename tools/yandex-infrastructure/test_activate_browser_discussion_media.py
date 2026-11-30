"""Contracts for the owner-only media route preparation (no real cloud calls)."""
import unittest
from copy import deepcopy
from unittest.mock import patch

from activate_browser_discussion_media import KEY_ENV, candidate_fields, private_key_binding
from deploy_account_replica import BROWSER_FINGERPRINT, configure_route
from test_deploy_account_replica import GatewayCloud
from test_deploy_browser_auth import FOLDER, SA
from web_hosting import (
    DISCUSSION_MEDIA_PATH, DISCUSSION_MEDIA_TAG, WebHostingError,
    browser_auth_gateway_spec, browser_discussion_media_route, bucket_name, verify_gateway,
)


class BrowserDiscussionMediaContracts(unittest.TestCase):
    def test_only_the_new_exact_route_is_added(self):
        cloud = GatewayCloud()
        cloud.spec = browser_auth_gateway_spec(bucket_name(FOLDER), "function1", SA, popup=True, dexie_tokens=True)
        original = deepcopy(cloud.spec)
        route = browser_discussion_media_route("function1", SA)
        with patch.dict("os.environ", {"YC_DEPLOY_SA_ID": SA}):
            configure_route(cloud, lambda url, label, payload: cloud.update(url, label, payload, "PATCH"),
                            FOLDER, cloud.gateway, original, route, path=DISCUSSION_MEDIA_PATH)
            verify_gateway(cloud.gateway, FOLDER, bucket_name(FOLDER), cloud)
            self.assertEqual(cloud.spec["paths"][DISCUSSION_MEDIA_PATH], route)
            self.assertEqual(route["post"]["x-yc-apigateway-integration"]["tag"], DISCUSSION_MEDIA_TAG)
            cloud.spec["paths"][DISCUSSION_MEDIA_PATH] = browser_discussion_media_route("function2", SA)
            with self.assertRaises(WebHostingError):
                verify_gateway(cloud.gateway, FOLDER, bucket_name(FOLDER), cloud)

    def test_media_version_retains_only_the_session_and_dedicated_private_key(self):
        fingerprint = BROWSER_FINGERPRINT + "a" * 64
        session = {"id": "session1", "versionId": "v1", "key": "session_secret",
                   "environmentVariable": "MEZFIT_BROWSER_SESSION_SECRET"}
        private = {"id": "media1", "versionId": "v2", "key": "private_key", "environmentVariable": KEY_ENV}
        baseline = {
            "functionId": "function1", "serviceAccountId": "runtime1", "runtime": "nodejs22",
            "entrypoint": "index.handler", "status": "ACTIVE", "description": fingerprint,
            "resources": {"memory": "268435456"},
            "environment": {"MEZFIT_BROWSER_YDB_IDENTITY_ENABLED": "true", "MEZFIT_AUTH_HOSTS": "mezfit.online",
                            "DEXIE_CLOUD_DB_URL": "https://example.dexie.cloud",
                            "MEZFIT_BROWSER_PASSWORD_ONLY": "true"},
            "secrets": [session, {"environmentVariable": "DEXIE_CLOUD_CLIENT_SECRET"}],
        }
        fields = candidate_fields(baseline, "function1", "runtime1", private,
                                  "https://functions.yandexcloud.net/signer1", fingerprint)
        self.assertEqual(fields["secrets"], [session, private])
        self.assertNotIn("DEXIE_CLOUD_DB_URL", fields["environment"])
        self.assertEqual(fields["environment"]["MEZFIT_BROWSER_MEDIA_ENABLED"], "true")
        self.assertEqual(fields["environment"]["MEZFIT_BROWSER_PASSWORD_ONLY"], "true")
        for url in ("https://attacker.invalid/signer1", "https://functions.yandexcloud.net/signer1?x=y"):
            with self.assertRaises(WebHostingError):
                candidate_fields(baseline, "function1", "runtime1", private, url, fingerprint)

    def test_requires_existing_protected_scoped_key_binding(self):
        secret = {"id": "media1", "status": "ACTIVE", "deletionProtection": True,
                  "currentVersion": {"id": "v2", "secretId": "media1", "status": "ACTIVE",
                                     "payloadEntryKeys": ["private_key"]}}
        grant = {"roleId": "lockbox.payloadViewer", "subject": {"type": "serviceAccount", "id": "runtime1"}}
        with patch("activate_browser_discussion_media.access_bindings", return_value=[grant]):
            self.assertEqual(private_key_binding(secret, "runtime1", None)["versionId"], "v2")
            with self.assertRaises(WebHostingError):
                private_key_binding(secret | {"deletionProtection": False}, "runtime1", None)
        with patch("activate_browser_discussion_media.access_bindings", return_value=[]):
            with self.assertRaises(WebHostingError):
                private_key_binding(secret, "runtime1", None)
