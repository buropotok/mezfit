// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { prepareAndroidDiscussionVideo, saveAndroidDiscussionPhoto, saveAndroidDiscussionVideo,
  uploadAndroidDiscussionVideo } from './android-discussion-media';

const native = vi.hoisted(() => ({
  createVideoFile: vi.fn(), createPhotoFile: vi.fn(), appendVideoFile: vi.fn(), releaseVideoFile: vi.fn(),
  putVideo: vi.fn(), saveVideo: vi.fn(),
  createVideoSource: vi.fn(), prepareVideo: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native,
  Capacitor: { convertFileSrc: () => 'https://localhost/_capacitor_content_/prepared' },
}));

const chunkBytes = 192 * 1024;
const url = 'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/mvp-media/' + 'a'.repeat(64);
const clip = (bytes = new Uint8Array([42])) => new File([bytes], 'Mezfit.mp4', { type: 'video/mp4' });

beforeEach(() => {
  vi.resetAllMocks();
  native.createVideoFile.mockResolvedValue({ id: 'video' });
  native.appendVideoFile.mockResolvedValue(undefined);
  native.releaseVideoFile.mockResolvedValue(undefined);
});

it('stages bounded, contiguous chunks before a fixed-length video PUT', async () => {
  const bytes = new Uint8Array(chunkBytes + 1);
  bytes[chunkBytes] = 42;
  native.putVideo.mockResolvedValue({ status: 204, body: '' });

  const response = await uploadAndroidDiscussionVideo(clip(bytes), url, new AbortController().signal);
  expect(response.status).toBe(204);
  expect(native.createVideoFile).toHaveBeenCalledExactlyOnceWith({ size: bytes.length, mime: 'video/mp4' });
  expect(native.appendVideoFile.mock.calls.map(([input]) => [input.offset, atob(input.data).length]))
    .toEqual([[0, chunkBytes], [chunkBytes, 1]]);
  expect(native.appendVideoFile.mock.calls[1][0].data).toBe('Kg==');
  expect(native.putVideo).toHaveBeenCalledExactlyOnceWith({ id: 'video', url });
  expect(native.releaseVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'video' });
});

it('releases the temporary file when Android reports that saving was cancelled', async () => {
  native.saveVideo.mockResolvedValue({ saved: false });
  await expect(saveAndroidDiscussionVideo(clip(), new AbortController().signal)).resolves.toEqual({ saved: false });
  expect(native.saveVideo).toHaveBeenCalledExactlyOnceWith({ id: 'video', name: 'Mezfit.mp4' });
  expect(native.releaseVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'video' });
});

it('stages the original photo bytes and saves them through the Android gallery bridge', async () => {
  const file = new File([new Uint8Array([42])], 'Mezfit.jpg', { type: 'image/jpeg' });
  native.createPhotoFile.mockResolvedValue({ id: 'photo' });
  native.saveVideo.mockResolvedValue({ saved: true, location: 'gallery' });

  await expect(saveAndroidDiscussionPhoto(file, new AbortController().signal))
    .resolves.toEqual({ saved: true, location: 'gallery' });
  expect(native.createPhotoFile).toHaveBeenCalledExactlyOnceWith({ size: 1, mime: 'image/jpeg' });
  expect(native.appendVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'photo', offset: 0, data: 'Kg==' });
  expect(native.saveVideo).toHaveBeenCalledExactlyOnceWith({ id: 'photo', name: file.name });
  expect(native.releaseVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'photo' });
  expect(native.putVideo).not.toHaveBeenCalled();
});

it('releases an incomplete transfer without starting a PUT', async () => {
  native.appendVideoFile.mockRejectedValue(new Error('Cannot stage video chunk'));
  await expect(uploadAndroidDiscussionVideo(clip(), url, new AbortController().signal)).rejects.toThrow('Cannot stage video chunk');
  expect(native.putVideo).not.toHaveBeenCalled();
  expect(native.releaseVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'video' });
});

it('passes the chosen timestamps to a single native export and returns its MP4', async () => {
  const file = new File(['original'], 'source.mov', { type: 'video/quicktime' });
  native.createVideoSource.mockResolvedValue({ id: 'source' });
  native.prepareVideo.mockResolvedValue({ uri: 'content://com.mezfit.app.fileprovider/prepared.mp4' });
  const response = new Response();
  vi.spyOn(response, 'blob').mockResolvedValue(new Blob(['prepared']));
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  const { signal } = new AbortController();
  try {
    await expect(prepareAndroidDiscussionVideo(file, { start: 1.25, end: 4.5 }, signal)).resolves.toMatchObject({
      name: 'Видео.mp4', type: 'video/mp4', size: 8,
    });
    expect(native.createVideoSource).toHaveBeenCalledExactlyOnceWith({ size: 8, mime: 'video/quicktime' });
    expect(native.prepareVideo).toHaveBeenCalledExactlyOnceWith({ id: 'source', startMs: 1250, endMs: 4500 });
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://localhost/_capacitor_content_/prepared', { signal });
    expect(native.releaseVideoFile).toHaveBeenCalledExactlyOnceWith({ id: 'source' });
  } finally { fetch.mockRestore(); }
});
