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
  render(<BrowserPasswordForm initialMode="register" onSignedIn={onSignedIn} />);
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'example' } });
  fireEvent.change(screen.getByLabelText('Придумайте PIN-код'), { target: { value: '0123' } });
  fireEvent.change(screen.getByLabelText('Повторите PIN-код'), { target: { value: '0124' } });
  fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect((await screen.findByRole('alert')).textContent).toBe('PIN-коды не совпадают.');
  expect(registerBrowserAccount).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Повторите PIN-код'), { target: { value: '0123' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Тренер' }));
  fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));

  expect((await screen.findByRole('status')).textContent).toContain('Аккаунт создан');
  expect(registerBrowserAccount).toHaveBeenCalledWith(
    { login: 'example', pin: '0123', role: 'coach' }, expect.any(AbortSignal),
  );
  expect(loginBrowserAccount).not.toHaveBeenCalled();
  expect(onSignedIn).not.toHaveBeenCalled();
  const pinField = screen.getByLabelText('PIN-код');
  if (!(pinField instanceof HTMLInputElement)) throw new Error('Missing PIN input');
  expect(pinField.value).toBe('');

  fireEvent.change(screen.getByLabelText('PIN-код'), { target: { value: '0123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Неверный логин или PIN-код');
  expect(onSignedIn).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await screen.findByRole('button', { name: 'Войти' });
  expect(onSignedIn).toHaveBeenCalledWith(expect.objectContaining({ role: 'coach', telegramUserId: null }));
});
