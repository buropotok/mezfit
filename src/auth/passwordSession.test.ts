import { afterEach, expect, it, vi } from 'vitest';
import { getBrowserDexieCloudTokens, loginBrowserAccount, registerBrowserAccount } from '../api';
import { cloudDatabaseName } from '../data/cloud/database';
import { localDatabaseName } from '../data/local/indexedDb/database';
import { parseBrowserSession } from './browserSession';

it('accepts only a verified reserved ID and one supported password role', () => {
  const view = { userId: '4503599627370496', login: 'client', name: 'client', role: 'client', telegramUserId: null };
  expect(parseBrowserSession({ authenticated: true, ...view })).toEqual(view);
  expect(parseBrowserSession({ authenticated: false, ...view })).toBeNull();
  expect(parseBrowserSession({ authenticated: true, ...view, userId: '123' })).toBeNull();
  expect(parseBrowserSession({ authenticated: true, ...view, userId: '9007199254740992' })).toBeNull();
  expect(parseBrowserSession({ authenticated: true, ...view, role: 'admin' })).toBeNull();
});

it('accepts a browser session bound to the existing Telegram account and its roles', () => {
  const view = { userId: '123', login: 'example', name: 'example', role: 'client', telegramUserId: null };
  const linked = { authenticated: true, ...view, linkedTelegramAccount: true, roles: ['client', 'coach'], pinConfigured: true };
  expect(parseBrowserSession(linked)).toEqual({ ...view, roles: ['client', 'coach'], pinConfigured: true });
  expect(parseBrowserSession({ ...linked, roles: ['coach'] })).toBeNull();
  expect(parseBrowserSession({ ...linked, roles: ['client', 'admin'] })).toBeNull();
});

it('opens a distinct account namespace while preserving the established Telegram database names', () => {
  for (const [id, cloud, local] of [
    ['123', 'mezfit-cloud:123', 'mezfit-local:123'],
    ['4503599627370496', 'mezfit-cloud:4503599627370496', 'mezfit-local:4503599627370496'],
    ['4503599627370497', 'mezfit-cloud:4503599627370497', 'mezfit-local:4503599627370497'],
  ]) {
    expect(cloudDatabaseName(id)).toBe(cloud);
    expect(localDatabaseName(id)).toBe(local);
  }
});

afterEach(() => vi.unstubAllGlobals());

it('registers and restores the confirmed session on the app origin', async () => {
  const identity = {
    telegramUserId: null, userId: '4503599627370496', login: 'example', name: 'example', role: 'client',
  };
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ userId: identity.userId }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ authenticated: true, ...identity }))
    .mockResolvedValueOnce(Response.json({ authenticated: true, ...identity }));
  vi.stubGlobal('fetch', fetchMock);
  const { signal } = new AbortController();
  const credentials = { login: 'example', password: 'fixture-password' };

  await expect(registerBrowserAccount({ ...credentials, role: 'client' }, signal)).resolves.toBeUndefined();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/auth/password/register',
    expect.objectContaining({ method: 'POST', credentials: 'same-origin', signal }),
  );
  await expect(loginBrowserAccount(credentials, signal)).resolves.toEqual(identity);
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/auth/password/login',
    expect.objectContaining({ method: 'POST', credentials: 'same-origin', signal }));
  expect(fetchMock).toHaveBeenNthCalledWith(3, '/auth/session',
    expect.objectContaining({ method: 'GET', credentials: 'same-origin', signal }));
});

it('only sends the device public key and checks the returned Dexie subject', async () => {
  const userId = '4503599627370496';
  const token = { type: 'tokens', userType: 'prod', claims: { sub: 'tg:' + userId },
    accessToken: 'fixture-token', accessTokenExpiration: 123456 };
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(token))
    .mockResolvedValueOnce(Response.json({ ...token, claims: { sub: 'tg:123' } }));
  vi.stubGlobal('fetch', fetchMock);
  const params = { public_key: 'fixture-device-key' };

  await expect(getBrowserDexieCloudTokens(userId, params)).resolves.toEqual(token);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/dexie-cloud/tokens',
    expect.objectContaining({ credentials: 'same-origin', body: JSON.stringify(params) }));
  await expect(getBrowserDexieCloudTokens(userId, params)).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
});
