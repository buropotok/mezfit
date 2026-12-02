import type { VideoRecordingDiagnostic } from '../../shared/video-recording-diagnostic';
import { usesSensorCameraDimensions, VIDEO_RECORDING_PROFILES, type VideoRecordingProfile } from './video-recording-profile';

type CameraOrientation = Exclude<VideoRecordingProfile, 'circle'>;

export function matchesCameraOrientation(video: HTMLVideoElement, profile: CameraOrientation): boolean {
  return video.readyState >= 2 && (profile === 'portrait'
    ? video.videoHeight > video.videoWidth
    : video.videoWidth > video.videoHeight);
}

export function hasCameraFrame(video: HTMLVideoElement, source?: MediaStream): boolean {
  if (source) {
    const track = source.getVideoTracks()[0];
    if (video.srcObject !== source || track?.readyState !== 'live' || !track.enabled || track.muted) return false;
  }
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
}

/**
 * Adapted from LiveKit waitForFirstVideoFrame (Apache-2.0, Copyright 2021 LiveKit, Inc.).
 * Modified by Mezfit. See docs/architecture/livekit-camera-provenance.md.
 */
export async function waitForCameraFrame(
  video: HTMLVideoElement, signal: AbortSignal, orientation?: CameraOrientation, source?: MediaStream,
  fresh = false,
): Promise<boolean> {
  const track = source?.getVideoTracks()[0];
  if (signal.aborted || (source && (!track || track.readyState === 'ended' || !track.enabled))) return false;

  const ready = () => hasCameraFrame(video, source) && (!orientation || matchesCameraOrientation(video, orientation));
  const supportsFrameCallback = typeof video.requestVideoFrameCallback === 'function';
  const wasRendering = ready();
  if (!fresh && !supportsFrameCallback && wasRendering) return true;

  // Without rVFC, loadeddata on an already decoded preview is one-shot. Pull
  // a fresh frame from the same track after changing constraints if necessary.
  const existingElement = supportsFrameCallback || !fresh || !track
    || video.srcObject !== source || video.readyState < 2 || typeof MediaStream === 'undefined';
  const element = existingElement ? video : document.createElement('video');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frameHandle: number | undefined;
  let onLoadedData: (() => void) | undefined;
  let onPreviewResize: (() => void) | undefined;
  let onAbort: (() => void) | undefined;
  let onEnded: (() => void) | undefined;
  let loadedCurrentFrame = false;
  try {
    if (!existingElement && track) {
      element.playsInline = true;
      element.muted = true;
      element.srcObject = new MediaStream([track]);
    }
    return await new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(!fresh && (wasRendering || loadedCurrentFrame) && Boolean(source) && ready()), 2500);
      onAbort = () => resolve(false);
      onEnded = () => resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
      track?.addEventListener?.('ended', onEnded, { once: true });

      if (supportsFrameCallback) {
        onLoadedData = () => { if (ready()) loadedCurrentFrame = true; };
        element.addEventListener('loadeddata', onLoadedData);
        const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
          frameHandle = undefined;
          // Metadata and the displayed preview must describe the same orientation.
          const matches = !orientation || (orientation === 'portrait'
            ? metadata.height > metadata.width : metadata.width > metadata.height);
          if (matches && ready()) resolve(true);
          else frameHandle = element.requestVideoFrameCallback(onFrame);
        };
        frameHandle = element.requestVideoFrameCallback(onFrame);
      } else {
        const check = () => { if (ready()) resolve(true); };
        onLoadedData = () => {
          if (existingElement || (element.videoWidth === video.videoWidth && element.videoHeight === video.videoHeight)) check();
        };
        onPreviewResize = check;
        element.addEventListener('loadeddata', onLoadedData);
        video.addEventListener('resize', onPreviewResize);
        if (!existingElement) {
          // A rejected play() (for example Safari low power mode) does not
          // invalidate the frame events that the browser can still deliver.
          void element.play()?.catch(() => undefined);
        }
      }
    });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    if (frameHandle !== undefined) element.cancelVideoFrameCallback?.(frameHandle);
    if (onLoadedData) element.removeEventListener('loadeddata', onLoadedData);
    if (onPreviewResize) video.removeEventListener('resize', onPreviewResize);
    if (onAbort) signal.removeEventListener('abort', onAbort);
    if (onEnded) track?.removeEventListener?.('ended', onEnded);
    if (!existingElement) {
      if (element.srcObject) {
        try { element.pause(); }
        finally { element.srcObject = null; }
      }
    }
  }
}

function cameraProfileConstraints(
  profile: CameraOrientation, track: MediaStreamTrack,
): MediaTrackConstraints {
  const { width, height } = VIDEO_RECORDING_PROFILES[usesSensorCameraDimensions() ? 'landscape' : profile];
  const capabilities = track.getCapabilities?.();
  const bounded = (value: number, range?: { min?: number; max?: number }) =>
    Math.min(range?.max ?? value, Math.max(range?.min ?? 0, value));
  return {
    width: { ideal: bounded(width, capabilities?.width) },
    height: { ideal: bounded(height, capabilities?.height) },
    frameRate: { ideal: bounded(30, capabilities?.frameRate) },
  };
}

type CameraPreparation = 'ready' | 'interrupted' | 'preview' | 'orientation' | 'reopen';

export async function prepareCameraProfile(
  video: HTMLVideoElement, source: MediaStream, profile: CameraOrientation,
  signal: AbortSignal, metrics: VideoRecordingDiagnostic['device'], allowNegotiation: boolean,
): Promise<CameraPreparation> {
  const started = performance.now();
  if (!await waitForCameraFrame(video, signal, undefined, source)) {
    return signal.aborted ? 'interrupted' : 'preview';
  }
  if (signal.aborted) return 'interrupted';
  metrics.cameraFirstFrameMs ??= String(Math.round(performance.now() - started));
  const track = source.getVideoTracks()[0];
  const before = track.getSettings?.() ?? {};
  const { width, height } = VIDEO_RECORDING_PROFILES[profile];
  metrics.cameraInitialSize ??= `${video.videoWidth}x${video.videoHeight}`;
  if (before.frameRate !== undefined) metrics.cameraInitialFps ??= String(before.frameRate);
  const oriented = matchesCameraOrientation(video, profile);
  const atTarget = oriented && video.videoWidth === width && video.videoHeight === height
    && (before.frameRate === undefined || Math.abs(before.frameRate - 30) < 1);

  if (atTarget || !allowNegotiation || typeof track.applyConstraints !== 'function') {
    metrics.cameraFallbackResult = atTarget ? 'already-ready' : allowNegotiation ? 'unsupported' : 'baseline';
    return oriented ? 'ready' : 'orientation';
  }

  const negotiationStarted = performance.now();
  // Preserve the Android sensor-size recovery after first trying the requested
  // dimensions. Apple mobile already gets sensor dimensions on the first attempt.
  const formats: CameraOrientation[] = [profile];
  if (!oriented && profile === 'portrait' && !usesSensorCameraDimensions()) formats.push('landscape');
  try {
    for (const format of formats) {
      try {
        // LocalTrack.restart applies format constraints separately from device selection.
        await track.applyConstraints(cameraProfileConstraints(format, track));
        if (signal.aborted) return 'interrupted';
        if (await waitForCameraFrame(video, signal, profile, source, true)) {
          metrics.cameraFallbackResult = 'success';
          if (format !== profile) metrics.cameraRecovery = 'sensor-dimensions';
          return 'ready';
        }
        metrics.cameraFallbackResult = 'orientation-mismatch';
      } catch (error) {
        if (signal.aborted) return 'interrupted';
        metrics.cameraFallbackResult = 'constraints-failed';
        metrics.errorName = error instanceof DOMException ? error.name : 'unknown';
        // A rejected change can preserve the last good stream. Verify a fresh
        // frame before accepting that stream as a fallback.
        if (oriented && await waitForCameraFrame(video, signal, profile, source, true)) return 'ready';
      }
      if (signal.aborted) return 'interrupted';
      if (!hasCameraFrame(video, source)) return 'reopen';
    }
  } finally {
    metrics.cameraNegotiationMs = String(Math.round(performance.now() - negotiationStarted));
  }
  // Reopen only when there was a working orientation to restore. The same
  // baseline request cannot fix a live camera that started in the wrong orientation.
  return oriented ? 'reopen' : 'orientation';
}
