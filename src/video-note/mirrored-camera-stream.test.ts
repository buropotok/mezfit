// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createMirroredCameraStream } from './mirrored-camera-stream';
import { waitForCameraFrame } from './camera-orientation';

vi.mock('./camera-orientation', async original => ({
  ...await original<typeof import('./camera-orientation')>(), waitForCameraFrame: vi.fn(),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('draws reflected pixels, keeps the original audio, and disposes only its own video track', async () => {
  const sourceTrack = { readyState: 'live', enabled: true, muted: false, stop: vi.fn() };
  const audio = { kind: 'audio', stop: vi.fn() };
  const source = { getVideoTracks: () => [sourceTrack], getAudioTracks: () => [audio] } as unknown as MediaStream;
  const mirroredTrack = { stop: vi.fn() };
  const output = { getVideoTracks: () => [mirroredTrack], addTrack: vi.fn() } as unknown as MediaStream;
  const video = document.createElement('video');
  Object.defineProperties(video, {
    readyState: { value: 2 }, videoWidth: { value: 480 }, videoHeight: { value: 488 },
  });
  vi.spyOn(video, 'play').mockResolvedValue();
  vi.spyOn(video, 'pause').mockImplementation(() => {});
  const canvas = document.createElement('canvas');
  const context = { translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn() };
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const capture = vi.fn(() => output);
  Object.defineProperty(canvas, 'captureStream', { value: capture });
  vi.spyOn(document, 'createElement').mockImplementation(tagName => tagName === 'video' ? video : canvas);
  vi.mocked(waitForCameraFrame).mockResolvedValue(true);
  const animation = vi.fn(() => 8);
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', animation);
  vi.stubGlobal('cancelAnimationFrame', cancel);

  const result = await createMirroredCameraStream(source, new AbortController().signal);
  expect(result.stream).toBe(output);
  expect(capture).toHaveBeenCalledWith(30);
  expect(output.addTrack).toHaveBeenCalledWith(audio);
  expect(context.translate).toHaveBeenCalledWith(480, 0);
  expect(context.scale).toHaveBeenCalledWith(-1, 1);
  expect(context.drawImage).toHaveBeenCalledWith(video, 0, 0, 480, 488);

  result.dispose();
  expect(cancel).toHaveBeenCalledWith(8);
  expect(video.srcObject).toBeNull();
  expect(mirroredTrack.stop).toHaveBeenCalledOnce();
  expect(sourceTrack.stop).not.toHaveBeenCalled();
  expect(audio.stop).not.toHaveBeenCalled();
});
