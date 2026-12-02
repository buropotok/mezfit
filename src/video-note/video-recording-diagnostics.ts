import { sendVideoRecordingDiagnostic } from '../api';
import { getTelegramWebApp } from '../telegram';
import {
  isVideoHardwareAccelerationMode, VIDEO_RECORDING_MIME_TYPES, type VideoRecordingDiagnostic,
  type VideoRecordingErrorCode, type VideoRecordingProfile,
} from '../../shared/video-recording-diagnostic';

type TechnicalNavigator = Navigator & {
  deviceMemory?: number;
  connection?: { type?: string; effectiveType?: string; downlink?: number; rtt?: number };
  userAgentData?: { platform?: string; brands?: Array<{ brand: string; version: string }>;
    getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string; platformVersion?: string;
      fullVersionList?: Array<{ brand: string; version: string }> }> };
};

const lastReported = new Map<string, number>();
const MIN_REPEAT_MS = 5 * 60_000;

function environmentFields(device: TechnicalNavigator): VideoRecordingDiagnostic['device'] {
  const ua = device.userAgent;
  const ios = ua.match(/(?:CPU (?:iPhone )?OS|iPhone OS) ([\d_]+)/);
  const android = ua.match(/Android ([\d.]+)/);
  const mac = ua.match(/Mac OS X ([\d_]+)/);
  const windows = ua.match(/Windows NT ([\d.]+)/);
  const desktopIpad = /Macintosh/.test(ua) && device.maxTouchPoints > 1;
  const browser = ua.match(/(YaBrowser|CriOS|FxiOS|EdgiOS|EdgA?|OPR|SamsungBrowser)\/([\d.]+)/)
    ?? ua.match(/(Chrome|Firefox|Version)\/([\d.]+)/);
  const browserName = browser?.[1] === 'Version' && /Safari\//.test(ua) ? 'Safari' : browser?.[1];
  return {
    browserPlatform: ios ? 'iOS' : desktopIpad ? 'iPadOS' : android ? 'Android' : mac ? 'macOS' : windows ? 'Windows' : device.userAgentData?.platform,
    osVersion: (ios?.[1] ?? android?.[1] ?? (desktopIpad ? undefined : mac?.[1]) ?? windows?.[1])?.replace(/_/g, '.'),
    browserVersion: browserName && browser ? browserName + ' ' + browser[2] : undefined,
    deviceModel: /iPhone/.test(ua) ? 'iPhone (точная модель недоступна)' : (/iPad/.test(ua) || desktopIpad) ? 'iPad (точная модель недоступна)' : undefined,
  };
}

async function enrichEnvironment(report: VideoRecordingDiagnostic) {
  const device = navigator as TechnicalNavigator;
  const hints = async () => {
    try {
      const result = await device.userAgentData?.getHighEntropyValues?.(['model', 'platformVersion', 'fullVersionList']);
      if (result?.model) report.device.deviceModel = result.model.slice(0, 80);
      if (result?.platformVersion) report.device.osVersion = result.platformVersion.slice(0, 40);
      if (result?.fullVersionList) report.device.browserBrands = result.fullVersionList.map(item => item.brand + ' ' + item.version).join(', ').slice(0, 160);
    } catch { /* Optional, unavailable on some devices. */ }
  };
  const estimate = async () => {
    try {
      const value = await device.storage?.estimate?.();
      if (value) {
        report.device.storageEstimate = 'available';
        if (typeof value.quota === 'number' && Number.isFinite(value.quota)) report.device.storageQuotaBytes = String(Math.round(value.quota));
        if (typeof value.usage === 'number' && Number.isFinite(value.usage)) report.device.storageUsageBytes = String(Math.round(value.usage));
      }
    } catch { /* A denied estimate is not a storage failure. */ }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all([hints(), estimate()]), new Promise<void>(resolve => { timer = setTimeout(resolve, 750); })]);
  } finally { clearTimeout(timer); }
}

function mimeSupport(): VideoRecordingDiagnostic['mimeSupport'] {
  const result: VideoRecordingDiagnostic['mimeSupport'] = {};
  for (const type of VIDEO_RECORDING_MIME_TYPES) {
    try {
      result[type] = typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
        ? (MediaRecorder.isTypeSupported(type) ? 'yes' : 'no') : 'unavailable';
    } catch {
      result[type] = 'unavailable';
    }
  }
  return result;
}

/** Collect only browser/recording capabilities, never app identity, paths, chat data or media bytes. */
export function collectVideoRecordingDiagnostic(
  errorCode: VideoRecordingErrorCode,
  profile: VideoRecordingProfile,
  extra: VideoRecordingDiagnostic['device'] = {},
): VideoRecordingDiagnostic {
  const device = navigator as TechnicalNavigator;
  const telegram = getTelegramWebApp();
  const connection = device.connection;
  const constraints = device.mediaDevices?.getSupportedConstraints?.();
  const data: VideoRecordingDiagnostic['device'] = {
    userAgent: device.userAgent,
    platform: device.platform,
    telegramPlatform: telegram?.platform ?? 'unknown',
    telegramVersion: telegram?.version ?? 'unknown',
    androidWebView: /\bwv\b/i.test(device.userAgent) ? 'yes' : 'not identified in UA',
    browserBrands: device.userAgentData?.brands?.map(item => item.brand + ' ' + item.version).join(', '),
    language: device.language,
    screen: `${screen.width}x${screen.height}, available ${screen.availWidth}x${screen.availHeight}`,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    pixelRatio: String(window.devicePixelRatio),
    colorDepth: String(screen.colorDepth),
    touchPoints: String(device.maxTouchPoints),
    deviceMemory: device.deviceMemory === undefined ? undefined : String(device.deviceMemory),
    cpuThreads: device.hardwareConcurrency === undefined ? undefined : String(device.hardwareConcurrency),
    networkType: connection?.effectiveType ?? connection?.type,
    networkRtt: connection?.rtt === undefined ? undefined : String(connection.rtt),
    networkDownlink: connection?.downlink === undefined ? undefined : String(connection.downlink),
    secureContext: String(window.isSecureContext),
    mediaRecorder: String(typeof MediaRecorder !== 'undefined'),
    isTypeSupported: String(typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'),
    getUserMedia: String(typeof device.mediaDevices?.getUserMedia === 'function'),
    mediaDevices: String(Boolean(device.mediaDevices)),
    videoEncoder: String(typeof VideoEncoder !== 'undefined'),
    videoDecoder: String(typeof VideoDecoder !== 'undefined'),
    audioEncoder: String('AudioEncoder' in globalThis),
    audioDecoder: String('AudioDecoder' in globalThis),
    indexedDB: String(typeof indexedDB !== 'undefined'),
    storageEstimate: typeof device.storage?.estimate === 'function' ? 'available' : 'unavailable',
    ...environmentFields(device),
    mediaCapabilities: String(Boolean(device.mediaCapabilities)),
    supportedConstraints: constraints ? Object.entries(constraints).filter(([, value]) => value).map(([key]) => key).join(', ') : undefined,
    ...extra,
  };
  return { errorCode, profile, mimeSupport: mimeSupport(), device: data };
}

/** Diagnostic delivery never blocks camera UI, and repeats are throttled per WebView session. */
export function reportVideoRecordingFailure(
  errorCode: VideoRecordingErrorCode,
  profile: VideoRecordingProfile,
  extra: VideoRecordingDiagnostic['device'] = {},
  expectedSubject?: string,
): void {
  try {
    const initData = getTelegramWebApp()?.initData ?? '';
    const mode = isVideoHardwareAccelerationMode(extra.hardwareAccelerationMode) ? extra.hardwareAccelerationMode : '';
    const cameraStage = errorCode === 'CAMERA_PROFILE_READY' && extra.cameraStartMs !== undefined ? ':start' : '';
    const key = (expectedSubject ?? '') + ':' + profile + ':' + errorCode + ':' + (extra.failureReason ?? '') + ':' + mode + cameraStage;
    const now = Date.now();
    const previous = lastReported.get(key);
    if (previous !== undefined && now - previous < MIN_REPEAT_MS) return;
    if (lastReported.size > 512) lastReported.clear();
    lastReported.set(key, now);
    const report = collectVideoRecordingDiagnostic(errorCode, profile, extra);
    // Keep the existing synchronous dispatch for legacy Telegram reports.
    // Browser requests enrich the report before dispatch, independently of media UI.
    const delivery = initData ? sendVideoRecordingDiagnostic(initData, report)
      : enrichEnvironment(report).then(() => sendVideoRecordingDiagnostic('', report, expectedSubject));
    void delivery.catch(() => {
      // Telemetry is best-effort; recording and UI errors must remain independent.
    });
  } catch {
    // Browser capabilities can throw in restricted WebViews; do not affect recording.
  }
}
