// Deployed only as a separate, privately invoked version. No Gateway route,
// cookie or account lookup. Only fixture-specific tickets go to the IAM caller.
const { createHash, createPublicKey } = require('node:crypto');
const { mediaDelegationKey, signMediaDelegation } = require('./index');

const r2 = 'https://mezfit.buropotok.workers.dev/api/discussion-media/';
const signedHeaders = 'content-length;content-type;host;if-none-match';
const fixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/608AAAAASUVORK5CYII=', 'base64');
const contentType = 'image/png';

function check(condition, label) {
  if (!condition) throw new Error(label);
}

function request(url, opts) {
  return fetch(url, { ...opts, redirect: 'error', signal: AbortSignal.timeout(6500) });
}

function post(url, body) {
  return request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

async function rejected(url, invalid, label) {
  const result = await post(url, { delegation: invalid });
  const body = await result.json();
  check(result.status === 401 && (body.error?.code ?? body.code) === 'UNAUTHORIZED', label + '_HTTP_' + result.status);
}

async function signedUrl(target, claims, key, expectedHost, expectedPath, label) {
  const result = await post(target, { delegation: signMediaDelegation(key, claims) });
  check(result.status === 200, label + '_HTTP_' + result.status);
  const body = await result.json();
  const url = new URL(body.putUrl);
  check(body.storageKey === claims.storageKey && Number.isSafeInteger(body.expiresAt)
    && body.expiresAt > Date.now() && body.expiresAt <= (claims.issuedAt + 600) * 1000
    && url.origin === 'https://' + expectedHost && !url.username && !url.password
    && url.pathname === expectedPath && !url.hash
    && url.searchParams.get('X-Amz-SignedHeaders') === signedHeaders
    && /^[a-f0-9]{64}$/.test(url.searchParams.get('X-Amz-Signature') ?? ''), label + '_CONTRACT');
  return url;
}

function response(statusCode, status, fields = {}) {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ status, ...fields }) };
}

exports.handler = async function (event) {
  const operation = event.queryStringParameters?.probe;
  if (event.httpMethod !== 'POST' || !['sign', 'verify'].includes(operation)) {
    return response(400, 'INVALID_PROBE_INVOCATION');
  }
  const key = process.env.MEZFIT_MEDIA_DELEGATION_PRIVATE_KEY;
  let stage = 'LOCKBOX_KEY_MATCH';
  try {
    const installed = createPublicKey(mediaDelegationKey(key)).export({ type: 'spki', format: 'der' }).toString('base64url');
    check(installed === process.env.MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY, stage);
    stage = 'SIGNER_ENDPOINTS';
    const yandex = process.env.MEZFIT_YANDEX_MEDIA_SIGNER_URL;
    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    check(/^https:\/\/functions\.yandexcloud\.net\/[a-z0-9]+$/.test(yandex ?? '')
      && /^[a-f0-9]{32}$/.test(account ?? ''), stage);
    // A fixed synthetic subject, with one conditional, harmless fixture per key pair.
    // No account or session is resolved.
    const actorId = 'tg:9007199254740991';
    const sender = createHash('sha256').update(actorId).digest('hex');
    const fixtureId = createHash('sha256').update('mezfit-infrastructure-media-probe-v1:' + installed).digest('hex');
    const storageKey = 'mvp-media/' + sender + '/' + fixtureId;
    const claims = { version: 1, actorId, storageKey, contentType, sizeBytes: fixture.length };
    if (operation === 'verify') {
      stage = 'R2_VERIFY';
      const proof = signMediaDelegation(key, { ...claims, issuedAt: Math.floor(Date.now() / 1000),
        audience: 'mezfit-r2-media', operation: 'r2-verify' });
      const result = await post(r2 + 'verify', { delegation: proof });
      const body = await result.json();
      check(result.status === 200 && body.present === true, 'R2_VERIFY_HTTP_' + result.status);
      return response(200, 'R2_FIXTURE_VERIFIED');
    }

    stage = 'REJECT_INVALID_DELEGATIONS';
    const invalid = { payload: 'e30', signature: 'A'.repeat(86) };
    await Promise.all([rejected(yandex, invalid, 'YANDEX_INVALID_DELEGATION'), rejected(r2 + 'sign', invalid, 'R2_INVALID_DELEGATION')]);

    stage = 'SIGN_DELEGATIONS';
    const issuedAt = Math.floor(Date.now() / 1000);
    const r2Claims = { ...claims, issuedAt, audience: 'mezfit-r2-media', operation: 'r2-sign' };
    const [yandexObject, r2Object] = await Promise.all([
      signedUrl(yandex, { ...claims, issuedAt, audience: 'mezfit-yandex-media', operation: 'yandex-sign' },
        key, 'storage.yandexcloud.net', '/mezfit-comm-poc-20261106/' + storageKey, 'YANDEX_SIGN'),
      signedUrl(r2 + 'sign', r2Claims, key, 'mezfit-discussion-media.' + account + '.r2.cloudflarestorage.com',
        '/' + storageKey, 'R2_SIGN'),
    ]);

    return response(200, 'KEY_SIGNERS_OK', {
      fixture: fixture.toString('base64'),
      yandexPut: yandexObject.href,
      r2Put: r2Object.href,
    });
  } catch (error) {
    // Never serialize fetch errors: they can include URLs or response content.
    return response(502, /^[A-Z][A-Z0-9_]{2,60}$/.test(error?.message ?? '') ? error.message : stage);
  }
};
