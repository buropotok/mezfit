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
  vi.resetAllMocks();
});

const identity = {
  userId: '5000000000000001', telegramUserId: null, role: 'client', name: 'new_client', login: 'new_client',
} as const;

function prepareRegistration() {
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
  const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
  return { entry, opened, login, pin, confirmation, back, submit };
}

it('returns the authenticated client to the invitation after one registration submission', async () => {
  vi.mocked(loginBrowserAccount).mockResolvedValueOnce(identity);
  const { opened, pin, confirmation, submit } = prepareRegistration();
  submit();
  await expect(opened).resolves.toEqual(identity);
  expect(registerBrowserAccount).toHaveBeenCalledWith({
    login: 'new_client', pin: '0123', role: 'client',
  }, expect.any(AbortSignal));
  expect(loginBrowserAccount).toHaveBeenCalledExactlyOnceWith({ login: 'new_client', pin: '0123' },
    expect.any(AbortSignal), { bindSessionToLogin: true });
  expect(pin.value).toBe('');
  expect(confirmation.value).toBe('');
});

it('lets the client retry a failed automatic login without registering again', async () => {
  vi.mocked(loginBrowserAccount).mockRejectedValueOnce(new Error('Network failed')).mockResolvedValueOnce(identity);
  const { entry, opened, login, pin, submit } = prepareRegistration();
  submit();
  const created = entry.querySelector<HTMLElement>('#browser-entry-created')!;
  await vi.waitFor(() => expect(created.hidden).toBe(false));
  login.value = 'different_client';
  pin.value = '0123';
  submit();
  expect(loginBrowserAccount).toHaveBeenCalledOnce();
  login.value = 'new_client';
  submit();
  await expect(opened).resolves.toEqual(identity);
  expect(registerBrowserAccount).toHaveBeenCalledOnce();
  expect(loginBrowserAccount).toHaveBeenCalledTimes(2);
});

it('cancels the automatic login when the client returns to the invitation', async () => {
  let loginSignal: AbortSignal | undefined;
  vi.mocked(loginBrowserAccount).mockImplementationOnce(async (_credentials, signal) => {
    loginSignal = signal;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(identity), { once: true }));
  });
  const { entry, opened, pin, confirmation, back, submit } = prepareRegistration();
  submit();
  await vi.waitFor(() => expect(loginSignal).toBeDefined());
  back.click();
  await expect(opened).resolves.toBeNull();
  expect(loginSignal?.aborted).toBe(true);
  expect(pin.value).toBe('');
  expect(confirmation.value).toBe('');
  const reopened = openBrowserEntry(entry, { signal: new AbortController().signal });
  back.click();
  await expect(reopened).resolves.toBeNull();
});
