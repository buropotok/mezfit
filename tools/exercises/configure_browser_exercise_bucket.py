"""Add only approved browser-exercise rules to the existing shared Yandex bucket."""

import base64
import hashlib
import json
import os
import re
from copy import deepcopy
from http.client import IncompleteRead
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener
from xml.etree import ElementTree as ET

from publish_base2_media import YANDEX, NoRedirect
from publish_browser_exercise_media import ORIGINS

RESOURCE = "arn:aws:s3:::mezfit-comm-poc-20261106/exercises/base1/*"
CORS_ID = "MezfitBrowserPublicExerciseRead"
S3_NS = "{http://s3.amazonaws.com/doc/2006-03-01/}"
LIMIT = 65536
CORS_FIELDS = {"ID", "AllowedOrigin", "AllowedMethod", "AllowedHeader", "ExposeHeader", "MaxAgeSeconds"}


def unique_json(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def decode_policy(raw):
    try:
        policy = json.loads(raw, object_pairs_hook=unique_json)
        if not isinstance(policy, dict) or not isinstance(policy.get("Statement"), list):
            raise ValueError()
        if not policy["Statement"] or any(not isinstance(rule, dict) for rule in policy["Statement"]):
            raise ValueError()
        sids = [rule["Sid"] for rule in policy["Statement"] if "Sid" in rule]
        if any(not isinstance(sid, str) or not sid for sid in sids) or len(set(sids)) != len(sids):
            raise ValueError()
        return policy
    except (TypeError, ValueError):
        raise RuntimeError("Shared bucket policy missing or invalid; refusing to replace it.") from None


def normalize_values(value):
    # S3 permits both scalar and array forms for these string-valued fields.
    if isinstance(value, str):
        return [value]
    if isinstance(value, list) and all(isinstance(item, str) for item in value):
        return sorted(value)
    return value


def rule_signature(rule):
    rule = deepcopy(rule)
    for key in ("Action", "NotAction", "Resource", "NotResource"):
        if key in rule:
            rule[key] = normalize_values(rule[key])
    for key in ("Principal", "NotPrincipal"):
        if isinstance(rule.get(key), dict):
            rule[key] = {name: normalize_values(value) for name, value in rule[key].items()}
    if isinstance(rule.get("Condition"), dict):
        for operator, keys in rule["Condition"].items():
            if isinstance(keys, dict):
                rule["Condition"][operator] = {key: normalize_values(value) for key, value in keys.items()}
    return json.dumps(rule, sort_keys=True, separators=(",", ":"))


def policy_signature(policy):
    return ({key: value for key, value in policy.items() if key != "Statement"},
            sorted(rule_signature(rule) for rule in policy["Statement"]))


def approved_rules(sa):
    if not isinstance(sa, str) or not re.fullmatch(r"[a-z0-9]{20}", sa):
        raise RuntimeError("Invalid YC_DEPLOY_SA_ID.")
    return [
        {"Sid": "MezfitBase1Read", "Effect": "Allow", "Principal": "*",
         "Action": "s3:GetObject", "Resource": RESOURCE,
         "Condition": {"Bool": {"aws:SecureTransport": "true"}}},
        {"Sid": "MezfitBase1Publish", "Effect": "Allow", "Principal": {"CanonicalUser": sa},
         "Action": "s3:PutObject", "Resource": RESOURCE,
         "Condition": {"Null": {"s3:if-none-match": "false"}}},
    ]


def merge_policy(policy, sa):
    result = deepcopy(policy)
    for wanted in approved_rules(sa):
        existing = next((rule for rule in result["Statement"] if rule.get("Sid") == wanted["Sid"]), None)
        if existing is None:
            result["Statement"].append(wanted)
        elif rule_signature(existing) != rule_signature(wanted):
            raise RuntimeError("Conflicting browser exercise policy rule; no configuration changed.")
    return result


def decode_cors(raw):
    if raw is None:
        return ET.Element("CORSConfiguration")
    try:
        root = ET.fromstring(raw)
        for element in root.iter():
            element.tag = element.tag.removeprefix(S3_NS)
        if root.tag != "CORSConfiguration" or root.attrib or len(root) > 100:
            raise ValueError()
        ids = []
        for rule in root:
            if rule.tag != "CORSRule" or rule.attrib:
                raise ValueError()
            if any(field.tag not in CORS_FIELDS or field.attrib or len(field) or not field.text
                   for field in rule):
                raise ValueError()
            if not rule.findall("AllowedOrigin") or not rule.findall("AllowedMethod"):
                raise ValueError()
            if len(rule.findall("ID")) > 1 or len(rule.findall("MaxAgeSeconds")) > 1:
                raise ValueError()
            if rule.find("ID") is not None:
                ids.append(rule.findtext("ID"))
        if len(set(ids)) != len(ids):
            raise ValueError()
        return root
    except (ET.ParseError, ValueError):
        raise RuntimeError("Shared bucket CORS is invalid; refusing to replace it.") from None


def cors_rule_signature(rule):
    return sorted((field.tag, field.text) for field in rule)


def cors_signature(root):
    # Rule order matters for matching requests; only field ordering is immaterial.
    return [cors_rule_signature(rule) for rule in root]


def merge_cors(root):
    result = deepcopy(root)
    wanted = ET.Element("CORSRule")
    ET.SubElement(wanted, "ID").text = CORS_ID
    for origin in ORIGINS:
        ET.SubElement(wanted, "AllowedOrigin").text = origin
    for method in ("GET", "HEAD"):
        ET.SubElement(wanted, "AllowedMethod").text = method
    ET.SubElement(wanted, "MaxAgeSeconds").text = "300"
    existing = next((rule for rule in result if rule.findtext("ID") == CORS_ID), None)
    if existing is None:
        if len(result) >= 100:
            raise RuntimeError("Shared bucket has no free CORS rule slot.")
        result.append(wanted)
    elif cors_rule_signature(existing) != cors_rule_signature(wanted):
        raise RuntimeError("Conflicting browser exercise CORS rule; no configuration changed.")
    return result


class BucketConfig:
    def __init__(self, token, opener=None):
        if not token:
            raise RuntimeError("Missing short-lived Yandex IAM token.")
        self.token = token
        self.opener = opener or build_opener(NoRedirect())

    def request(self, method, kind, body=None):
        if kind not in ("policy", "cors"):
            raise ValueError("Unsupported bucket configuration")
        headers = {"Authorization": "Bearer " + self.token}
        if body is not None:
            if len(body) > LIMIT:
                raise RuntimeError("Bucket configuration exceeds safe size limit.")
            headers["Content-Type"] = "application/json" if kind == "policy" else "application/xml"
            headers["Content-MD5"] = base64.b64encode(hashlib.md5(body, usedforsecurity=False).digest()).decode()
        req = Request(YANDEX.rstrip("/") + "?" + kind, method=method, headers=headers, data=body)
        try:
            with self.opener.open(req, timeout=45) as response:
                raw = response.read(LIMIT + 1)
                if len(raw) > LIMIT:
                    raise RuntimeError("Bucket configuration exceeds safe size limit.")
                return raw
        except HTTPError as error:
            with error:
                if method == "GET" and kind == "cors" and error.code == 404:
                    try:
                        root = ET.fromstring(error.read(LIMIT))
                        for element in root.iter():
                            element.tag = element.tag.removeprefix(S3_NS)
                        if root.tag == "Error" and root.findtext("Code") == "NoSuchCORSConfiguration":
                            return None
                    except ET.ParseError:
                        pass
                raise RuntimeError(f"Bucket {kind} {method}: HTTP {error.code}; check existing service account permissions.") from None
        except (URLError, OSError, IncompleteRead):
            raise RuntimeError(f"Bucket {kind} {method}: response unavailable.") from None

    def read(self):
        return decode_policy(self.request("GET", "policy")), decode_cors(self.request("GET", "cors"))

    def write(self, kind, body):
        # Do not retry an uncertain configuration PUT against a potentially changed baseline.
        self.request("PUT", kind, body)


def signatures(state):
    return policy_signature(state[0]), cors_signature(state[1])


def configure(api, sa):
    original = api.read()
    desired = (merge_policy(original[0], sa), merge_cors(original[1]))
    # Validate both target documents before any write.
    bodies = (json.dumps(desired[0], separators=(",", ":")).encode(),
              ET.tostring(desired[1], encoding="utf-8", xml_declaration=True))
    if any(len(body) > LIMIT for body in bodies):
        raise RuntimeError("Bucket configuration exceeds safe size limit.")
    expected = original
    for index, kind in enumerate(("policy", "cors")):
        if signatures(api.read()) != signatures(expected):
            raise RuntimeError("Shared bucket configuration changed concurrently; refusing further writes.")
        if signatures(expected)[index] == signatures(desired)[index]:
            continue
        target = list(expected)
        target[index] = desired[index]
        # Verify even when the response is ambiguous; never restore a stale policy.
        try:
            api.write(kind, bodies[index])
        except RuntimeError:
            if signatures(api.read()) != signatures(target):
                raise
        if signatures(api.read()) != signatures(target):
            raise RuntimeError(f"Bucket {kind} failed complete readback; refusing publication.")
        expected = tuple(target)
        print(f"Verified browser exercise {kind} update; existing rules preserved.", flush=True)
    if signatures(api.read()) != signatures(desired):
        raise RuntimeError("Bucket configuration failed final readback; refusing publication.")
    print("Verified browser exercise bucket policy and CORS.", flush=True)


if __name__ == "__main__":
    configure(BucketConfig(os.environ.get("YC_IAM_TOKEN")), os.environ.get("YC_DEPLOY_SA_ID"))
