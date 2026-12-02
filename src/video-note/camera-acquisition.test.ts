// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { requestOrdinaryCamera } from './camera-acquisition';
import type { VideoNoteFacingMode } from './useVideoNoteCameraSession';

const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

function mockCamera() {
  const request = vi.fn();
  const track = { getSettings: () => ({ deviceId: 'current-id', facingMode: 'environment' }), stop: vi.fn() };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: request } });
  return { request, track, stream };
}

afterEach(() => {
  if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('recovers a stale camera ID through the exact facing and remembers the returned ID', async () => {
  const { request, stream } = mockCamera();
  request.mockRejectedValueOnce(new DOMException('Unavailable', 'NotFoundError')).mockResolvedValueOnce(stream);
  const devices = new Map<VideoNoteFacingMode, string>([['environment', 'stale-id']]);
  const metrics = {};

  await expect(requestOrdinaryCamera('environment', true, devices, () => true, metrics)).resolves.toBe(stream);

  expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({ video: { deviceId: { exact: 'stale-id' } } }));
  expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ video: { facingMode: { exact: 'environment' } } }));
  expect(devices.get('environment')).toBe('current-id');
  expect(metrics).toMatchObject({ cameraAcquisition: 'device-to-facing' });
  expect(JSON.stringify(metrics)).not.toContain('current-id');
});

it('does not retry a denied request that used a known device', async () => {
  const { request } = mockCamera();
  request.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
  const devices = new Map<VideoNoteFacingMode, string>([['environment', 'existing-id']]);

  await expect(requestOrdinaryCamera('environment', true, devices, () => true, {})).rejects.toMatchObject({ name: 'NotAllowedError' });
  expect(request).toHaveBeenCalledOnce();
});

it('stops a late stream that resolved after the owner cancelled acquisition', async () => {
  const { request, stream, track } = mockCamera();
  const devices = new Map<VideoNoteFacingMode, string>();
  let current = true;
  request.mockImplementationOnce(async () => { current = false; return stream; });

  await expect(requestOrdinaryCamera('environment', false, devices, () => current, {})).rejects.toMatchObject({ name: 'AbortError' });
  expect(request).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(devices.size).toBe(0);
});
