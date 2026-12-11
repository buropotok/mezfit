'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { _test: { handleBrowserRequest, signed, verified } } = require('./index.js');

test('Android verifies the existing PIN and issues a session bound to the same Dexie account', async t => {
  const now = 1800000000;
  const day = 86400;
  const key = Buffer.alloc(32, 5);
  const pinKey = Buffer.alloc(32, 6).toString('base64url');
  const env = {
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true', MEZFIT_BROWSER_PASSWORD_ONLY: 'true',
    MEZFIT_AUTH_HOSTS: 'mezfit.online', MEZFIT_PASSWORD_HOSTS: 'mezfit.online,mezfit.ru',
    MEZFIT_BROWSER_SESSION_SECRET: key.toString('base64url'), MEZFIT_BROWSER_PIN_KEY: pinKey,
    MEZFIT_BROWSER_CHALLENGE_BUCKET: 'mezfit-browser-nonce-0123456789abcdef',
    DEXIE_CLOUD_DB_URL: 'https://test.dexie.cloud', DEXIE_CLOUD_CLIENT_ID: 'test', DEXIE_CLOUD_CLIENT_SECRET: 'test',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let time = now;
  t.mock.method(Date, 'now', () => time * 1000);

  const userId = '123456789';
  const pin = '0123';
  const { argon2id } = await import('@noble/hashes/argon2.js');
  const salt = Buffer.alloc(16, 7);
  const input = createHmac('sha256', pinKey).update('mezfit-pin-v1:' + pin).digest();
  const hash = Buffer.from(argon2id(input, salt, { m: 19456, t: 2, p: 1, dkLen: 32 }));
  const verifier = `pin-v1:$argon2id$v=19$m=19456,t=2,p=1$${salt.toString('base64').replace(/=+$/, '')}$${hash.toString('base64').replace(/=+$/, '')}`;
  const account = t.mock.fn(async login => [{
    user_id: userId, external_telegram_id: userId, login, identity_state: 'active',
    snapshot: JSON.stringify({ user: { telegramUserId: userId }, roles: ['coach', 'client'] }), pass_hash: verifier,
  }]);
  let allowed = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://storage.yandexcloud.net/')) {
      assert.equal(options.headers['If-None-Match'], '*');
      return new Response(null, { status: allowed ? 201 : 412 });
    }
    assert.equal(url, 'https://test.dexie.cloud/token');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.scopes, ['ACCESS_DB']);
    assert.equal(body.public_key, 'device-key');
    assert.deepEqual(body.claims, { sub: 'tg:' + userId, name: 'fixture' });
    return Response.json({ type: 'tokens', accessToken: 'test-token', accessTokenExpiration: 123456,
      claims: { sub: 'tg:' + userId }, userType: 'prod' });
  });

  const native = { 'x-mezfit-client': 'android' };
  const request = (path, headers, body) => handleBrowserRequest({
    path, httpMethod: body === undefined ? 'GET' : 'POST',
    headers: { host: 'mezfit.online', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }, { token: { access_token: 'fixture-token' } }, () => assert.fail('Unexpected Telegram lookup'), account);
  const login = { login: 'FIXTURE', pin };
  const loginPath = '/auth/password/login';
  const sessionPath = '/auth/session';
  const tokenPath = '/api/dexie-cloud/tokens';
  assert.equal((await request(loginPath, { ...native, origin: 'https://localhost' }, login)).statusCode, 403);
  assert.equal((await request(loginPath, { ...native, 'sec-fetch-site': 'same-origin' }, login)).statusCode, 403);
  assert.equal((await request(loginPath, { ...native, host: 'mezfit.ru' }, login)).statusCode, 403);
  assert.equal((await request(loginPath, native, { login: 'FIXTURE', password: 'legacy-password' })).statusCode, 400);
  assert.equal(account.mock.callCount(), 0);

  allowed = false;
  assert.equal((await request(loginPath, native, login)).statusCode, 429);
  allowed = true;
  assert.equal((await request(loginPath, native, { ...login, pin: '0124' })).statusCode, 401);
  const result = await request(loginPath, native, login);
  assert.equal(result.statusCode, 200);
  assert.equal(result.multiValueHeaders, undefined);
  const view = JSON.parse(result.body);
  assert.deepEqual(view, { authenticated: true, userId, login: 'fixture', name: 'fixture', role: 'coach',
    linkedTelegramAccount: true, roles: ['coach', 'client'], pinConfigured: true, telegramUserId: null });
  const token = result.headers['X-Mezfit-Android-Session'];
  assert.equal(result.body.includes(token), false);
  const claims = verified(token, key);
  assert.equal(claims.channel, 'android');
  assert.equal(claims.exp, now + 30 * day);

  const header = { ...native, 'x-mezfit-android-session': token };
  assert.equal((await request(sessionPath, native)).statusCode, 401);
  assert.equal((await request(sessionPath, { ...header, 'x-mezfit-android-session': token + 'a' })).statusCode, 401);
  assert.equal((await request(sessionPath, { cookie: `__Host-mz_browser_session=${token}` })).statusCode, 401);
  const { channel, ...browserClaims } = claims;
  const browserToken = signed(browserClaims, key);
  assert.equal((await request(sessionPath, { cookie: `__Host-mz_browser_session=${browserToken}` })).statusCode, 200);
  assert.equal((await request(sessionPath, { ...header, 'x-mezfit-android-session': browserToken })).statusCode, 401);
  assert.deepEqual(JSON.parse((await request(sessionPath, header)).body), view);
  assert.equal((await request(tokenPath, native, { public_key: 'device-key' })).statusCode, 401);
  const dexie = await request(tokenPath, header, { public_key: 'device-key', userId: 'other' });
  assert.equal(dexie.statusCode, 200);
  assert.equal(JSON.parse(dexie.body).claims.sub, 'tg:' + userId);

  time += day;
  const renewal = await request(sessionPath, header);
  assert.equal(verified(renewal.headers['X-Mezfit-Android-Session'], key).iat, time);
  time = now + 30 * day;
  assert.equal((await request(sessionPath, header)).statusCode, 401);
});
