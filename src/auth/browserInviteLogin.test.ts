// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import html from '../../index.html?raw';
import { getBrowserSession, loginBrowserAccount, registerBrowserAccount } from '../api';
import { openBrowserEntry } from './browserEntry';

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  getBrowserSession: vi.fn(),
  loginBrowserAccount: vi.fn(),
  registerBrowserAccount: vi.fn(),
}));

afterEach(() => {
  document.getElementById('browser-entry')?.remove();
  vi.clearAllMocks();
});

it('uses the standard HTML form with a client registration and an explicit return to the invitation', async () => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const entry = doc.getElementById('browser-entry')!;
  entry.querySelector<HTMLElement>('.liquid-entry__panel')!.hidden = false;
  document.body.appendChild(entry);
  const form = entry.querySelector('form')!;
  const login = entry.querySelector<HTMLInputElement>('#browser-entry-login')!;
  const pin = entry.querySelector<HTMLInputElement>('#browser-entry-pin')!;
  const confirmation = entry.querySelector<HTMLInputElement>('#browser-entry-confirmation')!;
  const toggle = entry.querySelector<HTMLButtonElement>('#browser-entry-toggle')!;
  const roles = entry.querySelector<HTMLFieldSetElement>('#browser-entry-roles')!;
  const back = entry.querySelector<HTMLButtonElement>('#browser-entry-invite-back')!;
  vi.mocked(registerBrowserAccount).mockResolvedValueOnce(undefined);

  const opened = openBrowserEntry(entry, { signal: new AbortController().signal });
  expect(getBrowserSession).not.toHaveBeenCalled();
  toggle.click();
  expect(roles.hidden).toBe(true);
  login.value = 'new_client';
  pin.value = '0123';
  confirmation.value = '0123';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await Promise.resolve();
  expect(registerBrowserAccount).toHaveBeenCalledWith({
    login: 'new_client', pin: '0123', role: 'client',
  }, expect.any(AbortSignal));
  expect(loginBrowserAccount).not.toHaveBeenCalled();

  back.click();
  await expect(opened).resolves.toBeNull();
  expect(pin.value).toBe('');
  expect(confirmation.value).toBe('');
  const reopened = openBrowserEntry(entry, { signal: new AbortController().signal });
  back.click();
  await expect(reopened).resolves.toBeNull();
});
