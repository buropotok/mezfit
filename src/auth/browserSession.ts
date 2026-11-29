import type { Role } from '../api';

/** A browser OIDC session is a verified identity only, never a Mini App grant. */
export interface BrowserIdentity {
  telegramUserId: string;
  name: string;
  username: string;
}

export interface PasswordBrowserIdentity {
  userId: string;
  telegramUserId: null;
  login: string;
  role: Role;
  name: string;
}

export type BrowserSession = BrowserIdentity | PasswordBrowserIdentity;

export function isPasswordUserId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{15}$/.test(value)
    && Number.isSafeInteger(Number(value)) && Number(value) >= 2 ** 52;
}

/** Parse the same-origin server response without trusting arbitrary JSON. */
export function parseBrowserSession(value: unknown): BrowserSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.authenticated !== true) return null;
  if (record.telegramUserId === null) {
    const { userId, login, role, name } = record;
    if (!isPasswordUserId(userId) || typeof login !== 'string' || !/^[a-z0-9_]{1,32}$/.test(login)
      || (role !== 'client' && role !== 'coach') || typeof name !== 'string' || name.length > 120) return null;
    return { userId, telegramUserId: null, login, role, name };
  }
  if (typeof record.telegramUserId !== 'string'
      || !/^[1-9]\d{0,15}$/.test(record.telegramUserId)
      || typeof record.name !== 'string'
      || record.name.length > 120
      || typeof record.username !== 'string'
      || record.username.length > 64) return null;
  return {
    telegramUserId: record.telegramUserId,
    name: record.name,
    username: record.username,
  };
}
