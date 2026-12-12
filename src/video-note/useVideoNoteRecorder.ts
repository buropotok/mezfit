import type { Input as MediaInput, InputAudioTrack, InputVideoTrack } from 'mediabunny';
import { useCallback, useEffect, useRef, useState } from 'react';
import { withErrorCode } from '../../shared/app-error-codes';
import { useVideoNoteCameraSession, type VideoNoteFacingMode } from './useVideoNoteCameraSession';

import { recordingOptionsCandidates, usesSensorCameraDimensions, VIDEO_RECORDING_PROFILES, type VideoRecordingProfile } from './video-recording-profile';
import { hasCameraFrame, matchesCameraOrientation, waitForCameraFrame } from './camera-orientation';
import { getVideoRecordingFormatPreference } from './video-recording-format-preference';
import { reportVideoRecordingFailure } from './video-recording-diagnostics';
import { createMirroredCameraStream } from './mirrored-camera-stream';
import type { VideoRecordingDiagnostic, VideoRecordingErrorCode } from '../../shared/video-recording-diagnostic';

export interface VideoNoteRecording {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  capture?: { settings: MediaTrackSettings; recorderMimeType: string; videoBitsPerSecond: number };
}

export type VideoNoteRecorderStatus = 'idle' | 'requesting' | 'recording' | 'processing' | 'error';
const UNSUPPORTED_AVC = Symbol('unsupported-avc');
const RECORDER_STOP_TIMEOUT_MS = 5_000;
const RECORDING_VALIDATION_TIMEOUT_MS = 15_000;
const STOP_RECOVERY_DURATION_TOLERANCE_MS = 500;

async function trackDurationMs(track: InputVideoTrack | InputAudioTrack): Promise<number> {
  const [start, end] = await Promise.all([track.getFirstTimestamp(), track.computeDuration()]);
  return (end - start) * 1000;
}

function coversRecording(durationMs: number, expectedMs: number): boolean {
  return Number.isFinite(durationMs) && durationMs > 0
    && Math.abs(durationMs - expectedMs) <= STOP_RECOVERY_DURATION_TOLERANCE_MS;
}

type CameraOptions = { requireFacing?: boolean } & (
  { video: HTMLVideoElement | null; profile: Exclude<VideoRecordingProfile, 'circle'>; recordExistingPreview?: true }
  | { video?: never; profile?: never; recordExistingPreview?: never }
);
function cameraError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return 'Нет доступа к камере или микрофону. Разрешите доступ в Telegram и повторите попытку.';
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return 'Камера или микрофон не найдены на устройстве.';
    }
    if (error.name === 'OverconstrainedError' || error.name === 'ConstraintNotSatisfiedError') {
      return 'Выбранная камера недоступна на этом устройстве.';
    }
    if (error.name === 'NotReadableError' || error.name === 'AbortError') {
      return 'Камера занята другим приложением или временно недоступна.';
    }
  }
  return 'Не удалось запустить запись. Проверьте разрешения и поддержку камеры в Telegram.';
}

/**
 * Shared Settings/chat video-note capture engine. The camera session is owned by
 * useVideoNoteCameraSession; this hook owns MediaRecorder and recorded bytes.
 * No recording, permission request, upload or publication occurs on mount.
 */
export function useVideoNoteRecorder(
  onRecorded?: (clip: VideoNoteRecording) => void, profile: VideoRecordingProfile = 'circle', session = false,
  mirrorFrontCamera = false,
) {
  const maxDurationMs = VIDEO_RECORDING_PROFILES[profile].maxDurationMs;
  const onRecordedRef = useRef(onRecorded);
  onRecordedRef.current = onRecorded;
  const camera = useVideoNoteCameraSession(profile, session);
  const { acquire, liveStream, prepare, release: releaseCamera, discard: discardCamera } = camera;
  const [status, setStatus] = useState<VideoNoteRecorderStatus>('idle');
  const [recordingError, setError] = useState<string | typeof UNSUPPORTED_AVC>('');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const statusRef = useRef<VideoNoteRecorderStatus>('idle');
  const mountedRef = useRef(false);
  const epochRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const onStopTimeoutRef = useRef<(() => void) | null>(null);
  const validationInputRef = useRef<MediaInput | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const disposeRecordingFrames = useRef<(() => void) | null>(null);
  const resolveStopRef = useRef<((clip: VideoNoteRecording | null) => void) | null>(null);
  const startedAtRef = useRef(0);
  const stoppedAtRef = useRef(0);
  const tickRef = useRef<number | null>(null);
  const deadlineRef = useRef<number | null>(null);
  const cameraSettingsRef = useRef<MediaTrackSettings>({});
  const failedMimeTypesRef = useRef(new Set<string>());
  const previewAbortRef = useRef<AbortController | null>(null);
  const readyPreviewRef = useRef<{
    video: HTMLVideoElement; stream: MediaStream; orientation: 'portrait' | 'landscape';
  } | null>(null);

  const reportFailure = useCallback((
    code: VideoRecordingErrorCode, extra: VideoRecordingDiagnostic['device'] = {},
    diagnosticProfile: VideoRecordingProfile = profile,
  ) => {
    const settings = cameraSettingsRef.current;
    reportVideoRecordingFailure(code, diagnosticProfile, {
      cameraWidth: settings.width === undefined ? undefined : String(settings.width),
      cameraHeight: settings.height === undefined ? undefined : String(settings.height),
      cameraFrameRate: settings.frameRate === undefined ? undefined : String(settings.frameRate),
      cameraFacingMode: settings.facingMode,
      ...extra,
    });
  }, [profile]);

  const updateStatus = useCallback((next: VideoNoteRecorderStatus) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);
  const clearTimers = useCallback(() => {
    if (tickRef.current !== null) window.clearInterval(tickRef.current);
    if (deadlineRef.current !== null) window.clearTimeout(deadlineRef.current);
    tickRef.current = null;
    deadlineRef.current = null;
  }, []);
  const releaseRecordingInput = useCallback(() => {
    disposeRecordingFrames.current?.();
    disposeRecordingFrames.current = null;
    recordingStreamRef.current?.getTracks().forEach(track => { track.enabled = false; });
    recordingStreamRef.current = null;
  }, []);

  const cancel = useCallback(() => {
    epochRef.current += 1;
    readyPreviewRef.current = null;
    if (previewAbortRef.current) {
      previewAbortRef.current.abort();
      previewAbortRef.current = null;
      // Never park a camera while acquisition or applyConstraints still owns it.
      discardCamera();
      if (mountedRef.current) setStream(null);
    }
    clearTimers();
    const input = validationInputRef.current;
    validationInputRef.current = null;
    input?.dispose();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    onStopTimeoutRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* WebView already ended recording. */ }
      }
    }
    releaseRecordingInput();
    resolveStopRef.current?.(null);
    resolveStopRef.current = null;
    updateStatus('idle');
  }, [clearTimers, discardCamera, releaseRecordingInput, updateStatus]);

  const release = useCallback(() => {
    cancel();
    releaseCamera();
    if (mountedRef.current) { setStream(null); setError(''); }
  }, [cancel, releaseCamera]);

  const failProcessing = useCallback((
    code: VideoRecordingErrorCode, message: string, extra?: VideoRecordingDiagnostic['device'],
  ) => {
    reportFailure(code, extra);
    release();
    setError(withErrorCode(message, code));
    updateStatus('error');
  }, [release, reportFailure, updateStatus]);

  const stop = useCallback((): Promise<VideoNoteRecording | null> => {
    const recorder = recorderRef.current;
    if (statusRef.current !== 'recording' || !recorder || recorder.state !== 'recording') {
      return Promise.resolve(null);
    }
    clearTimers();
    stoppedAtRef.current = Date.now();
    updateStatus('processing');
    return new Promise(resolve => {
      resolveStopRef.current = resolve;
      deadlineRef.current = window.setTimeout(() => {
        if (recorderRef.current !== recorder) return;
        onStopTimeoutRef.current?.();
      }, RECORDER_STOP_TIMEOUT_MS);
      try { recorder.stop(); }
      catch {
        failProcessing('RECORDER_STOP_FAILED', 'Не удалось завершить запись. Попробуйте ещё раз.');
      }
    });
  }, [clearTimers, failProcessing, updateStatus]);

  const start = useCallback(async (
    facing: VideoNoteFacingMode = 'user',
    permissionOnly = false,
    cameraOptions?: CameraOptions,
  ): Promise<boolean> => {
    if (statusRef.current !== 'idle' && statusRef.current !== 'error') return false;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      reportFailure('MEDIA_API_UNAVAILABLE');
      setError(withErrorCode('Этот Telegram WebView не поддерживает запись видео через камеру.', 'MEDIA_API_UNAVAILABLE'));
      updateStatus('error');
      return false;
    }
    const preference = getVideoRecordingFormatPreference();
    const candidates = recordingOptionsCandidates(preference)
      .filter(option => !failedMimeTypesRef.current.has(option.mimeType ?? ''));
    if (!candidates.length) {
      reportFailure('UNSUPPORTED_MP4_AVC', { preferredFormat: preference });
      setError(preference === 'webm'
        ? withErrorCode('Этот Telegram WebView не поддерживает выбранную запись VP8/VP9 в WebM.', 'UNSUPPORTED_MP4_AVC')
        : UNSUPPORTED_AVC);
      updateStatus('error');
      return false;
    }
    const epoch = ++epochRef.current;
    setError('');
    updateStatus('requesting');
    const started = performance.now();
    const ordinary = profile !== 'circle';
    // iOS can hand off a single final file without periodic flushes during recording.
    const singleFileRecording = ordinary && usesSensorCameraDimensions();
    const recordExistingPreview = ordinary && !permissionOnly && cameraOptions?.recordExistingPreview === true;
    const requireFacing = cameraOptions?.requireFacing ?? false;
    const previewAbort = ordinary ? new AbortController() : null;
    previewAbortRef.current = previewAbort;
    const current = () => mountedRef.current && epoch === epochRef.current && !previewAbort?.signal.aborted;
    const metrics: VideoRecordingDiagnostic['device'] = ordinary ? { cameraRequestedFacing: facing } : {};
    const finishPreparation = () => { if (previewAbortRef.current === previewAbort) previewAbortRef.current = null; };
    let source = liveStream(facing, requireFacing);
    if (!source && !recordExistingPreview) {
      setStream(null);
      cameraSettingsRef.current = {};
      try { source = await acquire(facing, requireFacing, metrics); }
      catch (cause) {
        if (current()) {
          finishPreparation();
          reportFailure('CAMERA_ACCESS_FAILED', {
            ...metrics, errorName: cause instanceof DOMException ? cause.name : 'unknown',
          }, cameraOptions?.profile ?? profile);
          setError(withErrorCode(cameraError(cause), 'CAMERA_ACCESS_FAILED'));
          updateStatus('error');
        }
        return false;
      }
    }
    // The first permission prompt can outlive the original pointer gesture.
    // Keep an acquired live session, but never record for a released gesture.
    if (!source) {
      if (current()) {
        finishPreparation();
        reportFailure('CAMERA_INTERRUPTED', metrics);
        setError(withErrorCode('Получение камеры было прервано. Включите её повторно.', 'CAMERA_INTERRUPTED'));
        updateStatus('error');
      }
      return false;
    }
    if (!mountedRef.current || epoch !== epochRef.current) {
      if (!ordinary) source.getTracks().forEach(track => { track.enabled = false; });
      return false;
    }
    cameraSettingsRef.current = source.getVideoTracks()[0]?.getSettings?.() ?? {};
    setStream(source);
    const video = cameraOptions?.video;
    if (permissionOnly && !video) {
      source.getTracks().forEach(track => { track.enabled = ordinary && track.kind === 'video'; });
      finishPreparation();
      updateStatus('idle');
      return false;
    }
    if (ordinary && previewAbort) {
      const orientation = cameraOptions?.profile ?? profile;
      const { width, height } = VIDEO_RECORDING_PROFILES[orientation];
      metrics.cameraRequestedSize = `${width}x${height}`;
      metrics.cameraAcquisition ??= 'reused';
      if (!recordExistingPreview) {
        source.getVideoTracks().forEach(track => { if (!track.enabled) track.enabled = true; });
      }

      const ready = readyPreviewRef.current;
      const prepared = ready?.stream === source && ready.video === video && ready.orientation === orientation;
      const warm = video && (prepared || recordExistingPreview)
        && hasCameraFrame(video, source) && matchesCameraOrientation(video, orientation);
      let result = warm ? 'ready' : 'preview';
      if (video && !warm) {
        if (recordExistingPreview) {
          // Shutter must never renegotiate. Wait for the same preview to recover if it briefly loses orientation.
          if (await waitForCameraFrame(video, previewAbort.signal, orientation, source)) {
            result = 'ready';
          } else if (hasCameraFrame(video, source)) {
            result = 'orientation';
          }
        } else {
          result = await prepare(video, source, orientation, previewAbort, metrics, true);
        }
      }

      if (result === 'reopen' && current() && video) {
        readyPreviewRef.current = null;
        discardCamera();
        setStream(null);
        metrics.cameraRecovery = metrics.cameraFallbackResult;
        const acquisitionMs = Number(metrics.cameraAcquisitionMs ?? 0);
        try {
          const replacement = await acquire(facing, requireFacing, metrics);
          if (!current()) return false;
          if (replacement) {
            source = replacement;
            source.getVideoTracks().forEach(track => { track.enabled = true; });
            setStream(source);
            result = await prepare(video, source, orientation, previewAbort, metrics, false);
          } else {
            result = 'preview';
          }
        } catch (cause) {
          if (!current()) return false;
          finishPreparation();
          reportFailure('CAMERA_ACCESS_FAILED', {
            ...metrics, errorName: cause instanceof DOMException ? cause.name : 'unknown',
          }, cameraOptions?.profile ?? profile);
          setError(withErrorCode(cameraError(cause), 'CAMERA_ACCESS_FAILED'));
          updateStatus('error');
          return false;
        }
        metrics.cameraAcquisitionMs = String(acquisitionMs + Number(metrics.cameraAcquisitionMs ?? 0));
      }

      if (!current()) return false;
      finishPreparation();
      cameraSettingsRef.current = source.getVideoTracks()[0]?.getSettings?.() ?? {};
      metrics.cameraFacingMode = cameraSettingsRef.current.facingMode === 'user' ||
        cameraSettingsRef.current.facingMode === 'environment' ? cameraSettingsRef.current.facingMode : 'unknown';
      metrics.cameraPreviewSize = video ? `${video.videoWidth}x${video.videoHeight}` : undefined;
      metrics.cameraReadyMs = String(Math.round(performance.now() - started));

      if (!video || result === 'preview' || !hasCameraFrame(video, source) || liveStream(facing, requireFacing) !== source) {
        readyPreviewRef.current = null;
        reportFailure('CAMERA_PREVIEW_NOT_READY', metrics, orientation);
        discardCamera();
        setStream(null);
        setError(withErrorCode('Камера не передала изображение. Включите её повторно.', 'CAMERA_PREVIEW_NOT_READY'));
        updateStatus('error');
        return false;
      }
      if (result !== 'ready' || !matchesCameraOrientation(video, orientation)) {
        const direction = orientation === 'portrait' ? 'вертикальный' : 'горизонтальный';
        readyPreviewRef.current = null;
        reportFailure('CAMERA_ORIENTATION', metrics, orientation);
        setError(withErrorCode(`Камера Telegram не отдаёт ${direction} кадр. Можно выбрать готовое видео из галереи.`, 'CAMERA_ORIENTATION'));
        updateStatus('error');
        return false;
      }
      readyPreviewRef.current = { video, stream: source, orientation };
      if (permissionOnly) {
        if (!warm) reportFailure('CAMERA_PROFILE_READY', {
          ...metrics, cameraWidth: String(cameraSettingsRef.current.width ?? video.videoWidth),
          cameraHeight: String(cameraSettingsRef.current.height ?? video.videoHeight),
        }, orientation);
        updateStatus('idle');
        return false;
      }
    }
    source.getTracks().forEach(track => { if (!track.enabled) track.enabled = true; });
    recordingStreamRef.current = source;

    let recorder: MediaRecorder | null = null;
    try {
      let recorderInput = source;
      const actualFacing = cameraSettingsRef.current.facingMode;
      if (mirrorFrontCamera && !ordinary && facing === 'user' && actualFacing !== 'environment') {
        const controller = new AbortController();
        previewAbortRef.current = controller;
        try {
          const mirrored = await createMirroredCameraStream(source, controller.signal);
          if (!current()) { mirrored.dispose(); return false; }
          disposeRecordingFrames.current = mirrored.dispose;
          recorderInput = mirrored.stream;
          setStream(recorderInput);
        } catch (cause) {
          if (!current()) return false;
          reportFailure('CAMERA_PREVIEW_NOT_READY', { errorName: cause instanceof Error ? cause.name : 'unknown' });
          release();
          setError(withErrorCode('Не удалось подготовить изображение камеры. Попробуйте ещё раз.', 'CAMERA_PREVIEW_NOT_READY'));
          updateStatus('error');
          return false;
        } finally {
          if (previewAbortRef.current === controller) previewAbortRef.current = null;
        }
      }
      let chosen: MediaRecorderOptions | null = null;
      let lastStartErrorName = 'unknown';
      const startupFailures: string[] = [];
      let failedMp4 = [...failedMimeTypesRef.current].some(type => type.startsWith('video/mp4'));
      for (const attempt of candidates) {
        let candidateRecorder: MediaRecorder | null = null;
        try {
          candidateRecorder = new MediaRecorder(recorderInput, attempt);
          if (singleFileRecording) candidateRecorder.start();
          else candidateRecorder.start(1000);
          recorder = candidateRecorder;
          chosen = attempt;
          break;
        } catch (cause) {
          lastStartErrorName = cause instanceof DOMException ? cause.name : 'unknown';
          if (attempt.mimeType?.startsWith('video/mp4')) failedMp4 = true;
          failedMimeTypesRef.current.add(attempt.mimeType ?? '');
          startupFailures.push((attempt.mimeType ?? 'unknown') + ': ' + lastStartErrorName);
          if (candidateRecorder?.state !== 'inactive' && candidateRecorder) {
            try { candidateRecorder.stop(); } catch { /* Unusable candidate. */ }
          }
        }
      }
      if (!recorder || !chosen) {
        reportFailure('RECORDER_START_FAILED', {
          preferredFormat: preference, errorName: lastStartErrorName,
          attemptedFormat: candidates.map(item => item.mimeType).join(', '),
        });
        release();
        setError(withErrorCode('Ни один доступный формат видеозаписи не удалось запустить.', 'RECORDER_START_FAILED'));
        updateStatus('error');
        return false;
      }
      const options = chosen;
      if (startupFailures.length) reportFailure('RECORDER_MIME_ATTEMPT_FAILED', {
        attemptedFormat: startupFailures.join('; '),
        selectedFormat: options.mimeType,
        preferredFormat: preference,
      });
      if (ordinary) reportFailure('CAMERA_PROFILE_READY', {
        ...metrics, cameraStartMs: String(Math.round(performance.now() - started)),
      }, cameraOptions?.profile ?? profile);
      const activeRecorder = recorder;
      const settings = source.getVideoTracks()[0]?.getSettings?.() ?? {};
      const chunks: Blob[] = [];
      recorderRef.current = activeRecorder;
      startedAtRef.current = Date.now();
      stoppedAtRef.current = 0;
      if (options.mimeType?.startsWith('video/webm')) {
        reportFailure(preference === 'webm' ? 'WEBM_FORCED_MODE'
          : failedMp4 ? 'WEBM_RUNTIME_FALLBACK' : 'WEBM_AUTO_FALLBACK', {
          preferredFormat: preference, selectedFormat: options.mimeType,
          attemptedFormat: failedMp4 ? 'mp4-start-failed' : 'mp4-not-supported',
        });
      }
      activeRecorder.onerror = () => {
        if (recorderRef.current !== activeRecorder) return;
        failedMimeTypesRef.current.add(options.mimeType ?? '');
        reportFailure('RECORDER_RUNTIME_FAILED', { recorderMimeType: activeRecorder.mimeType,
          selectedFormat: options.mimeType });
        release();
        setError(withErrorCode('Произошла ошибка видеозаписи. Попробуйте ещё раз.', 'RECORDER_RUNTIME_FAILED'));
        updateStatus('error');
      };
      const expectAudio = source.getTracks().some(track => track.kind === 'audio');
      const failStopTimeout = (details: VideoRecordingDiagnostic['device']) => {
        failProcessing('RECORDER_STOP_TIMEOUT', 'Браузер не завершил запись. Попробуйте записать видео ещё раз.', details);
      };
      const finishRecording = (withoutStopEvent: boolean) => {
        if (recorderRef.current !== activeRecorder || epoch !== epochRef.current) return;
        recorderRef.current = null;
        onStopTimeoutRef.current = null;
        activeRecorder.ondataavailable = null;
        activeRecorder.onstop = null;
        activeRecorder.onerror = null;
        clearTimers();
        releaseRecordingInput();
        const recorderMimeType = activeRecorder.mimeType || chunks[0]?.type || '';
        const reportedTypes = [activeRecorder.mimeType, chunks[0]?.type].filter(Boolean);
        const isWebm = options.mimeType?.startsWith('video/webm') ?? false;
        const validReportedType = reportedTypes.length > 0 && reportedTypes.every(type => isWebm
          ? /^video\/webm(?:;|$)/i.test(type) && (!/codecs=/i.test(type) || /vp[89]/i.test(type))
          : /^video\/mp4(?:;|$)/i.test(type) && (!/codecs=/i.test(type) || /avc[13]/i.test(type)));
        const mimeType = isWebm ? 'video/webm' : 'video/mp4';
        const blob = new Blob(chunks, { type: mimeType });
        const durationMs = Math.min(maxDurationMs, Math.max(1, stoppedAtRef.current - startedAtRef.current));
        const interrupted = !stoppedAtRef.current;
        const stopDetails = { recorderMimeType, selectedFormat: options.mimeType,
          recordingSizeBytes: String(blob.size), recordingDurationMs: String(durationMs) };

        const finish = async () => {
          let validType = validReportedType;
          let recoveredDurationMs: number | undefined;
          // A generic container MIME cannot guarantee an editor-compatible codec.
          if (validType && !interrupted && blob.size > 0 &&
            (withoutStopEvent || options.mimeType === 'video/mp4' || isWebm)) {
            deadlineRef.current = window.setTimeout(() => {
              if (epoch !== epochRef.current) return;
              failProcessing('RECORDING_VALIDATION_TIMEOUT', 'Проверка записанного видео затянулась. Попробуйте записать его ещё раз.', {
                recorderMimeType, selectedFormat: options.mimeType, recordingSizeBytes: String(blob.size),
              });
            }, RECORDING_VALIDATION_TIMEOUT_MS);
            try {
              const media = await import('mediabunny');
              const { Input, BlobSource } = media;
              if (epoch !== epochRef.current) return;
              const input = new Input({ formats: [isWebm ? media.WEBM : media.MP4], source: new BlobSource(blob) });
              validationInputRef.current = input;
              try {
                const track = await input.getPrimaryVideoTrack();
                if (epoch !== epochRef.current) return;
                const codec = await track?.getCodec();
                validType = isWebm ? codec === 'vp8' || codec === 'vp9' : codec === 'avc';
                if (withoutStopEvent && track && validType && epoch === epochRef.current) {
                  const videoDuration = await trackDurationMs(track);
                  if (epoch !== epochRef.current) return;
                  const audio = expectAudio ? await input.getPrimaryAudioTrack() : null;
                  if (epoch !== epochRef.current) return;
                  const audioDuration = audio ? await trackDurationMs(audio) : expectAudio ? 0 : videoDuration;
                  if (coversRecording(videoDuration, durationMs) && coversRecording(audioDuration, durationMs)) {
                    recoveredDurationMs = Math.min(maxDurationMs, Math.max(1, Math.round(videoDuration)));
                  }
                }
              } finally {
                if (validationInputRef.current === input) {
                  validationInputRef.current = null;
                  input.dispose();
                }
              }
            } catch {
              validType = false;
            }
          }
          if (!mountedRef.current || epoch !== epochRef.current) return;
          clearTimers();
          if (withoutStopEvent && recoveredDurationMs === undefined) {
            failStopTimeout(stopDetails);
            return;
          }
          if (interrupted || !validType || blob.size === 0) {
            reportFailure(interrupted ? 'RECORDER_INTERRUPTED'
              : blob.size === 0 ? 'RECORDING_EMPTY' : 'RECORDED_FORMAT_INVALID', {
              recorderMimeType, selectedFormat: options.mimeType,
              recordingSizeBytes: String(blob.size),
              recordingDurationMs: String(durationMs),
              recorderVideoBitsPerSecond: String(activeRecorder.videoBitsPerSecond),
            });
            release();
            setError(withErrorCode(interrupted ? 'Камера прервала запись. Попробуйте ещё раз.'
              : !validType ? (isWebm
                ? 'Устройство вернуло несовместимый формат видеозаписи.'
                : 'Устройство не вернуло запись H.264 в MP4.')
              : 'Запись оказалась пустой. Попробуйте ещё раз.',
              interrupted ? 'RECORDER_INTERRUPTED' : !validType ? 'RECORDED_FORMAT_INVALID' : 'RECORDING_EMPTY'));
            updateStatus('error');
          } else {
            if (withoutStopEvent) reportFailure('RECORDER_STOP_TIMEOUT', stopDetails);
            const clip = { blob, mimeType, durationMs: recoveredDurationMs ?? durationMs,
              capture: { settings, recorderMimeType, videoBitsPerSecond: activeRecorder.videoBitsPerSecond } };
            updateStatus('idle');
            resolveStopRef.current?.(clip);
            onRecordedRef.current?.(clip);
          }
          resolveStopRef.current = null;
        };
        void finish();
      };
      activeRecorder.ondataavailable = event => {
        if (recorderRef.current !== activeRecorder || event.data.size === 0) return;
        chunks.push(event.data);
        // With no timeslice or requestData(), the blob delivered after stop() is the whole recording.
        if (singleFileRecording && activeRecorder.state === 'inactive' && statusRef.current === 'processing') {
          finishRecording(false);
        }
      };
      activeRecorder.onstop = () => finishRecording(false);
      onStopTimeoutRef.current = () => {
        if (ordinary && activeRecorder.state === 'inactive' && chunks.length) {
          finishRecording(true);
        } else {
          failStopTimeout({ recorderMimeType: activeRecorder.mimeType, selectedFormat: options.mimeType });
        }
      };
      setElapsedMs(0);
      updateStatus('recording');
      const tick = () => setElapsedMs(Math.min(maxDurationMs, Math.max(0, Date.now() - startedAtRef.current)));
      tickRef.current = window.setInterval(tick, 250);
      deadlineRef.current = window.setTimeout(() => { void stop(); }, maxDurationMs);
      return true;
    } catch (cause) {
      reportFailure('RECORDER_START_FAILED', { errorName: cause instanceof DOMException ? cause.name : 'unknown' });
      recorderRef.current = null;
      releaseRecordingInput();
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* Startup already failed. */ }
      }
      release();
      setError(withErrorCode('Формат записи не поддерживается этим устройством.', 'RECORDER_START_FAILED'));
      updateStatus('error');
      return false;
    }
  }, [acquire, clearTimers, discardCamera, failProcessing, liveStream, maxDurationMs, mirrorFrontCamera, prepare, profile,
    release, releaseRecordingInput, reportFailure, stop, updateStatus]);

  useEffect(() => {
    mountedRef.current = true;
    const onHidden = () => { if (document.visibilityState === 'hidden') release(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', release);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [release]);

  const dismissUnsupportedFormat = useCallback(() => {
    setError(current => current === UNSUPPORTED_AVC ? '' : current);
  }, []);

  const unsupportedFormat = recordingError === UNSUPPORTED_AVC;
  const error = unsupportedFormat
    ? withErrorCode('Этот Telegram WebView не поддерживает запись H.264 в MP4 или VP8/VP9 в WebM.', 'UNSUPPORTED_MP4_AVC')
    : recordingError;
  return { start, stop, cancel, release, status, error, unsupportedFormat, dismissUnsupportedFormat, stream, elapsedMs,
    progress: Math.min(1, elapsedMs / maxDurationMs),
    hasStream: camera.hasStream };
}
