import { afterEach, expect, it, vi } from 'vitest';
import { discussionMediaAvailableForSession, discussionMediaUploadMatchesSession } from './discussionMediaAvailability';

afterEach(() => vi.unstubAllEnvs());

it('enables browser media only after its dedicated rollout flag and leaves Telegram available', () => {
  vi.stubEnv('VITE_DISCUSSION_BROWSER_MEDIA_ENABLED', '');
  expect(discussionMediaAvailableForSession(true)).toBe(false);
  expect(discussionMediaAvailableForSession(false)).toBe(true);
  vi.stubEnv('VITE_DISCUSSION_BROWSER_MEDIA_ENABLED', 'true');
  expect(discussionMediaAvailableForSession(true)).toBe(true);
  expect(discussionMediaAvailableForSession(false)).toBe(true);
});

it('keeps already-staged keys intact and defers incompatible recovery to the originating auth channel', () => {
  const legacy = 'mvp-media/' + 'a'.repeat(64);
  const sender = 'mvp-media/' + 'b'.repeat(64);
  const single = sender + '/' + 'a'.repeat(64);
  const full = sender + '/full/' + 'a'.repeat(64);
  expect(discussionMediaUploadMatchesSession(legacy, 'audio/ogg', false)).toBe(true);
  expect(discussionMediaUploadMatchesSession(legacy, 'audio/ogg', true)).toBe(false);
  expect(discussionMediaUploadMatchesSession(single, 'audio/ogg', true)).toBe(true);
  expect(discussionMediaUploadMatchesSession(single, 'audio/ogg', false)).toBe(false);
  for (const browserSession of [true, false]) {
    expect(discussionMediaUploadMatchesSession(full, 'video/mp4', browserSession)).toBe(true);
    expect(discussionMediaUploadMatchesSession(single, 'image/jpeg', browserSession)).toBe(true);
    expect(discussionMediaUploadMatchesSession('../invalid', 'image/jpeg', browserSession)).toBe(false);
  }
});
