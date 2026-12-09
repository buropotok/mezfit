import { validateTelegramInitData } from './telegram';
import { verifyMediaDiagnosticDelegation } from './discussion-media-delegation';
import {
  isVideoHardwareAccelerationMode, MEDIA_PIPELINE_DIAGNOSTIC_CODES, VIDEO_RECORDING_DEVICE_FIELDS, VIDEO_RECORDING_ERROR_CODES,
  VIDEO_RECORDING_MIME_TYPES, type VideoRecordingDiagnostic,
} from '../../shared/video-recording-diagnostic';

type DiagnosticEnv = Pick<Env, 'TELEGRAM_BOT_TOKEN' | 'VIDEO_RECORDING_REPORT_CHAT_ID'>;
const lastReportByActorAndEvent = new Map<string, number>();
const MIN_INTERVAL_MS = 15_000;
const MAX_BODY_CHARS = 8_000;

const errorLabels: Partial<Record<VideoRecordingDiagnostic['errorCode'], string>> = {
  UNSUPPORTED_MP4_AVC: 'Не найден поддерживаемый MP4/H.264 или WebM',
  MEDIA_API_UNAVAILABLE: 'Недоступны MediaRecorder или getUserMedia',
  CAMERA_ACCESS_FAILED: 'Ошибка доступа к камере/микрофону',
  CAMERA_INTERRUPTED: 'Получение видеопотока прервано',
  CAMERA_PREVIEW_NOT_READY: 'Изображение камеры ещё не готово',
  CAMERA_ORIENTATION: 'Ориентация видеопотока не совпала',
  CAMERA_ORIENTATION_FALLBACK: 'Повторная настройка ориентации камеры',
  CAMERA_PROFILE_READY: 'Камера готова к видеозаписи',
  RECORDER_START_FAILED: 'MediaRecorder не запустился',
  RECORDER_RUNTIME_FAILED: 'Ошибка во время записи',
  RECORDER_STOP_FAILED: 'Не удалось завершить запись',
  RECORDER_STOP_TIMEOUT: 'Браузер не завершил запись вовремя',
  RECORDING_VALIDATION_TIMEOUT: 'Истекло время проверки файла после записи',
  RECORDER_INTERRUPTED: 'Запись была прервана',
  RECORDING_EMPTY: 'Получен пустой видеофайл',
  RECORDED_FORMAT_INVALID: 'Фактический формат записи не подходит редактору',
  RECORDER_MIME_ATTEMPT_FAILED: 'Один или несколько кодеков MediaRecorder не запустились',
  WEBM_AUTO_FALLBACK: 'MP4 недоступен — выбран WebM',
  WEBM_RUNTIME_FALLBACK: 'MP4 не запустился — выбран WebM',
  WEBM_FORCED_MODE: 'Принудительно выбран WebM для тестирования',
  WEBM_EXACT_TRIM_FAILED: 'Точная обрезка WebM недоступна',
  WEBM_KEYFRAME_FALLBACK: 'WebM обрезан по ключевым кадрам вместо точного режима',
  WEBM_TRIM_FAILED: 'Все способы обрезки WebM завершились ошибкой',
  WEBM_TRIM_INSPECTION_FAILED: 'Не удалось прочитать WebM в редакторе',
  MEDIA_VIDEO_DECODE_FAILED: 'Браузер отклонил записанное или выбранное видео',
  MEDIA_VIDEO_METADATA_INVALID: 'Некорректные метаданные видео',
  MEDIA_VIDEO_FRAME_INVALID: 'Не получен корректный видеокадр',
  MEDIA_CHECK_TIMEOUT: 'Проверка медиа завершилась по тайм-ауту',
  MEDIA_PHOTO_DECODE_FAILED: 'Браузер не смог прочитать изображение',
  MEDIA_REVIEW_PLAYBACK_FAILED: 'Не удалось воспроизвести предварительный просмотр',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDiagnostic(raw: unknown): VideoRecordingDiagnostic | null {
  if (!isRecord(raw) || !isRecord(raw.device) || !isRecord(raw.mimeSupport)) return null;
  if (!VIDEO_RECORDING_ERROR_CODES.some(code => code === raw.errorCode)) return null;
  if (raw.profile !== 'circle' && raw.profile !== 'portrait' && raw.profile !== 'landscape'
    && raw.profile !== 'media' && raw.profile !== 'voice') return null;
  const mimeSupport: VideoRecordingDiagnostic['mimeSupport'] = {};
  for (const mime of VIDEO_RECORDING_MIME_TYPES) {
    const value = raw.mimeSupport[mime];
    mimeSupport[mime] = value === 'yes' || value === 'no' || value === 'unavailable' ? value : 'unavailable';
  }
  const device: VideoRecordingDiagnostic['device'] = {};
  for (const field of VIDEO_RECORDING_DEVICE_FIELDS) {
    const value = raw.device[field];
    if (field === 'hardwareAccelerationMode') {
      if (isVideoHardwareAccelerationMode(value)) device[field] = value;
      continue;
    }
    if (typeof value !== 'string') continue;
    if (field === 'cameraRequestedFacing') {
      if (value !== 'environment' && value !== 'user') continue;
    } else if (field === 'cameraAcquisition') {
      if (!['device-exact', 'facing-exact', 'facing-ideal', 'device-to-facing', 'reused'].includes(value)) continue;
    } else if (field === 'cameraRecovery') {
      if (!['constraints-failed', 'orientation-mismatch', 'sensor-dimensions'].includes(value)) continue;
    } else if (field === 'cameraInitialSize') {
      if (!/^\d{1,5}x\d{1,5}$/.test(value)) continue;
    } else if (/^camera(?:InitialFps|(?:Acquisition|FirstFrame|Negotiation|Ready|Start)Ms)$/.test(field)) {
      if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(value)) continue;
    } else if (field === 'failureReason' || field === 'mp4Attempt' || field === 'webmAttempt') {
      if (!MEDIA_PIPELINE_DIAGNOSTIC_CODES.some(code => code === value) && !['ok', 'not-needed', 'not-attempted'].includes(value)) continue;
    } else if (/^(?:source|output|target|storage)(?:SizeBytes|Width|Height|Fps|DurationMs|VideoBitrate|AudioBitrate|QuotaBytes|UsageBytes)$/.test(field)
      || /^(?:analysis|capability|conversionInit|conversion|(?:mp4|webm)Conversion(?:Init)?|outputCheck|preview|preparation|remux|localSave|draft|upload|publish|send)Ms$/.test(field)) {
      if (!/^\d{1,15}(?:\.\d{1,3})?$/.test(value)) continue;
    } else if (['sourceMimeType', 'outputMimeType'].includes(field)) {
      if (!/^(?:video|audio|image)\/[a-z0-9.+-]{1,48}$/i.test(value)) continue;
    } else if (['sourceVideoCodec', 'sourceAudioCodec', 'outputVideoCodec', 'outputAudioCodec',
      'pipelineStage', 'mediaKind', 'compressionRequired',
      'videoDecoder', 'audioEncoder', 'audioDecoder', 'indexedDB', 'storageEstimate'].includes(field)) {
      if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(value)) continue;
    }
    device[field] = value.slice(0, field === 'userAgent' ? 480 : 160);
  }
  return { errorCode: raw.errorCode as VideoRecordingDiagnostic['errorCode'],
    profile: raw.profile, mimeSupport, device };
}

function html(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function formatVideoRecordingDiagnostic(report: VideoRecordingDiagnostic, browser?: { login?: string }): string {
  const title = errorLabels[report.errorCode] ?? report.errorCode;
  const platform = report.device.telegramPlatform ?? report.device.platform ?? 'unknown';
  const header = [
    report.errorCode === 'MEDIA_PIPELINE_COMPLETED' || report.errorCode === 'MEDIA_PIPELINE_PREPARED'
      || report.errorCode === 'CAMERA_PROFILE_READY'
      ? '✅ <b>Mezfit · Диагностика медиа</b>'
      : report.profile === 'voice' ? '🚨 <b>Mezfit · Ошибка голосового сообщения</b>'
      : report.profile === 'media' ? '🚨 <b>Mezfit · Ошибка медиа</b>'
        : '🚨 <b>Mezfit · Ошибка видеозаписи</b>',
    '<b>' + html(title) + '</b>',
    'Код: <code>' + report.errorCode + '</code>',
    browser ? 'Браузер · ' + html(report.profile) + '\nЛогин: <code>' + html(browser.login ?? 'недоступен') + '</code>'
      : 'Telegram: <code>' + html(platform) + '</code> · ' + html(report.profile),
    'Время (UTC): <code>' + new Date().toISOString() + '</code>',
  ].join('\n');
  const lines = [
    'Устройство и этапы:',
    ...VIDEO_RECORDING_DEVICE_FIELDS.flatMap(key =>
      report.device[key] === undefined ? [] : [key + ': ' + report.device[key]]),
    '',
    'Проверка MIME-типов:',
    ...VIDEO_RECORDING_MIME_TYPES.map(type => type + ': ' + (report.mimeSupport[type] ?? 'unavailable')),
  ];
  // Telegram sendMessage limits the parsed text to 4096 characters. Keep room for markup.
  const details: string[] = [];
  for (const line of lines) {
    const escaped = html(line);
    if (details.join('\n').length + escaped.length > 3_300) {
      details.push('… дополнительные поля сокращены');
      break;
    }
    details.push(escaped);
  }
  return header + '\n\n<b>Подробная диагностика устройства:</b>\n<blockquote expandable>'
    + details.join('\n') + '</blockquote>';
}

/** Authenticated, optional, rate-limited server-side notification. No actor/chat/media identifiers in the message. */
export async function handleVideoRecordingDiagnostic(
  request: Request, env: DiagnosticEnv, fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const chatId = env.VIDEO_RECORDING_REPORT_CHAT_ID;
  if (!chatId || !/^\d{5,20}$/.test(chatId)) return new Response(null, { status: 503 });
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 });
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (contentLength > MAX_BODY_CHARS) return new Response(null, { status: 413 });
  // Verify the Telegram request before processing user-controlled diagnostic content.
  const telegram = await validateTelegramInitData(
    request.headers.get('x-telegram-init-data') ?? '', env.TELEGRAM_BOT_TOKEN,
  );
  const bodyText = await request.text();
  if (bodyText.length > MAX_BODY_CHARS) return new Response(null, { status: 413 });
  let parsed: unknown;
  try { parsed = JSON.parse(bodyText); }
  catch { return new Response(null, { status: 400 }); }
  const diagnostic = parseDiagnostic(parsed);
  if (!diagnostic) return new Response(null, { status: 400 });

  return deliverDiagnostic(diagnostic, 'tg:' + telegram.user.id, env, chatId, fetchImpl);
}

/** Browser Auth alone can sign this envelope. No public client actor/login field is trusted. */
export async function handleBrowserVideoRecordingDiagnostic(
  request: Request, env: DiagnosticEnv & Pick<Env, 'MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY'>, fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (request.headers.has('origin') || request.headers.has('x-telegram-init-data')) return new Response(null, { status: 403 });
  const chatId = env.VIDEO_RECORDING_REPORT_CHAT_ID;
  if (!chatId || !/^\d{5,20}$/.test(chatId)) return new Response(null, { status: 503 });
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 });
  if (Number(request.headers.get('content-length') ?? '0') > 12_500) return new Response(null, { status: 413 });
  const body = await request.text();
  if (body.length > 12_500) return new Response(null, { status: 413 });
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
  if (!isRecord(raw) || Object.keys(raw).length !== 1) return new Response(null, { status: 400 });
  const proof = await verifyMediaDiagnosticDelegation(raw.delegation, env.MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY);
  if (!proof) return new Response(null, { status: 401 });
  const diagnostic = parseDiagnostic(proof.report);
  if (!diagnostic) return new Response(null, { status: 400 });
  return deliverDiagnostic(diagnostic, proof.actorId, env, chatId, fetchImpl, { login: proof.login });
}

async function deliverDiagnostic(
  diagnostic: VideoRecordingDiagnostic, actor: string, env: DiagnosticEnv, chatId: string,
  fetchImpl: typeof fetch, browser?: { login?: string },
): Promise<Response> {
  const now = Date.now();
  const eventKey = actor + ':' + diagnostic.profile + ':' + diagnostic.errorCode + ':'
    + (diagnostic.device.failureReason ?? '') + ':' + (diagnostic.device.hardwareAccelerationMode ?? '')
    + (diagnostic.errorCode === 'CAMERA_PROFILE_READY' && diagnostic.device.cameraStartMs !== undefined ? ':start' : '');
  const previous = lastReportByActorAndEvent.get(eventKey);
  if (previous !== undefined && now - previous < MIN_INTERVAL_MS) {
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (lastReportByActorAndEvent.size > 512) lastReportByActorAndEvent.clear();
  lastReportByActorAndEvent.set(eventKey, now);

  try {
    const response = await fetchImpl('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: formatVideoRecordingDiagnostic(diagnostic, browser),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return new Response(null, { status: 502 });
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    // Never log Bot API URLs, signed initData, personal data or raw Telegram errors.
    return new Response(null, { status: 502 });
  }
}
