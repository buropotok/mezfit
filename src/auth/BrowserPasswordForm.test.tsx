// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, loginBrowserAccount, registerBrowserAccount } from '../api';
import { BrowserPasswordForm } from './BrowserPasswordForm';

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  loginBrowserAccount: vi.fn(),
  registerBrowserAccount: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('registers one selected role and waits for a confirmed login before opening the workspace', async () => {
  const onSignedIn = vi.fn();
  vi.mocked(registerBrowserAccount).mockResolvedValue(undefined);
  vi.mocked(loginBrowserAccount)
    .mockRejectedValueOnce(new ApiError(401, 'Invalid credentials'))
    .mockResolvedValueOnce({
      userId: '4503599627370496', name: 'example', login: 'example', role: 'coach', telegramUserId: null,
    });
  render(<BrowserPasswordForm initialMode="register" onSignedIn={onSignedIn} onBack={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'example' } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'fixture-password' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Тренер' }));
  fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));

  expect((await screen.findByRole('status')).textContent).toContain('Аккаунт создан');
  expect(registerBrowserAccount).toHaveBeenCalledWith(
    { login: 'example', password: 'fixture-password', role: 'coach' }, expect.any(AbortSignal),
  );
  expect(loginBrowserAccount).not.toHaveBeenCalled();
  expect(onSignedIn).not.toHaveBeenCalled();
  const passwordField = screen.getByLabelText('Пароль');
  if (!(passwordField instanceof HTMLInputElement)) throw new Error('Missing password input');
  expect(passwordField.value).toBe('');

  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'fixture-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Если данные ещё синхронизируются');
  expect(onSignedIn).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await screen.findByRole('button', { name: 'Войти' });
  expect(onSignedIn).toHaveBeenCalledWith(expect.objectContaining({ role: 'coach', telegramUserId: null }));
});
