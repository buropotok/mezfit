"""The runner selects private probe stages using the Cloud Functions query."""

from io import BytesIO
from unittest import TestCase
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from browser_discussion_media import PROBE_TAG, invoke


class BrowserDiscussionMediaProbeTests(TestCase):
    def test_runner_sends_both_query_operations_with_an_empty_post(self):
        for action, status in (("sign", "KEY_SIGNERS_OK"), ("verify", "R2_FIXTURE_VERIFIED")):
            opener = Mock()
            result = BytesIO(f'{{"status":"{status}"}}'.encode())
            result.code = 200
            opener.open.side_effect = [HTTPError("https://example.invalid", 403, "Forbidden", {}, None), result]
            self.assertEqual(invoke(opener, "iam", "fn01", PROBE_TAG, status, probe=action), {"status": status})
            anonymous, authorized = [call.args[0] for call in opener.open.call_args_list]
            self.assertEqual(anonymous.full_url, authorized.full_url)
            self.assertEqual(parse_qs(urlsplit(authorized.full_url).query), {"tag": [PROBE_TAG], "probe": [action]})
            self.assertIsNone(anonymous.get_header("Authorization"))
            self.assertEqual(authorized.get_header("Authorization"), "Bearer iam")
            self.assertEqual(authorized.get_method(), "POST")
            self.assertEqual(authorized.data, b"")
