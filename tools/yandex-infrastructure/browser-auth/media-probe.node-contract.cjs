'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, verify } = require('node:crypto');
const { handler } = require('./media_probe');

const account = 'a'.repeat(32);
const signer = 'https://functions.yandexcloud.net/test';
const worker = 'https://mezfit.buropotok.workers.dev/api/discussion-media/';

test('private operator signs and verifies the same fixed fixture using query operations', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const env = {
    MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    MEZFIT_YANDEX_MEDIA_SIGNER_URL: signer,
    CLOUDFLARE_ACCOUNT_ID: account,
  };
  const prior = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const uploads = [];
  let fixturePresent = true;
  let rejectChecks = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { delegation } = JSON.parse(init.body);
    if (delegation.payload === 'e30') {
      rejectChecks++;
      return Response.json({ code: 'UNAUTHORIZED' }, { status: 401 });
    }
    assert.ok(verify('sha256', Buffer.from(delegation.payload), { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(delegation.signature, 'base64url')));
    const claim = JSON.parse(Buffer.from(delegation.payload, 'base64url'));
    assert.match(claim.storageKey, /^mvp-media\/[a-f0-9]{64}\/[a-f0-9]{64}$/);
    if (claim.operation === 'r2-verify') {
      assert.equal(url, worker + 'verify');
      assert.equal(claim.storageKey, uploads[0]);
      return Response.json({ present: fixturePresent });
    }
    const yandex = claim.operation === 'yandex-sign';
    assert.equal(url, yandex ? signer : worker + 'sign');
    uploads.push(claim.storageKey);
    const origin = yandex ? 'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/'
      : `https://mezfit-discussion-media.${account}.r2.cloudflarestorage.com/`;
    const query = new URLSearchParams({
      'X-Amz-SignedHeaders': 'content-length;content-type;host;if-none-match',
      'X-Amz-Signature': 'a'.repeat(64),
    });
    return Response.json({
      storageKey: claim.storageKey,
      putUrl: origin + claim.storageKey + '?' + query,
      expiresAt: (claim.issuedAt + 60) * 1000,
    });
  });

  const call = (probe, method = 'POST') => handler({
    httpMethod: method, queryStringParameters: { tag: 'probe-version', probe },
    isBase64Encoded: true, body: 'dmVyaWZ5',
  });
  assert.equal((await call(undefined)).statusCode, 400);
  assert.equal((await call('unknown')).statusCode, 400);
  assert.equal((await call('sign', 'GET')).statusCode, 400);
  const signed = await call('sign');
  assert.equal(signed.statusCode, 200);
  const tickets = JSON.parse(signed.body);
  assert.equal(tickets.status, 'KEY_SIGNERS_OK');
  assert.equal(rejectChecks, 2);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0], uploads[1]);

  const verified = await call('verify');
  assert.equal(verified.statusCode, 200);
  assert.deepEqual(JSON.parse(verified.body), { status: 'R2_FIXTURE_VERIFIED' });
  fixturePresent = false;
  const missing = await call('verify');
  assert.equal(missing.statusCode, 502);
});
