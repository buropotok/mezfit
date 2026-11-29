"""Verify the synthetic media object from the release runner's network.

The private Cloud Function returns short-lived fixture tickets to its IAM
caller. Never print a ticket, include it in exceptions, or expose it in CI state.
"""

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from hashlib import sha256
from http.client import HTTPException
import re
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit, urlunsplit
from urllib.request import Request
from xml.etree import ElementTree

from web_hosting import WebHostingError

PNG = b"\x89PNG\r\n\x1a\n"
SIGNED_HEADERS = "content-length;content-type;host;if-none-match"


def fixture_ticket(value, host, path):
    if not isinstance(value, str) or not value or len(value) > 4096 or any(char.isspace() for char in value):
        raise WebHostingError("Invalid storage fixture ticket.")
    try:
        url = urlsplit(value)
        params = parse_qs(url.query)
    except ValueError:
        raise WebHostingError("Invalid storage fixture ticket.") from None
    signature = params.get("X-Amz-Signature", [""])
    if (url.scheme != "https" or url.netloc != host or url.path != path or url.fragment
            or params.get("X-Amz-SignedHeaders") != [SIGNED_HEADERS]
            or len(signature) != 1 or not re.fullmatch(r"[a-f0-9]{64}", signature[0])):
        raise WebHostingError("Invalid storage fixture ticket origin, key or signature parameters.")
    return value, urlunsplit((url.scheme, host, path, "", ""))


def safe_transport_code(error):
    reason = getattr(error, "reason", error)
    code = getattr(reason, "errno", None)
    name = type(reason).__name__
    # Reason strings from urllib can include full URLs.
    return f"{name}/{code}" if isinstance(code, int) else name


@contextmanager
def response(opener, url, label, method="GET", headers=None, body=None):
    try:
        request = Request(url, data=body, headers=headers or {}, method=method)
        try:
            result = opener.open(request, timeout=12)
        except HTTPError as error:
            result = error
        with result:
            yield result
    except (URLError, OSError, HTTPException, ValueError) as error:
        raise WebHostingError(f"{label}: transport {safe_transport_code(error)}.") from None


def header_set(result, name):
    return {value.strip().lower() for value in result.headers.get(name, "").split(",")}


def preflight(opener, url, origin, method, headers, label):
    with response(opener, url, label, "OPTIONS", {
        "Origin": origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": ", ".join(headers),
    }) as result:
        allowed = header_set(result, "Access-Control-Allow-Headers")
        if (not 200 <= result.status < 300 or result.headers.get("Access-Control-Allow-Origin") != origin
                or method.lower() not in header_set(result, "Access-Control-Allow-Methods")
                or ("*" not in allowed and not set(headers) <= allowed)):
            raise WebHostingError(f"{label}: CORS preflight HTTP {result.status}; origin, method or headers did not match.")


def r2_anonymous_read_denied(result):
    if result.status in (401, 403):
        return True
    if result.status != 400:
        return False
    try:
        error = ElementTree.fromstring(result.read(1024))
    except ElementTree.ParseError:
        return False
    return (error.tag == "Error" and error.findtext("Code") == "InvalidArgument"
            and error.findtext("Message") == "Authorization")


def verify_provider(opener, ticket, object_url, provider, fixture, origins, *, public):
    for origin in origins:
        preflight(opener, ticket, origin, "PUT", ("content-type", "if-none-match"), f"{provider} {origin} PUT")
        preflight(opener, object_url, origin, "GET", ("range",), f"{provider} {origin} Range")
    with response(opener, ticket, f"{provider} conditional PUT", "PUT", {
        "Origin": origins[0], "Content-Type": "image/png", "If-None-Match": "*",
    }, fixture) as result:
        if not (200 <= result.status < 300 or result.status == 412):
            raise WebHostingError(f"{provider} conditional PUT: HTTP {result.status}.")
    if not public:
        with response(opener, object_url, f"{provider} anonymous GET") as result:
            if not r2_anonymous_read_denied(result):
                raise WebHostingError(f"{provider} anonymous GET: expected denial, got HTTP {result.status}.")
        return
    end = len(fixture) - 2
    for origin in origins:
        label = f"{provider} {origin} Range readback"
        with response(opener, object_url, label, headers={"Origin": origin, "Range": f"bytes=0-{end}"}) as result:
            if (result.status != 206 or result.headers.get("Content-Range") != f"bytes 0-{end}/{len(fixture)}"
                    or result.headers.get("Access-Control-Allow-Origin") != origin
                    or not {"content-range", "accept-ranges"} <= header_set(result, "Access-Control-Expose-Headers")
                    or result.read(len(fixture)) != fixture[:-1]):
                raise WebHostingError(f"{label}: unexpected HTTP {result.status}, CORS headers or fixture bytes.")


def verify_storage(opener, tickets, public_key, account, origins):
    try:
        encoded = tickets.get("fixture")
        if not isinstance(encoded, str) or len(encoded) > 344:
            raise ValueError()
        fixture = base64.b64decode(encoded, validate=True)
        if not fixture.startswith(PNG) or len(fixture) <= len(PNG):
            raise ValueError()
    except ValueError:
        raise WebHostingError("Invalid synthetic storage fixture.") from None
    if not re.fullmatch(r"[a-f0-9]{32}", account):
        raise WebHostingError("Invalid R2 account identifier.")
    sender = sha256(b"tg:9007199254740991").hexdigest()
    key_id = sha256(f"mezfit-infrastructure-media-probe-v1:{public_key}".encode("ascii")).hexdigest()
    key = f"/mvp-media/{sender}/{key_id}"
    yandex = fixture_ticket(tickets.get("yandexPut"), "storage.yandexcloud.net", "/mezfit-comm-poc-20261106" + key)
    r2 = fixture_ticket(tickets.get("r2Put"), f"mezfit-discussion-media.{account}.r2.cloudflarestorage.com", key)
    with ThreadPoolExecutor(max_workers=2) as pool:
        checks = [
            pool.submit(verify_provider, opener, *ticket, provider, fixture, origins, public=public)
            for ticket, provider, public in ((yandex, "Yandex", True), (r2, "R2", False))
        ]
        errors = [error for task in checks if (error := task.exception()) is not None]
    if any(not isinstance(error, WebHostingError) for error in errors):
        raise WebHostingError("Unexpected storage fixture verification error.") from None
    if errors:
        raise WebHostingError(" ".join(str(error) for error in errors))
