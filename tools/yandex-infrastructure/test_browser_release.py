"""Unprivileged route checks and bounded Cloud Functions version publication."""

from io import BytesIO
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.error import HTTPError

import deploy_account_replica as deploy
from deploy_browser_auth import YandexHttpError
from smoke_browser_release import expect_contract
from web_hosting import WebHostingError


class BrowserReleaseTests(TestCase):
    def test_429_looks_up_the_version_before_creating_again(self):
        fields = {"functionId": "browserfn", "description": "fingerprint"}
        candidate = {**fields, "id": "version01", "status": "ACTIVE"}
        api = Mock(side_effect=YandexHttpError("publish", 429, retry_after="7"))
        with patch.object(deploy.time, "sleep") as sleep, patch.object(
            deploy, "function_version_list", return_value=[candidate],
        ):
            actual, _ = deploy.prepare_browser_version(api, "browserfn", fields, b"payload", "browser-login", [])
        self.assertEqual(actual, candidate)
        sleep.assert_called_once_with(7)
        api.assert_called_once()

    def test_permanent_error_and_long_retry_after_fail_without_another_create(self):
        for status in (403, 429):
            api = Mock(side_effect=YandexHttpError("publish", status, retry_after="60"))
            with self.subTest(status=status), patch.object(deploy.time, "sleep") as sleep:
                with self.assertRaisesRegex(WebHostingError, f"HTTP {status}"):
                    deploy.prepare_browser_version(api, "browserfn", {}, b"payload", "browser-login", [])
                api.assert_called_once()
                sleep.assert_not_called()

    def test_missing_registration_route_does_not_pass_smoke(self):
        opener = Mock()
        path = "/auth/password/register"
        contract = {"error": {"code": "INVALID_REGISTRATION"}}
        opener.open.side_effect = HTTPError(
            "https://mezfit.online" + path, 400, "Bad Request", {}, BytesIO(b'{"error":{"code":"INVALID_REGISTRATION"}}'),
        )
        expect_contract(opener, path, 400, contract, post=True)
        self.assertEqual(opener.open.call_args.args[0].data, b"{}")
        opener.open.side_effect = HTTPError(
            "https://mezfit.online" + path, 404, "Not Found", {}, BytesIO(b'{"error":{"code":"NOT_FOUND"}}'),
        )
        with self.assertRaisesRegex(WebHostingError, "got HTTP 404"):
            expect_contract(opener, path, 400, contract, post=True)

    def test_cutover_closes_d1_before_waiting_for_existing_credentials(self):
        import json
        from password_cutover import MIGRATION, PENDING_LOGINS, close_legacy_password_registration

        responses = [
            [{"id": "a" * 32}],
            [{"name": "mezfit", "uuid": "a" * 8 + "-aaaa-aaaa-aaaa-" + "a" * 12}],
            [{"success": True}],
            [{"results": [{"pending": 1, "closed": 1}]}],
            [{"results": [{"pending": 0, "closed": 1}]}],
        ]
        opener = Mock()
        opener.open.side_effect = [BytesIO(json.dumps({"success": True, "result": value}).encode()) for value in responses]

        with patch.dict("os.environ", {"CLOUDFLARE_API_TOKEN": "fixture"}), \
                patch("password_cutover.build_opener", return_value=opener), \
                patch("password_cutover.time.sleep") as sleep:
            close_legacy_password_registration()
        self.assertEqual(
            [json.loads(call.args[0].data)["sql"] for call in opener.open.call_args_list[2:]],
            [MIGRATION.read_text(encoding="utf-8"), PENDING_LOGINS, PENDING_LOGINS],
        )
        sleep.assert_called_once_with(30)
