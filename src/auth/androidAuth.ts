import { registerPlugin } from '@capacitor/core';
import type { BrowserDiscussionMediaRequest } from '../api';

type AndroidAuthRequest = { operation: 'session' | 'logout' }
  | { operation: 'login'; body: { login: string; pin: string } }
  | { operation: 'dexieTokens'; body: { public_key: string } }
  | { operation: 'discussionMedia'; body: BrowserDiscussionMediaRequest };

const androidAuth = registerPlugin<{
  request(input: AndroidAuthRequest): Promise<{ status: number; body: string }>;
}>('MezfitAuth');

export async function requestAndroidAuth(input: AndroidAuthRequest, signal?: AbortSignal): Promise<Response> {
  signal?.throwIfAborted();
  const { status, body } = await androidAuth.request(input);
  signal?.throwIfAborted();
  return new Response(body, { status });
}
