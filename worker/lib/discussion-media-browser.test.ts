import { afterEach, describe, expect, it, vi } from 'vitest';
import { discussionMediaSenderPrefix } from '../../shared/discussion-media-limits';
import { relationshipMembership } from './dexie-cloud-membership';
import { handleDiscussionR2MediaRoute, type DiscussionR2MediaEnv } from './discussion-media-r2';
import { telegramAccountDb } from './test-fixtures/telegram-account';

const actorId = 'tg:4503599627370497';
const coach = 'tg:100500';
const messageId = '22222222-2222-4222-8222-222222222222';
const attachmentId = '33333333-3333-4333-8333-333333333333';
const threadId = '44444444-4444-4444-8444-444444444444';
const encoder = new TextEncoder();
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function fixture() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  if (!('privateKey' in keys) || !('publicKey' in keys)) throw new Error('Expected ECDSA key pair');
  const prefix = await discussionMediaSenderPrefix(actorId);
  const storageKey = `mvp-media/${prefix}/${'a'.repeat(64)}`;
  const head = vi.fn(async () => ({ size: 6, httpMetadata: { contentType: 'audio/ogg' } }));
  const env: DiscussionR2MediaEnv = {
    DB_BINDING: telegramAccountDb(100500), TELEGRAM_BOT_TOKEN: 'test',
    R2_BINDING_DISCUSSION_MEDIA: { head } as unknown as R2Bucket,
    R2_ACCOUNT_ID: 'a'.repeat(32), R2_MEDIA_ACCESS_KEY_ID: 'TESTACCESSKEY12345',
    R2_MEDIA_SECRET_ACCESS_KEY: 'test-secret-signing-key',
    DEXIE_CLOUD_REMINDER_CLIENT_ID: 'reader', DEXIE_CLOUD_REMINDER_CLIENT_SECRET: 'secret',
    MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY: base64url(await crypto.subtle.exportKey('spki', keys.publicKey)),
  };
  const issuedAt = Math.floor(Date.now() / 1000);
  const proof = async (operation: string, changes: Record<string, unknown> = {}) => {
    const payload = base64url(encoder.encode(JSON.stringify({
      version: 1, audience: 'mezfit-r2-media', operation, issuedAt, actorId,
      storageKey, contentType: 'audio/ogg', sizeBytes: 6, ...changes,
    })).buffer as ArrayBuffer);
    const signature = base64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
      keys.privateKey, encoder.encode(payload)));
    return { delegation: { payload, signature } };
  };
  const call = (action: string, body: object, headers = {}, options: DiscussionR2MediaEnv = env) =>
    handleDiscussionR2MediaRoute(new Request('https://mezfit.example/api/discussion-media/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    }), options);
  return { env, issuedAt, storageKey, head, proof, call };
}

afterEach(() => vi.unstubAllGlobals());

describe('browser delegation to discussion R2', () => {
  it('signs and verifies only the password account own object and rejects forged or expired proofs', async () => {
    const f = await fixture();
    const valid = await f.proof('r2-sign');
    const first = await f.call('sign', valid);
    expect(first.status).toBe(200);
    const capability = await first.json();
    expect(capability).toMatchObject({ storageKey: f.storageKey, expiresAt: (f.issuedAt + 600) * 1000 });
    expect(await (await f.call('sign', valid)).json()).toEqual(capability);
    expect((await f.call('verify', valid)).status).toBe(401);
    expect((await f.call('sign', valid, { Origin: 'https://mezfit.example' })).status).toBe(403);
    expect((await f.call('sign', { ...valid, actorId })).status).toBe(403);
    expect((await f.call('sign', valid, {}, { ...f.env, MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY: undefined })).status).toBe(401);
    expect((await f.call('sign', await f.proof('r2-sign', { actorId: coach }))).status).toBe(403);
    expect((await f.call('sign', await f.proof('r2-sign', { storageKey: 'mvp-media/' + 'a'.repeat(64) }))).status).toBe(403);
    expect((await f.call('sign', await f.proof('r2-sign', { issuedAt: f.issuedAt - 21 }))).status).toBe(401);
    expect((await f.call('sign', await f.proof('r2-sign', { audience: 'mezfit-yandex-media' }))).status).toBe(401);
    const forged = { delegation: { ...valid.delegation, payload: valid.delegation.payload + 'A' } };
    expect((await f.call('sign', forged)).status).toBe(401);
    expect(f.head).not.toHaveBeenCalled();
    expect((await f.call('verify', await f.proof('r2-verify'))).status).toBe(200);
    expect(f.head).toHaveBeenCalledWith(f.storageKey);
    expect((await f.call('verify', await f.proof('r2-verify', { sizeBytes: 7 }))).status).toBe(409);
  });

  it('requires live relationship membership and exact attachment even for a verified password session', async () => {
    const f = await fixture();
    const pair = await relationshipMembership(coach.slice(3), actorId.slice(3));
    const realmId = pair.realm.realmId;
    const message = { id: messageId, realmId, threadId, owner: actorId, authorUserId: actorId };
    const attachment = { id: attachmentId, realmId, messageId, owner: actorId, authorUserId: actorId,
      storageKey: f.storageKey, mimeType: 'audio/ogg', sizeBytes: 6, uploadState: 'ready' };
    let members: unknown[] = pair.members;
    const upstream = vi.fn<typeof fetch>(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/token') return Response.json({ type: 'tokens', accessToken: 'reader-token' });
      if (path === '/all/members') return Response.json(members);
      if (path === '/all/realms/' + realmId) return Response.json(pair.realm);
      if (path === '/all/discussionMessages/' + messageId) return Response.json(message);
      if (path === '/all/messageAttachments/' + attachmentId) return Response.json(attachment);
      if (path === '/all/discussionThreads/' + threadId) return Response.json({ id: threadId, realmId,
        owner: realmId, coachClientId: realmId });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', upstream);
    const read = { realmId, messageId, attachmentId };
    for (const viewer of [actorId, coach]) {
      const response = await f.call('read', await f.proof('r2-read', { ...read, actorId: viewer }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ storageKey: f.storageKey, expiresAt: (f.issuedAt + 600) * 1000 });
    }
    f.head.mockClear();
    expect((await f.call('read', await f.proof('r2-read', { ...read, actorId: 'tg:300700' }))).status).toBe(403);
    expect((await f.call('read', await f.proof('r2-read', { ...read, sizeBytes: 7 }))).status).toBe(403);
    members = [pair.members[0], { ...pair.members[1], accepted: false }];
    expect((await f.call('read', await f.proof('r2-read', read))).status).toBe(403);
    expect(f.head).not.toHaveBeenCalled();
  });
});
