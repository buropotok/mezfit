import { retainSessionMicrophone } from '../voice-note/sessionMicrophone';
import type { VideoRecordingProfile } from './video-recording-profile';
import type { VideoRecordingDiagnostic } from '../../shared/video-recording-diagnostic';
import { requestCircleCamera, requestOrdinaryCamera } from './camera-acquisition';
import type { VideoNoteFacingMode } from './useVideoNoteCameraSession';

let source: MediaStream | undefined;
let configuration: string | undefined;
let pending: Promise<void> | undefined;
let owner: symbol | undefined;
let generation = 0;
let ordinaryAcquisition: Promise<void> | undefined;
const knownDevices = new Map<VideoNoteFacingMode, string>();

function exitSession() {
  knownDevices.clear();
  closeSession();
}

function closeSession() {
  generation += 1;
  pending = undefined;
  owner = undefined;
  configuration = undefined;
  source?.getTracks().forEach(track => track.stop());
  source = undefined;
  if (knownDevices.size === 0) window.removeEventListener('pagehide', exitSession);
}

export function hasCameraSessionAccess() {
  const tracks = source?.getTracks() ?? [];
  return tracks.length > 0 && tracks.every(track => track.readyState !== 'ended');
}

export function matchesCameraFacing(stream: MediaStream, facing: VideoNoteFacingMode) {
  const actualFacing = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
  return !actualFacing || actualFacing === facing;
}

export function hasSessionCamera(facing: VideoNoteFacingMode, profile: VideoRecordingProfile, requireFacing = false) {
  const tracks = source?.getTracks() ?? [];
  return !!source && configuration === JSON.stringify([facing, profile]) && tracks.length > 0
    && tracks.every(track => track.readyState !== 'ended') && (!requireFacing || matchesCameraFacing(source, facing));
}

export function ownsSessionCamera(token: symbol) {
  return owner === token;
}

export function parkSessionCamera(token: symbol) {
  if (owner !== token) return;
  if (pending && pending === ordinaryAcquisition) {
    closeSession();
    return;
  }
  owner = undefined;
  source?.getTracks().forEach(track => { track.enabled = false; });
}

export function discardSessionCamera(token: symbol) {
  if (owner === token) closeSession();
}

/** A screen borrows the shared source. Page exit, camera switches and stalled previews can end it. */
export async function acquireSessionCamera(
  token: symbol, facing: VideoNoteFacingMode, profile: VideoRecordingProfile, requireFacing = false,
  metrics: VideoRecordingDiagnostic['device'] = {},
): Promise<MediaStream | null> {
  if (owner && owner !== token) throw new DOMException('Camera in use', 'NotReadableError');
  const key = JSON.stringify([facing, profile]);
  const previous = ordinaryAcquisition ?? (profile === 'circle' ? undefined : pending);
  if (configuration !== key || (!pending && !hasSessionCamera(facing, profile, requireFacing))) {
    closeSession();
    configuration = key;
  }
  owner = token;
  const acquisitionGeneration = generation;
  window.addEventListener('pagehide', exitSession, { once: true });
  if (!hasSessionCamera(facing, profile, requireFacing) && !pending) {
    const requestGeneration = generation;
    const current = () => generation === requestGeneration && owner === token;
    const requestSource = async () => {
      if (previous) await previous.catch(() => undefined);
      if (generation !== requestGeneration) throw new DOMException('Camera session closed', 'AbortError');
      return profile === 'circle' ? requestCircleCamera(facing, requireFacing)
        : requestOrdinaryCamera(facing, requireFacing, knownDevices, current, metrics);
    };
    const request = requestSource().then(stream => {
      if (generation !== requestGeneration) {
        stream.getTracks().forEach(track => track.stop());
        throw new DOMException('Camera session closed', 'AbortError');
      }
      if (requireFacing && !matchesCameraFacing(stream, facing)) {
        stream.getTracks().forEach(track => track.stop());
        throw new DOMException('Requested camera unavailable', 'OverconstrainedError');
      }
      stream.getTracks().forEach(track => { track.enabled = false; });
      source = stream;
      retainSessionMicrophone(stream);
    }).finally(() => {
      if (pending === request) pending = undefined;
      if (ordinaryAcquisition === request) ordinaryAcquisition = undefined;
    });
    if (profile !== 'circle') ordinaryAcquisition = request;
    pending = request;
  }
  try {
    await pending;
    if (owner !== token || generation !== acquisitionGeneration || !source) return null;
    if (requireFacing && !matchesCameraFacing(source, facing)) {
      throw new DOMException('Requested camera unavailable', 'OverconstrainedError');
    }
    return source;
  } catch (error) {
    if (generation === acquisitionGeneration) parkSessionCamera(token);
    throw error;
  }
}
