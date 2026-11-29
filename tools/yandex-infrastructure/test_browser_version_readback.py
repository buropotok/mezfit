"""Cloud Functions responses for newly deployed private Browser Auth versions."""

from unittest import TestCase
from unittest.mock import Mock, patch

import deploy_account_replica as deploy
from web_hosting import WebHostingError

FOLDER = "folder01"
FIELDS = {
    "functionId": "browserfn",
    "description": "managed bootstrap",
    "environment": {"YC_FOLDER_ID": FOLDER},
    "serviceAccountId": "deployer01",
    "secrets": [],
}
VERSION = {
    **{key: value for key, value in FIELDS.items() if key != "secrets"},
    "id": "version01",
    "status": "ACTIVE",
    "concurrency": "1",
    "logOptions": {"folderId": FOLDER},
    "metadataOptions": {"gceHttpEndpoint": "ENABLED", "awsV1HttpEndpoint": "DISABLED"},
}


class BrowserVersionReadbackTests(TestCase):
    def test_reuses_version_with_omitted_empty_secrets_and_server_defaults(self):
        api = Mock()
        existing, _ = deploy.prepare_browser_version(
            api, "browserfn", FIELDS, b"zip", "bootstrap", [VERSION], folder=FOLDER,
        )
        self.assertEqual(existing, VERSION)
        api.assert_not_called()

    def test_rejects_nondefault_metadata_options_and_missing_required_secrets(self):
        unexpected = VERSION | {"metadataOptions": {"awsV1HttpEndpoint": "ENABLED"}}
        required = FIELDS | {"secrets": [{"id": "lockbox01", "key": "private_key"}]}
        self.assertEqual(
            deploy.browser_version_differences(unexpected, required, FOLDER),
            ["secrets", "metadataOptions"],
        )

    def test_waits_for_the_published_version_without_creating_another(self):
        api = Mock()
        with patch.object(deploy, "await_operation", return_value={"id": VERSION["id"]}), \
                patch.object(deploy, "function_version_list", side_effect=[[], [VERSION]]), \
                patch.object(deploy.time, "sleep") as sleep:
            actual, _ = deploy.prepare_browser_version(
                api, "browserfn", FIELDS, b"zip", "bootstrap", [], folder=FOLDER,
            )
        self.assertEqual(actual, VERSION)
        api.assert_called_once()
        sleep.assert_called_once_with(2)

    def test_reports_mismatched_fields_without_logging_values(self):
        unexpected = VERSION | {"environment": {"example": "fixture-value"}}
        with patch.object(deploy, "function_version_list", return_value=[unexpected]):
            with self.assertRaisesRegex(WebHostingError, r"mismatched fields: environment\.$"):
                deploy.readback_browser_version(Mock(), "browserfn", VERSION["id"], FIELDS, "bootstrap", FOLDER)
