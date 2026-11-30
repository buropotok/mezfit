"""Entry health deployment and non-privileged HTTP contracts."""
from copy import deepcopy
from io import BytesIO
from unittest import TestCase
from unittest.mock import patch, Mock

from deploy_account_replica import configure_route
from smoke_entry_health import verify_entry_health
from test_deploy_account_replica import GatewayCloud
from test_deploy_browser_auth import FOLDER, SA
from web_hosting import (
    ENTRY_HEALTH_PATH, ENTRY_HEALTH_MARKER, WebHostingError,
    browser_auth_gateway_spec, bucket_name, entry_health_route,
    normalize_gateway_readback, verify_gateway,
)


class EntryHealthTests(TestCase):
    def test_exact_public_route_preserves_other_routes_and_rejects_drift(self):
        cloud = GatewayCloud()
        cloud.spec = browser_auth_gateway_spec(bucket_name(FOLDER), "function1", SA,
                                                popup=True, dexie_tokens=True)
        original = deepcopy(cloud.spec)
        route = entry_health_route()
        integration = route["get"]["x-yc-apigateway-integration"]
        self.assertEqual(integration, {
            "type": "dummy", "http_code": 200,
            "http_headers": {"content-type": "text/plain; charset=utf-8",
                             "cache-control": "no-store", "access-control-allow-origin": "*"},
            "content": {"*": ENTRY_HEALTH_MARKER},
        })

        def update(url, label, payload):
            return cloud.update(url, label, payload, "PATCH")

        with patch.dict("os.environ", {"YC_DEPLOY_SA_ID": SA}):
            configure_route(cloud, update, FOLDER, cloud.gateway, original,
                            route, path=ENTRY_HEALTH_PATH)
            verify_gateway(cloud.gateway, FOLDER, bucket_name(FOLDER), cloud)
            # Known OpenAPI decoration and HTTP header casing are not policy changes.
            current = cloud.spec["paths"][ENTRY_HEALTH_PATH]["get"]
            current["description"] = "Readback"
            headers = current["x-yc-apigateway-integration"]["http_headers"]
            headers["Access-Control-Allow-Origin"] = headers.pop("access-control-allow-origin")
            configure_route(cloud, update, FOLDER, cloud.gateway, deepcopy(cloud.spec),
                            route, path=ENTRY_HEALTH_PATH)
            self.assertEqual(len(cloud.writes), 1)
            normalized = normalize_gateway_readback(cloud.spec, cloud.gateway["domain"])
            self.assertEqual(normalized["paths"].pop(ENTRY_HEALTH_PATH), route)
            self.assertEqual(normalized, normalize_gateway_readback(original, cloud.gateway["domain"]))
            headers["Access-Control-Allow-Credentials"] = "true"
            with self.assertRaises(WebHostingError):
                verify_gateway(cloud.gateway, FOLDER, bucket_name(FOLDER), cloud)
        self.assertEqual(len(cloud.writes), 1)

    def test_smoke_checks_marker_status_and_credentialless_cors(self):
        for status, body, origin, credentials, cache in [
            (200, ENTRY_HEALTH_MARKER, "*", None, "no-store"),
            (200, "<html>SPA fallback</html>", "*", None, "no-store"),
            (503, ENTRY_HEALTH_MARKER, "*", None, "no-store"),
            (200, ENTRY_HEALTH_MARKER, None, None, "no-store"),
            (200, ENTRY_HEALTH_MARKER, "*", "true", "no-store"),
            (200, ENTRY_HEALTH_MARKER, "*", None, "max-age=3600"),
        ]:
            with self.subTest(status=status, body=body, origin=origin, credentials=credentials, cache=cache):
                response = Mock()
                response.__enter__ = Mock(return_value=response)
                response.__exit__ = Mock(return_value=False)
                response.getcode.return_value = status
                response.headers = {"Access-Control-Allow-Origin": origin,
                                    "Access-Control-Allow-Credentials": credentials,
                                    "Content-Type": "text/plain; charset=utf-8",
                                    "Cache-Control": cache}
                response.read.side_effect = BytesIO(body.encode()).read
                opener = Mock()
                opener.open.return_value = response
                if (status, body, origin, credentials, cache) == (200, ENTRY_HEALTH_MARKER, "*", None, "no-store"):
                    verify_entry_health(opener)
                    request = opener.open.call_args.args[0]
                    self.assertEqual(request.full_url, "https://mezfit.online/health")
                    self.assertEqual(request.get_method(), "GET")
                    self.assertNotIn("Cookie", request.headers)
                else:
                    with self.assertRaises(WebHostingError):
                        verify_entry_health(opener)
