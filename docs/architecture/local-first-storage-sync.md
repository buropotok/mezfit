# Mezfit Local-First Storage and Synchronization Architecture

**Status:** Approved target architecture for pre-MVP; implementation migration pending
**Scope:** Telegram Mini App local persistence, domain repositories, Dexie Cloud synchronization, access isolation, privileged Cloudflare Worker operations
**Goal:** instant offline-capable interaction with one authoritative shared cloud database and no custom synchronization engine.

## 1. Canonical architecture

Normal reads and edits:

    React Coach / Client UI
             ↓
    Typed domain repositories / application services
             ↓
    Dexie.js / IndexedDB (local working subset)
             ↕
    Dexie Cloud Addon
             ↕
    Dexie Cloud (one authoritative business database)

Privileged control operations only:

    Telegram Mini App → typed API client → Cloudflare Worker → Dexie Cloud
                                           ├─ verify Telegram initData
                                           ├─ custom auth/token exchange
                                           ├─ invitation and membership administration
                                           └─ other explicitly server-confirmed operations

The app never receives privileged Dexie Cloud credentials or Telegram bot secrets. The Worker is not the transport for ordinary domain CRUD or synchronization. Dexie Cloud is managed infrastructure; no second Dexie Cloud Worker is deployed.

Cloudflare may still host the application and store exercise GIF media in R2. The eight public exercise-category WebP/SVG illustrations are a separate exception: publish them once through the protected Dexie Cloud Blob operator into a public realm table, and render only locally synchronized Blob values from IndexedDB, never Cloudflare media URLs. **Telegram contact avatars are the explicit exception:** the two optimized JPEG versions reside in the authenticated Dexie Cloud blob service, referenced by relationship-scoped `contactProfiles` along with version metadata and resolved by the Addon into authorized IndexedDB subsets; avatar reads do not depend on R2 or D1. Cloudflare D1 is not a second business database. There is one Dexie Cloud environment for pre-MVP; staging and migration of test users are not required.

**FitnessProgramer («База 2»):** Dexie Cloud publishes the exercise definitions, categories and stable GIF identifiers. Exercise GIFs and first-frame WebP previews share immutable keys under `exercises/base2/v1/` in Yandex Object Storage (`mezfit-comm-poc-20261106`) and Cloudflare R2 (`mezfit`). The Mini App reads cached media locally, then tries Yandex and falls back to the exercise-media Worker route for R2. The catalogue, category navigation, search and exercise selection become available as soon as the definitions are local. Media downloads run independently. See the [Base 2 publication procedure](../operations/fitnessprogramer-base-2.md).

**Browser public exercise media (2026-11-29 owner decision):** Browser sessions read public Base 1 and Base 2 media directly from Yandex Object Storage, without a Worker fallback. Base 1 is published from the pinned GitHub dataset to `exercises/base1/<revision>/<id>.gif`; Base 2 keeps its existing content-addressed GIF/WebP keys and local cache. Resolve physical URLs only at the read boundary; canonical catalogue and PLAN/FACT references remain unchanged. The Mini App retains its existing media transports. The owner-confirmed, main-only media publication workflow also installs only the missing Base 1 prefix policy rules and browser GET/HEAD CORS rule, preserving existing bucket settings and requiring full policy/CORS readback before publishing. See [browser media rollout](../operations/browser-exercise-media.md). Private media and discussion authorization remain unchanged.

**Communications target (COMM-09 dual-upload exception, 2026-11-15):**
[communications.md](communications.md), based on
[issue #636](https://github.com/buropotok/mezfit/issues/636), governs contextual
discussions. Text, anchors, messages and media metadata remain in typed local
repositories and Dexie Cloud Addon under personal/relationship realms. The
existing Yandex Cloud Function continues to authenticate Telegram initData
and issue write-once signed PUT URLs for the canonical Yandex media object;
readers prefer permanent public random-key Yandex GET URLs and, after
the 2026-11-16 second iteration, request a private short-lived R2 GET on
Yandex read failure, authorized by live Dexie Cloud realm membership and
published attachment identity. In the
owner-approved first dual-upload iteration, the same file/key is also uploaded
directly by the device to a dedicated private Cloudflare R2 bucket
`mezfit-discussion-media`, using a short-lived Worker-issued PUT signature.
The Worker verifies Telegram identity, validates upload parameters and checks
retries by HEAD via `R2_BINDING_DISCUSSION_MEDIA`. Signed credentials stay
server-side; no extra business database, sync engine, Dexie Cloud ACL or schema
is introduced. This is an explicit, *media transport only* exception to the
previous prohibition on Worker/R2 discussion uploads. The owner confirmed
all current MVP users are testers and removed the per-user allowlist. The
Worker permits sign/verify only after valid Telegram initData authentication
and strict upload-parameter validation. For R2-only uploads the Yandex playback link remains invalid,
but authorized recipients can request a signed R2 GET (native Range for
video/audio) without exposing a public R2 read endpoint. The Worker uses
the existing read-only Dexie Cloud service account and independently checks
Telegram identity, relationship membership and the exact ready attachment;
denied/unsynced cloud access fails closed. Existing `mezfit` GIF bucket, category artwork,
Dexie avatars and Yandex Function remain unchanged. Cold Mini App/bootstrap/auth without VPN
and Telegram iOS/Android video Range behavior remain unverified gates.

**COMM-09 photo variants (2026-11-20):** [The photo contract](communications.md#comm-09--два-варианта-новых-фото)
extends the object layout for new photos. One synchronized attachment carries
Full and Preview metadata. The local recovery store retains original bytes until
publication and confirmation of both objects in the required providers. By
default Yandex is tried first and R2 is attempted only after a Yandex upload
failure. Either complete copy releases the original after publication. Both
copies are required for cleanup when chat backup is enabled in device settings.
Previously queued R2 backup copies pause while off. Authorized remote reads
fall back to R2 after a Yandex read failure in both modes. The durable local
read cache stores Preview.
Existing realms and Dexie Cloud Addon continue to own message access and metadata
synchronization.

**COMM-09 video variants (2026-11-21):** The two-object protocol also covers
ordinary video and video notes. The client prepares ordinary video before
storing the final Full and Preview in the account-local recovery store.
Published ordinary videos cache Preview and open Full on demand. Their Full
stays in IndexedDB only while needed for upload recovery. Video notes use the
result of recording and trimming as Full. Sent notes retain Full in the local
media cache after upload recovery completes. Opening a chat downloads missing
Full files of received notes in the background and caches complete responses.
Dexie Cloud synchronizes one attachment with both sets of metadata.

**COMM-04 repository foundation:** [discussions-repository.md](discussions-repository.md)
defines local text/reply/edit/delete/read-state, private drafts and Addon-owned sync.
COMM-06 (2026-11-07) registers v15/v16/v17 on the normal account lifecycle, without a
build flag or manual activation. One entity/pair opens one canonical conversation;
legacy threads are projected without moving messages. Free discussions use individual
thread IDs and the same authorized relationship realm. Production Apply
42261608617 verifies configuration only; real-account/multi-device acceptance
remains unverified. No second schema/ACL Apply is introduced.

**Rollout boundary:** The repository currently contains D1-backed code and custom sync design. This document specifies the target; documentation alone does not migrate the running application. Replace obsolete runtime paths in focused implementation PRs, rather than silently maintaining two active authorities.

## 2. Repository boundary

React components never import Dexie, Dexie Cloud Addon, IndexedDB, or cloud REST clients directly. They use typed domain repositories/application services. Keep the local persistence adapter replaceable for future native ports.

The established HTTP API client remains for privileged Worker operations only. Domain reads, edits, and local analytics do not await REST. Local transactions commit first; Dexie Cloud Addon synchronizes in the background.

## 3. Data visibility and realms

Dexie Cloud holds all users' business data, but each device synchronizes only records permitted by server-enforced realm membership and permissions.

- Personal user realm: profile/private preferences and personal data.
- Personal coach realm: coach-only exercises, favourites, private notes and reusable invitation metadata (Worker-only validation of invitation tokens).
- Shared realm **per coach-client relationship**: assigned programs, phases, days, exercises, sets, calendar occurrences, workout sessions and FACT history.
- Public realm: approved global exercise catalogue.

A coach is a member of each of their relationship realms and sees all their clients. A client is a member only of their own relationship realms and never sees another client's data. A client may have more than one coach; each relationship is isolated.

Each shared child record has its own appropriate `realmId`; referencing a parent does not inherit permissions. The user/coach-client relationship identity must remain stable. Membership, role, record owner defaults and table permissions must be explicitly checked against the installed Dexie Cloud version; UI hiding is never authorization.

**Exercise references:** A client must have access to exercise definitions used in assigned programs and historical FACT. Use a stable, accessible shared snapshot/reference of needed coach-private exercise metadata, rather than exposing the coach's whole private catalogue or breaking historical records when a catalogue entry changes.

## 4. Domain storage and stable IDs

Expected persistent domains:

    users, coach_clients
    exercise_definitions, exercise_definition_overrides, exercise_favourites
    training_plans, program_phases, program_days, program_exercises, program_sets
    workout_occurrences
    workout_sessions, session_exercises, session_sets

Use stable client-generated string IDs for offline-created objects and their references. Legacy numeric D1 `serverId` values are not part of the target domain identity contract. Preserve relational integrity, ordering, deletion/archive semantics and atomic local mutations.

Do not carry forward `sync_scopes`, `sync_remote_state`, custom server revisions, change-feed cursors, request replay or shadow synchronization metadata. Dexie Cloud Addon owns replication, retries and its supported conflict behavior. Do not implement a parallel SyncEngine.

## 5. Local-first and offline behavior

Client mode keeps the client's permitted working data locally. Coach mode keeps data for all the coach's permitted clients locally, including historical sessions needed for Previous/Plan/Fact and analytics. The following work from already-synchronized IndexedDB data without waiting for network:

- client directory and calendar;
- exercise catalogue;
- assigned and authored programs;
- workout/session history;
- local analytics and charts.

Initial sign-in, new realm membership and initial hydration require connectivity. Previously synchronized data remains locally readable offline subject to session/account security policy. Show synchronization and offline status honestly; do not claim remote persistence until confirmed. Exercise/video media blobs have a separate cache policy; local records hold metadata/URLs rather than permanent copies of all videos. Telegram avatar JPEGs instead live in Dexie Cloud Blob Storage, with two optimized references per contact: **small** (up to 50,000 bytes, at most 128 px) as the default for all compact surfaces, and **large** (up to 245,000 bytes, at most 512 px) for explicit detail views. The signed user's Worker synchronizes these via realm-scoped `contactProfiles`; neither original Telegram images nor avatar variants are stored in R2 or D1. **Current Mini App refresh:** the Worker authenticates the user and fetches only the original Telegram JPEG (Bot API secrets remain server-side), JavaScript Canvas in the WebView produces both bounded JPEG versions, then a privileged Worker endpoint validates the JPEG envelope and pixel/byte bounds, current Telegram photo version and relationship authorization before uploading the already-compressed bytes to Dexie Cloud. The original JPEG is not downloaded again when all authorized cloud profiles already have complete variants of the current version. A separate, explicitly user-triggered **read-only Telegram source diagnostic** bypasses that skip, fetches the signed account's current Bot API JPEG and reports only whether its source version matches the authorized cloud contact profiles. The image is previewed transiently in the WebView and is never written by the diagnostic to Dexie Cloud, R2, D1 or persistent caches; no Telegram file IDs, image versions or token-bearing URLs are displayed. If Telegram photo retrieval fails transiently, metadata-only profile synchronization continues without modifying the last good avatar. The Worker does not process or resize images in this main client path. Legacy server compression remains temporarily for older callers; it must not be used by the current Mini App. Browser-only compression does not imply a backend-free Telegram Bot API or privileged Dexie Cloud write. Legacy one-size Dexie blobs remain readable until a verified refresh replaces them.

A local mutation changes the smallest relevant records/fields in one Dexie transaction and updates the UI immediately. Never replace a stale whole-workout snapshot to update one set. On reconnection, Dexie Cloud Addon handles synchronization. Where edits to the same field conflict, use the documented Dexie Cloud behavior; do not promise that both competing values are preserved.

### Calendar acceptance invariant

Creating, saving, reopening, editing, moving, resizing and cancelling a scheduled
workout commit to local Dexie without HTTP or an awaited cloud push. Saving
changes `publicationStatus` on the already persisted `workoutOccurrences` row. Addon owns
background replication. A sync error or offline state never freezes local edits.
Opening a saved workout is a read. Prescription/content edits set publication status
to draft; date/time changes preserve it. Drafts use the same synchronized occurrence
records as published workouts. Client projections hide coach drafts by business
status, including detail reads. Physical replication is never conditional on status.
A capsule reports synchronization independently from the content's draft status.
**Unified client sync presentation (2026-11-16):** Project Dexie Cloud Addon
`syncState.phase` across discussions, programs, workouts, FACT, profiles and
calendar: `pushing`/`pulling` → «Синхронизация»;
`in-sync` → «Синхронизировано»; explicit error → «Ошибка»;
initial/not-in-sync and other unconfirmed idle states → «Локально».
The separate Addon transport `status: offline` is not a network verdict and
MUST NOT decide user-facing sync status or block explicit awaited pushes;
real deployments can report `in-sync / offline` while data is exchanged.
Per-message read/delivery ticks and per-record confirmed revision remain
independently verified; a global `in-sync` phase never fabricates a record receipt.

The scoped protected calendar ACL operation grants ordinary scheduling writes;
Workout Start/session materialization remains a separate existing concern.

## 6. PLAN, FACT and workout lifecycle

**PLAN:** Coach exclusively authors and changes assigned **source programs**; server permissions must protect source tables. An accepted workout occurrence is a separate, self-contained PLAN snapshot and must not be revalidated against cloud template contents or status. The owner-approved 2026-11-20 rule allows an authorized Coach to edit an unstarted Client occurrence in either format and the athlete to edit their own unstarted **independent** occurrence even when sourced from a Coach program, from any entry point. Client edits never update source program PLAN, coached occurrence PLAN or frozen started/completed PLAN. Dexie Cloud grants the Client only the occurrence `plan` and `publishedPlan` fields under the protected rollout; local domain code validates the dynamic format/participant/lifecycle rules. Membership, role and realm isolation stay server-enforced; owner defaults must not bypass field restrictions.

**FACT:** Coach and client may both edit the shared workout FACT. The normal product workflow is sequential: coach records the completed sets/exercises, then asks the client to continue with **subsequent** sets/exercises. Deliberate alternating edits to the same set are not a supported MVP workflow. This handoff is a UX/business convention, not a privileged ownership-transfer operation. No per-session edit locks, leases, separate FACT realms, server-side editor handoff, trusted per-mutation audit log or custom conflict-resolution engine in pre-MVP. Rare accidental same-field conflicts are tolerated and resolved by standard Dexie Cloud behavior; they do not justify custom backend machinery.

**Workout Start:** Existing server-confirmed Start semantics materialize a consistent PLAN snapshot and change the workout lifecycle. Preserve this domain invariant when replacing D1: implement any required privileged atomic operation through a verified Dexie Cloud capability or a narrowly scoped Worker control operation. Do not assume multi-request REST calls are atomic. Do not silently switch to a non-atomic client-side sequence.

**Approved Coach ad-hoc exception:** The user explicitly approved atomic local
Dexie Start and completion with Addon replication for ad-hoc sessions only.
Use new `adHocSessions`, `adHocExercises`, `adHocSets` tables (`@id`), separate
from scheduled lifecycle tables. Relationship rows use `owner: realmId` as a
non-user sentinel; personal rows use the actor as owner. Coach may add rows and
update only the exact reviewed fields; Client is read-only on these new
relationship tables. Exercise/set deletion uses tombstones. Identity, realm,
owner, athlete, creator and parent keys are immutable. This supersedes the
server-confirmed Start rule above only for this slice. The separate Coach
planned-session exception below governs scheduled execution; other lifecycle
paths remain unchanged. The explicitly approved protected combined
additive-schema/Coach-ACL exception, exact overlay and live activation evidence
are specified in `adhoc-workout-sessions.md` and AGENTS.md §21. No live permission
validation is implied by this approval or by configuration readback.

**Approved Coach planned-session exception (2026-10-27):** The user approved
atomic local Dexie Start/completion for planned Coach workouts, extending the
ad-hoc exception above for this slice. Reuse its synchronized execution tables,
freeze the accepted occurrence PLAN on the execution header and atomically link
the same occurrence. Normal Coach lifecycle writes require only the exact reviewed
`status`/`workoutSessionId` field overlay; Client remains read-only on these
execution tables. Preserve source programs, immutable origin IDs and realm
boundaries. UI and repository reject later PLAN edits; FACT stays separate. Addon
owns synchronization; no HTTP or cloud push barrier participates in acceptance.
The protected operator and real-server validation requirements are documented in
`planned-workout-sessions.md` and AGENTS.md §21. This supersedes the older
server-confirmed scheduled Start requirement only for the Coach slice; other
scheduled lifecycle paths and existing FACT grants remain unchanged.

**Confirmed Coach format conversion (2026-10-29):** Independent scheduled
workouts may be started as independent only by their athlete. A different
athlete's authorized Coach must explicitly confirm coached execution. The
repository changes only the occurrence's format to coached and creates the
linked execution graph in the same local transaction, retaining all participant,
realm, PLAN and origin identities. Conflict or materialization failure rolls back
the conversion. The protected `coached-start` operator adds only Coach
`workoutOccurrences.format` update permission on the complete Client execution
profile; Client, source PLAN, FACT, schema and membership grants stay unchanged.
See `coached-workout-start.md` and AGENTS.md §21 for activation and readback.
This extends the scheduled Coach exception above only for this conversion.

**Client execution foundation (2026-10-28):** The first Client slice reuses the
Coach execution graph through an explicit Client repository context: atomic local
personal/published-occurrence Start, athlete FACT edits and linked completion.
The Client overlay changes only the reviewed execution add/update and occurrence
lifecycle fields; source PLAN, frozen snapshot, immutable identity and realm
boundaries remain protected. Sequential handoff uses normal Addon replication,
without a server ownership-transfer lock. The old Coach context and Client viewer
remain unchanged until UI integration. The protected workflow is prepared, not
executed by this slice; live activation and real-account authorization checks are
separate. See `client-workout-sessions.md` and AGENTS.md §21. This scoped Client
extension supersedes the prior read-only exception only after explicit adoption
and activation, without changing older operators or legacy runtime.

**Completion and status:** Keep occurrence/session lifecycle consistent. Derive display state from the linked local session where possible rather than writing duplicate optimistic statuses. Session FACT history must not mutate when later PLAN changes.

## 7. Telegram identity and invitations

Telegram `initData` is untrusted until verified by the Worker using the bot secret. Custom Dexie Cloud authentication/token exchange must bind the verified Telegram identity to the same stable cloud user ID on every device. Do not trust client-supplied user IDs or role claims.

Invitation links are reusable until revoked. Worker validates the invitation, verifies the actor, creates or reuses the relationship realm, and grants the minimum membership/role permissions through privileged Dexie Cloud APIs. Repeated acceptance by the same client must be idempotent; revoking a link blocks new joins but does not automatically delete existing relationships. A client cannot grant themselves access by inventing realm IDs.

Privileged REST endpoints require server-side authorization, input validation, safe error contracts and appropriate idempotency. Confirm exact API/role semantics with the chosen Dexie Cloud version before implementation; never assume arbitrary backend business transactions are automatically atomic.

The independent password-first web entry uses the same Dexie Cloud relationship realm and membership contracts through the private Yandex Browser Auth invitation route. [Web invitations](web-invitations.md) specifies the isolated invitation metadata and protected rollout.

### Structural authorization versus local business validation

Server authorization checks identity, realm/relationship boundaries and immutable
exercise access. Dynamic business eligibility is owned by the local domain at
operation acceptance: program/phase status, deletion/archive state, slot
availability and the submitted PLAN must not be checked against a possibly
older cloud copy. An accepted operation is not rejected, removed or rewritten
because dependent records arrive later or cloud business state differs. Source
records are provenance, not synchronization barriers. Self-contained snapshots
may arrive before their author-owned definitions, without granting private reads.
Payload shape/size and immutable idempotency identity remain protocol checks.
See AGENTS.md §10 for the mandatory rule; unrelated runtime is corrected in
separate scoped PRs.

## 8. Schema evolution and CI/CD

Keep Dexie schema versions and access-control configuration reviewable in the repository. Cloud permission configuration and client schema evolution are distinct operations; review compatibility before deployment. Use one Dexie Cloud business database in pre-MVP. The Cloudflare account hosts the app Worker `mezfit` and the independently deployed private Worker `mezfit-migration`. See [migration infrastructure](migration-infrastructure.md) for the backup intake path and its technical D1 state.

CI (PR): existing npm installation, tests, typecheck, build in GitHub Actions. CD (main): verified build and Cloudflare deployment with the public Dexie Cloud database URL; privileged credentials remain Worker/GitHub secrets. Remove D1 migration and database-binding steps when the runtime no longer uses D1, not in this documentation PR. No separate staging or automatic cloud permission push is required for pre-MVP.

## 9. Implementation sequencing

1. Verify custom Telegram auth/token exchange and Dexie Cloud realm/permission semantics with the chosen addon/server API.
2. Establish stable cloud IDs, shared realm schema, typed local repositories and permitted cloud access; confirm Coach/Client isolation.
3. Replace domain CRUD/synchronization with Dexie Cloud Addon in coherent vertical slices, retaining offline behavior.
4. Implement privileged invitations and server-confirmed lifecycle operations with explicit consistency guarantees.
5. Remove old SyncEngine, D1 domain API, D1 bindings/migrations from deployment and obsolete tests after the replacement is complete.

Tests must reflect actual product behavior, authorization boundaries, offline edits, reconnection, shared relationship access and PLAN/FACT permissions. Do not rewrite existing tests simply to make new code pass. Review test source before PR; CI executes tests/typecheck/build after PR creation.

## 10. Architectural invariant

    Normal product UI → domain repository → local IndexedDB
    Local IndexedDB ↔ Dexie Cloud Addon ↔ authorized subset of Dexie Cloud
    Privileged control → verified Cloudflare Worker → Dexie Cloud

No custom sync engine, second authoritative business database, server-enforced FACT single-writer mechanism, or multiple environments without a new product decision.

Calendar view context is independent from storage/access: the default coach timeline
shows personal/coached bookings. Independent planning selects that client timeline
until leaving or tapping the calendar tab; closing/publishing preserves the selection.

## Calendar cancellation and logical deletion (2026-10-28)

Cancellation retains a workout in a separate basket projection and releases its
calendar occupancy. Logical deletion writes `inactive: true` on the same
synchronized occurrence; it hides the record from the timeline, basket, program
projections, direct editor reads and Start, while preserving all data. Physical
DELETE remains forbidden. Both intents commit locally; Addon owns replication.
No historical rewrite or Restore UI is part of this slice. Existing cancelled
records, including formerly discarded test drafts, remain in the basket until
manually deactivated. The exact protected `inactive` grant and rollout are in
`calendar-cancellation.md` and AGENTS.md §21.


## Own user profile (PR 1)

Coach and Client share one private user profile. `UserProfileRepository` reads,
observes and atomically saves the eight `profile_*` Flex values for
`entityType=user`, `entityId=realmId=owner=actorUserId`. First entry and later
editing use the same Basics tab in `ProfileWorkspace`. A Client with no saved
profile is offered that tab once without blocking navigation. All editable fields
are optional; Telegram ID comes from authenticated identity. A failed local write is retryable; a successful local save does
not wait for cloud confirmation. PR 2 adds idempotent local publication of saved profile defaults to every confirmed
relationship realm as a typed publishedUser Flex target. Private saves do not wait
for that projection or cloud confirmation. A reactive status capsule distinguishes
local commit from an awaited Addon push acknowledgement. No schema, ACL or Worker
CRUD changes are included. Legacy `ClientIntake_*` values remain readable and are
upgraded without physical deletes. See [user-profile.md](user-profile.md).

## Relationship profile overrides (PR 3)

Coach edits in Contact / Basics commit a changed-field patch through
UserProfileRepository → FlexAttributesRepository → Dexie. The relationship's
override_* values resolve before published profile_* values; Client personal data
and future publication stay independent. Reset commits Flex null for one field.
Neither operation awaits or controls cloud transport. Existing shared-realm ACL
and visibility remain unchanged. There are no new tables, schema/role grants,
Worker endpoints or sync metadata. See user-profile.md.

COMM-06 local v17 adds only `[id+lastReadAt]` for conditional legacy read-state
updates. Cloud tables, fields and ACL stay unchanged; normal account opening
performs the IndexedDB upgrade.

**COMM-09 browser authorization extension (2026-11-29, implementation approval).**
The optional browser media broker uses the verified Browser Auth session and
the canonical Dexie subject, not a client-supplied identity. It sends a
server-only operation-bound delegation to the existing Yandex and R2 signers;
media bytes still travel directly to object storage. The existing Dexie
message/attachment schema, realm authorization, local draft and replication
queues and publication rules are unchanged. Browser writes bind new object
keys to their account sender hash; stored keys are not rewritten during recovery.
See communications.md for the owner-confirmed deployment workflow and device acceptance.
