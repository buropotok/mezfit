# Mezfit independent web entry

The owner selected the existing repository's single GitHub Pages site as the
public entry at `https://mezfit.ru/` on 2026-11-30. The application remains
on `https://mezfit.online/` in Yandex Cloud. The retired GIF review page and
its artifact are not part of this deployment.

The entry page is an independent static build without the main SPA,
React/Konsta runtime, Dexie, account store, Telegram SDK, service worker,
external font CDN, credentials, or analytics. This preserves the already
approved independent diagnostic boundary, using the documented semantic type
sizes and capsule actions. Both web origins use the same local logo, Liquid
Popover geometry and Liquid Convex material tokens.

## URL and network contract

| Entry | Destination after successful connection |
| --- | --- |
| `https://mezfit.ru/` | `https://mezfit.online/` |
| `https://mezfit.ru/?invite=TOKEN` with a 43-character web invitation token | `https://mezfit.online/invite#TOKEN` |
| `https://mezfit.ru/?invite=Ab7xK9` | `https://mezfit.online/invite/Ab7xK9` |

Only one nonempty invitation token of 1–128 ASCII letters, digits,
underscores or hyphens is allowed. Malformed/duplicate tokens display an
error, not an automatic redirect. The destination origin is fixed; no
arbitrary redirect target or other query parameter is forwarded. This
contract only transports future web invitations. The SPA and backend must
implement web invite validation, registration/login and authorized membership
acceptance separately. No existing Telegram invitation flow is changed.

The browser sends a credentialless CORS GET to
`https://mezfit.online/health`, without forwarding the invitation or
referrer. Only HTTP 200 and exact text `mezfit-entry-ok-v1` permit automatic
navigation. Redirects, opaque responses, SPA fallback, CORS errors,
connection failure or timeout never count as a successful probe.

The public marker is an exact static response on the existing Yandex API
Gateway (no database or function call). It has no user data or permissions;
`Access-Control-Allow-Origin: *` intentionally permits the technical Pages
origin as well as the custom domain, without credentials. It verifies
Gateway connectivity, not authentication, SPA health, Dexie availability
or end-to-end business readiness.

On failure the page suggests disabling VPN if enabled; it does not detect
VPN or IP location. It retries 4 seconds after a failed attempt while visible,
immediately on returning to the foreground or the browser's online event,
and on manual retry. A probe times out after 6.5 seconds; overlapping and stale
requests are suppressed. Navigation uses the fixed destination and replaces
the entry history record. A manual direct link retains the invitation; if
JavaScript is disabled, the root link cannot preserve an invite.

## Deployment and custom domain

The existing trusted-main Yandex release adds the exact marker route, preserving
the reviewed Gateway contract and checking readback. The independent Pages
workflow `deploy-mezfit-entry.yml` builds and publishes the standalone HTML entry
and its local assets at the root after a successful current-main Yandex release and a read-only
live marker check. The repository owner may also dispatch it on current main.
No cloud or DNS operation is executed by a PR.

1. Merge the reviewed PR after CI, then verify the Yandex release and Pages
   publication workflows succeeded. Before domain cutover, open the technical
   site `https://buropotok.github.io/mezfit/` and check connectivity behavior.
2. Keep the existing repository Pages source set to GitHub Actions. The
   owner confirmed domain verification in GitHub and changed the REG.RU
   nameservers to `ns1.reg.ru` and `ns2.reg.ru`; retain the verification TXT.
3. In repository Settings → Pages set custom domain `mezfit.ru`. Set REG.RU
   apex A records to GitHub Pages addresses, remove conflicting old web
   records, and enable HTTPS after issuance. Do not change `mezfit.online`.
   Confirm addresses against GitHub's official custom-domain documentation.
   Custom-domain configuration is performed in Pages settings, not by
   an Actions-generated CNAME file.
4. Check whether `mezfit.ru` remains attached to the Yandex Gateway. Its
   existing managed certificate can later stop renewing after DNS cutover;
   the guarded Yandex operator rejects invalid attachments. If attached,
   schedule a separate owner-approved exact detachment that preserves
   `mezfit.online` and all existing routes. No detachment or certificate
   deletion is authorized or executed by this slice.

## Acceptance and scope

Check Android Chrome, iOS Safari and embedded messenger browsers, with
and without VPN (including BlackTemple/BlancVPN), switching VPN and
returning to the page, normal entry, invitation preservation, invalid invite,
503/fallback/timeout, manual retry and automatic retry. Confirm no credentials
or Telegram request is sent by the entry page. In a messenger browser that
cannot survive the VPN switch, use its "open in browser" menu with the full
entry URL. Real network accessibility is not established by unit tests.

On `mezfit.online`, the static entry owns session verification, sign-in and
registration before React loads. It uses the existing same-origin session and
password API. The compiled React application starts after receiving a verified
password identity. Telegram Mini App launches use their existing SDK and app
entry. For a public commercial launch, confirm GitHub
Pages hosting policy suitability or move the independent static entry to
a suitable host.

Node source checks run in PR CI via
`node --test tools/mezfit-access-page/check-access.mjs`; Yandex operator
contracts run in the existing Python CI. The author does not run local
tests/typecheck/build before PR creation.
