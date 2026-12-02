import {
  isVideoHardwareAccelerationMode, type VideoHardwareAccelerationMode,
} from '../../shared/video-recording-diagnostic';

const STORAGE_KEY = 'mezfit.video-hardware-acceleration-v1';

export function getVideoHardwareAccelerationPreference(): VideoHardwareAccelerationMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isVideoHardwareAccelerationMode(stored)) return stored;
  } catch {
    // Some WebViews disable local storage.
  }
  return 'no-preference';
}

export function setVideoHardwareAccelerationPreference(mode: VideoHardwareAccelerationMode): boolean {
  try {
    if (mode === 'no-preference') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}
