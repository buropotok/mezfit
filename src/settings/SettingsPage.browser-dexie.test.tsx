// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import type { NavigationContext } from '../NavigationShell';
import type { BrowserDexieTokenIdentity } from '../api';

const { useCloudConnections, runBrowserCloudAuthProbe } = vi.hoisted(() => ({
  useCloudConnections: vi.fn(),
  runBrowserCloudAuthProbe: vi.fn<(identity: BrowserDexieTokenIdentity, signal: AbortSignal) => Promise<{ status: number; subjectMatches: boolean | null }>>(),
}));
vi.mock('../data/cloud/CloudConnectionsProvider', async (importOriginal) => ({
  ...await importOriginal<typeof import('../data/cloud/CloudConnectionsProvider')>(),
  useCloudConnections,
}));
vi.mock('../diagnostics/cloudAuthProbe', () => ({ runBrowserCloudAuthProbe }));

const userId = '5000000000000001';
const browserLogout = { state: 'idle' as const, onClick: vi.fn() };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  useCloudConnections.mockReturnValue({
    actorUserId: 'tg:' + userId, browserSession: true, syncStatus: 'error',
    syncError: '503 private server response',
  });
});
afterEach(() => {
  cleanup();
  useCloudConnections.mockReset();
  runBrowserCloudAuthProbe.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('password browser Dexie diagnostics', () => {
  it.each(['coach', 'client'] as const)('opens for %s and checks the account subject without revealing its ID', async (activeRole) => {
    runBrowserCloudAuthProbe.mockResolvedValue({ status: 200, subjectMatches: true });
    const navigation = vi.fn<(context: NavigationContext | null) => void>();
    render(<SettingsPage activeRole={activeRole} browserLogout={browserLogout} onNavigationContextChange={navigation} />);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить подключение Dexie' }));
    expect(screen.getByRole('region', { name: 'Диагностика Dexie Cloud' })).toBeTruthy();
    expect(screen.getByText('Синхронизация: Ошибка')).toBeTruthy();
    expect(screen.getByText('Код ошибки: HTTP_503')).toBeTruthy();
    expect(screen.queryByText(/private server response/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Проверить Dexie' }));
    expect(await screen.findByText('HTTP 200 · ID совпадает: да')).toBeTruthy();
    expect(runBrowserCloudAuthProbe).toHaveBeenCalledExactlyOnceWith({ expectedSubject: 'tg:' + userId }, expect.any(AbortSignal));
    expect(screen.queryByText(new RegExp(userId))).toBeNull();

    const context = navigation.mock.lastCall?.[0];
    expect(context).toEqual(expect.objectContaining({ title: 'Диагностика Dexie Cloud', scrollKey: 'settings:browser-dexie' }));
    act(() => context?.onBack?.());
    expect(screen.getByRole('region', { name: 'Настройки' })).toBeTruthy();
  });

  it('shows a rejected token response independently of sync state', async () => {
    runBrowserCloudAuthProbe.mockResolvedValue({ status: 401, subjectMatches: null });
    useCloudConnections.mockReturnValue({ actorUserId: 'tg:' + userId, browserSession: true, syncStatus: 'synced', syncError: '' });
    render(<SettingsPage browserLogout={browserLogout} onNavigationContextChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить подключение Dexie' }));
    expect(screen.getByText('Синхронизация: Синхронизировано')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить Dexie' }));
    expect(await screen.findByText('HTTP 401 · Сервер не выдал токен')).toBeTruthy();
  });

  it('distinguishes a mismatched account from a rejected token', async () => {
    runBrowserCloudAuthProbe.mockResolvedValue({ status: 200, subjectMatches: false });
    render(<SettingsPage browserLogout={browserLogout} onNavigationContextChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить подключение Dexie' }));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить Dexie' }));
    expect(await screen.findByText('HTTP 200 · ID совпадает: нет')).toBeTruthy();
  });

  it('does not expose the browser-only entry in the Mini App', () => {
    useCloudConnections.mockReturnValue(null);
    render(<SettingsPage onNavigationContextChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Проверить подключение Dexie' })).toBeNull();
    expect(runBrowserCloudAuthProbe).not.toHaveBeenCalled();
  });

  it('cancels the probe when leaving the diagnostics page', async () => {
    runBrowserCloudAuthProbe.mockImplementation((_identity, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const navigation = vi.fn<(context: NavigationContext | null) => void>();
    render(<SettingsPage browserLogout={browserLogout} onNavigationContextChange={navigation} />);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить подключение Dexie' }));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить Dexie' }));
    const signal = runBrowserCloudAuthProbe.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    const context = navigation.mock.lastCall?.[0];
    await act(async () => { context?.onBack?.(); });
    expect(signal.aborted).toBe(true);
  });
});
