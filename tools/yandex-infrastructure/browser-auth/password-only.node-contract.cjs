'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { handler, _test: { signed, handleBrowserRequest } } = require('./index.js');

test('password-only runtime retires every Telegram browser entry and rejects old signed sessions across protected routes', async t => {
  const key = randomBytes(32);
  const env = {
    MEZFIT_BROWSER_SESSION_SECRET: key.toString('base64url'),
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_BROWSER_PASSWORD_ONLY: 'true',
  };
  const old = Object.fromEntries([...Object.keys(env), 'TG_OIDC_CLIENT_ID', 'TG_OIDC_CLIENT_SECRET']
    .map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  delete process.env.TG_OIDC_CLIENT_ID;
  delete process.env.TG_OIDC_CLIENT_SECRET;
  t.after(() => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected outbound authentication'));
  const now = Math.floor(Date.now() / 1000);
  const cookie = claims => '__Host-mz_browser_session=' + signed({
    host: 'mezfit.online', iat: now, exp: now + 60, ...claims,
  }, key);
  const request = (path, method, sessionCookie = '', body = '{}') => ({
    path, httpMethod: method,
    headers: { Host: 'mezfit.online', Origin: 'https://mezfit.online',
      'Content-Type': 'application/json', Cookie: sessionCookie },
    body,
  });

  for (const path of ['/auth/start', '/auth/callback', '/auth/telegram-login']) {
    for (const method of ['GET', 'POST']) {
      const result = await handler(request(path, method), {});
      assert.equal(result.statusCode, 410);
      assert.deepEqual(JSON.parse(result.body), { error: 'TELEGRAM_BROWSER_LOGIN_RETIRED' });
      assert.equal(result.multiValueHeaders, undefined);
    }
  }
  for (const version of [1, 2]) {
    const legacy = cookie({ version, sub: 'telegram-subject', telegramUserId: 123,
      name: 'Legacy', username: 'old' });
    const result = await handler(request('/auth/session', 'GET', legacy), {});
    assert.equal(result.statusCode, 401);
    assert.deepEqual(JSON.parse(result.body), { authenticated: false });
    assert.equal(result.multiValueHeaders, undefined);
    for (const path of ['/api/dexie-cloud/tokens', '/api/discussion-media/browser']) {
      const denied = await handler(request(path, 'POST', legacy), {});
      assert.equal(denied.statusCode, 401);
      assert.equal(JSON.parse(denied.body).error.code, 'UNAUTHORIZED');
    }
  }
  for (const role of ['coach', 'client']) {
    const password = cookie({ version: 3, userId: '4503599627370496', login: 'example', role });
    const result = await handler(request('/auth/session', 'GET', password), {});
    assert.equal(result.statusCode, 200);
    assert.deepEqual(JSON.parse(result.body), { authenticated: true, userId: '4503599627370496',
      login: 'example', name: 'example', role, telegramUserId: null });
    assert.equal((await handler(request('/api/dexie-cloud/tokens', 'POST', password), {})).statusCode, 400);
    const wrongOrigin = request('/auth/logout', 'POST', password);
    wrongOrigin.headers.Origin = 'https://other.invalid';
    assert.equal((await handler(wrongOrigin, {})).statusCode, 403);
    const logout = await handler(request('/auth/logout', 'POST', password), {});
    assert.equal(logout.statusCode, 200);
    assert.ok(logout.multiValueHeaders['Set-Cookie'].every(value => value.includes('Max-Age=0')));
  }
  const linked = cookie({
    version: 3, userId: '123', login: 'example', role: 'client',
    linkedTelegramAccount: true, roles: ['client', 'coach'], pinConfigured: true,
  });
  const linkedSession = await handler(request('/auth/session', 'GET', linked), {});
  assert.equal(linkedSession.statusCode, 200);
  assert.deepEqual(JSON.parse(linkedSession.body), {
    authenticated: true, userId: '123', login: 'example', name: 'example', role: 'client',
    telegramUserId: null, linkedTelegramAccount: true, roles: ['client', 'coach'], pinConfigured: true,
  });
  const unbound = cookie({ version: 3, userId: '123', login: 'example', role: 'client' });
  assert.equal((await handler(request('/auth/session', 'GET', unbound), {})).statusCode, 401);

  const neverReadTelegram = () => assert.fail('Telegram identity must not be resolved');
  const readPassword = t.mock.fn(async login => {
    assert.equal(login, 'example');
    return [];
  });
  const change = JSON.stringify({ action: 'change-pin', currentPassword: 'fixture-password', newPin: '0123' });
  const unauthorizedChange = await handleBrowserRequest(request('/auth/password/login', 'POST', '', change),
    {}, neverReadTelegram, readPassword);
  assert.equal(unauthorizedChange.statusCode, 401);
  assert.equal(JSON.parse(unauthorizedChange.body).error, 'SESSION_REQUIRED');
  assert.equal(readPassword.mock.callCount(), 0);

  const missing = await handleBrowserRequest(request('/auth/password/login', 'POST', '',
    JSON.stringify({ login: 'EXAMPLE', password: 'fixture-password' })), {}, neverReadTelegram, readPassword);
  assert.equal(missing.statusCode, 401);
  assert.equal(readPassword.mock.callCount(), 1);
  assert.equal(network.mock.callCount(), 0);
});
