/**
 * Adapted from LiveKit client-sdk-js createLocalTracks and LocalTrack.restart.
 * Copyright 2021 LiveKit, Inc. Licensed under Apache-2.0.
 * Modified by Mezfit. See docs/architecture/livekit-camera-provenance.md.
 */
import type { VideoRecordingDiagnostic } from '../../shared/video-recording-diagnostic';
import type { VideoNoteFacingMode } from './useVideoNoteCameraSession';
import { videoRecordingConstraints } from './video-recording-profile';

type CameraMetrics = VideoRecordingDiagnostic['device'];
const audio = { echoCancellation: true, noiseSuppression: true };

export function requestCircleCamera(facing: VideoNoteFacingMode, requireFacing: boolean) {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: requireFacing ? { exact: facing } : { ideal: facing }, ...videoRecordingConstraints('circle') },
    audio,
  });
}

/** Caches only IDs that reported the requested facing. The owner clears them on page exit. */
export async function requestOrdinaryCamera(
  facing: VideoNoteFacingMode,
  requireFacing: boolean,
  knownDevices: Map<VideoNoteFacingMode, string>,
  current: () => boolean,
  metrics: CameraMetrics,
): Promise<MediaStream> {
  const started = performance.now();
  const facingMode = requireFacing ? { exact: facing } : { ideal: facing };
  const knownDeviceId = knownDevices.get(facing);
  const video: MediaTrackConstraints = knownDeviceId ? { deviceId: knownDeviceId } : { facingMode };
  let retryVideoOptions: MediaTrackConstraints | undefined;
  // From createLocalTracks: a string ID is an exact match on the first attempt.
  if (typeof video.deviceId === 'string') {
    const deviceId = video.deviceId;
    video.deviceId = { exact: deviceId };
    retryVideoOptions = { facingMode };
  }
  let stream: MediaStream;
  metrics.cameraAcquisition = retryVideoOptions ? 'device-exact' : requireFacing ? 'facing-exact' : 'facing-ideal';
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio });
    } catch (error) {
      // LiveKit retries a string deviceId as ideal. Mezfit returns to the
      // facing intent so the browser cannot silently substitute the other camera.
      if (!current() || !retryVideoOptions || !(error instanceof DOMException) ||
        !['OverconstrainedError', 'ConstraintNotSatisfiedError', 'NotFoundError', 'DevicesNotFoundError'].includes(error.name)) {
        throw error;
      }
      knownDevices.delete(facing);
      metrics.cameraAcquisition = 'device-to-facing';
      stream = await navigator.mediaDevices.getUserMedia({ video: retryVideoOptions, audio });
    }
  } finally {
    metrics.cameraAcquisitionMs = String(Math.round(performance.now() - started));
  }

  try {
    if (!current()) throw new DOMException('Camera session closed', 'AbortError');
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.();
    const actual = settings?.facingMode;
    metrics.cameraFacingMode = actual === 'user' || actual === 'environment' ? actual : 'unknown';
    const usedDeviceId = metrics.cameraAcquisition === 'device-exact';
    const supported = requireFacing && !actual && !usedDeviceId
      ? navigator.mediaDevices.getSupportedConstraints?.() : undefined;
    if (!track || (requireFacing && actual && actual !== facing) || (supported && !supported.facingMode)
      || (requireFacing && knownDeviceId && metrics.cameraAcquisition === 'device-exact'
        && settings?.deviceId && settings.deviceId !== knownDeviceId)) {
      throw new DOMException('Requested camera unavailable', 'OverconstrainedError');
    }
    if (actual === facing && settings?.deviceId && settings.deviceId !== 'default') {
      knownDevices.set(facing, settings.deviceId);
    }
    return stream;
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}
