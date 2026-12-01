/** Server-only COMM-09 delegation. The browser never receives this proof.
 * A repeated proof is valid only for the exact operation, actor and object
 * within 20 seconds; callers must use issuedAt for storage URL signing so
 * repetition cannot renew the capability. No client-supplied identity is trusted.
 */
export interface DiscussionMediaDelegation {
  actorId: string;
  issuedAt: number;
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  realmId?: string;
  messageId?: string;
  attachmentId?: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const encoder = new TextEncoder();

function decode(value: string): ArrayBuffer {
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  return bytes.buffer as ArrayBuffer;
}

async function verifySignedClaims(value: unknown, publicKey: string | undefined, maxPayloadChars: number): Promise<unknown> {
  if (!publicKey || !/^[A-Za-z0-9_-]{80,160}$/.test(publicKey)
    || !record(value) || typeof value.payload !== 'string'
    || !/^[A-Za-z0-9_-]+$/.test(value.payload) || value.payload.length > maxPayloadChars
    || typeof value.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value.signature)) return null;
  try {
    const key = await crypto.subtle.importKey('spki', decode(publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
      decode(value.signature), encoder.encode(value.payload))) return null;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(value.payload)));
  } catch {
    return null;
  }
}

/** Operation-scoped diagnostics proof; never accepted as a media storage grant. */
export async function verifyMediaDiagnosticDelegation(
  value: unknown, publicKey: string | undefined, now = Date.now(),
): Promise<{ actorId: string; login?: string; report: unknown } | null> {
  const input = await verifySignedClaims(value, publicKey, 12_000);
  if (!record(input) || input.version !== 1 || input.audience !== 'mezfit-media-diagnostic'
    || input.operation !== 'diagnostic' || typeof input.actorId !== 'string'
    || !/^tg:[1-9]\d{0,15}$/.test(input.actorId) || !Number.isSafeInteger(Number(input.actorId.slice(3)))
    || typeof input.issuedAt !== 'number' || !Number.isSafeInteger(input.issuedAt)
    || input.issuedAt > Math.floor(now / 1000) + 3 || input.issuedAt <= Math.floor(now / 1000) - 20
    || !record(input.report)
    || (input.login !== undefined && (typeof input.login !== 'string' || !/^[a-z0-9_]{1,32}$/.test(input.login)))) return null;
  return { actorId: input.actorId, login: typeof input.login === 'string' ? input.login : undefined, report: input.report };
}

export async function verifyDiscussionMediaDelegation(
  value: unknown, publicKey: string | undefined, operation: string, now = Date.now(),
): Promise<DiscussionMediaDelegation | null> {
  try {
    const input = await verifySignedClaims(value, publicKey, 4096);
    if (!record(input) || input.version !== 1 || input.audience !== 'mezfit-r2-media'
      || input.operation !== operation || typeof input.actorId !== 'string'
      || !/^tg:[1-9]\d{0,15}$/.test(input.actorId)
      || !Number.isSafeInteger(Number(input.actorId.slice(3)))
      || typeof input.issuedAt !== 'number' || !Number.isSafeInteger(input.issuedAt)
      || input.issuedAt > Math.floor(now / 1000) + 3 || input.issuedAt <= Math.floor(now / 1000) - 20
      || typeof input.storageKey !== 'string' || typeof input.contentType !== 'string'
      || typeof input.sizeBytes !== 'number' || !Number.isSafeInteger(input.sizeBytes)) return null;
    if (operation === 'r2-read') {
      if (typeof input.realmId !== 'string' || typeof input.messageId !== 'string'
        || typeof input.attachmentId !== 'string') return null;
      return { actorId: input.actorId, issuedAt: input.issuedAt, storageKey: input.storageKey,
        contentType: input.contentType, sizeBytes: input.sizeBytes, realmId: input.realmId,
        messageId: input.messageId, attachmentId: input.attachmentId };
    }
    if (operation !== 'r2-sign' && operation !== 'r2-verify') return null;
    return { actorId: input.actorId, issuedAt: input.issuedAt, storageKey: input.storageKey,
      contentType: input.contentType, sizeBytes: input.sizeBytes };
  } catch {
    return null;
  }
}
