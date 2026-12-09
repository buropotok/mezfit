import { expect, it, vi } from 'vitest';
import roleConfig from '../../cloud/roles.json';
import { relationshipRealmId } from '../../shared/relationship-id';
import { handleWebInvitation, WEB_INVITE_REALM } from './dexie-cloud-web-invitations';

const coach = { userId: '5000000000000001', login: 'coach', role: 'coach' } as const;
const client = { userId: '5000000000000002', login: 'client', role: 'client' } as const;
const otherClient = { userId: '5000000000000003', login: 'second_client', role: 'client' } as const;
const env = {
  DEXIE_CLOUD_MEMBERSHIP_CLIENT_ID: 'manager',
  DEXIE_CLOUD_MEMBERSHIP_CLIENT_SECRET: 'manager-secret',
  DEXIE_CLOUD_CLIENT_ID: 'auth',
  DEXIE_CLOUD_CLIENT_SECRET: 'auth-secret',
};

function fakeCloud() {
  const invitations = new Map<string, Record<string, unknown>>();
  const realms = new Map<string, Record<string, unknown>>();
  const members = new Map<string, Record<string, unknown>>();
  let failNextMembershipWrite = false;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const bearer = new Headers(init?.headers).get('authorization');
    if (path === '/token' && method === 'POST') {
      const data = JSON.parse(String(init?.body));
      if (data.client_id === 'manager') {
        expect(data.scopes).toEqual(['ACCESS_DB', 'GLOBAL_READ', 'GLOBAL_WRITE']);
        return Response.json({ type: 'tokens', accessToken: 'management-token' });
      }
      expect(data.client_id).toBe('auth');
      expect(data.scopes).toEqual(['ACCESS_DB']);
      return Response.json({ type: 'tokens', accessToken: data.claims.sub, claims: data.claims });
    }

    if (path === '/public/roles') return Response.json(Object.entries(roleConfig.roles)
      .map(([name, role]) => ({ realmId: 'rlm-public', name, permissions: role.permissions })));
    if (path.startsWith('/my/realms/') && method === 'GET') {
      const realmId = path.slice('/my/realms/'.length);
      const permitted = [...members.values()].some(member => member.realmId === realmId
        && bearer === 'Bearer ' + member.userId);
      return permitted ? Response.json(realms.get(realmId)) : new Response(null, { status: 404 });
    }
    expect(bearer).toBe('Bearer management-token');
    if (path === '/all/roles') return Response.json([]);
    if (path === '/all/members' && method === 'GET') {
      return Response.json([...members.values()].filter(member => member.realmId === url.searchParams.get('realmId')));
    }

    const table = path.split('/')[2];
    const rows = table === 'webInvitations' ? invitations : table === 'realms' ? realms : members;
    if (method === 'POST') {
      if (table === 'members' && failNextMembershipWrite) {
        failNextMembershipWrite = false;
        return new Response(null, { status: 503 });
      }
      for (const row of JSON.parse(String(init?.body))) {
        rows.set(table === 'realms' ? row.realmId : row.id, row);
      }
      return new Response(null, { status: 204 });
    }
    const row = rows.get(path.split('/')[3]);
    return row ? Response.json(row) : new Response(null, { status: 404 });
  });
  return {
    fetchImpl, invitations, realms, members,
    failNextMembershipWrite: () => { failNextMembershipWrite = true; },
    create: () => handleWebInvitation({ action: 'create', coachName: 'Анна' }, coach, env, fetchImpl),
    accept: (token: unknown, actor: { userId: string; role: 'client'; login: string } = client) =>
      handleWebInvitation({ action: 'accept', token, expectedUserId: actor.userId }, actor, env, fetchImpl),
  };
}

it('stores only a digest and presents only the coach name before authentication', async () => {
  const cloud = fakeCloud();
  const result = await cloud.create();
  expect(result).toMatchObject({ status: 201, body: { token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } });
  const [row] = cloud.invitations.values();
  expect(row).toMatchObject({ id: expect.stringMatching(/^[a-f0-9]{64}$/), owner: null, realmId: WEB_INVITE_REALM });
  expect(JSON.stringify(row)).not.toContain(String(result.body.token));
  await expect(handleWebInvitation({ action: 'preview', token: result.body.token }, null, env, cloud.fetchImpl))
    .resolves.toEqual({ status: 200, body: { coachName: 'Анна' } });
  expect(cloud.members.size).toBe(0);
});

it('resumes partial memberships, accepts the same client concurrently and isolates a second client', async () => {
  const cloud = fakeCloud();
  const { body: { token } } = await cloud.create();
  cloud.failNextMembershipWrite();
  await expect(cloud.accept(token)).resolves.toMatchObject({ status: 503 });
  expect(cloud.members.size).toBe(0);
  const [first, repeated, second] = await Promise.all([
    cloud.accept(token), cloud.accept(token), cloud.accept(token, otherClient),
  ]);
  expect(first.status).toBe(200);
  expect(repeated).toEqual(first);
  expect(second.status).toBe(200);
  expect(second.body.realmId).not.toBe(first.body.realmId);
  expect(cloud.members.size).toBe(4);
});

it('checks the intended signed-in account, role, revocation ownership and expiry', async () => {
  const cloud = fakeCloud();
  const { body: { token } } = await cloud.create();
  const call = (input: Record<string, unknown>, actor: Parameters<typeof handleWebInvitation>[1]) =>
    handleWebInvitation({ token, ...input }, actor, env, cloud.fetchImpl);

  await expect(call({ action: 'accept', expectedUserId: client.userId }, null))
    .resolves.toMatchObject({ status: 401 });
  await expect(call({ action: 'accept', expectedUserId: client.userId }, coach))
    .resolves.toMatchObject({ status: 403 });
  await expect(call({ action: 'accept', expectedUserId: client.userId }, otherClient))
    .resolves.toMatchObject({ status: 409, body: { error: 'WEB_INVITE_ACCOUNT_CHANGED' } });
  await expect(call({ action: 'revoke' }, { ...coach, userId: '5000000000000004' }))
    .resolves.toMatchObject({ status: 404 });
  expect(cloud.members.size).toBe(0);

  await expect(cloud.accept(token)).resolves.toMatchObject({ status: 200 });
  const [row] = cloud.invitations.values();
  row.expiresAt = Date.now() - 1;
  await expect(cloud.accept(token, otherClient))
    .resolves.toMatchObject({ status: 410, body: { error: 'WEB_INVITE_EXPIRED' } });
  await expect(call({ action: 'revoke' }, coach)).resolves.toEqual({ status: 200, body: { revoked: true } });
  await expect(cloud.accept(token, otherClient))
    .resolves.toMatchObject({ status: 410, body: { error: 'WEB_INVITE_REVOKED' } });
  expect(cloud.members.size).toBe(2);
});

it('uses the existing account IDs for PIN invitations from a Telegram-linked coach', async () => {
  const cloud = fakeCloud();
  const linkedCoach: Parameters<typeof handleWebInvitation>[1] = {
    userId: '101', login: 'linked_coach', role: 'client', roles: ['client', 'coach'],
  };
  const linkedClient = { userId: '202', login: 'linked_client', role: 'client' } as const;
  const input = { action: 'create', coachName: 'Анна' };

  await expect(handleWebInvitation(input, linkedClient, env, cloud.fetchImpl))
    .resolves.toEqual({ status: 403, body: { error: 'WEB_INVITE_ROLE_REQUIRED' } });
  expect(cloud.fetchImpl).not.toHaveBeenCalled();

  const { status, body: { token } } = await handleWebInvitation(input, linkedCoach, env, cloud.fetchImpl);
  expect(status).toBe(201);
  await expect(handleWebInvitation({ action: 'preview', token }, null, env, cloud.fetchImpl))
    .resolves.toEqual({ status: 200, body: { coachName: 'Анна' } });
  await expect(cloud.accept(token, linkedClient)).resolves.toEqual({
    status: 200, body: { realmId: await relationshipRealmId('101', '202') },
  });
  expect([...cloud.members.values()]).toEqual(expect.arrayContaining([
    expect.objectContaining({ userId: 'tg:101', roles: ['coach'] }),
    expect.objectContaining({ userId: 'tg:202', roles: ['client'] }),
  ]));
  await expect(handleWebInvitation({ action: 'revoke', token }, linkedCoach, env, cloud.fetchImpl))
    .resolves.toEqual({ status: 200, body: { revoked: true } });
});
