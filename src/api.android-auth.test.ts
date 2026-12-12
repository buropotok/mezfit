import { afterEach, expect, it, vi } from 'vitest';
import { checkBrowserDexieCloudToken, getBrowserSession, loginBrowserAccount, logoutBrowserSession, requestBrowserDiscussionMedia } from './api';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
  registerPlugin: () => ({ request }),
}));

const identity = { userId: '4503599627370496', name: 'fixture', login: 'fixture', role: 'client', telegramUserId: null, pinConfigured: true };
const sessionResponse = { status: 200, body: JSON.stringify({ ...identity, authenticated: true }) };

afterEach(() => {
  request.mockReset();
  vi.unstubAllGlobals();
});

it('uses native PIN sign-in, session restore, Dexie token exchange and sign-out', async () => {
  const webFetch = vi.fn();
  vi.stubGlobal('fetch', webFetch);
  request.mockResolvedValueOnce({ status: 401, body: '{"authenticated":false}' })
    .mockResolvedValueOnce(sessionResponse)
    .mockResolvedValueOnce(sessionResponse)
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify({
      type: 'tokens', userType: 'prod', claims: { sub: `tg:${identity.userId}` },
      accessToken: 'test-access-token', accessTokenExpiration: 123456,
    }) })
    .mockResolvedValueOnce({ status: 200, body: '{"authenticated":false}' });
  const { signal } = new AbortController();

  await expect(getBrowserSession(signal)).resolves.toBeNull();
  await expect(loginBrowserAccount({ login: 'FIXTURE', pin: '0123' }, signal)).resolves.toEqual(identity);
  await expect(checkBrowserDexieCloudToken('device-key', identity.userId, signal))
    .resolves.toEqual({ status: 200, subjectMatches: true });
  await expect(logoutBrowserSession()).resolves.toBeUndefined();

  expect(request.mock.calls).toEqual([
    [{ operation: 'session' }], [{ operation: 'login', body: { login: 'FIXTURE', pin: '0123' } }],
    [{ operation: 'session' }], [{ operation: 'dexieTokens', body: { public_key: 'device-key' } }],
    [{ operation: 'logout' }],
  ]);
  expect(webFetch).not.toHaveBeenCalled();
});

it('refuses to open a restored session that does not match the Android sign-in', async () => {
  request.mockResolvedValueOnce(sessionResponse)
    .mockResolvedValueOnce({ status: 200, body: JSON.stringify({ ...identity, userId: '4503599627370497', authenticated: true }) });
  await expect(loginBrowserAccount({ login: 'fixture', pin: '0123' }, new AbortController().signal))
    .rejects.toMatchObject({ status: 502 });
});

it('signs a video upload through the Android session transport', async () => {
  const webFetch = vi.fn();
  vi.stubGlobal('fetch', webFetch);
  const input = { storageKey: 'fixture-key', contentType: 'video/mp4', sizeBytes: 123 };
  const signedUpload = { storageKey: input.storageKey, putUrl: 'https://storage.example/fixture', expiresAt: 123456 };
  request.mockResolvedValueOnce({ status: 200, body: JSON.stringify(signedUpload) });
  const expectedSubject = `tg:${identity.userId}`;

  await expect(requestBrowserDiscussionMedia('yandex-sign', input, expectedSubject)).resolves.toEqual(signedUpload);

  expect(request).toHaveBeenCalledExactlyOnceWith({ operation: 'discussionMedia', body: {
    ...input, operation: 'yandex-sign', expectedSubject,
  } });
  expect(webFetch).not.toHaveBeenCalled();
});
