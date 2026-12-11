import { Capacitor, registerPlugin } from '@capacitor/core';

type AndroidAuthRequest = { operation: 'session' | 'logout' }
  | { operation: 'login'; body: { login: string; pin: string } }
  | { operation: 'dexieTokens'; body: { public_key: string } };

const androidAuth = registerPlugin<{
  request(input: AndroidAuthRequest): Promise<{ status: number; body: string }>;
}>('MezfitAuth');

export function isAndroidAuth(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isNativePlatform();
}

export async function requestAndroidAuth(input: AndroidAuthRequest, signal?: AbortSignal): Promise<Response> {
  signal?.throwIfAborted();
  const { status, body } = await androidAuth.request(input);
  signal?.throwIfAborted();
  return new Response(body, { status });
}
