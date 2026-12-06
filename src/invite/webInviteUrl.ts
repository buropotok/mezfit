const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function isWebInviteToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

export function webInviteToken(location: Pick<Location, 'pathname' | 'hash'>): string | null {
  const token = location.pathname === '/invite' ? location.hash.slice(1)
    : location.pathname.startsWith('/invite/') && !location.hash ? location.pathname.slice('/invite/'.length)
    : null;
  return isWebInviteToken(token) ? token : null;
}
