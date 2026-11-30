"""Verify the public credentialless entry probe; never authenticate or mutate."""
from urllib.error import URLError
from urllib.request import Request, build_opener

from web_hosting import ENTRY_HEALTH_MARKER, ENTRY_HEALTH_PATH, NoRedirect, WebHostingError


def verify_entry_health(opener):
    request = Request("https://mezfit.online" + ENTRY_HEALTH_PATH, headers={
        "Origin": "https://mezfit.ru",
        "Accept": "text/plain",
    })
    try:
        with opener.open(request, timeout=15) as response:
            if (response.getcode() != 200
                    or response.headers.get("Access-Control-Allow-Origin") != "*"
                    or response.headers.get("Access-Control-Allow-Credentials") is not None
                    or response.headers.get("Cache-Control") != "no-store"
                    or response.headers.get("Content-Type", "").split(";")[0].strip().lower() != "text/plain"
                    or response.read(128) != ENTRY_HEALTH_MARKER.encode("ascii")):
                raise WebHostingError("Entry connectivity marker differs from its public contract.")
    except (URLError, OSError, ValueError) as error:
        raise WebHostingError(f"Entry connectivity marker unavailable ({type(error).__name__}).") from None
    print("Public entry connectivity marker verified.", flush=True)


if __name__ == "__main__":
    try:
        verify_entry_health(build_opener(NoRedirect()))
    except WebHostingError as error:
        raise SystemExit(str(error))
