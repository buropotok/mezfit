import base64
import hashlib
import io
import unittest
from copy import deepcopy
from unittest.mock import Mock
from urllib.error import HTTPError
from xml.etree import ElementTree as ET

import configure_browser_exercise_bucket as config


SA = "aje" + "1" * 17
POLICY = {
    "Version": "2012-10-17",
    "Statement": [
        {"Sid": "ChatRead", "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::mezfit-comm-poc-20261106/mvp-media/*"},
        {"Sid": "Base2Read", "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::mezfit-comm-poc-20261106/exercises/base2/*"},
        {"Sid": "Logs", "Effect": "Deny", "Principal": "*", "Action": ["s3:DeleteObject"],
         "Resource": ["arn:aws:s3:::mezfit-comm-poc-20261106/logs/*"]},
    ],
}
CORS = b"""<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<CORSRule><ID>Chat</ID><AllowedOrigin>https://mini.example</AllowedOrigin>
<AllowedMethod>PUT</AllowedMethod><AllowedMethod>GET</AllowedMethod>
<AllowedHeader>Range</AllowedHeader><ExposeHeader>ETag</ExposeHeader></CORSRule>
</CORSConfiguration>"""


class FakeBucket:
    def __init__(self):
        self.state = (deepcopy(POLICY), config.decode_cors(CORS))
        self.writes = []
        self.read_count = 0

    def read(self):
        self.read_count += 1
        return deepcopy(self.state)

    def write(self, kind, body):
        self.writes.append(kind)
        if kind == "policy":
            self.state = (config.decode_policy(body), self.state[1])
        else:
            self.state = (self.state[0], config.decode_cors(body))


class BucketConfigurationTest(unittest.TestCase):
    def test_preserves_every_existing_rule_and_is_idempotent(self):
        bucket = FakeBucket()
        before = bucket.read()
        config.configure(bucket, SA)
        policy, cors = bucket.read()
        self.assertEqual(bucket.writes, ["policy", "cors"])
        self.assertEqual(policy["Statement"][:3], before[0]["Statement"])
        self.assertEqual(policy["Statement"][3:], config.approved_rules(SA))
        self.assertEqual(config.cors_signature(cors)[:1], config.cors_signature(before[1]))
        self.assertEqual({field.text for field in cors[-1].findall("AllowedOrigin")},
                         set(config.ORIGINS))
        self.assertEqual({field.text for field in cors[-1].findall("AllowedMethod")}, {"GET", "HEAD"})
        self.assertFalse(cors[-1].findall("AllowedHeader"))
        self.assertFalse(cors[-1].findall("ExposeHeader"))
        config.configure(bucket, SA)
        self.assertEqual(bucket.writes, ["policy", "cors"])

    def test_provider_scalar_array_policy_normalization_does_not_duplicate_rules(self):
        bucket = FakeBucket()
        config.configure(bucket, SA)
        for rule in bucket.state[0]["Statement"]:
            for key in ("Action", "Resource"):
                if isinstance(rule.get(key), str):
                    rule[key] = [rule[key]]
            if isinstance(rule.get("Principal"), dict):
                rule["Principal"]["CanonicalUser"] = [rule["Principal"]["CanonicalUser"]]
            for keys in rule.get("Condition", {}).values():
                for key, value in keys.items():
                    keys[key] = [value]
        bucket.state[0]["Statement"].reverse()
        config.configure(bucket, SA)
        self.assertEqual(bucket.writes, ["policy", "cors"])

    def test_confirmed_absent_cors_creates_only_approved_read_rule(self):
        bucket = FakeBucket()
        bucket.state = (bucket.state[0], config.decode_cors(None))
        config.configure(bucket, SA)
        self.assertEqual(len(bucket.state[1]), 1)
        self.assertEqual(bucket.state[1][0].findtext("ID"), config.CORS_ID)

    def test_conflicting_managed_rules_stop_before_any_write(self):
        for kind in ("policy", "cors"):
            with self.subTest(kind=kind):
                bucket = FakeBucket()
                if kind == "policy":
                    rule = config.approved_rules(SA)[0]
                    rule["Resource"] = "*"
                    bucket.state[0]["Statement"].append(rule)
                else:
                    bucket.state = (bucket.state[0], config.merge_cors(bucket.state[1]))
                    ET.SubElement(bucket.state[1][-1], "AllowedMethod").text = "PUT"
                with self.assertRaisesRegex(RuntimeError, "Conflicting"):
                    config.configure(bucket, SA)
                self.assertEqual(bucket.writes, [])

    def test_concurrent_change_before_first_put_stops(self):
        bucket = FakeBucket()
        read = bucket.read

        def changed():
            if bucket.read_count == 1:
                bucket.state[0]["Statement"][0]["Action"] = "s3:ListBucket"
            return read()

        bucket.read = changed
        with self.assertRaisesRegex(RuntimeError, "concurrently"):
            config.configure(bucket, SA)
        self.assertEqual(bucket.writes, [])

    def test_failed_or_changed_policy_readback_prevents_cors_write(self):
        for mode in ("no effect", "unrelated rule changed"):
            with self.subTest(mode=mode):
                bucket = FakeBucket()
                write = bucket.write

                def broken(kind, body):
                    if mode == "no effect":
                        bucket.writes.append(kind)
                    else:
                        write(kind, body)
                        bucket.state[0]["Statement"].pop(0)

                bucket.write = broken
                with self.assertRaisesRegex(RuntimeError, "readback"):
                    config.configure(bucket, SA)
                self.assertEqual(bucket.writes, ["policy"])

    def test_ambiguous_put_can_continue_only_after_exact_readback(self):
        for applied in (False, True):
            with self.subTest(applied=applied):
                bucket = FakeBucket()
                write = bucket.write

                def ambiguous(kind, body):
                    if kind == "policy":
                        if applied:
                            write(kind, body)
                        else:
                            bucket.writes.append(kind)
                        raise RuntimeError("timeout")
                    write(kind, body)

                bucket.write = ambiguous
                if applied:
                    config.configure(bucket, SA)
                    self.assertEqual(bucket.writes, ["policy", "cors"])
                else:
                    with self.assertRaisesRegex(RuntimeError, "timeout"):
                        config.configure(bucket, SA)
                    self.assertEqual(bucket.writes, ["policy"])

    def test_absent_or_invalid_policy_and_duplicate_rules_fail_closed(self):
        for raw in (None, b"{}", b'{"Statement":[]}',
                    b'{"Statement":[{"Sid":"x"},{"Sid":"x"}]}',
                    b'{"Statement":[{"Sid":"x","Sid":"y"}]}'):
            with self.subTest(raw=raw), self.assertRaises(RuntimeError):
                config.decode_policy(raw)
        with self.assertRaises(RuntimeError):
            config.decode_cors(b"<unexpected/>")

    def test_s3_put_has_exact_bucket_iam_and_required_checksum(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b"")
        api = config.BucketConfig("test-token", opener)
        body = b"<CORSConfiguration/>"
        api.write("cors", body)
        req = opener.open.call_args.args[0]
        self.assertEqual(req.full_url, config.YANDEX.rstrip("/") + "?cors")
        self.assertEqual(req.get_method(), "PUT")
        self.assertEqual(req.get_header("Authorization"), "Bearer test-token")
        self.assertEqual(req.get_header("Content-type"), "application/xml")
        self.assertEqual(req.get_header("Content-md5"),
                         base64.b64encode(hashlib.md5(body, usedforsecurity=False).digest()).decode())
        self.assertEqual(req.data, body)

    def test_only_confirmed_missing_cors_is_treated_as_empty(self):
        opener = Mock()
        api = config.BucketConfig("test-token", opener)
        for code, error_code in ((404, "NoSuchCORSConfiguration"), (404, "NoSuchBucket"), (403, "AccessDenied")):
            opener.open.side_effect = HTTPError("https://example.test", code, "error", {},
                                                io.BytesIO(f"<Error><Code>{error_code}</Code></Error>".encode()))
            if error_code == "NoSuchCORSConfiguration":
                self.assertIsNone(api.request("GET", "cors"))
            else:
                with self.assertRaisesRegex(RuntimeError, f"HTTP {code}"):
                    api.request("GET", "cors")


if __name__ == "__main__":
    unittest.main()
