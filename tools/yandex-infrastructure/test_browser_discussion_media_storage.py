"""Storage release probes validate scoped tickets and hide bearer query strings."""

from io import BytesIO
import unittest
from unittest.mock import Mock
from urllib.error import URLError

from browser_discussion_media_storage import fixture_ticket, preflight, r2_anonymous_read_denied
from web_hosting import WebHostingError

HOST = "example.net"
PATH = "/mvp-media/synthetic"
ORIGIN = "https://mezfit.online"
TICKET = (f"https://{HOST}{PATH}?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match"
          f"&X-Amz-Signature={'a' * 64}")


class BrowserDiscussionMediaStorageTests(unittest.TestCase):
    def test_ticket_must_target_the_exact_fixture_on_the_expected_provider(self):
        self.assertEqual(fixture_ticket(TICKET, HOST, PATH), (TICKET, f"https://{HOST}{PATH}"))
        for ticket in (TICKET.replace(HOST, "other.example"), TICKET.replace(PATH, "/mvp-media/other"),
                       TICKET.replace(HOST, f"someone@{HOST}")):
            with self.subTest(ticket=ticket), self.assertRaises(WebHostingError):
                fixture_ticket(ticket, HOST, PATH)

    def test_cors_preflight_checks_the_actual_origin_method_and_headers(self):
        opener = Mock()
        result = BytesIO()
        result.status = 204
        result.headers = {"Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "PUT",
                          "Access-Control-Allow-Headers": "Content-Type, If-None-Match"}
        opener.open.return_value = result
        preflight(opener, TICKET, ORIGIN, "PUT", ("content-type", "if-none-match"), "R2 PUT")
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_method(), "OPTIONS")
        self.assertEqual(request.get_header("Origin"), ORIGIN)

    def test_transport_failure_names_the_provider_without_printing_the_ticket(self):
        opener = Mock()
        opener.open.side_effect = URLError(TICKET)
        with self.assertRaisesRegex(WebHostingError, r"^R2 PUT: transport str\.$"):
            preflight(opener, TICKET, ORIGIN, "PUT", ("content-type", "if-none-match"), "R2 PUT")


    def test_r2_bare_s3_get_is_denied_with_its_observed_xml_contract(self):
        denied = BytesIO(b"<Error><Code>InvalidArgument</Code><Message>Authorization</Message></Error>")
        denied.status = 400
        self.assertTrue(r2_anonymous_read_denied(denied))
        other = BytesIO(b"<Error><Code>InvalidArgument</Code><Message>Other</Message></Error>")
        other.status = 400
        self.assertFalse(r2_anonymous_read_denied(other))
