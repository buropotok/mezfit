// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KonstaProvider } from 'konsta/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { VideoNoteFacingMode } from '../video-note/useVideoNoteCameraSession';
import { DiscussionVideoRecorder } from './DiscussionVideoRecorder';

const record = vi.fn<(stream: MediaStream) => void>();
const previousDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

class TestRecorder {
  static isTypeSupported() { return true; }
  state: RecordingState = 'inactive';

  constructor(stream: MediaStream) { record(stream); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; }
}

function camera(facingMode: VideoNoteFacingMode) {
  const video = { kind: 'video', readyState: 'live', enabled: false, stop: vi.fn(), getSettings: () => ({ facingMode }) };
  return { video, stream: { getTracks: () => [video], getVideoTracks: () => [video] } };
}

function openRecorder() {
  const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<unknown>>();
  vi.stubGlobal('MediaRecorder', TestRecorder);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  return {
    getUserMedia,
    open: () => render(<KonstaProvider theme="ios" dark>
      <DiscussionVideoRecorder onCancel={() => {}} onUse={() => {}} onGallery={() => {}} />
    </KonstaProvider>),
  };
}

async function showFrame(preview: HTMLVideoElement, width = 720, height = 1280) {
  Object.defineProperties(preview, {
    videoWidth: { value: width, configurable: true },
    videoHeight: { value: height, configurable: true },
    readyState: { value: 2, configurable: true },
  });
  fireEvent.loadedData(preview);
  await screen.findByRole('button', { name: 'Начать запись' });
}

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  if (previousDevices) Object.defineProperty(navigator, 'mediaDevices', previousDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('switches the live preview both ways and records from the selected camera', async () => {
  const rear = camera('environment');
  const front = camera('user');
  const rearAgain = camera('environment');
  const frontAgain = camera('user');
  const { open, getUserMedia } = openRecorder();
  getUserMedia.mockResolvedValueOnce(rear.stream).mockResolvedValueOnce(front.stream)
    .mockResolvedValueOnce(rearAgain.stream).mockResolvedValueOnce(frontAgain.stream);
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
  const landscape = window.screen.orientation?.type.startsWith('landscape');
  const width = landscape ? 1280 : 720;
  const height = landscape ? 720 : 1280;
  await showFrame(preview, width, height);
  fireEvent.click(screen.getByRole('button', { name: 'Переключить на фронтальную камеру' }));
  await waitFor(() => expect(preview.srcObject).toBe(front.stream));
  await showFrame(preview, width, height);
  expect(rear.video.stop).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenNthCalledWith(2, expect.objectContaining({
    video: expect.objectContaining({ facingMode: { exact: 'user' } }),
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Переключить на заднюю камеру' }));
  await waitFor(() => expect(preview.srcObject).toBe(rearAgain.stream));
  await showFrame(preview, width, height);
  expect(getUserMedia).toHaveBeenNthCalledWith(3, expect.objectContaining({
    video: expect.objectContaining({ facingMode: { exact: 'environment' } }),
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Переключить на фронтальную камеру' }));
  await waitFor(() => expect(preview.srcObject).toBe(frontAgain.stream));
  await showFrame(preview, width, height);
  fireEvent.click(screen.getByRole('button', { name: 'Начать запись' }));
  expect(record).toHaveBeenCalledExactlyOnceWith(frontAgain.stream);
  expect(getUserMedia).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('button', { name: /Переключить на/ })).toBeNull();
});

it('reports when the WebView returns the wrong camera and lets the user switch back', async () => {
  const fallbackFront = camera('user');
  const wrongCamera = camera('user');
  const front = camera('user');
  const { open, getUserMedia } = openRecorder();
  getUserMedia.mockResolvedValueOnce(fallbackFront.stream).mockResolvedValueOnce(wrongCamera.stream).mockResolvedValueOnce(front.stream);
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(fallbackFront.stream));
  await showFrame(preview);
  fireEvent.click(screen.getByRole('button', { name: 'Переключить на заднюю камеру' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Выбранная камера недоступна');
  expect(preview.srcObject).toBeNull();
  expect(fallbackFront.video.stop).toHaveBeenCalledOnce();
  expect(wrongCamera.video.stop).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole('button', { name: 'Переключить на фронтальную камеру' }));
  await waitFor(() => expect(preview.srcObject).toBe(front.stream));
});

it('offers the WebView update on Android when recording in H.264 is unavailable', async () => {
  const { open, getUserMedia } = openRecorder();
  vi.spyOn(TestRecorder, 'isTypeSupported').mockReturnValue(false);
  const openLink = vi.fn();
  vi.stubGlobal('Telegram', { WebApp: { platform: 'android', openLink } });

  try {
    open();
    const update = await screen.findByRole('button', { name: 'Обновить' });
    expect(screen.getByText('Для записи видео обновите Android System WebView.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(update);
    expect(openLink).toHaveBeenCalledExactlyOnceWith('https://play.google.com/store/apps/details?id=com.google.android.webview');
    expect(screen.queryByRole('button', { name: 'Обновить' })).toBeNull();
  } finally {
    vi.mocked(TestRecorder.isTypeSupported).mockRestore();
  }
});

it.each([
  ['landscape-primary', 1280, 720],
  ['portrait-primary', 720, 1280],
] as const)('opens the rear camera by facing in %s and records its ready HD stream', async (orientation, width, height) => {
  const rear = camera('environment');
  const { open, getUserMedia } = openRecorder();
  Object.defineProperty(navigator.mediaDevices, 'getSupportedConstraints', { value: () => ({ resizeMode: true }) });
  vi.stubGlobal('screen', { orientation: { type: orientation } });
  getUserMedia.mockResolvedValueOnce(rear.stream);
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    video: { facingMode: { ideal: 'environment' } },
  }));
  expect(record).not.toHaveBeenCalled();
  await showFrame(preview, width, height);
  fireEvent.click(screen.getByRole('button', { name: 'Начать запись' }));
  await waitFor(() => expect(record).toHaveBeenCalledExactlyOnceWith(rear.stream));
  expect(getUserMedia).toHaveBeenCalledOnce();
});

it('starts recording on the prepared portrait stream when only its preview dimensions change', async () => {
  const rear = camera('environment');
  const applyConstraints = vi.fn(async () => {});
  Object.assign(rear.video, { applyConstraints });
  const { open, getUserMedia } = openRecorder();
  vi.stubGlobal('screen', { orientation: { type: 'portrait-primary' } });
  getUserMedia.mockResolvedValueOnce(rear.stream);
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
  await showFrame(preview);
  Object.defineProperties(preview, {
    videoWidth: { value: 1080, configurable: true },
    videoHeight: { value: 1920, configurable: true },
  });
  fireEvent.resize(preview);
  fireEvent.click(screen.getByRole('button', { name: 'Начать запись' }));

  await waitFor(() => expect(record).toHaveBeenCalledExactlyOnceWith(rear.stream));
  expect(applyConstraints).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(preview.srcObject).toBe(rear.stream);
});

it('waits for the existing portrait preview at the shutter without reconfiguring or reopening it', async () => {
  const rear = camera('environment');
  const applyConstraints = vi.fn(async () => {});
  Object.assign(rear.video, { applyConstraints });
  const { open, getUserMedia } = openRecorder();
  vi.stubGlobal('screen', { orientation: { type: 'portrait-primary' } });
  getUserMedia.mockResolvedValueOnce(rear.stream);
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
  await showFrame(preview);
  let width = 1280;
  let height = 720;
  Object.defineProperties(preview, {
    videoWidth: { get: () => width, configurable: true },
    videoHeight: { get: () => height, configurable: true },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Начать запись' }));
  expect(record).not.toHaveBeenCalled();

  width = 720;
  height = 1280;
  fireEvent.resize(preview);
  await waitFor(() => expect(record).toHaveBeenCalledExactlyOnceWith(rear.stream));

  expect(applyConstraints).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(preview.srcObject).toBe(rear.stream);
});

it('recovers the native portrait preview before recording when the rear HD stream starts wide', async () => {
  const rear = camera('environment');
  const { open, getUserMedia } = openRecorder();
  Object.defineProperty(navigator.mediaDevices, 'getSupportedConstraints', { value: () => ({ resizeMode: true }) });
  vi.stubGlobal('screen', { orientation: { type: 'portrait-primary' } });
  getUserMedia.mockResolvedValueOnce(rear.stream);
  let width = 1280;
  let height = 720;
  const applyConstraints = vi.fn(async () => { width = 720; height = 1280; });
  Object.assign(rear.video, { applyConstraints });
  open();

  const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
  await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
  Object.defineProperties(preview, {
    videoWidth: { get: () => width }, videoHeight: { get: () => height }, readyState: { value: 2 },
  });
  fireEvent.loadedData(preview);

  await waitFor(() => expect(applyConstraints).toHaveBeenCalledExactlyOnceWith({
    width: { ideal: 720 }, height: { ideal: 1280 }, frameRate: { ideal: 30 },
  }));
  fireEvent.resize(preview);
  const shutter = await screen.findByRole('button', { name: 'Начать запись' });
  expect(preview.videoWidth).toBe(720);
  expect(preview.videoHeight).toBe(1280);
  expect(record).not.toHaveBeenCalled();
  fireEvent.click(shutter);
  expect(record).toHaveBeenCalledExactlyOnceWith(rear.stream);
  expect(getUserMedia).toHaveBeenCalledOnce();
});

it('opens the iPhone system camera after a browser recorder stop timeout and returns its file', async () => {
  const rear = camera('environment');
  const { getUserMedia } = openRecorder();
  getUserMedia.mockResolvedValue(rear.stream);
  const onUse = vi.fn();
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)');
  try {
    render(<KonstaProvider theme="ios" dark>
      <DiscussionVideoRecorder nativeCaptureOnTimeout onCancel={() => {}} onUse={onUse} />
    </KonstaProvider>);
    const preview = screen.getByLabelText<HTMLVideoElement>('Изображение с камеры');
    await waitFor(() => expect(preview.srcObject).toBe(rear.stream));
    const landscape = window.screen.orientation?.type.startsWith('landscape');
    await showFrame(preview, landscape ? 1280 : 720, landscape ? 720 : 1280);
    expect(screen.queryByRole('button', { name: 'Камера iPhone' })).toBeNull();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Начать запись' }));
    fireEvent.click(screen.getByRole('button', { name: 'Остановить запись' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

    expect(screen.getByRole('alert').textContent).toContain('RECORDER_STOP_TIMEOUT');
    const dialog = screen.getByRole('dialog', { name: 'Запись видео' });
    const input = dialog.querySelector<HTMLInputElement>('input[type=file][capture="environment"]');
    expect(input?.accept).toBe('video/*');
    if (!input) throw new Error('Native video capture input was not rendered');
    const click = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Камера iPhone' }));
    expect(click).toHaveBeenCalledOnce();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(dialog.contains(input)).toBe(true);
    fireEvent.change(input, { target: { files: [] } });
    expect(onUse).not.toHaveBeenCalled();
    const file = new File(['recording'], 'clip.mov', { type: 'video/quicktime' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onUse).toHaveBeenCalledExactlyOnceWith(file);
  } finally {
    vi.useRealTimers();
    userAgent.mockRestore();
  }
});
