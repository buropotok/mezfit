"""Stage 5A role in the private account replica."""
import json
import unittest

from test_account_replica_full_snapshot import IDENTITY, receiver, request


class PasswordRoleSnapshotTests(unittest.TestCase):
    def test_reads_one_role_without_a_telegram_profile(self):
        event = request()
        payload = json.loads(event["body"])
        payload["roles"] = ["coach"]
        event["body"] = json.dumps(payload)
        key, revision, snapshot, identity = receiver.read_snapshot(event)
        self.assertEqual(key, IDENTITY["userId"])
        self.assertEqual(revision, 7)
        self.assertEqual(json.loads(snapshot), {"user": None, "roles": ["coach"]})
        self.assertEqual(identity, (None, IDENTITY["login"], IDENTITY["passHash"], "active"))
        self.assertNotIn(IDENTITY["passHash"], snapshot)

    def test_rejects_multiple_roles_for_a_password_only_account(self):
        event = request()
        payload = json.loads(event["body"])
        payload["roles"] = ["client", "coach"]
        event["body"] = json.dumps(payload)
        with self.assertRaises(receiver.SnapshotError):
            receiver.read_snapshot(event)
