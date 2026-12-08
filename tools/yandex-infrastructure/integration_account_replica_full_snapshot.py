"""Upgrade the existing table and verify transaction semantics on disposable YDB."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import hmac
import json
import os
from threading import Barrier
import unittest
from unittest.mock import patch

import ydb

from deploy_account_replica import prepare_replica_database

sys.path.insert(0, str(Path(__file__).with_name("account-replica")))
from replica_store import connect, register_password_account, replace_browser_password, save, verify_schema
import index as receiver


class FullReplicaContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = connect("grpc://localhost:2136", "/local", ydb.AnonymousCredentials(), timeout=75)
        pool, driver, _ = cls.store
        cls.addClassCleanup(driver.stop)
        cls.addClassCleanup(pool.stop)
        verify_schema(cls.store, create=True)

    def test_deploy_prepares_a_populated_replica_database(self):
        self.assertEqual(save(self.store, "34575", 1, "{}", (None, "release_check", "fixture", "active")),
                         ("applied", 1))
        prepare_replica_database("grpc://localhost:2136", "/local", ydb.AnonymousCredentials())
        self.assertEqual(save(self.store, "34575", 1, "{}", (None, "release_check", "fixture", "active")),
                         ("duplicate", 1))

    def test_promotes_existing_row_and_revokes_verifier_without_losing_profile(self):
        key, profile = "45677", '{"roles":["client"],"user":{"id":1}}'
        verifier = (key, "old_login", "opaque-fixture", "active")
        revoked = (key, None, None, "active")
        self.assertEqual(save(self.store, key, 1, profile), ("applied", 1))
        self.assertEqual(save(self.store, key, 1, profile, verifier), ("applied", 1))
        self.assertEqual(save(self.store, key, 1, profile, verifier), ("duplicate", 1))
        self.assertEqual(save(self.store, key, 2, profile), ("conflict", 1))
        self.assertEqual(save(self.store, key, 2, profile, revoked), ("applied", 2))
        self.assertEqual(save(self.store, key, 1, profile, verifier), ("stale", 2))
        self.assertEqual(save(self.store, key, 2, profile, verifier), ("conflict", 2))
        self.assertEqual(save(self.store, key, 2, profile, revoked), ("duplicate", 2))

    def test_tombstone_preserves_high_id_and_is_terminal(self):
        key = str(2**53 - 1)
        identity = (None, "unlinked", "opaque-fixture", "active")
        tombstone = (None, None, None, "deleted")
        self.assertEqual(save(self.store, key, 1, "{}", identity), ("applied", 1))
        self.assertEqual(save(self.store, key, 2, "{}", tombstone), ("applied", 2))
        self.assertEqual(save(self.store, key, 3, "{}", identity), ("identity_conflict", 2))

    def test_concurrent_login_claims_are_exclusive(self):
        barrier = Barrier(2, timeout=10)

        def claim(offset):
            barrier.wait()
            return save(self.store, str(2**52 + offset), 1, "{}", (None, "shared", "opaque-fixture", "active"))

        with ThreadPoolExecutor(2) as executor:
            result = list(executor.map(claim, [21, 22]))
        self.assertCountEqual(result, [("applied", 1), ("identity_conflict", 1)])


    def test_yandex_registrations_commit_one_login_and_reject_replication_overwrites(self):
        from argon2.low_level import Type, verify_secret

        barrier = Barrier(2, timeout=10)
        origin = "https://mezfit.online"
        def register(item):
            login, role = item
            event = {
                "path": "/auth/password/register", "httpMethod": "POST",
                "headers": {"Host": "mezfit.online", "Origin": origin, "Content-Type": "application/json"},
                "body": json.dumps({"login": login, "password": "fixture password", "role": role}),
            }
            barrier.wait()
            return receiver.handler(event, None)

        with patch.dict(os.environ, {"MEZFIT_PASSWORD_AUTH_ENABLED": "true", "MEZFIT_PASSWORD_HOSTS": "mezfit.online"}), \
                patch.object(receiver, "runtime_store", return_value=self.store), ThreadPoolExecutor(2) as executor:
            results = list(executor.map(register, [("YandexShared", "client"), ("YANDEXSHARED", "coach")]))
        self.assertCountEqual([response["statusCode"] for response in results], [201, 409])
        index = next(i for i, result in enumerate(results) if result["statusCode"] == 201)
        account_id = json.loads(results[index]["body"])["userId"]
        self.assertTrue(2**52 <= int(account_id) <= 2**53 - 1)
        pool, _, _ = self.store
        def read(session):
            with session.transaction(ydb.SerializableReadWrite()) as tx:
                query = """
                    SELECT telegram_id, revision, pass_hash, snapshot
                    FROM account_replica VIEW account_login_idx WHERE login = "yandexshared"u;
                """
                return tx.execute(query, commit_tx=True)[0].rows
        row, = pool.retry_operation_sync(read)
        self.assertEqual((row.telegram_id, row.revision), (account_id, 0))
        self.assertEqual(json.loads(row.snapshot), {"user": None, "roles": [("client", "coach")[index]]})
        self.assertTrue(verify_secret(row.pass_hash.encode(), b"fixture password", Type.ID))
        identity = (None, "yandexshared", "legacy-verifier", "active")
        self.assertEqual(save(self.store, account_id, 7, "{}", identity), ("identity_conflict", 0))
        self.assertEqual(save(self.store, str(2**52 + 25), 7, "{}", identity), ("identity_conflict", 7))
        self.assertEqual(save(self.store, "34578", 1, "{}", ("34578", "yandexshared", None, "active")), ("applied", 1))
        self.assertEqual(save(self.store, "34578", 1, "{}", ("34578", "yandexshared", None, "active")), ("duplicate", 1))
        self.assertEqual(pool.retry_operation_sync(read)[0].pass_hash, row.pass_hash)

    def test_existing_replicated_login_is_reserved_and_failed_insert_does_not_reserve(self):
        snapshot = '{"roles":["coach"],"user":null}'
        self.assertEqual(save(self.store, "34576", 1, "{}", ("34576", "reserved", None, "active")), ("applied", 1))
        self.assertIsNone(register_password_account(self.store, "reserved", "fixture", snapshot))
        with self.assertRaises(Exception):
            register_password_account(self.store, "rollback", "fixture", object())
        self.assertIsNotNone(register_password_account(self.store, "rollback", "fixture", snapshot))


    def test_id_collision_tries_another_reserved_id_inside_the_transaction(self):
        base = 2**52
        self.assertEqual(save(self.store, str(base + 41), 1, "{}", (None, "legacy41", "fixture", "active")),
                         ("applied", 1))
        with patch("replica_store.randbits", side_effect=[41, 42]):
            actual = register_password_account(self.store, "new42", "fixture", '{"roles":["coach"],"user":null}')
        self.assertEqual(actual, str(base + 42))


    def test_registers_a_pin_with_leading_zero_and_a_server_key(self):
        from argon2.low_level import Type, verify_secret

        event = {
            "path": "/auth/password/register", "httpMethod": "POST",
            "headers": {"Host": "mezfit.online", "Origin": "https://mezfit.online",
                        "Content-Type": "application/json"},
            "body": json.dumps({"login": "PinTest", "pin": "0123", "role": "client"}),
        }
        key = "a" * 43
        with patch.dict(os.environ, {"MEZFIT_PASSWORD_AUTH_ENABLED": "true",
                                     "MEZFIT_PASSWORD_HOSTS": "mezfit.online",
                                     "MEZFIT_BROWSER_PIN_KEY": key}):
            with patch.object(receiver, "runtime_store", return_value=self.store):
                response = receiver.handler(event, None)
                self.assertEqual(response["statusCode"], 201)
                event["body"] = json.dumps({"login": "BadPin", "pin": 1234, "role": "client"})
                self.assertEqual(receiver.handler(event, None)["statusCode"], 400)

        def read(session):
            with session.transaction(ydb.SerializableReadWrite()) as tx:
                query = """
                    SELECT pass_hash FROM account_replica VIEW account_login_idx WHERE login = "pintest"u;
                """
                return tx.execute(query, commit_tx=True)[0].rows

        row, = self.store[0].retry_operation_sync(read)
        prefix, verifier = row.pass_hash.split(":", 1)
        self.assertEqual(prefix, "pin-v1")
        signed_pin = hmac.digest(key.encode("ascii"), b"mezfit-pin-v1:0123", "sha256")
        self.assertTrue(verify_secret(verifier.encode("ascii"), signed_pin, Type.ID))


    def test_password_change_keeps_telegram_identity_and_normal_replica_updates(self):
        account_id, login = "1234567", "telegram_pin"
        snapshot = '{"user":{"telegramUserId":"1234567"},"roles":["client"]}'
        original = (account_id, login, "verified-old-hash", "active")
        self.assertEqual(save(self.store, account_id, 1, snapshot, original), ("applied", 1))
        self.assertFalse(replace_browser_password(self.store, account_id, login, "stale", "pin-v1:first"))
        self.assertTrue(replace_browser_password(self.store, account_id, login, original[2], "pin-v1:first"))
        self.assertFalse(replace_browser_password(self.store, account_id, login, original[2], "pin-v1:second"))
        self.assertEqual(save(self.store, account_id, 2, snapshot, original), ("applied", 2))

        def read(session):
            with session.transaction(ydb.SerializableReadWrite()) as tx:
                query = """
                    SELECT telegram_id, browser_pin_hash FROM account_replica
                    VIEW account_login_idx WHERE login = "telegram_pin"u;
                """
                return tx.execute(query, commit_tx=True)[0].rows[0]

        pool, _, _ = self.store
        row = pool.retry_operation_sync(read)
        self.assertEqual((row.telegram_id, row.browser_pin_hash), (account_id, "pin-v1:first"))
        changed = (account_id, login, "replacement-password-hash", "active")
        self.assertEqual(save(self.store, account_id, 3, snapshot, changed), ("applied", 3))
        self.assertIsNone(pool.retry_operation_sync(read).browser_pin_hash)


if __name__ == "__main__":
    unittest.main()
