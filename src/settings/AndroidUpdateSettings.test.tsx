// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AndroidUpdateSettings } from './AndroidUpdateSettings';
import { checkAndroidUpdate, installAndroidUpdate } from '../platform/android-update';

vi.mock('../platform/android-update', () => ({
  checkAndroidUpdate: vi.fn(),
  installAndroidUpdate: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('Android update in settings', () => {
  it('only shows an update action when a newer build is available', async () => {
    vi.mocked(checkAndroidUpdate).mockResolvedValue(null);
    await act(async () => { render(<AndroidUpdateSettings glassBlur={3} />); });
    expect(screen.queryByRole('button', { name: 'Обновить' })).toBeNull();
    expect(installAndroidUpdate).not.toHaveBeenCalled();
  });

  it('starts installation only after a click and presents the Android permission step', async () => {
    vi.mocked(checkAndroidUpdate).mockResolvedValue(128);
    vi.mocked(installAndroidUpdate).mockResolvedValue({ status: 'permission-required' });
    render(<AndroidUpdateSettings glassBlur={3} />);
    const update = await screen.findByRole('button', { name: 'Обновить' });
    expect(installAndroidUpdate).not.toHaveBeenCalled();
    fireEvent.click(update);
    expect((await screen.findByRole('status')).textContent).toContain('Разрешите установку из Mezfit');
    expect(installAndroidUpdate).toHaveBeenCalledTimes(1);
  });

  it('allows a retry after an installation failure', async () => {
    vi.mocked(checkAndroidUpdate).mockResolvedValue(128);
    vi.mocked(installAndroidUpdate)
      .mockRejectedValueOnce(new Error('download failed'))
      .mockResolvedValueOnce({ status: 'installer-opened' });
    render(<AndroidUpdateSettings glassBlur={3} />);
    const update = await screen.findByRole('button', { name: 'Обновить' });
    fireEvent.click(update);
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подготовить обновление');
    await act(async () => { fireEvent.click(update); });
    expect(installAndroidUpdate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
