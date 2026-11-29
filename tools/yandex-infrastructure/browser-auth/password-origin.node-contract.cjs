'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _test: { handleBrowserRequest } } = require('./index.js');

test('password entry and session accept the attached origin without Telegram OIDC credentials', async t => {
  const patch = {
    MEZFIT_BROWSER_SESSION_SECRET: Buffer.alloc(32, 7).toString('base64url'),
    MEZFIT_AUTH_HOSTS: 'mezfit.online',
    MEZFIT_PASSWORD_HOSTS: 'mezfit.online,mezfit.ru',
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    TG_OIDC_CLIENT_ID: undefined,
    TG_OIDC_CLIENT_SECRET: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map(key => [key, process.env[key]]));
  const apply = entries => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(patch);
  t.after(() => apply(previous));
  const noop = () => assert.fail('Unexpected YDB lookup');
  const headers = { host: 'mezfit.ru', origin: 'https://mezfit.ru', 'content-type': 'application/json' };

  const session = await handleBrowserRequest({ path: '/auth/session', httpMethod: 'GET', headers }, {}, noop);
  assert.equal(session.statusCode, 401);
  const login = await handleBrowserRequest({
    path: '/auth/password/login', httpMethod: 'POST', headers, body: '{}',
  }, {}, noop, noop);
  assert.equal(login.statusCode, 400);
  assert.equal(JSON.parse(login.body).error, 'INVALID_REQUEST');

  process.env.TG_OIDC_CLIENT_ID = '12345';
  process.env.TG_OIDC_CLIENT_SECRET = 'fixture';
  const start = await handleBrowserRequest({ path: '/auth/start', httpMethod: 'GET', headers }, {}, noop);
  assert.equal(start.statusCode, 403);
});
