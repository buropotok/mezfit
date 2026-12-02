# Temporary Telegram alerts for media diagnostics

The Telegram Mini App and authenticated browser application send **best-effort technical diagnostics** for media preparation, storage, recording and delivery failures, and temporary successful preparation/delivery measurements. The alert uses the existing
Cloudflare Worker and Telegram bot. It does **not** send a video, recording audio,
chat text, message/thread IDs, source URLs, session tokens, phone numbers,
Telegram usernames, or participants' Telegram IDs.

## Recipient and lifecycle

- `VIDEO_RECORDING_REPORT_CHAT_ID` in the Worker environment selects the private
  Telegram destination. The temporary recipient is configured through
  `wrangler.jsonc`. The recipient must open `@mezfit_bot` and press **Start**.
- Remove the variable from Worker configuration and redeploy to **disable** all
  outbound diagnostic messages. Without the variable the server fails closed
  with HTTP 503, and the client ignores delivery failures.
- The existing server-side `TELEGRAM_BOT_TOKEN` remains the only bot credential;
  no bot token or destination ID is embedded in the Mini App bundle.
- This feature requires no D1 schema, Dexie migration, or new cloud permission.

## Diagnostic content

The visible header shows the error category, recorder profile, Telegram platform
and UTC timestamp. A Telegram HTML `<blockquote expandable>` contains:

- all exact H.264/MP4 MIME capability checks plus WebM comparison results;
- user-agent string (typically includes Android/WebView versions and device model),
  Telegram platform/API version, browser brand hints, screen/viewport, DPR, color depth;
- browser camera/MediaRecorder/WebCodecs availability and supported constraints;
- optional CPU core count, memory and coarse network information when exposed;
- the non-identifying actual camera frame dimensions/rate/facing and recorder
  MIME/bitrate/size/duration on failure.

Neither `navigator.mediaDevices.enumerateDevices` nor device/group IDs are read.
Do not add IP address, location, identity values other than the verified password-session login described below, freeform error stacks/messages,
chat content, uploaded media, or Telegram initData to the report.

Client delivery is de-duplicated for five minutes per error/profile. The server
verifies signed Telegram initData, accepts only allowlisted structured fields,
bounds input size and output text, applies a per-actor short rate limit within
each Worker isolate, and forwards directly to the configured bot chat. The rate
limit is a temporary flood reduction, **not** a distributed abuse-control
guarantee. Failure to send the alert never blocks camera or chat UI.

## Compatibility

The shared camera recorder probes explicit H.264 variants and generic MP4 first.
If no MP4 format is usable or a recorder constructor/start attempt fails, it
tries `video/webm;codecs=vp8,opus`, then VP9/Opus, then generic WebM. Failed
MIME candidates are skipped for the rest of that recorder session. A generic
MP4 is checked for actual AVC; all WebM recordings are checked for VP8 or VP9
through Mediabunny before entering review.

Settings → Modules exposes the unchanged Konsta Range primitive with two
positions:
- `MP4 → WebM` (the default, automatic fallback);
- `WebM` (forced WebM-only for device-specific testing).

This temporary test preference is persisted only in the current device's local
storage. It is read at the beginning of every recording in both the Settings
probe and chat. No setting is sent to Dexie Cloud or other participants.

### WebM trim pipeline

The existing exact H.264/MP4 pipeline is preserved unchanged. WebM uses:

1. Mediabunny `WebM` input and `WebMOutputFormat`, attempting an exact selected
   time range with WebCodecs transcoding into the original WebM family.
   The exact-encoding attempt has a 10-second deadline; a slow encoder is
   treated like an unavailable encoder and keyframe copying is attempted.
2. If exact encoding fails, copy VP8/VP9 and Opus packets using `Conversion`
   forced-copy mode with `boundaryPolicy: 'shrink'` and relaxed timestamp shift,
   preserving synchronized streams and trimming only on keyframes.
3. On successful keyframe fallback, display the existing discussion-level Konsta
   Toast containing exactly “На вашем устройстве возможна обрезка только по
   ключевым кадрам”. Because the toast is owned by the discussion view it
   remains visible even after the recording editor closes.
4. If neither trim succeeds, keep the original WebM and show the established
   recoverable trim error. Do not include discarded video before the user's
   selected start boundary by silently expanding the trim region.

For an untrimmed recording, upload the original file without transcoding.
All WebM outputs use `video/webm` and the `.webm` extension. Existing direct
media upload, chat media metadata and round-video attachments accept WebM.

Telemetry includes `WEBM_AUTO_FALLBACK`, `WEBM_RUNTIME_FALLBACK`,
`WEBM_FORCED_MODE`, `RECORDER_MIME_ATTEMPT_FAILED`,
`WEBM_EXACT_TRIM_FAILED`, `WEBM_KEYFRAME_FALLBACK`, `WEBM_TRIM_FAILED` and
`WEBM_TRIM_INSPECTION_FAILED`. The diagnostic payload and Telegram richtext
remain privacy-filtered and limited in size. Detailed fallback fields are
prioritized before long browser capability lists.

CI on PR executes typecheck, tests and build. Runtime acceptance still requires
an Android Telegram WebView that reproduces the original failure, another
device for media playback compatibility, and a bot private chat that has
been started by the recipient.

## Broadened application error telemetry

The same authenticated Worker endpoint, bot token, destination, allowlisted
fields, client five-minute deduplication and server short per-actor throttle are
also used for media-file decode/probe, recorded-video review, media transport and
voice-recorder failures. The report profile is `media` or `voice`; only a stable
support code plus bounded MIME, byte count, numeric media decoder state and upload
stage/status may be added. File names, message contents, storage keys, URLs,
identities (except the verified password-session login), raw exceptions and uploaded bytes remain prohibited. The same
`VIDEO_RECORDING_REPORT_CHAT_ID` setting disables/enables all such notifications.
The notification is best effort and never blocks user-visible error handling.

User-facing errors use `(Код: CODE)` at the end. For the canonical code registry,
legacy-code crosswalk and rollout scope, see [error-codes.md](error-codes.md).

## Browser media pipeline diagnostics

Password-authenticated browser users are identified in the private bot report by
**login from the verified server-side session only**. Never trust a client login.
Legacy Telegram-authenticated sessions without a password login retain the
existing privacy contract; the browser report marks login unavailable. The
same-origin Browser Auth media route accepts a bounded diagnostic operation,
checks its session and optional expected subject, then signs an operation- and
audience-specific short-lived proof using the existing media delegation key.
The Worker verifies the signature and audience independently, validates the
report, and forwards it to the existing private chat. A diagnostic proof is
not a storage grant. No additional key, database migration or permission is needed.

The report includes, where available:

- OS/browser version, model or device family, user agent, screen, memory/CPU,
  network, MediaRecorder MIME support, WebCodecs API availability, IndexedDB
  availability and browser storage quota/usage (not device-wide free space).
- Source and result MIME, size, duration, resolution/FPS, source codec IDs,
  target bitrates, compression decision, per-profile MP4/WebM result.
- Milliseconds for analysis, capability check, conversion initialization,
  conversion (all attempts), output validation, preview, total preparation,
  remux, local save, draft, upload, publish and send where applicable.
- A stable root support code plus allowlisted failure reason, e.g.
  VIDEO_ENCODER_UNAVAILABLE, VIDEO_COMPRESSION_INSUFFICIENT,
  MEDIA_LOCAL_QUOTA_EXCEEDED, MEDIA_LOCAL_DATA_CLONE, MEDIA_LOCAL_MIME_MISMATCH.
  The full diagnostic-only registry lives in shared/video-recording-diagnostic.ts.
  Existing user-visible codes, including numeric code 10, remain unchanged.
- MEDIA_PIPELINE_PREPARED and MEDIA_PIPELINE_COMPLETED are temporary success
  measurements. Client throttling (five minutes) and server throttling (15 seconds)
  are per account when known, profile, code, failure reason and hardware
  acceleration mode when reported. Distinct reasons
  are not suppressed as duplicates. Reports are best-effort, not an audit log.

The browser may not reveal the precise iPhone model or OS version; unavailable
information is not guessed. Optional capability enrichment is bounded and does
not block the operation. Reports do not include media, filenames, URLs, storage
keys, chat IDs, message IDs, raw errors or credentials. The existing destination
setting disables both success and failure reports. Long reports are bounded to
Telegram's message limit with an explicit truncation notice.

Rollout after merge: run the existing owner-controlled **Enable browser discussion
media** workflow on merged main with operation `enable` and confirmation
`ACTIVATE_BROWSER_DISCUSSION_MEDIA`. The workflow installs the Worker and updated
Browser Auth function before publishing the SPA. Until that is done, existing
Browser Auth deployments may reject the new operation; diagnostic delivery remains
best-effort. No live deployment is part of this PR.

## A/B benchmark for ordinary chat video

In Settings → Modules, use **Аппаратное ускорение видео**. **Авто**
requests `no-preference` and **Предпочитать аппаратное** requests
`prefer-hardware`. The selection is local to the device and is read at the
start of preparing a new regular chat video. It is passed to the existing
transcode for every attempted output profile. The reported
`hardwareAccelerationMode` records the request. The browser chooses the
actual implementation.

1. After deploying the app and diagnostic Worker, select the same unedited
   gallery video requiring compression (for example 4K) in the same chat and
   on the same device, browser and OS. Start from a fresh file selection for
   each run. Keep temperature, charge and power mode comparable. Use **Авто**
   for one run and **Предпочитать аппаратное** for the other.
2. Compare the `MEDIA_PIPELINE_PREPARED` reports in the technical Telegram
   chat. Match successful runs with the same output profile and parameters.
   Record failures as well. Compare `conversionMs`, `preparationMs` and
   `mp4ConversionInitMs` / `mp4ConversionMs` or
   `webmConversionInitMs` / `webmConversionMs`. The profile result shows
   `not-needed` when compression was unnecessary, `not-attempted` for a
   skipped profile, `ok` for a valid result, or a failure code. Timings are
   emitted for stages reached. Skip runs with `compressionRequired: false`
   when measuring acceleration. Compare upload and send times separately.
3. If possible, alternate the order and compare medians of repeated
   successful, comparable runs. Reports with the same event and mode may be
   suppressed for five minutes on the client and 15 seconds on the Worker.
   Try iPhone Safari, iPhone Yandex Browser, Android Chrome and, if available,
   Telegram WebView. Check the recipient can play the result. Also exercise
   regular camera video where the recording actually requires compression.

Return to **Авто** to restore the default. Actual acceleration and compatibility
on these devices are measured after rollout.

## Открытие камеры и согласование профиля

Для обычной записи `CAMERA_PROFILE_READY` сообщает о подтверждённом preview или
старте MediaRecorder. В пробном отчёте открытия `cameraAcquisitionMs` включает
время ожидания разрешения в системном диалоге. `cameraFirstFrameMs` измеряется
после получения потока. `cameraNegotiationMs` включает применение ограничений
и проверку свежего кадра. `cameraReadyMs` и `cameraStartMs` измеряются от
пользовательской операции и помечают достижение соответствующих этапов.

В отчёте есть запрошенная и наблюдаемая сторона камеры, размеры и FPS первого
и согласованного потока, способ запроса и исход согласования. Неизвестная
сторона отмечается как `unknown`. Разрешены только фиксированные значения
для новых полей выбора камеры и результата восстановления. Идентификаторы
устройств, названия камер и содержимое записи не включаются в отчёт.
Отмена операции владельцем не отправляет отчёт. Повторные события
дедуплицируются по профилю, коду и этапу. Идентификация отправителя и доставка
используют существующий контракт Telegram и браузерной сессии.
