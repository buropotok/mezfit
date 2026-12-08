'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test: { handleBrowserRequest } } = require('./index.js');

test('PIN login validates its input and stops before verification when the account exhausts its attempts', async t => {
  t.mock.method(Date, 'now', () => 1800000100000);
  const config = {
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_HOSTS: 'mezfit.online,mezfit.ru',
    MEZFIT_BROWSER_SESSION_SECRET: Buffer.alloc(32, 5).toString('base64url'),
    MEZFIT_BROWSER_PIN_KEY: Buffer.alloc(32, 6).toString('base64url'),
    MEZFIT_BROWSER_CHALLENGE_BUCKET: 'mezfit-browser-nonce-0123456789abcdef',
  };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url);
    assert.equal(options.method, 'PUT');
    assert.equal(options.headers['If-None-Match'], '*');
    assert.equal(options.headers.Authorization, 'Bearer test-runtime-token');
    return new Response(null, { status: 412 });
  });

  const readPasswordAccount = t.mock.fn(async login => {
    assert.equal(login, 'fixture');
    return [{
      user_id: '4503599627370496', login, identity_state: 'active',
      snapshot: '{"user":null,"roles":["client"]}',
      pass_hash: 'pin-v1:$argon2id$v=19$m=19456,t=2,p=1$' + 'A'.repeat(22) + '$' + 'B'.repeat(43),
    }];
  });
  const loginWith = (credentials, host = 'mezfit.online') => handleBrowserRequest({
    path: '/auth/password/login', httpMethod: 'POST',
    headers: { host, origin: 'https://' + host, 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'FIXTURE', ...credentials }),
  }, { token: { access_token: 'test-runtime-token' } }, () => assert.fail('Unexpected identity lookup'), readPasswordAccount);

  assert.equal((await loginWith({ pin: 1234 })).statusCode, 400);
  assert.equal((await loginWith({ pin: '0123\n' })).statusCode, 400);
  assert.equal((await loginWith({ pin: '0123', password: 'old-password' })).statusCode, 400);
  assert.equal(readPasswordAccount.mock.callCount(), 0);

  assert.equal((await loginWith({ password: 'old-password' })).statusCode, 401);
  assert.deepEqual(requests, []);

  const blocked = await loginWith({ pin: '0123' });
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers['Retry-After'], '800');
  assert.equal(new Set(requests).size, 5);
  const firstHostMarkers = requests.splice(0);
  assert.equal((await loginWith({ pin: '0123' }, 'mezfit.ru')).statusCode, 429);
  assert.deepEqual(requests, firstHostMarkers);
});
