// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVideoNoteRecorder } from './useVideoNoteRecorder';

const recoveredMedia = vi.hoisted(() => ({ videoSeconds: 0, audioSeconds: 0 }));
vi.mock('mediabunny', () => ({
  MP4: {},
  WEBM: {},
  BlobSource: class { constructor(_blob: Blob) {} },
  Input: class {
    constructor(_options: unknown) {}
    async getPrimaryVideoTrack() {
      return {
        getCodec: async () => 'avc',
        getFirstTimestamp: async () => 0,
        computeDuration: async () => recoveredMedia.videoSeconds,
      };
    }
    async getPrimaryAudioTrack() {
      return recoveredMedia.audioSeconds > 0 ? {
        getFirstTimestamp: async () => 0,
        computeDuration: async () => recoveredMedia.audioSeconds,
      } : null;
    }
    dispose() {}
  },
}));

const mimeType = 'video/mp4;codecs=avc1,mp4a.40.2';
const getUserMedia = vi.fn();
const previousDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

class Recorder {
  static isTypeSupported = vi.fn((type: string) => type === mimeType);
  static latest: Recorder;
  mimeType = mimeType;
  videoBitsPerSecond = 960_000;
  state: RecordingState = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(_stream: MediaStream, readonly options: MediaRecorderOptions) {
    Recorder.latest = this;
  }

  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['video'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const settings = { width: 640, height: 480, frameRate: 24 };
function attachedPreview(source: MediaStream | null, width: number, height: number) {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    srcObject: { value: source },
    videoWidth: { value: width },
    videoHeight: { value: height },
    readyState: { value: 2 },
  });
  return video;
}

function camera() {
  const video = { kind: 'video', readyState: 'live', stop: vi.fn(), getSettings: () => settings };
  const audio = { kind: 'audio', readyState: 'live', stop: vi.fn() };
  getUserMedia.mockResolvedValue({ getTracks: () => [video, audio], getVideoTracks: () => [video] });
  return { video, audio };
}

beforeEach(() => {
  vi.useFakeTimers();
  getUserMedia.mockReset();
  Recorder.isTypeSupported.mockClear();
  vi.stubGlobal('MediaRecorder', Recorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (previousDevices) Object.defineProperty(navigator, 'mediaDevices', previousDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

it.each([
  ['circle', 480, 488, 60_000],
  ['landscape', 1280, 720, 180_000],
  ['portrait', 720, 1280, 180_000],
] as const)('requests the %s profile and reports actual capture settings', async (profile, width, height, durationMs) => {
  camera();
  const recorded = vi.fn();
  const { result } = renderHook(() => useVideoNoteRecorder(recorded, profile));
  if (profile === 'circle') {
    await act(async () => { expect(await result.current.start()).toBe(true); });
  } else {
    await act(async () => { await result.current.start('user', true); });
    const video = attachedPreview(result.current.stream, width, height);
    await act(async () => { expect(await result.current.start('user', false, { video, profile })).toBe(true); });
  }

  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
    video: profile === 'circle'
      ? { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 }, facingMode: { ideal: 'user' } }
      : { facingMode: { ideal: 'user' } },
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  expect(Recorder.latest.options).toEqual({ mimeType, videoBitsPerSecond: 1_000_000 });
  await act(async () => { await vi.advanceTimersByTimeAsync(durationMs - 1); });
  expect(recorded).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(recorded).toHaveBeenCalledOnce();
  expect(recorded).toHaveBeenCalledWith(expect.objectContaining({
    mimeType: 'video/mp4', durationMs, capture: { settings, recorderMimeType: mimeType, videoBitsPerSecond: 960_000 },
  }));
});

it('explains missing AVC support before requesting camera access', async () => {
  Recorder.isTypeSupported.mockReturnValue(false);
  try {
    const { result } = renderHook(() => useVideoNoteRecorder());
    await act(async () => { await result.current.start(); });
    expect(result.current.error).toContain('H.264');
    expect(getUserMedia).not.toHaveBeenCalled();
  } finally {
    Recorder.isTypeSupported.mockImplementation(type => type === mimeType);
  }
});

it('reports denied camera access', async () => {
  getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
  const { result } = renderHook(() => useVideoNoteRecorder());
  await act(async () => { await result.current.start(); });
  expect(result.current.error).toContain('Нет доступа');
});

it.each(['error', 'pagehide', 'hidden', 'unmount'] as const)(
  'releases both tracks and discards the partial take after %s', async event => {
    const { video, audio } = camera();
    const recorded = vi.fn();
    const { result, unmount } = renderHook(() => useVideoNoteRecorder(recorded, 'portrait'));
    await act(async () => { await result.current.start('user', true); });
    const videoElement = attachedPreview(result.current.stream, 720, 1280);
    await act(async () => {
      expect(await result.current.start('user', false, { video: videoElement, profile: 'portrait' })).toBe(true);
    });
    const visibility = event === 'hidden' ? vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden') : null;
    try {
      act(() => {
        if (event === 'error') Recorder.latest.onerror?.();
        else if (event === 'pagehide') window.dispatchEvent(new Event('pagehide'));
        else if (event === 'hidden') document.dispatchEvent(new Event('visibilitychange'));
        else unmount();
      });
      expect(video.stop).toHaveBeenCalledOnce();
      expect(audio.stop).toHaveBeenCalledOnce();
      expect(recorded).not.toHaveBeenCalled();
      if (event === 'error') expect(result.current.error).toContain('ошибка видеозаписи');
    } finally {
      visibility?.mockRestore();
    }
  },
);

it.each([
  { width: 720, height: 1280, starts: true },
  { width: 1280, height: 720, starts: false },
  { width: 720, height: 720, starts: false },
])('only starts portrait recording with a portrait camera frame ($width × $height)', async ({ width, height, starts }) => {
  camera();
  const { result } = renderHook(() => useVideoNoteRecorder(undefined, 'portrait'));
  await act(async () => { await result.current.start('environment', true); });
  const source = result.current.stream;
  expect(source).not.toBeNull();
  const video = document.createElement('video');
  Object.defineProperties(video, {
    srcObject: { value: source },
    videoWidth: { value: width },
    videoHeight: { value: height },
    readyState: { value: 2 },
  });
  const previousRecorder = Recorder.latest;
  await act(async () => {
    expect(await result.current.start('environment', false, { video, profile: 'portrait' })).toBe(starts);
  });
  if (starts) {
    expect(Recorder.latest).not.toBe(previousRecorder);
    expect(result.current.status).toBe('recording');
  } else {
    expect(Recorder.latest).toBe(previousRecorder);
    expect(result.current.error).toContain('не отдаёт вертикальный кадр');
  }
});

it.each([
  { videoSeconds: 4.9, audioSeconds: 5, recovered: true },
  { videoSeconds: 3, audioSeconds: 5, recovered: false },
  { videoSeconds: 5, audioSeconds: 0, recovered: false },
])('checks video and audio coverage when stop never arrives ($videoSeconds s video, $audioSeconds s audio)', async ({
  videoSeconds, audioSeconds, recovered,
}) => {
  camera();
  recoveredMedia.videoSeconds = videoSeconds;
  recoveredMedia.audioSeconds = audioSeconds;
  const stop = vi.spyOn(Recorder.prototype, 'stop').mockImplementationOnce(function (this: Recorder) {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['recording'], { type: mimeType }) });
  });
  try {
    const recorded = vi.fn();
    const { result } = renderHook(() => useVideoNoteRecorder(recorded, 'portrait'));
    await act(async () => { await result.current.start('user', true); });
    const video = attachedPreview(result.current.stream, 720, 1280);
    await act(async () => {
      expect(await result.current.start('user', false, { video, profile: 'portrait' })).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
    });

    const lateStop = Recorder.latest.onstop;
    let pendingStop!: ReturnType<typeof result.current.stop>;
    act(() => { pendingStop = result.current.stop(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_999); });
    expect(result.current.status).toBe('processing');
    expect(recorded).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      const clip = await pendingStop;
      if (recovered) expect(clip).toEqual(expect.objectContaining({ mimeType: 'video/mp4', durationMs: 4900 }));
      else expect(clip).toBeNull();
    });
    act(() => lateStop?.());
    if (recovered) {
      expect(result.current.status).toBe('idle');
      expect(recorded).toHaveBeenCalledOnce();
    } else {
      expect(result.current.error).toContain('RECORDER_STOP_TIMEOUT');
      expect(recorded).not.toHaveBeenCalled();
    }
  } finally {
    stop.mockRestore();
  }
});

it('completes repeated iPhone recordings as soon as the final file arrives without a stop event', async () => {
  camera();
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)');
  const browserStart = vi.spyOn(Recorder.prototype, 'start');
  const browserStop = vi.spyOn(Recorder.prototype, 'stop').mockImplementation(function (this: Recorder) {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['complete video'], { type: mimeType }) });
  });
  try {
    const recorded = vi.fn();
    const { result } = renderHook(() => useVideoNoteRecorder(recorded, 'portrait'));
    await act(async () => { await result.current.start('user', true); });
    const video = attachedPreview(result.current.stream, 720, 1280);

    for (let take = 1; take <= 2; take++) {
      await act(async () => {
        expect(await result.current.start('user', false, { video, profile: 'portrait' })).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
      });
      const lateStop = Recorder.latest.onstop;
      await act(async () => {
        await expect(result.current.stop()).resolves.toMatchObject({ mimeType: 'video/mp4', durationMs: 1000 });
      });
      act(() => lateStop?.());
      expect(result.current.status).toBe('idle');
      expect(recorded).toHaveBeenCalledTimes(take);
    }

    expect(browserStart.mock.calls).toEqual([[], []]);
  } finally {
    browserStop.mockRestore();
    browserStart.mockRestore();
    userAgent.mockRestore();
  }
});

it('releases the previous camera and microphone before previewing the next browser take', async () => {
  const first = camera();
  const second = camera();
  const recorded = vi.fn();
  const { result } = renderHook(() => useVideoNoteRecorder(recorded, 'portrait', true, true));

  for (const media of [first, second]) {
    const source = { getTracks: () => [media.video, media.audio], getVideoTracks: () => [media.video],
      getAudioTracks: () => [media.audio] };
    getUserMedia.mockResolvedValueOnce(source);
    await act(async () => { await result.current.start('user', true); });
    expect(result.current.stream).toBe(source);
    expect(media.audio).toHaveProperty('enabled', false);
    const video = attachedPreview(result.current.stream, 720, 1280);
    await act(async () => { expect(await result.current.start('user', false, { video, profile: 'portrait' })).toBe(true); });
    expect(media.video.stop).not.toHaveBeenCalled();
    await act(async () => { await expect(result.current.stop()).resolves.toMatchObject({ mimeType: 'video/mp4' }); });
    expect(media.video.stop).toHaveBeenCalledOnce();
    expect(media.audio.stop).toHaveBeenCalledOnce();
    expect(result.current.stream).toBeNull();
  }
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  expect(recorded).toHaveBeenCalledTimes(2);
});
