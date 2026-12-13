import { getTelegramWebApp } from '../telegram';
import { ApiError, requestBrowserDiscussionMedia } from '../api';
import type { DiscussionPhotoPreview } from '../../shared/discussion-attachment';
import { isNativeAndroid } from '../platform/capacitor';
import { uploadAndroidDiscussionVideo } from '../platform/android-discussion-media';
import { DISCUSSION_MEDIA_LIMITS_MIB, DISCUSSION_MEDIA_KEY_PATTERN, discussionMediaSenderPrefix,
  discussionMediaSizeLimit } from '../../shared/discussion-media-limits';

export const MEDIA_BUCKET = 'mezfit-comm-poc-20261106';
const endpoint = 'https://storage.yandexcloud.net';
export const MEDIA_FILE_ACCEPT = Object.keys(DISCUSSION_MEDIA_LIMITS_MIB).join(',');

export function directMediaUrl(key: string): string | null {
  return DISCUSSION_MEDIA_KEY_PATTERN.test(key) ? `${endpoint}/${MEDIA_BUCKET}/${key}` : null;
}

export function createDirectMediaKey(): string {
  return 'mvp-media/' + Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function photoMediaKey(storageKey: string, actorUserId: string): Promise<string> {
  if (import.meta.env.VITE_DISCUSSION_PHOTO_SENDER_PREFIX_ENABLED !== 'true') return storageKey;
  const prefix = await discussionMediaSenderPrefix(actorUserId);
  return `mvp-media/${prefix}/${storageKey.slice('mvp-media/'.length)}`;
}

type UploadErrorCode = 'INVALID_KEY' | 'INVALID_TYPE' | 'INVALID_SIZE' | 'CANCELLED' | 'TIMEOUT' | 'NETWORK' | 'HTTP'
  | 'SIGNER_AUTH' | 'SIGNER_UNAVAILABLE';
export type MediaUploadStage = 'signer' | 'put' | 'head';

export class MediaUploadError extends Error {
  constructor(
    readonly code: UploadErrorCode,
    readonly status?: number,
    readonly s3Code?: string,
    readonly s3Message?: string,
    readonly stage?: MediaUploadStage,
  ) {
    super(code);
    this.name = 'MediaUploadError';
  }
}

// S3 error bodies are untrusted XML. Return only small, safe diagnostic fields.
async function readS3Error(response: Response): Promise<{ s3Code?: string; s3Message?: string }> {
  try {
    const body = await response.text();
    if (body.length > 8192 || body.includes('<!DOCTYPE')) return {};
    const document = new DOMParser().parseFromString(body, 'application/xml');
    const root = document.documentElement;
    if (root.localName !== 'Error') return {};
    const field = (name: string): string | undefined => {
      const element = Array.from(root.children).find(child =>
        child.localName === name && child.namespaceURI === root.namespaceURI);
      return element?.childElementCount ? undefined : element?.textContent?.trim();
    };
    const code = field('Code');
    const message = field('Message');
    const safeCode = code && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(code) ? code : undefined;
    return {
      s3Code: safeCode,
      s3Message: safeCode && message && message.length <= 160
        && !/[\u0000-\u001f<>/?&=\\@]/.test(message) && !/[A-Za-z0-9_-]{32,}/.test(message)
        ? message : undefined,
    };
  } catch {
    // Unreadable, non-XML or malformed bodies must not hide the HTTP status.
    return {};
  }
}

export interface UploadedMedia {
  key: string;
  url: string;
  contentType: string;
  sizeBytes: number;
  fileName: string;
  preview?: DiscussionPhotoPreview;
}

export function directMediaSizeLimit(contentType: string): number {
  return discussionMediaSizeLimit(contentType);
}

export function validateDirectMedia(file: File): string {
  const contentType = file.type.toLowerCase().split(';')[0].trim();
  const limit = directMediaSizeLimit(contentType);
  if (!limit) throw new MediaUploadError('INVALID_TYPE');
  if (!file.size || file.size > limit) throw new MediaUploadError('INVALID_SIZE');
  return contentType;
}

const signedHeaders = 'content-length;content-type;host;if-none-match';

async function requestPutSignature(
  storageKey: string,
  publicUrl: string,
  contentType: string,
  sizeBytes: number,
  request: RequestInit,
  browserSubject?: string,
): Promise<{ putUrl: string; expiresAt: number }> {
  let payload: unknown;
  if (browserSubject) {
    try {
      payload = await requestBrowserDiscussionMedia('yandex-sign', { storageKey, contentType, sizeBytes }, browserSubject, request.signal ?? undefined);
    } catch (error) {
      if (error instanceof ApiError) throw new MediaUploadError(error.status === 401 || error.status === 403 ? 'SIGNER_AUTH' : 'SIGNER_UNAVAILABLE', error.status);
      throw error;
    }
  } else {
    const initData = getTelegramWebApp()?.initData;
    if (!initData) throw new MediaUploadError('SIGNER_AUTH');
    const configured: unknown = import.meta.env.VITE_YANDEX_MEDIA_FUNCTION_URL;
    const functionUrl = typeof configured === 'string' ? configured.trim() : '';
    if (!/^https:\/\/functions\.yandexcloud\.net\/[a-z0-9]+$/.test(functionUrl)) {
      throw new MediaUploadError('SIGNER_UNAVAILABLE');
    }
    const response = await fetch(functionUrl, {
      ...request,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData, storageKey, contentType, sizeBytes }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      const denied = response.status === 401 || response.status === 403;
      throw new MediaUploadError(denied ? 'SIGNER_AUTH' : 'SIGNER_UNAVAILABLE', response.status);
    }
    payload = await response.json().catch(() => null);
  }
  if (!payload || typeof payload !== 'object' || !('storageKey' in payload) || payload.storageKey !== storageKey
    || !('putUrl' in payload) || typeof payload.putUrl !== 'string'
    || !('expiresAt' in payload) || typeof payload.expiresAt !== 'number' || !Number.isSafeInteger(payload.expiresAt)
    || !payload.putUrl.startsWith(publicUrl + '?')) throw new MediaUploadError('SIGNER_UNAVAILABLE');
  const url = new URL(payload.putUrl);
  if (url.hash || url.searchParams.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256'
    || url.searchParams.get('X-Amz-SignedHeaders') !== signedHeaders
    || !/^[a-f0-9]{64}$/.test(url.searchParams.get('X-Amz-Signature') ?? '')) {
    throw new MediaUploadError('SIGNER_UNAVAILABLE');
  }
  return { putUrl: payload.putUrl, expiresAt: payload.expiresAt };
}

export async function uploadDirectMedia(
  file: File,
  { signal, timeoutMs = 300_000, retryKey, browserSubject }: {
    signal?: AbortSignal;
    timeoutMs?: number;
    retryKey?: string;
    browserSubject?: string;
  } = {},
): Promise<UploadedMedia> {
  if (signal?.aborted) throw new MediaUploadError('CANCELLED');
  const contentType = validateDirectMedia(file);
  const key = retryKey ?? createDirectMediaKey();
  const url = directMediaUrl(key);
  if (!url) throw new MediaUploadError('INVALID_KEY');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  let stage: MediaUploadStage = 'signer';
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const request = {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    } satisfies RequestInit;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      stage = 'signer';
      const signature = await requestPutSignature(key, url, contentType, file.size, request, browserSubject);
      if (signature.expiresAt <= Date.now()) {
        if (attempt === 0) continue;
        throw new MediaUploadError('SIGNER_UNAVAILABLE');
      }
      stage = 'put';
      const response = browserSubject && isNativeAndroid() && contentType.startsWith('video/')
        ? await uploadAndroidDiscussionVideo(file, signature.putUrl, controller.signal)
        : await fetch(signature.putUrl, {
          ...request,
          method: 'PUT',
          headers: { 'Content-Type': contentType, 'If-None-Match': '*' },
          body: file,
        });
      if (response.ok || (retryKey && response.status === 412)) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 412) {
          // A previous PUT may have committed before its response was lost.
          stage = 'head';
          const stored = await fetch(url, { ...request, method: 'HEAD', cache: 'no-store' });
          if (!stored.ok || stored.headers.get('content-type') !== contentType
            || stored.headers.get('content-length') !== String(file.size)) throw new MediaUploadError('HTTP', 412);
        }
        break;
      }
      const { s3Code, s3Message } = await readS3Error(response);
      if (attempt === 0 && (response.status === 400 || response.status === 403)
        && (Date.now() >= signature.expiresAt || s3Code === 'RequestExpired'
          || (s3Code === 'AccessDenied' && /^Request has expired\.?$/i.test(s3Message ?? '')))) continue;
      throw new MediaUploadError('HTTP', response.status, s3Code, s3Message);
    }
    if (controller.signal.aborted) throw new MediaUploadError(timedOut ? 'TIMEOUT' : 'CANCELLED');
    return { key, url, contentType, sizeBytes: file.size, fileName: file.name };
  } catch (error) {
    if (signal?.aborted) throw new MediaUploadError('CANCELLED');
    if (timedOut) throw new MediaUploadError('TIMEOUT', undefined, undefined, undefined, stage);
    if (error instanceof MediaUploadError) throw error;
    throw new MediaUploadError('NETWORK', undefined, undefined, undefined, stage);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
