"""Contracts for bootstrapping one protected invitation membership secret."""

import unittest
from unittest.mock import patch

from deploy_browser_invitations import LOCKBOX, SECRET_KEYS, SECRET_NAME, membership_secret
from web_hosting import WebHostingError

FOLDER = "b1gtestfolder"
RUNTIME = "ajetestbrowser"
SECRET = "e1testlockbox"
VERSION = "e2testversion"
CREDENTIALS = {
    "DEXIE_CLOUD_MEMBERSHIP_CLIENT_ID": "example-team-client",
    "DEXIE_CLOUD_MEMBERSHIP_CLIENT_SECRET": "example-test-secret",
}
MEMBERSHIP_GRANT = {
    "roleId": "lockbox.payloadViewer",
    "subject": {"type": "serviceAccount", "id": RUNTIME},
}


class Lockbox:
    def __init__(self):
        self.secrets = []
        self.grants = []
        self.writes = []

    def __call__(self, url, label, payload=None):
        if url.startswith(LOCKBOX + "?") and payload is None:
            return {"secrets": self.secrets}
        if url.startswith(LOCKBOX + f"/{SECRET}:listAccessBindings?") and payload is None:
            return {"accessBindings": self.grants}
        self.writes.append((url, payload))
        if url == LOCKBOX:
            self.secrets.append({
                "id": SECRET, "name": SECRET_NAME, "folderId": FOLDER, "status": "ACTIVE",
                "deletionProtection": payload["deletionProtection"],
                "currentVersion": {"status": "ACTIVE", "id": VERSION, "secretId": SECRET,
                                   "payloadEntryKeys": [entry["key"] for entry in payload["versionPayloadEntries"]]},
            })
            return {"id": "oplockboxcreate", "done": True, "response": {"id": SECRET}}
        if url == LOCKBOX + f"/{SECRET}:updateAccessBindings":
            self.grants.extend(delta["accessBinding"] for delta in payload["accessBindingDeltas"])
            return {"id": "oplockboxgrant", "done": True, "response": {}}
        raise AssertionError(f"Unexpected request: {label}")


class InvitationMembershipSecretTest(unittest.TestCase):
    def test_preview_is_read_only_and_enable_creates_and_binds_one_secret(self):
        api = Lockbox()
        self.assertIsNone(membership_secret(api, FOLDER, RUNTIME, apply=False))
        self.assertEqual(api.writes, [])
        with patch.dict("os.environ", CREDENTIALS, clear=True):
            bindings = membership_secret(api, FOLDER, RUNTIME, apply=True)
        self.assertEqual(bindings, [
            {"id": SECRET, "versionId": VERSION, "key": key, "environmentVariable": env}
            for key, env in SECRET_KEYS.items()
        ])
        self.assertEqual(api.writes, [
            (LOCKBOX, {"folderId": FOLDER, "name": SECRET_NAME, "deletionProtection": True,
                       "createVersion": True, "versionPayloadEntries": [
                           {"key": key, "textValue": CREDENTIALS[env]} for key, env in SECRET_KEYS.items()
                       ]}),
            (LOCKBOX + f"/{SECRET}:updateAccessBindings", {
                "accessBindingDeltas": [{"action": "ADD", "accessBinding": MEMBERSHIP_GRANT}],
            }),
        ])
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(membership_secret(api, FOLDER, RUNTIME, apply=True, expected=bindings), bindings)
        self.assertEqual(len(api.writes), 2)

    def test_incomplete_credentials_do_not_create_a_secret(self):
        api = Lockbox()
        with patch.dict("os.environ", {"DEXIE_CLOUD_MEMBERSHIP_CLIENT_ID": "example-team-client"}, clear=True):
            with self.assertRaisesRegex(WebHostingError, "existing GitHub Actions secrets"):
                membership_secret(api, FOLDER, RUNTIME, apply=True)
        self.assertEqual(api.writes, [])

    def test_existing_unprotected_secret_is_rejected_without_changes(self):
        api = Lockbox()
        api.secrets.append({
            "id": SECRET, "name": SECRET_NAME, "folderId": FOLDER, "status": "ACTIVE",
            "deletionProtection": False, "currentVersion": {
                "status": "ACTIVE", "id": VERSION, "secretId": SECRET,
                "payloadEntryKeys": list(SECRET_KEYS),
            },
        })
        with patch.dict("os.environ", CREDENTIALS, clear=True):
            with self.assertRaisesRegex(WebHostingError, "Expected a protected active"):
                membership_secret(api, FOLDER, RUNTIME, apply=True)
        self.assertEqual(api.writes, [])
