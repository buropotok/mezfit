// Deployed only as a separate, privately invoked version. No Gateway route,
// cookie, account lookup, user data or presigned URL in a response.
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

function headerValues(response, name) {
  return (response.headers.get(name) ?? '').toLowerCase().split(',').map(token => token.trim());
}

async function preflight(url, origin, method, headers, label) {
  const result = await request(url, { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers.join(', '),
  } });
  const allowed = headerValues(result, 'Access-Control-Allow-Headers');
  check(result.ok && result.headers.get('Access-Control-Allow-Origin') === origin
    && headerValues(result, 'Access-Control-Allow-Methods').includes(method.toLowerCase())
    && (allowed.includes('*') || headers.every(header => allowed.includes(header))),
  label + '_HTTP_' + result.status);
}

async function uploadFixture(url, origin, label) {
  const result = await request(url, { method: 'PUT', headers: {
    Origin: origin, 'If-None-Match': '*', 'Content-Type': contentType,
  }, body: fixture });
  check(result.ok || result.status === 412, label + '_HTTP_' + result.status);
  await result.body?.cancel();
}

async function rangeFixture(url, origin, label) {
  const end = fixture.length - 2;
  const result = await request(url, { headers: { Origin: origin, Range: 'bytes=0-' + end } });
  const data = Buffer.from(await result.arrayBuffer());
  check(result.status === 206 && result.headers.get('Content-Range') === 'bytes 0-' + end + '/' + fixture.length
    && result.headers.get('Access-Control-Allow-Origin') === origin
    && ['content-range', 'accept-ranges'].every(header => headerValues(result, 'Access-Control-Expose-Headers').includes(header))
    && data.equals(fixture.subarray(0, end + 1)),
  label + '_HTTP_' + result.status);
}

function response(statusCode, status) {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ status }) };
}

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST' || event.body) return response(400, 'INVALID_PROBE_INVOCATION');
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
    const origins = (process.env.MEZFIT_BROWSER_MEDIA_PROBE_ORIGINS ?? '').split(',');
    check(origins.length && origins.every(origin => ['https://mezfit.online', 'https://mezfit.ru'].includes(origin)), 'PROBE_ORIGINS');
    // A fixed synthetic subject, with one conditional, harmless fixture per key pair.
    // No account or session is resolved.
    const actorId = 'tg:9007199254740991';
    const sender = createHash('sha256').update(actorId).digest('hex');
    const fixtureId = createHash('sha256').update('mezfit-infrastructure-media-probe-v1:' + installed).digest('hex');
    const storageKey = 'mvp-media/' + sender + '/' + fixtureId;
    const claims = { version: 1, actorId, storageKey, contentType, sizeBytes: fixture.length };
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

    stage = 'STORAGE_CORS';
    const yandexRead = yandexObject.origin + yandexObject.pathname;
    const r2Read = r2Object.origin + r2Object.pathname;
    await Promise.all(origins.flatMap((origin, index) => [
      preflight(yandexObject, origin, 'PUT', ['content-type', 'if-none-match'], 'YANDEX_CORS_PUT_' + index),
      preflight(yandexRead, origin, 'GET', ['range'], 'YANDEX_CORS_RANGE_' + index),
      preflight(r2Object, origin, 'PUT', ['content-type', 'if-none-match'], 'R2_CORS_PUT_' + index),
      preflight(r2Read, origin, 'GET', ['range'], 'R2_CORS_RANGE_' + index),
    ]));
    stage = 'SIGNED_STORAGE_PUT';
    await Promise.all([
      uploadFixture(yandexObject, origins[0], 'YANDEX_SIGNED_PUT'),
      uploadFixture(r2Object, origins[0], 'R2_SIGNED_PUT'),
    ]);
    stage = 'STORAGE_READBACK';
    await Promise.all([
      ...origins.map((origin, index) => rangeFixture(yandexRead, origin, 'YANDEX_RANGE_' + index)),
      (async () => {
        const proof = signMediaDelegation(key, { ...r2Claims, issuedAt: Math.floor(Date.now() / 1000),
          operation: 'r2-verify' });
        const result = await post(r2 + 'verify', { delegation: proof });
        const body = await result.json();
        check(result.status === 200 && body.present === true, 'R2_VERIFY_HTTP_' + result.status);
        const anonymous = await request(r2Read);
        check([401, 403].includes(anonymous.status), 'R2_ANONYMOUS_READ_HTTP_' + anonymous.status);
        await anonymous.body?.cancel();
      })(),
    ]);
    return response(200, 'KEY_SIGNERS_CORS_OK');
  } catch (error) {
    // Never serialize fetch errors: they can include URLs or response content.
    return response(502, /^[A-Z][A-Z0-9_]{2,60}$/.test(error?.message ?? '') ? error.message : stage);
  }
};
