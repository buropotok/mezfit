import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deliverAccountReplicas } from './account-replication';
import { registerPasswordAccount } from './password-registration';

const require = createRequire(import.meta.url);
const { _test: { handleBrowserRequest, verified } } = require('../../tools/yandex-infrastructure/browser-auth/index.js');
const host = 'mezfit.online';
const key = Buffer.alloc(32, 7);
const cookieName = '__Host-mz_browser_session';
const password = 'fixture password';
let sqlite;
let env;

function request(login, secret = password, role = 'coach') {
  return new Request('https://worker.example/api/auth/password/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password: secret, role }),
  });
}

function browser(path, options = {}) {
  return {
    path, httpMethod: path === '/auth/session' ? 'GET' : 'POST',
    headers: { host, origin: 'https://' + host, 'content-type': 'application/json', cookie: options.cookie },
    body: JSON.stringify(options.body ?? { login: 'Example', password }),
  };
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  for (const file of [
    '0001_users_and_roles.sql', '0033_account_replication_outbox.sql', '0034_account_replication_diagnostics.sql',
    '0036_password_credentials.sql', '0037_unify_account_replication.sql', '0038_password_account_role.sql',
  ]) sqlite.exec(readFileSync(new URL('../../migrations/' + file, import.meta.url), 'utf8'));
  env = {
    MEZFIT_PASSWORD_AUTH_ENABLED: 'true',
    MEZFIT_ACCOUNT_REPLICATION_SECRET: 'fixture',
    DB_BINDING: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return { bind: (...args) => ({
          all: async () => ({ results: statement.all(...args) }),
          run: async () => ({ meta: statement.run(...args) }),
        }) };
      },
      async batch(statements) {
        sqlite.exec('BEGIN');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          sqlite.exec('COMMIT');
          return results;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      },
    },
  };

  vi.stubEnv('MEZFIT_AUTH_HOSTS', host);
  vi.stubEnv('MEZFIT_BROWSER_SESSION_SECRET', key.toString('base64url'));
  vi.stubEnv('TG_OIDC_CLIENT_ID', '12345');
  vi.stubEnv('TG_OIDC_CLIENT_SECRET', 'fixture-oidc');
  vi.stubEnv('MEZFIT_PASSWORD_AUTH_ENABLED', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  sqlite.close();
});

it('creates an account and role, replicates them, and issues a Dexie token for the verified browser cookie', async () => {
  const registered = await registerPasswordAccount(request('Example'), env);
  expect(registered.status).toBe(201);
  const { userId } = await registered.json();
  expect(Number(userId)).toBeGreaterThanOrEqual(2 ** 52);
  expect(Number.isSafeInteger(Number(userId))).toBe(true);
  const account = sqlite.prepare('SELECT * FROM password_credentials').get();
  expect(account).toMatchObject({ user_id: Number(userId), app_user_id: null, login: 'example' });
  expect(account.pass_hash).toMatch(/^\$argon2id\$v=19\$/);
  expect(account.pass_hash).not.toContain(password);
  expect(sqlite.prepare('SELECT * FROM password_account_role').all()).toEqual([{ user_id: Number(userId), role: 'coach' }]);
  expect(sqlite.prepare('SELECT * FROM app_user').all()).toEqual([]);
  expect(() => sqlite.exec('UPDATE password_credentials SET user_id = 1')).toThrow('immutable');

  let replica;
  const sender = vi.fn(async (_url, options) => {
    replica = JSON.parse(options.body);
    return Response.json({ status: 'applied', revision: replica.revision });
  });
  vi.stubGlobal('fetch', sender);
  await deliverAccountReplicas(env);
  expect(sender).toHaveBeenCalledTimes(1);
  expect(replica).toMatchObject({
    user: null, roles: ['coach'],
    identity: { userId, telegramId: null, login: 'example', passHash: account.pass_hash, state: 'active' },
  });

  const readPassword = vi.fn(async () => [{
    user_id: replica.identity.userId, external_telegram_id: null, identity_state: replica.identity.state,
    login: replica.identity.login, pass_hash: replica.identity.passHash,
    snapshot: JSON.stringify({ user: replica.user, roles: replica.roles }),
  }]);
  const readTelegram = vi.fn();
  const loginPath = '/auth/password/login';
  const valid = await handleBrowserRequest(browser(loginPath), {}, readTelegram, readPassword);
  expect(readPassword).toHaveBeenCalledWith('example', {});
  expect(valid.statusCode).toBe(200);
  const view = { authenticated: true, userId, login: 'example', role: 'coach', name: 'example', telegramUserId: null };
  expect(JSON.parse(valid.body)).toEqual(view);
  const cookieLine = valid.multiValueHeaders['Set-Cookie'][0];
  expect(cookieLine).toContain('; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000');
  const cookie = cookieLine.split(';')[0];
  expect(verified(cookie.slice(cookieName.length + 1), key)).toMatchObject({ version: 3, userId, role: 'coach' });
  const session = await handleBrowserRequest(browser('/auth/session', { cookie }), {}, readTelegram);
  expect(JSON.parse(session.body)).toEqual(view);

  const wrong = await handleBrowserRequest(browser(loginPath, {
    body: { login: 'Example', password: 'incorrect password' },
  }), {}, readTelegram, readPassword);
  expect(wrong.statusCode).toBe(401);
  expect(wrong.multiValueHeaders).toBeUndefined();

  expect(sender).toHaveBeenCalledTimes(1);
  vi.stubEnv('DEXIE_CLOUD_DB_URL', 'https://mezfit-fixture.dexie.cloud');
  vi.stubEnv('DEXIE_CLOUD_CLIENT_ID', 'fixture-id');
  vi.stubEnv('DEXIE_CLOUD_CLIENT_SECRET', 'fixture-secret');
  const tokenFetch = vi.fn(async (_url, options) => {
    const payload = JSON.parse(options.body);
    expect(payload.public_key).toBe('fixture-device-key');
    expect(payload.claims.sub).toBe('tg:' + userId);
    return Response.json({
      type: 'tokens', accessToken: 'fixture-token', accessTokenExpiration: 123, userType: 'client',
      claims: payload.claims,
    });
  });
  vi.stubGlobal('fetch', tokenFetch);
  const body = { public_key: 'fixture-device-key', userId: '4503599627370497' };
  const tokensPath = '/api/dexie-cloud/tokens';
  const tokens = await handleBrowserRequest(browser(tokensPath, { cookie, body }), {}, readTelegram);
  expect(tokens.statusCode).toBe(200);
  expect(JSON.parse(tokens.body).claims.sub).toBe('tg:' + userId);

  for (const unverifiedCookie of [undefined, cookie + 'tampered']) {
    const denied = await handleBrowserRequest(browser(tokensPath, { cookie: unverifiedCookie, body }), {}, readTelegram);
    expect(denied.statusCode).toBe(401);
  }
  vi.stubEnv('MEZFIT_PASSWORD_AUTH_ENABLED', 'false');
  expect((await handleBrowserRequest(browser(tokensPath, { cookie, body }), {}, readTelegram)).statusCode).toBe(401);
  expect(readTelegram).not.toHaveBeenCalled();
  expect(tokenFetch).toHaveBeenCalledTimes(1);
});

it('rejects case-insensitive duplicates and rolls back the account when its role cannot be saved', async () => {
  expect((await registerPasswordAccount(request('Example'), env)).status).toBe(201);
  expect((await registerPasswordAccount(request('eXAMPLE'), env)).status).toBe(409);
  expect((await registerPasswordAccount(request('invalid login'), env)).status).toBe(400);
  sqlite.exec("CREATE TRIGGER reject_role BEFORE INSERT ON password_account_role BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
  expect((await registerPasswordAccount(request('Other'), env)).status).toBe(503);
  expect(sqlite.prepare('SELECT login FROM password_credentials').all()).toEqual([{ login: 'example' }]);
  expect(sqlite.prepare('SELECT * FROM password_account_role').all()).toHaveLength(1);
  expect(sqlite.prepare('SELECT * FROM account_replication_outbox').all()).toHaveLength(1);
});

it('keeps password routes disabled by default and handles a missing or unavailable replica', async () => {
  expect((await registerPasswordAccount(request('Example'), { ...env, MEZFIT_PASSWORD_AUTH_ENABLED: undefined })).status).toBe(404);
  const login = browser('/auth/password/login');
  const read = vi.fn(async () => []);
  vi.stubEnv('MEZFIT_PASSWORD_AUTH_ENABLED', undefined);
  expect((await handleBrowserRequest(login, {}, vi.fn(), read)).statusCode).toBe(404);
  expect(read).not.toHaveBeenCalled();
  vi.stubEnv('MEZFIT_PASSWORD_AUTH_ENABLED', 'true');
  expect((await handleBrowserRequest(login, {}, vi.fn(), read)).statusCode).toBe(401);
  read.mockRejectedValueOnce(new Error('unavailable'));
  expect((await handleBrowserRequest(login, {}, vi.fn(), read)).statusCode).toBe(503);
  expect(sqlite.prepare('SELECT * FROM password_credentials').all()).toEqual([]);
});

it('allows registration preflights and returns readable errors to approved SPA origins', async () => {
  const url = 'https://mezfit.buropotok.workers.dev/api/auth/password/register';
  for (const origin of ['https://mezfit.online', 'https://mezfit.ru']) {
    const headers = { Origin: origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type' };
    const preflight = await registerPasswordAccount(new Request(url, { method: 'OPTIONS', headers }), env);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(preflight.headers.get('Access-Control-Allow-Methods')).toBe('POST');
    const invalid = await registerPasswordAccount(new Request(url, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
    }), env);
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('Access-Control-Allow-Origin')).toBe(origin);
  }
  const denied = await registerPasswordAccount(new Request(url, {
    method: 'OPTIONS', headers: { Origin: 'https://untrusted.example' },
  }), env);
  expect(denied.status).toBe(403);
  expect(denied.headers.has('Access-Control-Allow-Origin')).toBe(false);
  expect(sqlite.prepare('SELECT * FROM password_credentials').all()).toEqual([]);
});
