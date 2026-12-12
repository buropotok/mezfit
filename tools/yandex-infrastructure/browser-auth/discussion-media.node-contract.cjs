'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes, createHash, sign } = require('node:crypto');
const { handler, _test: { signed } } = require('./index');
const { handleRequest } = require('../../../infra/yandex-media-mvp/function/index');

test('browser password session delegates only its own media and does not forward credentials', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sessionKey = randomBytes(32);
  const env = {
    MEZFIT_BROWSER_SESSION_SECRET: sessionKey.toString('base64url'),
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_BROWSER_MEDIA_ENABLED: 'true',
    MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    MEZFIT_YANDEX_MEDIA_SIGNER_URL: 'https://functions.yandexcloud.net/test',
  };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  const now = Math.floor(Date.now() / 1000);
  const userId = '4503599627370497';
  const actorId = 'tg:' + userId;
  const prefix = createHash('sha256').update(actorId).digest('hex');
  const storageKey = 'mvp-media/' + prefix + '/' + 'a'.repeat(64);
  const cookie = '__Host-mz_browser_session=' + signed({
    version: 3, host: 'mezfit.online', userId, login: 'test_client', role: 'client', iat: now, exp: now + 60,
  }, sessionKey);
  const signerEnv = {
    MEDIA_ORIGINS: 'https://mezfit.online', TELEGRAM_BOT_TOKEN: 'test',
    MEDIA_S3_ACCESS_KEY_ID: 'test', MEDIA_S3_SECRET_ACCESS_KEY: 'test',
    MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
  const metadata = { operation: 'yandex-sign', storageKey, contentType: 'audio/ogg', sizeBytes: 123, expectedSubject: actorId };
  let envelope;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, env.MEZFIT_YANDEX_MEDIA_SIGNER_URL);
    assert.equal(init.redirect, 'error');
    assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Content-Type']);
    envelope = JSON.parse(init.body);
    assert.deepEqual(Object.keys(envelope), ['delegation']);
    const result = handleRequest({ httpMethod: 'POST', headers: {}, body: init.body }, signerEnv, new Date());
    return new Response(result.body, { status: result.statusCode, headers: result.headers });
  });
  const call = (body, headers = {}) => handler({
    httpMethod: 'POST', path: '/api/discussion-media/browser',
    headers: { host: 'mezfit.online', origin: 'https://mezfit.online', 'content-type': 'application/json', cookie, ...headers },
    body: JSON.stringify(body),
  }, {});
  assert.equal((await call(metadata, { cookie: '' })).statusCode, 401);
  assert.equal((await call(metadata, { origin: 'https://other.invalid' })).statusCode, 403);
  assert.equal((await call({ ...metadata, expectedSubject: 'tg:1' })).statusCode, 401);
  assert.equal(envelope, undefined);
  const accepted = await call(metadata);
  assert.equal(accepted.statusCode, 200);
  const output = JSON.parse(accepted.body);
  assert.equal(output.storageKey, storageKey);
  assert.equal(typeof output.putUrl, 'string');
  assert.equal(output.delegation, undefined);
  const claim = JSON.parse(Buffer.from(envelope.delegation.payload, 'base64url'));
  assert.equal(claim.actorId, actorId);
  const replay = (delegation, offset = 0) => handleRequest({
    httpMethod: 'POST', headers: {}, body: JSON.stringify({ delegation }),
  }, signerEnv, new Date((claim.issuedAt + offset) * 1000));
  assert.deepEqual(JSON.parse(replay(envelope.delegation, 1).body), output);
  assert.equal(replay(envelope.delegation, 20).statusCode, 401);
  const forgedPayload = Buffer.from(JSON.stringify({ ...claim, sizeBytes: 124 })).toString('base64url');
  assert.equal(replay({ ...envelope.delegation, payload: forgedPayload }).statusCode, 401);
  const makeProof = changes => {
    const payload = Buffer.from(JSON.stringify({ ...claim, ...changes })).toString('base64url');
    return { payload, signature: sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  };
  assert.equal(replay(makeProof({ audience: 'mezfit-r2-media' })).statusCode, 401);
  assert.equal(replay(makeProof({ actorId: 'tg:1' })).statusCode, 403);
  assert.equal(replay(makeProof({ storageKey: 'mvp-media/' + 'a'.repeat(64) })).statusCode, 403);
});

test('Android video signing requires an Android session and preserves the actor at the signer', async t => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = randomBytes(32);
  const env = {
    MEZFIT_BROWSER_SESSION_SECRET: key.toString('base64url'), MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true', MEZFIT_BROWSER_MEDIA_ENABLED: 'true',
    MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    MEZFIT_YANDEX_MEDIA_SIGNER_URL: 'https://functions.yandexcloud.net/test',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });

  const userId = '4503599627370497';
  const actorId = `tg:${userId}`;
  const now = Math.floor(Date.now() / 1000);
  const session = { version: 3, host: 'mezfit.online', userId, login: 'test_client', role: 'client',
    pinConfigured: true, iat: now, exp: now + 60 };
  const storageKey = `mvp-media/${createHash('sha256').update(actorId).digest('hex')}/${'a'.repeat(64)}`;
  const body = { operation: 'yandex-sign', storageKey, contentType: 'video/mp4', sizeBytes: 123, expectedSubject: actorId };
  const expiry = (now + 60) * 1000;
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, env.MEZFIT_YANDEX_MEDIA_SIGNER_URL);
    assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Content-Type']);
    const envelope = JSON.parse(init.body);
    assert.deepEqual(Object.keys(envelope), ['delegation']);
    const claims = JSON.parse(Buffer.from(envelope.delegation.payload, 'base64url'));
    assert.equal(claims.actorId, actorId);
    assert.equal(claims.storageKey, storageKey);
    assert.equal(claims.contentType, 'video/mp4');
    return Response.json({ storageKey, putUrl: 'https://storage.example/fixture', expiresAt: expiry });
  });
  const call = (headers = {}, payload = body) => handler({
    httpMethod: 'POST', path: '/api/discussion-media/browser',
    headers: { host: 'mezfit.online', 'content-type': 'application/json', 'x-mezfit-client': 'android', ...headers },
    body: JSON.stringify(payload),
  }, {});
  const android = { 'x-mezfit-android-session': signed({ ...session, channel: 'android' }, key) };
  assert.equal((await call()).statusCode, 401);
  assert.equal((await call({ 'x-mezfit-android-session': signed(session, key) })).statusCode, 401);
  assert.equal((await call({ ...android, origin: 'https://localhost' })).statusCode, 403);
  assert.equal((await call(android, { ...body, expectedSubject: 'tg:1' })).statusCode, 401);
  assert.equal(upstream.mock.callCount(), 0);

  const result = await call(android);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { storageKey, putUrl: 'https://storage.example/fixture', expiresAt: expiry });
  assert.equal(upstream.mock.callCount(), 1);
});
