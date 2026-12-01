import { describe, expect, it, vi } from 'vitest';
import { handleBrowserVideoRecordingDiagnostic } from './video-recording-diagnostic';
import { verifyDiscussionMediaDelegation } from './discussion-media-delegation';

const encoder = new TextEncoder();
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function fixture() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  if (!('privateKey' in keys) || !('publicKey' in keys)) throw new Error('Expected key pair');
  const env = {
    TELEGRAM_BOT_TOKEN: 'test', VIDEO_RECORDING_REPORT_CHAT_ID: '123456789',
    MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY: base64url(await crypto.subtle.exportKey('spki', keys.publicKey)),
  };
  const report = { errorCode: 'MEDIA_SEND_LOCAL_SAVE', profile: 'media', mimeSupport: {},
    login: 'forged_login', device: { failureReason: 'MEDIA_LOCAL_QUOTA_EXCEEDED', localSaveMs: '123',
      sourceSizeBytes: '4000', fileName: 'private.mov', outputSizeBytes: 'not-a-number' } };
  const proof = async (changes: Record<string, unknown> = {}) => {
    const payload = base64url(encoder.encode(JSON.stringify({
      version: 1, audience: 'mezfit-media-diagnostic', operation: 'diagnostic',
      actorId: 'tg:4503599627370497', issuedAt: Math.floor(Date.now() / 1000), login: 'test_client', report, ...changes,
    })).buffer as ArrayBuffer);
    const signature = base64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
      keys.privateKey, encoder.encode(payload)));
    return { payload, signature };
  };
  const send = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  const call = (delegation: unknown, headers: Record<string, string> = {}) => handleBrowserVideoRecordingDiagnostic(
    new Request('https://mezfit.example/api/diagnostics/browser-video-recording', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ delegation }),
    }), env, send);
  return { env, proof, send, call };
}

describe('browser media diagnostics', () => {
  it('forwards only the verified login and allowlisted technical fields', async () => {
    const f = await fixture();
    const response = await f.call(await f.proof());
    expect(response.status).toBe(200);
    expect(f.send).toHaveBeenCalledOnce();
    const text = JSON.parse(String(f.send.mock.calls[0][1]?.body)).text;
    expect(text).toContain('test_client');
    expect(text).toContain('MEDIA_LOCAL_QUOTA_EXCEEDED');
    expect(text).toContain('localSaveMs: 123');
    expect(text).not.toContain('forged_login');
    expect(text).not.toContain('private.mov');
    expect(text).not.toContain('not-a-number');
    expect(text).not.toContain('4503599627370497');
  });

  it('rejects forged, expired, wrong-audience and direct browser proofs', async () => {
    const f = await fixture();
    const proof = await f.proof();
    expect((await f.call({ ...proof, payload: proof.payload + 'A' })).status).toBe(401);
    expect((await f.call(await f.proof({ issuedAt: Math.floor(Date.now() / 1000) - 25 }))).status).toBe(401);
    expect((await f.call(await f.proof({ audience: 'mezfit-r2-media' }))).status).toBe(401);
    expect((await f.call(proof, { Origin: 'https://mezfit.online' })).status).toBe(403);
    expect(await verifyDiscussionMediaDelegation(proof, f.env.MEZFIT_MEDIA_DELEGATION_PUBLIC_KEY, 'r2-sign')).toBeNull();
    expect(f.send).not.toHaveBeenCalled();
  });
});
