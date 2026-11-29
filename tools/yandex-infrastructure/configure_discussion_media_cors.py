"""Add only missing exact-origin discussion media CORS rules in Yandex."""

from functools import partial
import os
from pathlib import Path
import sys
from urllib.request import build_opener
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "exercises"))
from configure_browser_exercise_bucket import BucketConfig, cors_signature, decode_cors

from browser_discussion_media import ORIGINS, require_owner
from deploy_account_replica import gateway_state
from deploy_browser_auth import request_api
from web_hosting import NoRedirect, WebHostingError, verified_gateway_domains

METHODS = {"PUT", "GET", "HEAD"}
HEADERS = {"content-type", "if-none-match", "range"}
EXPOSED = {"content-range", "accept-ranges", "etag"}


def values(rule, field):
    return {item.text.lower() for item in rule.findall(field)}


def origin_covers(root, origin):
    for method in METHODS:
        requested = HEADERS - ({"range"} if method == "PUT" else {"content-type", "if-none-match"})
        matching = next((rule for rule in root
                         if origin in values(rule, "AllowedOrigin")
                         and method.lower() in values(rule, "AllowedMethod")
                         and (requested <= values(rule, "AllowedHeader") or "*" in values(rule, "AllowedHeader"))), None)
        if matching is None or not EXPOSED <= values(matching, "ExposeHeader"):
            return False
    return True


def plan(root, origins):
    missing = [origin for origin in origins if not origin_covers(root, origin)]
    if not missing:
        return None
    wanted = ET.Element("CORSRule")
    ET.SubElement(wanted, "ID").text = "MezfitBrowserDiscussionMedia"
    for field, entries in (
        ("AllowedOrigin", origins), ("AllowedMethod", sorted(METHODS)),
        ("AllowedHeader", sorted(HEADERS)), ("ExposeHeader", sorted(EXPOSED)), ("MaxAgeSeconds", ["300"]),
    ):
        for entry in entries:
            ET.SubElement(wanted, field).text = entry
    if any(rule.findtext("ID") == wanted.findtext("ID") for rule in root) or len(root) >= 100:
        raise WebHostingError("Yandex media CORS has a conflicting managed rule or no free slot.")
    return wanted


def main():
    require_owner("enable")
    token, folder = os.environ["YC_IAM_TOKEN"], os.environ["YC_FOLDER_ID"]
    api = partial(request_api, build_opener(NoRedirect()), token)
    gateway, _ = gateway_state(api, folder)
    domains = verified_gateway_domains(gateway, folder, api)
    if "mezfit.online" not in domains or not set(domains) <= {"mezfit.online", "mezfit.ru"}:
        raise WebHostingError("Unexpected browser Gateway domain configuration.")
    origins = ORIGINS
    bucket = BucketConfig(token)
    before = decode_cors(bucket.request("GET", "cors"))
    wanted = plan(before, origins)
    if wanted is not None:
        if cors_signature(decode_cors(bucket.request("GET", "cors"))) != cors_signature(before):
            raise WebHostingError("Yandex media CORS changed concurrently.")
        before.insert(0, wanted)
        bucket.write("cors", ET.tostring(before, encoding="utf-8", xml_declaration=True))
        after = decode_cors(bucket.request("GET", "cors"))
        if cors_signature(after) != cors_signature(before) or plan(after, origins):
            raise WebHostingError("Yandex media CORS failed exact readback.")
    print("Yandex discussion bucket has the required browser media CORS.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, WebHostingError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
