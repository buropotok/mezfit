'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { handler } = require('./index.js');

test('the web invitation boundary rejects unsafe methods, origins and request bodies', async (t) => {
  const conf = {
    MEZFIT_BROWSER_SESSION_SECRET: randomBytes(32).toString('base64url'),
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_BROWSER_PASSWORD_ONLY: 'true',
  };
  const before = Object.fromEntries(Object.keys(conf).map(key => [key, process.env[key]]));
  Object.assign(process.env, conf);
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const request = {
    path: '/api/browser-invitations', httpMethod: 'POST',
    headers: { Host: 'mezfit.online', Origin: 'https://mezfit.online', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'preview', token: 'a'.repeat(43) }),
  };
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected outbound request'));
  for (const [input, status] of [
    [{ ...request, httpMethod: 'GET' }, 405],
    [{ ...request, headers: { ...request.headers, Origin: 'https://other.invalid' } }, 403],
    [{ ...request, body: 'a'.repeat(2049) }, 400],
  ]) {
    const response = await handler(input, {});
    assert.equal(response.statusCode, status);
    assert.equal(response.headers['Cache-Control'], 'no-store');
  }
  assert.equal(network.mock.callCount(), 0);
});
