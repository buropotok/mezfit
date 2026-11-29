"""Owner rollout contracts use fake cloud resources and no user credentials."""

import os
from unittest import TestCase
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

from browser_discussion_media import PUBLIC_KEY, STATE_LABEL, configuration, grant_runtime, state
from configure_discussion_media_cors import origin_covers, plan
from publish_spa import verify_built_media_state
from web_hosting import WebHostingError

PUBLIC = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "a" * 86
ORIGINS = ("https://mezfit.online", "https://mezfit.ru")


def media_secret(*, marker="spki:" + PUBLIC, labels=None):
    return {
        "id": "lockbox01", "status": "ACTIVE", "deletionProtection": True, "labels": labels or {},
        "currentVersion": {"id": "version01", "secretId": "lockbox01", "status": "ACTIVE",
                           "payloadEntryKeys": ["private_key"], "description": marker},
    }


class BrowserMediaReleaseContracts(TestCase):
    def test_public_key_and_release_flag_have_independent_lifecycles(self):
        self.assertEqual(state(None), ("", False))
        self.assertEqual(state(media_secret()), (PUBLIC, False))
        self.assertEqual(state(media_secret(labels={STATE_LABEL: "enabled"})), (PUBLIC, True))
        self.assertEqual(state(media_secret(labels={STATE_LABEL: "disabled"})), (PUBLIC, False))
        with self.assertRaisesRegex(WebHostingError, "incompatible"):
            state(media_secret(marker="unknown"))
        with patch.dict(os.environ, {PUBLIC_KEY: "other"}, clear=True):
            with self.assertRaisesRegex(WebHostingError, "differs"):
                configuration(media_secret())

    def test_unexpected_direct_lockbox_grant_stops_before_any_mutation(self):
        api = Mock()
        unexpected = {"roleId": "lockbox.admin", "subject": {"type": "userAccount", "id": "unexpected"}}
        with patch("browser_discussion_media.access_bindings", return_value=[unexpected]):
            with self.assertRaisesRegex(WebHostingError, "Unexpected direct IAM grant"):
                grant_runtime(api, media_secret(), "runtime01")
        api.assert_not_called()

    def test_additive_cors_covers_both_hosts_and_reuses_the_existing_rule(self):
        root = ET.fromstring("<CORSConfiguration><CORSRule><AllowedOrigin>https://legacy.example</AllowedOrigin>"
                             "<AllowedMethod>GET</AllowedMethod></CORSRule></CORSConfiguration>")
        original = ET.tostring(root[0])
        root.insert(0, plan(root, ORIGINS))
        self.assertTrue(all(origin_covers(root, origin) for origin in ORIGINS))
        self.assertEqual(ET.tostring(root[1]), original)
        self.assertIsNone(plan(root, ORIGINS))

    def test_build_flag_and_entry_must_agree_with_requested_release(self):
        index = (b'<meta name="mezfit-browser-discussion-media" content="true">'
                 b'<script type="module" crossorigin src="/assets/index-fixture.js"></script>')
        self.assertEqual(verify_built_media_state(index, "true"), "/assets/index-fixture.js")
        with self.assertRaisesRegex(WebHostingError, "requested browser media flag"):
            verify_built_media_state(index, "false")
