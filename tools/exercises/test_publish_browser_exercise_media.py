import json
import unittest
from email.message import Message
from unittest.mock import patch

import publish_browser_exercise_media as publisher


REVISION = "a" * 40
GIF = b"GIF89a-test-data"


def headers(origin, mime="image/gif"):
    result = Message()
    result["Content-Type"] = mime
    result["Access-Control-Allow-Origin"] = origin
    return result


class BrowserExerciseMediaPublicationTest(unittest.TestCase):
    def source(self):
        return [{"id": f"{number:04d}", "gif_url": f"videos/{number:04d}-abc.gif"}
                for number in range(1324)]

    def test_reads_pinned_github_metadata_and_preserves_exact_mapping(self):
        rows = self.source()
        with patch.object(publisher, "request", return_value=(200, json.dumps(rows).encode(), {})) as request:
            self.assertEqual(publisher.source_rows(REVISION)["0001"], "videos/0001-abc.gif")
        request.assert_called_once_with("GET", publisher.RAW + REVISION + "/data/exercises.json", {})

    def test_rejects_duplicate_ids_and_unsafe_paths_before_upload(self):
        for invalid in ({"id": "0001", "gif_url": "videos/dup.gif"},
                        {"id": "0000", "gif_url": "../elsewhere.gif"},
                        {"id": "0000", "gif_url": "https://evil.example/0000.gif"}):
            rows = self.source()
            rows[0] = invalid
            with self.subTest(invalid=invalid), patch.object(
                    publisher, "request", return_value=(200, json.dumps(rows).encode(), {})):
                with self.assertRaises(RuntimeError):
                    publisher.source_rows(REVISION)

    def test_publishes_to_yandex_only_with_conditional_write_and_public_readback(self):
        auth = {"Authorization": "Bearer test"}
        source = publisher.RAW + REVISION + "/videos/0001-abc.gif"
        destination = publisher.YANDEX + f"exercises/base1/{REVISION}/0001.gif"
        for status in (200, 412):
            responses = [(200, GIF, {}), (status, b"", {}),
                         *((200, GIF, headers(origin)) for origin in publisher.ORIGINS)]
            with self.subTest(status=status), patch.object(publisher, "request", side_effect=responses) as request:
                publisher.publish_one(REVISION, "0001", "videos/0001-abc.gif", auth)
                calls = request.call_args_list
                self.assertEqual(calls[0].args, ("GET", source, {}))
                self.assertEqual(calls[1].args[:2], ("PUT", destination))
                self.assertEqual(calls[1].args[2]["If-None-Match"], "*")
                self.assertEqual(calls[1].args[3], GIF)
                self.assertEqual(calls[1].kwargs["allowed"], (412,))
                self.assertEqual([call.args for call in calls[2:]],
                                 [("GET", destination, {"Origin": origin}) for origin in publisher.ORIGINS])

    def test_refuses_conflicting_content_or_missing_browser_cors(self):
        for stored, response_headers in ((b"different", headers(publisher.ORIGINS[0])),
                                         (GIF, headers("https://mini-app.example"))):
            with self.subTest(stored=stored), patch.object(publisher, "request", side_effect=[
                    (200, GIF, {}), (412, b"", {}), (200, stored, response_headers)]) as request:
                with self.assertRaises(RuntimeError):
                    publisher.publish_one(REVISION, "0001", "videos/0001-abc.gif", {})
                self.assertEqual(request.call_count, 3)


if __name__ == "__main__":
    unittest.main()
