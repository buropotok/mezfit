// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import html from '../../index.html?raw';
import { ApiError, getBrowserSession, loginBrowserAccount, registerBrowserAccount } from '../api';
import { openLiquidEntry } from '../ui/html-entry/liquidEntry';
import { openBrowserEntry } from './browserEntry';

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  getBrowserSession: vi.fn(),
  loginBrowserAccount: vi.fn(),
  registerBrowserAccount: vi.fn(),
}));
vi.mock('../ui/html-entry/liquidEntry', () => ({ openLiquidEntry: vi.fn(async () => {}) }));

const identity = {
  userId: '4503599627370496',
  telegramUserId: null,
  role: 'coach',
  name: 'example',
  login: 'example',
} as const;

let entry: HTMLElement;

function element<T extends HTMLElement>(name: string) {
  return entry.querySelector<T>('#browser-entry-' + name)!;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  entry = doc.getElementById('browser-entry')!;
  entry.querySelector('img')!.decode = () => Promise.resolve();
  document.body.appendChild(entry);
});

afterEach(() => {
  entry.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('holds the logo for one second before opening and handing over a verified session', async () => {
  vi.mocked(getBrowserSession).mockResolvedValueOnce(identity);
  const completed = vi.fn();
  const result = openBrowserEntry(entry).then(completed);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(999);
  expect(openLiquidEntry).not.toHaveBeenCalled();
  expect(completed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(openLiquidEntry).toHaveBeenCalledExactlyOnceWith(entry);
  expect(completed).toHaveBeenCalledExactlyOnceWith(identity);
  expect(loginBrowserAccount).not.toHaveBeenCalled();
});

it('retries session failure and keeps registration and login in the native form', async () => {
  vi.mocked(getBrowserSession).mockRejectedValueOnce(new ApiError(503, 'Unavailable'))
    .mockResolvedValueOnce(null);
  vi.mocked(registerBrowserAccount).mockResolvedValueOnce(undefined);
  vi.mocked(loginBrowserAccount).mockResolvedValueOnce(identity);
  const result = openBrowserEntry(entry);
  const form = entry.querySelector('form')!;
  await vi.advanceTimersByTimeAsync(1000);
  expect(element('session-error').textContent).toContain('HTTP 503');
  expect(form.hidden).toBe(true);
  element('retry').click();
  await vi.advanceTimersByTimeAsync(0);
  expect(form.hidden).toBe(false);

  element('toggle').click();
  const login = element<HTMLInputElement>('login');
  const pin = element<HTMLInputElement>('pin');
  const confirmation = element<HTMLInputElement>('confirmation');
  login.value = 'example';
  pin.value = '0123';
  confirmation.value = '0123';
  entry.querySelector<HTMLInputElement>('input[value="coach"]')!.checked = true;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(registerBrowserAccount).toHaveBeenCalledExactlyOnceWith(
    { login: 'example', pin: '0123', role: 'coach' }, expect.any(AbortSignal),
  );
  expect(pin.value).toBe('');
  expect(element('created').hidden).toBe(false);
  expect(loginBrowserAccount).not.toHaveBeenCalled();

  pin.value = '0123';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await expect(result).resolves.toEqual(identity);
  expect(pin.value).toBe('');
});
