// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { uploadDirectMedia } from './directMediaUpload';
import { signedMediaResponse } from './mediaUploadTestFixtures';

const { sign, upload } = vi.hoisted(() => ({ sign: vi.fn(), upload: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), requestBrowserDiscussionMedia: sign }));
vi.mock('../platform/capacitor', () => ({ isNativeAndroid: () => true }));
vi.mock('../platform/android-discussion-media', () => ({ uploadAndroidDiscussionVideo: upload }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('uploads Android video through the native transport with the same signed file length', async () => {
  const key = 'mvp-media/' + 'a'.repeat(64);
  const file = new File(['encoded'], 'video.mp4', { type: 'video/mp4' });
  const fetchWeb = vi.fn();
  vi.stubGlobal('fetch', fetchWeb);
  sign.mockImplementation(async (_operation, { storageKey }) => signedMediaResponse({
    body: JSON.stringify({ storageKey }),
  }).json());
  upload.mockResolvedValue(new Response(null, { status: 204 }));

  await expect(uploadDirectMedia(file, { retryKey: key, browserSubject: 'tg:42' })).resolves.toMatchObject({
    key, contentType: 'video/mp4', sizeBytes: file.size,
  });
  expect(sign).toHaveBeenCalledExactlyOnceWith('yandex-sign', {
    storageKey: key, contentType: 'video/mp4', sizeBytes: file.size,
  }, 'tg:42', expect.any(AbortSignal));
  expect(upload).toHaveBeenCalledExactlyOnceWith(file, expect.stringContaining(key + '?X-Amz-Algorithm='), expect.any(AbortSignal));
  expect(fetchWeb).not.toHaveBeenCalled();
});
