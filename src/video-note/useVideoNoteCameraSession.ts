import { useCallback, useEffect, useRef } from 'react';

import { acquireSessionCamera, discardSessionCamera, hasCameraSessionAccess, hasSessionCamera, matchesCameraFacing, ownsSessionCamera, parkSessionCamera } from './sessionCamera';
import type { VideoRecordingProfile } from './video-recording-profile';
import type { VideoRecordingDiagnostic } from '../../shared/video-recording-diagnostic';
import { requestCircleCamera, requestOrdinaryCamera } from './camera-acquisition';
import { prepareCameraProfile } from './camera-orientation';

export type VideoNoteFacingMode = 'user' | 'environment';

/**
 * Owns a single camera+microphone session for one mounted video-note recorder.
 * Shared product recorders park the source across navigation within Mezfit.
 * This hook is independent of Settings, so a discussion composer can reuse it.
 */
export function useVideoNoteCameraSession(profile: VideoRecordingProfile = 'circle', session = false) {
  const token = useRef(Symbol('camera lease'));
  const streamRef = useRef<MediaStream | null>(null);
  const facingRef = useRef<VideoNoteFacingMode | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(false);
  const localRequest = useRef<Promise<MediaStream> | null>(null);
  const knownDevices = useRef(new Map<VideoNoteFacingMode, string>());
  const preparing = useRef<AbortController | null>(null);

  const liveStream = useCallback((facing?: VideoNoteFacingMode, requireFacing = false): MediaStream | null => {
    const stream = streamRef.current;
    if (session && !ownsSessionCamera(token.current)) return null;
    if (!stream || (facing && (facing !== facingRef.current || (requireFacing && !matchesCameraFacing(stream, facing))))) return null;
    const tracks = stream.getTracks();
    // A WebView may revoke a track while the app is backgrounded. Reacquire then.
    if (tracks.length === 0 || tracks.some((track) => track.readyState === 'ended')) return null;
    return stream;
  }, [session]);

  const release = useCallback(() => {
    requestIdRef.current += 1;
    const stream = streamRef.current;
    streamRef.current = null;
    facingRef.current = null;
    const operation = preparing.current;
    preparing.current = null;
    operation?.abort();
    if (session) {
      if (operation) discardSessionCamera(token.current);
      else parkSessionCamera(token.current);
    } else {
      stream?.getTracks().forEach(track => track.stop());
    }
  }, [session]);

  const discard = useCallback(() => {
    if (session) discardSessionCamera(token.current);
    release();
  }, [release, session]);

  const acquire = useCallback(async (
    facing: VideoNoteFacingMode, requireFacing = false, metrics: VideoRecordingDiagnostic['device'] = {},
  ): Promise<MediaStream | null> => {
    const existing = liveStream(facing, requireFacing);
    if (existing) return existing;

    // When a stream is dead or the camera changes, dispose it before reacquiring.
    release();
    const requestId = ++requestIdRef.current;
    const current = () => mountedRef.current && requestId === requestIdRef.current;
    const acquireOrdinaryLocal = async () => {
      if (localRequest.current) await localRequest.current.catch(() => undefined);
      if (!current()) return null;
      const request = requestOrdinaryCamera(facing, requireFacing, knownDevices.current, current, metrics);
      localRequest.current = request;
      try { return await request; }
      finally { if (localRequest.current === request) localRequest.current = null; }
    };
    const stream = session ? await acquireSessionCamera(token.current, facing, profile, requireFacing, metrics)
      : profile === 'circle' ? await requestCircleCamera(facing, requireFacing)
        : await acquireOrdinaryLocal();
    if (!stream) return null;
    if (!current()) {
      if (!session) stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    if (!session && requireFacing && !matchesCameraFacing(stream, facing)) {
      stream.getTracks().forEach(track => track.stop());
      throw new DOMException('Requested camera unavailable', 'OverconstrainedError');
    }

    streamRef.current = stream;
    facingRef.current = facing;
    return stream;
  }, [liveStream, profile, release, session]);

  const prepare = useCallback(async (
    video: HTMLVideoElement, stream: MediaStream, orientation: 'portrait' | 'landscape',
    operation: AbortController, metrics: VideoRecordingDiagnostic['device'], allowNegotiation: boolean,
  ) => {
    if (preparing.current || operation.signal.aborted || liveStream() !== stream) return 'interrupted';
    preparing.current = operation;
    try {
      return await prepareCameraProfile(video, stream, orientation, operation.signal, metrics, allowNegotiation);
    } finally {
      if (preparing.current === operation) preparing.current = null;
    }
  }, [liveStream]);

  useEffect(() => {
    mountedRef.current = true;
    // pagehide covers full Mini App navigation/closure in WebViews that keep React mounted.
    const onPageExit = () => {
      knownDevices.current.clear();
      release();
    };
    window.addEventListener('pagehide', onPageExit);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', onPageExit);
      onPageExit();
    };
  }, [release]);

  return { acquire, liveStream, prepare, release, discard,
    hasStream: (facing: VideoNoteFacingMode, includeOtherProfiles = false) => liveStream(facing) !== null
      || (session && (includeOtherProfiles ? hasCameraSessionAccess() : hasSessionCamera(facing, profile))) };
}
