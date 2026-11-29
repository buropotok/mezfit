import { argon2id } from '@noble/hashes/argon2.js';
import type { Role } from './account-profile';
import { allocatePasswordUserId } from './password-credentials';

export const PASSWORD_REGISTRATION_PATH = '/api/auth/password/register';
const MAX_BODY_BYTES = 1024;
const BROWSER_ORIGINS = new Set(['https://mezfit.online', 'https://mezfit.ru']);
const ARGON2_MEMORY_KIB = 19 * 1024;

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readRegistration(request: Request): Promise<{ login: string; password: string; role: Role } | null> {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json'
      || Number(request.headers.get('content-length')) > MAX_BODY_BYTES || !request.body) return null;

  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (used + value.length > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, used);
      used += value.length;
    }
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used)));
    if (!value || typeof value !== 'object' || !('login' in value) || !('password' in value) || !('role' in value)
        || typeof value.login !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(value.login)
        || typeof value.password !== 'string' || value.password.length < 8 || value.password.length > 128
        || (value.role !== 'client' && value.role !== 'coach')) return null;
    return { login: value.login.toLowerCase(), password: value.password, role: value.role };
  } catch {
    return null;
  } finally {
    bytes.fill(0);
    reader.releaseLock();
  }
}

function hashPassword(password: string): string {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = argon2id(password, salt, { m: ARGON2_MEMORY_KIB, t: 2, p: 1, dkLen: 32 });
  const base64 = (input: Uint8Array) => btoa(String.fromCharCode(...input)).replace(/=+$/, '');
  return `\$argon2id\$v=19\$m=${ARGON2_MEMORY_KIB},t=2,p=1\$${base64(salt)}\$${base64(digest)}`;
}

function credentialConflict(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const cause = error.cause instanceof Error ? error.cause.message : '';
  return /UNIQUE constraint failed: password_credentials\.(login|user_id)\b/.exec(error.message + ' ' + cause)?.[1];
}

async function createPasswordAccount(
  request: Request, env: Pick<Env, 'DB_BINDING' | 'MEZFIT_PASSWORD_AUTH_ENABLED'>,
): Promise<Response> {
  if (env.MEZFIT_PASSWORD_AUTH_ENABLED !== 'true') return reply(404, { error: 'NOT_FOUND' });
  if (request.method !== 'POST') return reply(405, { error: 'METHOD_NOT_ALLOWED' });
  const input = await readRegistration(request);
  if (!input) return reply(400, { error: 'INVALID_REGISTRATION' });

  try {
    const verifier = hashPassword(input.password);
    if (!/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/.test(verifier)) {
      throw new Error('INVALID_PASSWORD_VERIFIER');
    }
    const userId = await allocatePasswordUserId(async candidate => {
      const id = String(candidate);
      try {
        await env.DB_BINDING.batch([
          env.DB_BINDING.prepare(`
            INSERT INTO password_credentials (user_id, login, pass_hash)
            VALUES (CAST(? AS INTEGER), ?, ?)
          `).bind(id, input.login, verifier),
          env.DB_BINDING.prepare(`
            INSERT INTO password_account_role (user_id, role) VALUES (CAST(? AS INTEGER), ?)
          `).bind(id, input.role),
        ]);
        return true;
      } catch (error) {
        // A rejected statement rolls back both writes and the replication trigger.
        if (credentialConflict(error) === 'user_id') return false;
        throw error;
      }
    });
    return reply(201, { userId: String(userId) });
  } catch (error) {
    if (credentialConflict(error) === 'login') return reply(409, { error: 'LOGIN_TAKEN' });
    return reply(503, { error: 'REGISTRATION_UNAVAILABLE' });
  }
}

export async function registerPasswordAccount(
  request: Request, env: Pick<Env, 'DB_BINDING' | 'MEZFIT_PASSWORD_AUTH_ENABLED'>,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (!origin) return createPasswordAccount(request, env);
  if (!BROWSER_ORIGINS.has(origin) && origin !== new URL(request.url).origin) {
    return reply(403, { error: 'ORIGIN_MISMATCH' });
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    } });
  }

  const response = await createPasswordAccount(request, env);
  response.headers.set('Access-Control-Allow-Origin', origin);
  response.headers.set('Vary', 'Origin');
  return response;
}
