"""The production publisher accepts Vite's ordered module scripts."""

from unittest import TestCase

from publish_spa import verify_built_media_state
from web_hosting import WebHostingError

MARKER = b'<meta content="false" name="mezfit-browser-discussion-media">'
RUNTIME = b'<script type="module" crossorigin src="/assets/rolldown-runtime-hePW80VL.js"></script>'
ENTRY = b"<script src='/assets/main-BIVYOJj8.js' type='module' crossorigin></script>"


class PublishSPAEntryTests(TestCase):
    def test_the_last_ordered_module_script_is_the_application_entry(self):
        self.assertEqual(verify_built_media_state(RUNTIME + ENTRY + MARKER, "false"), "/assets/main-BIVYOJj8.js")

    def test_duplicate_or_external_scripts_fail_before_publication(self):
        for extra in (RUNTIME, b'<script type="module" src="//example.net/main.js"></script>'):
            with self.subTest(extra=extra), self.assertRaisesRegex(WebHostingError, "invalid module scripts"):
                verify_built_media_state(RUNTIME + ENTRY + extra + MARKER, "false")

    def test_conflicting_release_markers_fail_before_publication(self):
        with self.assertRaisesRegex(WebHostingError, "requested browser media flag"):
            verify_built_media_state(RUNTIME + ENTRY + MARKER + MARKER.replace(b"false", b"true"), "false")
