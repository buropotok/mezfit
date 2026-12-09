const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ENTRY_ORIGIN = 'https://mezfit.ru';
const APP_ORIGIN = 'https://mezfit.online';

export function isWebInviteToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

export function webInviteToken(location: Pick<Location, 'pathname' | 'hash'>): string | null {
  const token = location.pathname === '/invite' ? location.hash.slice(1)
    : location.pathname.startsWith('/invite/') && !location.hash ? location.pathname.slice('/invite/'.length)
    : null;
  return isWebInviteToken(token) ? token : null;
}

export function webInviteUrl(token: string): string {
  return ENTRY_ORIGIN + '/?invite=' + encodeURIComponent(token);
}

export function webInviteTokenFromUrl(url: URL): string | null {
  if (url.username || url.password) return null;
  if (url.origin === APP_ORIGIN) return webInviteToken(url);
  if (url.origin !== ENTRY_ORIGIN || url.pathname !== '/' || url.hash) return null;
  const tokens = url.searchParams.getAll('invite');
  return tokens.length === 1 && isWebInviteToken(tokens[0]) ? tokens[0] : null;
}
