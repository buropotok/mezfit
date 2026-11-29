"""The password login route must preserve the validated Gateway contract."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from deploy_account_replica import configure_route
from test_deploy_account_replica import GatewayCloud
from test_deploy_browser_auth import FOLDER, SA
from web_hosting import (
    ACCOUNT_REPLICA_PATH, LOGIN_URL_PATH, PASSWORD_LOGIN_PATH, WebHostingError,
    account_replica_route, browser_auth_gateway_spec, browser_login_url_fallback,
    browser_password_login_route, bucket_name, normalize_gateway_readback, verify_gateway,
)


class BrowserPasswordRouteTest(unittest.TestCase):
    def test_exact_post_keeps_dexie_login_url_and_replication_routes(self):
        cloud = GatewayCloud()
        bucket = bucket_name(FOLDER)
        cloud.spec = browser_auth_gateway_spec(bucket, "function1", SA, popup=True, dexie_tokens=True)
        cloud.spec["paths"][ACCOUNT_REPLICA_PATH] = account_replica_route("function2", SA)
        cloud.spec["paths"][LOGIN_URL_PATH] = browser_login_url_fallback()
        original = deepcopy(cloud.spec)
        route = browser_password_login_route("function1", SA)
        def update(url, label, payload):
            return cloud.update(url, label, payload, "PATCH")

        with patch.dict("os.environ", {"YC_DEPLOY_SA_ID": SA}):
            configure_route(cloud, update, FOLDER, cloud.gateway, original, route, path=PASSWORD_LOGIN_PATH)
            verify_gateway(cloud.gateway, FOLDER, bucket, cloud)
            configure_route(cloud, update, FOLDER, cloud.gateway, deepcopy(cloud.spec), route, path=PASSWORD_LOGIN_PATH)

            updated = normalize_gateway_readback(cloud.spec, cloud.gateway["domain"])
            self.assertEqual(updated["paths"].pop(PASSWORD_LOGIN_PATH), {"post": {"x-yc-apigateway-integration": {
                "type": "cloud_functions", "function_id": "function1", "service_account_id": SA,
                "tag": "browser-login", "payload_format_version": "1.0",
            }}})
            self.assertEqual(updated, normalize_gateway_readback(original, cloud.gateway["domain"]))
            cloud.spec["paths"][PASSWORD_LOGIN_PATH] = browser_password_login_route("function2", SA)
            with self.assertRaises(WebHostingError):
                verify_gateway(cloud.gateway, FOLDER, bucket, cloud)
        self.assertEqual(len(cloud.writes), 1)

    def test_password_registration_has_one_exact_route_on_the_private_writer(self):
        from web_hosting import PASSWORD_REGISTER_PATH

        cloud = GatewayCloud()
        bucket = bucket_name(FOLDER)
        cloud.spec = browser_auth_gateway_spec(bucket, "function1", SA, popup=True, dexie_tokens=True)
        cloud.spec["paths"][ACCOUNT_REPLICA_PATH] = account_replica_route("function2", SA)
        original = deepcopy(cloud.spec)
        route = account_replica_route("function2", SA)

        def update(url, label, payload):
            return cloud.update(url, label, payload, "PATCH")

        with patch.dict("os.environ", {"YC_DEPLOY_SA_ID": SA}):
            configure_route(cloud, update, FOLDER, cloud.gateway, original, route, path=PASSWORD_REGISTER_PATH)
            verify_gateway(cloud.gateway, FOLDER, bucket, cloud)
            after = normalize_gateway_readback(cloud.spec, cloud.gateway["domain"])
            self.assertEqual(after["paths"].pop(PASSWORD_REGISTER_PATH), route)
            self.assertEqual(after, normalize_gateway_readback(original, cloud.gateway["domain"]))
            cloud.spec["paths"][PASSWORD_REGISTER_PATH] = account_replica_route("function1", SA)
            with self.assertRaises(WebHostingError):
                verify_gateway(cloud.gateway, FOLDER, bucket, cloud)
