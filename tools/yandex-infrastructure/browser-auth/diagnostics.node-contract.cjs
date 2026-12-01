'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes, verify } = require('node:crypto');
const { handler, _test: { signed } } = require('./index');

test('only authenticated browser diagnostics carry a server-verified login', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sessionKey = randomBytes(32);
  const env = {
    MEZFIT_BROWSER_SESSION_SECRET: sessionKey.toString('base64url'),
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_BROWSER_MEDIA_ENABLED: 'true',
    MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
  };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const now = Math.floor(Date.now() / 1000);
  const userId = '4503599627370497';
  const cookie = '__Host-mz_browser_session=' + signed({
    version: 3, host: 'mezfit.online', userId, login: 'test_client', role: 'client', iat: now, exp: now + 60,
  }, sessionKey);
  let forwarded;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(url.endsWith('/api/diagnostics/browser-video-recording'));
    assert.equal(init.redirect, 'error');
    assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Content-Type']);
    forwarded = JSON.parse(init.body).delegation;
    return Response.json({ ok: true });
  });
  const request = { operation: 'diagnostic', expectedSubject: 'tg:' + userId,
    report: { errorCode: 'MEDIA_SEND_LOCAL_SAVE', profile: 'media', device: {}, mimeSupport: {} } };
  const call = (body, headers = {}) => handler({
    httpMethod: 'POST', path: '/api/discussion-media/browser',
    headers: { host: 'mezfit.online', origin: 'https://mezfit.online', 'content-type': 'application/json', cookie, ...headers },
    body: JSON.stringify(body),
  }, {});
  assert.equal((await call(request, { cookie: '' })).statusCode, 401);
  assert.equal((await call(request, { origin: 'https://other.invalid' })).statusCode, 403);
  assert.equal((await call({ ...request, expectedSubject: 'tg:1' })).statusCode, 401);
  assert.equal((await call({ ...request, login: 'forged' })).statusCode, 400);
  assert.equal(forwarded, undefined);
  const result = await call(request);
  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).delegation, undefined);
  assert.ok(verify('sha256', Buffer.from(forwarded.payload), { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(forwarded.signature, 'base64url')));
  const claim = JSON.parse(Buffer.from(forwarded.payload, 'base64url'));
  assert.equal(claim.login, 'test_client');
  assert.equal(claim.actorId, 'tg:' + userId);
  assert.equal(claim.audience, 'mezfit-media-diagnostic');
  assert.equal(claim.operation, 'diagnostic');
  assert.deepEqual(claim.report, request.report);
});
