// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, getBrowserSession, loginBrowserAccount, registerBrowserAccount } from '../api';
import { BrowserPasswordLogin } from './BrowserPasswordLogin';
import type { PasswordBrowserIdentity } from './browserSession';

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  getBrowserSession: vi.fn(), loginBrowserAccount: vi.fn(), registerBrowserAccount: vi.fn(),
}));

const identity: PasswordBrowserIdentity = {
  userId: '4503599627370496', telegramUserId: null, name: 'example', login: 'example', role: 'coach',
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

it('opens the credential form directly without preparing any provider choice', async () => {
  vi.mocked(getBrowserSession).mockResolvedValue(null);
  vi.mocked(loginBrowserAccount).mockResolvedValue(identity);
  const onPasswordSession = vi.fn();
  render(<BrowserPasswordLogin onPasswordSession={onPasswordSession} />);
  expect(await screen.findByLabelText('Логин')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Telegram/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Войти по логину и паролю' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти с паролем' }));
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'fixture-password' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Войти' })));
  expect(loginBrowserAccount).toHaveBeenCalledWith(
    { login: 'example', password: 'fixture-password' }, expect.any(AbortSignal),
  );
  expect(onPasswordSession).toHaveBeenCalledExactlyOnceWith(identity);
});

it('opens registration directly from the form and can return without retaining the PIN', async () => {
  vi.mocked(getBrowserSession).mockResolvedValue(null);
  render(<BrowserPasswordLogin onPasswordSession={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Зарегистрироваться' }));
  expect(screen.getByRole('button', { name: 'Создать аккаунт' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Придумайте PIN-код'), { target: { value: '0123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Вернуться ко входу' }));
  expect(screen.getByRole('button', { name: 'Войти' })).toBeTruthy();
  expect(screen.queryByDisplayValue('0123')).toBeNull();
  expect(registerBrowserAccount).not.toHaveBeenCalled();
  expect(loginBrowserAccount).not.toHaveBeenCalled();
});

it('never opens a workspace from a legacy Telegram session response during a rolling release', async () => {
  vi.mocked(getBrowserSession).mockResolvedValue({ telegramUserId: '123', name: 'Legacy', username: 'old' });
  const onPasswordSession = vi.fn();
  render(<BrowserPasswordLogin onPasswordSession={onPasswordSession} />);
  expect(await screen.findByLabelText('Логин')).toBeTruthy();
  expect(screen.queryByText(/Legacy/)).toBeNull();
  expect(onPasswordSession).not.toHaveBeenCalled();
});

it('waits for a slow valid session past the previous five-second cutoff', async () => {
  vi.useFakeTimers();
  vi.mocked(getBrowserSession).mockImplementationOnce(() => new Promise(resolve => {
    window.setTimeout(() => resolve(identity), 6500);
  }));
  const onPasswordSession = vi.fn();
  render(<BrowserPasswordLogin onPasswordSession={onPasswordSession} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(5500); });
  expect(screen.getByText('Проверяем браузерную сессию…')).toBeTruthy();
  expect(onPasswordSession).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(onPasswordSession).toHaveBeenCalledExactlyOnceWith(identity);
});

it('retries a transient session failure before exposing the login form', async () => {
  vi.mocked(getBrowserSession).mockRejectedValueOnce(new ApiError(503, 'Unavailable'))
    .mockResolvedValueOnce(null);
  render(<BrowserPasswordLogin onPasswordSession={vi.fn()} />);
  expect(await screen.findByText(/HTTP 503/)).toBeTruthy();
  expect(screen.queryByLabelText('Пароль')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
  expect(await screen.findByLabelText('Логин')).toBeTruthy();
  expect(getBrowserSession).toHaveBeenCalledTimes(2);
});

it('times out a pending request and ignores its stale completion after a retry', async () => {
  vi.useFakeTimers();
  let resolveFirst: (value: PasswordBrowserIdentity) => void = () => {};
  let firstSignal: AbortSignal | undefined;
  vi.mocked(getBrowserSession).mockImplementationOnce(signal => {
    firstSignal = signal;
    return new Promise(resolve => { resolveFirst = resolve; });
  }).mockResolvedValueOnce(null);
  const onPasswordSession = vi.fn();
  render(<BrowserPasswordLogin onPasswordSession={onPasswordSession} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(firstSignal?.aborted).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('Сервер не успел ответить');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' })));
  expect(screen.getByLabelText('Логин')).toBeTruthy();
  await act(async () => resolveFirst(identity));
  expect(onPasswordSession).not.toHaveBeenCalled();
});
