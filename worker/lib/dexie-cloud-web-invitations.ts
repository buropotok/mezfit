import cloudConfig from '../../dexie-cloud.json';
import { internalUserIdFromCloudId } from '../../shared/approved-relationship';
import {
  CloudMembershipError,
  cloudMembershipAdminToken,
  provisionInviteMembership,
  type CloudMembershipEnv,
} from './dexie-cloud-membership';

export const WEB_INVITE_REALM = 'rlm-mezfit-web-invitations';
const TABLE = '/all/webInvitations';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type Actor = { userId: string; role: 'coach' | 'client'; login: string; roles?: ('coach' | 'client')[] };
type Invite = {
  id: string;
  realmId: typeof WEB_INVITE_REALM;
  owner: null;
  coachId: string;
  coachName: string;
  expiresAt: number;
  revoked: boolean;
};
type Result = { status: number; body: Record<string, unknown> };

function error(status: number, code: string): Result {
  return { status, body: { error: code } };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function displayName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 120
    && value.trim() === value && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
}

function readInvite(value: unknown, id: string): Invite {
  if (!record(value) || value.id !== id || value.realmId !== WEB_INVITE_REALM
    || value.owner !== null || typeof value.coachId !== 'string'
    || internalUserIdFromCloudId('tg:' + value.coachId) === null || !displayName(value.coachName)
    || typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt)
    || typeof value.revoked !== 'boolean') {
    throw new Error('Invalid invitation record');
  }
  return { id, realmId: WEB_INVITE_REALM, owner: null, coachId: value.coachId,
    coachName: value.coachName, expiresAt: value.expiresAt, revoked: value.revoked };
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function digest(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function handleWebInvitation(
  input: Record<string, unknown> | null,
  actor: Actor | null,
  env: CloudMembershipEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Result> {
  const action = input?.action;
  if (action !== 'create' && action !== 'preview' && action !== 'accept' && action !== 'revoke') {
    return error(400, 'INVALID_REQUEST');
  }
  if (action !== 'preview') {
    if (!actor) return error(401, 'WEB_INVITE_SIGN_IN_REQUIRED');
    const permitted = action === 'accept'
      ? actor.role === 'client'
      : actor.role === 'coach' || actor.roles?.includes('coach');
    if (!permitted) {
      return error(403, 'WEB_INVITE_ROLE_REQUIRED');
    }
    // Compare intent with the verified cookie. The request never supplies the acting identity.
    if (action === 'accept' && input?.expectedUserId !== actor.userId) {
      return error(409, 'WEB_INVITE_ACCOUNT_CHANGED');
    }
  }
  const token = action === 'create' ? randomToken() : input?.token;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return error(404, 'WEB_INVITE_INVALID');
  const coachName = input?.coachName;
  if (action === 'create' && !displayName(coachName)) return error(400, 'INVALID_REQUEST');
  const id = await digest(token);

  try {
    const timedFetch: typeof fetch = (resource, init) =>
      fetchImpl(resource, { ...init, redirect: 'error', signal: AbortSignal.timeout(7000) });
    const admin = await cloudMembershipAdminToken(env, timedFetch);
    const request = (path: string, data?: unknown[]) => timedFetch(cloudConfig.dbUrl + path, {
      headers: {
        Authorization: 'Bearer ' + admin,
        Accept: 'application/json',
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    });
    const saveInvite = async (invite: Invite) => {
      if (!(await request(TABLE, [invite])).ok) throw new Error('Invitation write failed');
    };
    const read = async (response: Response): Promise<unknown> => {
      if (!response.ok) throw new Error('Invitation realm verification failed');
      return await response.json() as unknown;
    };

    if (action === 'create' && actor && typeof coachName === 'string') {
      const realmPath = '/all/realms/' + WEB_INVITE_REALM;
      const [installed, members, roles] = await Promise.all([
        request(realmPath),
        request('/all/members?realmId=' + WEB_INVITE_REALM).then(read),
        request('/all/roles?realmId=' + WEB_INVITE_REALM).then(read),
      ]);
      if (!Array.isArray(members) || members.length !== 0 || !Array.isArray(roles) || roles.length !== 0) {
        throw new Error('Invitation realm is not private');
      }
      if (installed.status === 404) {
        const created = await request('/all/realms', [
          { realmId: WEB_INVITE_REALM, name: 'Mezfit web invitations', owner: null },
        ]);
        if (!created.ok) throw new Error('Invitation realm setup failed');
      }
      const realm = await read(installed.status === 404 ? await request(realmPath) : installed);
      if (!record(realm) || realm.realmId !== WEB_INVITE_REALM || realm.owner !== null) {
        throw new Error('Invitation realm is not private');
      }
      await saveInvite({ id, realmId: WEB_INVITE_REALM, owner: null, coachId: actor.userId,
        coachName, expiresAt: Date.now() + TTL_MS, revoked: false });
      return { status: 201, body: { token } };
    }
    const response = await request(TABLE + '/' + id);
    if (response.status === 404) return error(404, 'WEB_INVITE_INVALID');
    if (!response.ok) throw new Error('Invitation read failed');
    const invite = readInvite(await response.json(), id);
    if (action === 'revoke') {
      if (actor?.userId !== invite.coachId) return error(404, 'WEB_INVITE_INVALID');
      if (!invite.revoked) await saveInvite({ ...invite, revoked: true });
      return { status: 200, body: { revoked: true } };
    }
    if (invite.revoked) return error(410, 'WEB_INVITE_REVOKED');
    if (invite.expiresAt <= Date.now()) return error(410, 'WEB_INVITE_EXPIRED');
    if (action === 'preview') return { status: 200, body: { coachName: invite.coachName } };
    if (!actor || action !== 'accept') return error(400, 'INVALID_REQUEST');
    if (actor.userId === invite.coachId) return error(409, 'WEB_INVITE_SELF');

    const { realmId } = await provisionInviteMembership(env, invite.coachId, actor.userId, timedFetch,
      { coach: invite.coachName, client: actor.login });
    return { status: 200, body: { realmId } };
  } catch (reason) {
    if (reason instanceof CloudMembershipError && reason.status === 409) {
      return error(409, 'WEB_INVITE_RELATIONSHIP_CONFLICT');
    }
    return error(503, 'WEB_INVITE_UNAVAILABLE');
  }
}
