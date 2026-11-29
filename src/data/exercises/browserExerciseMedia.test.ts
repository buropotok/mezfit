import { afterEach, expect, it, vi } from 'vitest';
import { fetchFitnessProgramerMedia } from './fitnessProgramerMedia';
import { resolveExerciseMediaReference } from './browserExerciseMedia';

const id = 'fitnessprogramer:gif:' + 'b'.repeat(64);
const prefix = 'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/exercises/base2/v1/';
const preview = new Blob(['RIFF0000WEBPVP8 '], { type: 'image/webp' });

afterEach(() => { vi.unstubAllGlobals(); });

it('uses only Yandex for a browser Base 2 preview', async () => {
  const fetchImage = vi.fn().mockResolvedValue(new Response(preview));
  vi.stubGlobal('fetch', fetchImage);
  const result = await fetchFitnessProgramerMedia({ id, format: 'webp' }, new AbortController().signal, true);
  expect(result?.size).toBe(preview.size);
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(fetchImage.mock.calls[0][0]).toBe(prefix + 'b'.repeat(64) + '.webp');
});

it('verifies a downloaded browser GIF against the content-addressed ID', async () => {
  const bytes = new TextEncoder().encode('GIF89a-test-data');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const gif = new Blob([bytes], { type: 'image/gif' });
  const fetchImage = vi.fn().mockResolvedValue(new Response(gif));
  vi.stubGlobal('fetch', fetchImage);
  const result = await fetchFitnessProgramerMedia({ id: 'fitnessprogramer:gif:' + hex, format: 'gif' },
    new AbortController().signal, true);
  expect(result?.size).toBe(gif.size);
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(fetchImage.mock.calls[0][0]).toBe(prefix + hex + '.gif');
});

it('does not request the Cloudflare fallback when browser Yandex GIF access fails', async () => {
  const fetchImage = vi.fn().mockRejectedValue(new TypeError('CORS'));
  vi.stubGlobal('fetch', fetchImage);
  await expect(fetchFitnessProgramerMedia({ id, format: 'gif' }, new AbortController().signal, true)).resolves.toBeNull();
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(fetchImage.mock.calls[0][0]).toBe(prefix + 'b'.repeat(64) + '.gif');
});

it('does not reinterpret arbitrary URLs as public Base 1 storage keys', () => {
  const external = 'https://other.example/api/exercise-media/gym_keeper_apk/0001';
  expect(resolveExerciseMediaReference(external, true)).toBe(external);
  expect(resolveExerciseMediaReference(null, true)).toBeNull();
});
