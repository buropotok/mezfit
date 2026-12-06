// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { acceptBrowserInvitation, getBrowserSession, previewBrowserInvitation } from '../api';
import { WebInviteEntry } from './WebInviteEntry';
import { webInviteToken } from './webInviteUrl';

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  acceptBrowserInvitation: vi.fn(),
  getBrowserSession: vi.fn(),
  previewBrowserInvitation: vi.fn(),
}));

const token = 'a'.repeat(43);
const identity = {
  userId: '5000000000000001', telegramUserId: null, role: 'client', name: 'client', login: 'client',
} as const;

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('renders the invitation before checking a password session and accepts after ordinary sign-in', async () => {
  vi.mocked(previewBrowserInvitation).mockResolvedValue('Анна');
  vi.mocked(getBrowserSession).mockResolvedValueOnce(null).mockResolvedValueOnce(identity);
  vi.mocked(acceptBrowserInvitation).mockResolvedValue('rlm' + 'a'.repeat(28));
  const authenticate = vi.fn().mockResolvedValue(identity);
  const onAccepted = vi.fn();
  render(<WebInviteEntry token={token} authenticate={authenticate} onAccepted={onAccepted} onDismiss={vi.fn()} />);

  expect(await screen.findByRole('heading', { name: 'Анна' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Войти' })).toBeNull();
  expect(getBrowserSession).not.toHaveBeenCalled();
  expect(authenticate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Подключиться' }));
  await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(identity));
  expect(authenticate).toHaveBeenCalledOnce();
  expect(acceptBrowserInvitation).toHaveBeenCalledWith(token, identity.userId, expect.any(AbortSignal));
});

it('uses the verified current client session and never opens another login', async () => {
  vi.mocked(previewBrowserInvitation).mockResolvedValue('Анна');
  vi.mocked(getBrowserSession).mockResolvedValue(identity);
  vi.mocked(acceptBrowserInvitation).mockResolvedValue('rlm' + 'a'.repeat(28));
  const authenticate = vi.fn();
  const onAccepted = vi.fn();
  render(<WebInviteEntry token={token} authenticate={authenticate} onAccepted={onAccepted} onDismiss={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Подключиться' }));
  await waitFor(() => expect(onAccepted).toHaveBeenCalledWith(identity));
  expect(authenticate).not.toHaveBeenCalled();
});

it('handles a cancelled login and decline without any acceptance request', async () => {
  vi.mocked(previewBrowserInvitation).mockResolvedValue('Анна');
  vi.mocked(getBrowserSession).mockResolvedValue(null);
  const onDismiss = vi.fn();
  render(<WebInviteEntry token={token} authenticate={vi.fn().mockResolvedValue(null)}
    onAccepted={vi.fn()} onDismiss={onDismiss} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Подключиться' }));
  const decline = screen.getByRole('button', { name: 'Отклонить' }) as HTMLButtonElement;
  await waitFor(() => expect(decline.disabled).toBe(false));
  fireEvent.click(decline);
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(acceptBrowserInvitation).not.toHaveBeenCalled();
});

it('does not enter a stale workspace when another tab changes the account during acceptance', async () => {
  vi.mocked(previewBrowserInvitation).mockResolvedValue('Анна');
  vi.mocked(getBrowserSession).mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, userId: '5000000000000002', login: 'another_client' });
  vi.mocked(acceptBrowserInvitation).mockResolvedValue('rlm' + 'a'.repeat(28));
  const onAccepted = vi.fn();
  render(<WebInviteEntry token={token} authenticate={vi.fn()} onAccepted={onAccepted} onDismiss={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Подключиться' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Сессия изменилась');
  expect(onAccepted).not.toHaveBeenCalled();
});

it('preserves the legacy path and rejects an ambiguous or malformed address', () => {
  expect(webInviteToken({ pathname: '/invite', hash: '#' + token })).toBe(token);
  expect(webInviteToken({ pathname: '/invite/' + token, hash: '' })).toBe(token);
  expect(webInviteToken({ pathname: '/invite/' + token, hash: '#' + token })).toBeNull();
  expect(webInviteToken({ pathname: '/invite', hash: '#wrong' })).toBeNull();
});
