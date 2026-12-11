"""Check the live same-origin auth routes without creating an account."""

import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener

from web_hosting import NoRedirect, WebHostingError

ORIGIN = "https://mezfit.online"


def expect_contract(opener, path, status, value, *, post=False, origin=ORIGIN, request_origin=None, android=False):
    headers = {"Content-Type": "application/json"}
    if android:
        headers["X-Mezfit-Client"] = "android"
    if request_origin or not android:
        headers["Origin"] = request_origin or origin
    request = Request(origin + path, method="POST" if post else "GET", data=b"{}" if post else None,
                      headers=headers)
    try:
        try:
            response = opener.open(request, timeout=20)
        except HTTPError as exc:
            response = exc
        with response:
            actual_status = response.getcode()
            raw = response.read(4096)
    except (URLError, OSError, ValueError) as exc:
        raise WebHostingError(f"{path}: browser smoke invalid response ({type(exc).__name__}).") from None
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        raise WebHostingError(f"{path}: HTTP {actual_status} without a valid JSON smoke contract.") from None
    if actual_status != status or body != value:
        raise WebHostingError(f"{path}: browser smoke expected HTTP {status} and its error contract, got HTTP {actual_status}.")
    print(f"{path}: verified HTTP {status} and response contract.", flush=True)


def main():
    opener = build_opener(NoRedirect())
    enabled = os.environ.get("MEZFIT_PASSWORD_AUTH_ENABLED") == "true"
    expect_contract(opener, "/auth/password/register", 400 if enabled else 404,
                    {"error": {"code": "INVALID_REGISTRATION" if enabled else "PASSWORD_AUTH_DISABLED"}}, post=True)
    expect_contract(opener, "/auth/password/login", 400 if enabled else 404,
                    {"error": "INVALID_REQUEST" if enabled else "NOT_FOUND"}, post=True)
    expect_contract(opener, "/auth/password/login", 400 if enabled else 404,
                    {"error": "INVALID_REQUEST" if enabled else "NOT_FOUND"}, post=True, android=True)
    expect_contract(opener, "/auth/session", 403, {"error": "ORIGIN_MISMATCH"},
                    android=True, request_origin="https://localhost")
    expect_contract(opener, "/api/dexie-cloud/tokens", 401,
                    {"error": {"code": "UNAUTHORIZED", "message": "Browser authentication required"}},
                    post=True, android=True)
    for path in ("/auth/start", "/auth/callback"):
        expect_contract(opener, path, 410, {"error": "TELEGRAM_BROWSER_LOGIN_RETIRED"})
        # Popup POSTs share the same exact routes in the current production Gateway.
        expect_contract(opener, path, 410, {"error": "TELEGRAM_BROWSER_LOGIN_RETIRED"}, post=True)
    expect_contract(opener, "/auth/session", 401, {"authenticated": False})
    expect_contract(opener, "/api/dexie-cloud/tokens", 401,
                    {"error": {"code": "UNAUTHORIZED", "message": "Browser authentication required"}}, post=True)
    if os.environ.get("VITE_DISCUSSION_BROWSER_MEDIA_ENABLED") == "true":
        expect_contract(opener, "/api/discussion-media/browser", 401,
                        {"error": {"code": "UNAUTHORIZED", "message": "Browser authentication required"}}, post=True)
        expect_contract(opener, "/api/discussion-media/browser", 401,
                        {"error": {"code": "UNAUTHORIZED", "message": "Browser authentication required"}},
                        post=True, android=True)
    elif os.environ.get("BROWSER_MEDIA_ROLLBACK") == "true":
        expect_contract(opener, "/api/discussion-media/browser", 503, {"error": "backend_not_migrated"}, post=True)


if __name__ == "__main__":
    try:
        main()
    except WebHostingError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
