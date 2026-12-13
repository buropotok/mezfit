// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { KonstaProvider } from 'konsta/react';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadDiscussionMedia, downloadDiscussionMediaWithStatus } from '../media/discussionMediaCache';
import * as androidPlatform from '../platform/capacitor';
import * as androidMedia from '../platform/android-discussion-media';
import { DiscussionVideoSaveDialog, type DiscussionVideoSaveTarget } from './DiscussionVideoSaveDialog';

vi.mock('../media/discussionMediaCache', () => ({
  readDiscussionMedia: vi.fn(async () => null),
  downloadDiscussionMedia: vi.fn(async () => null),
  downloadDiscussionMediaWithStatus: vi.fn(async () => ({ blob: null })),
}));

const canShare = Object.getOwnPropertyDescriptor(navigator, 'canShare');
const share = Object.getOwnPropertyDescriptor(navigator, 'share');
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (canShare) Object.defineProperty(navigator, 'canShare', canShare);
  else Reflect.deleteProperty(navigator, 'canShare');
  if (share) Object.defineProperty(navigator, 'share', share);
  else Reflect.deleteProperty(navigator, 'share');
});

function open(target: DiscussionVideoSaveTarget) {
  const onClose = vi.fn();
  const onStatus = vi.fn();
  render(<KonstaProvider theme="ios" dark>
    <DiscussionVideoSaveDialog target={target} onClose={onClose} onStatus={onStatus} />
  </KonstaProvider>);
  return { onClose, onStatus };
}

it('reports cancellation in the dialog without starting a download', async () => {
  const systemShare = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
  Object.defineProperties(navigator, {
    canShare: { configurable: true, value: () => true },
    share: { configurable: true, value: systemShare },
  });
  const { onClose, onStatus } = open({ file: new File(['video'], 'Запись.mp4', { type: 'video/mp4' }) });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  expect(await screen.findByText('Сохранение не завершилось. Видео осталось в чате.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Скачать файл' })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(onStatus).not.toHaveBeenCalled();
});

it('confirms Android saving only after the system destination has been written', async () => {
  const platform = vi.spyOn(androidPlatform, 'isNativeAndroid').mockReturnValue(true);
  let saved: ((result: { saved: boolean }) => void) | undefined;
  const save = vi.spyOn(androidMedia, 'saveAndroidDiscussionVideo').mockImplementation(() => new Promise(resolve => { saved = resolve; }));
  try {
    const file = new File(['video'], 'Запись.mp4', { type: 'video/mp4' });
    const { onClose, onStatus } = open({ file });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(save).toHaveBeenCalledExactlyOnceWith(file, expect.any(AbortSignal));
    expect(onStatus).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => saved?.({ saved: true }));
    expect(onStatus).toHaveBeenCalledExactlyOnceWith('Файл «Запись.mp4» сохранён.');
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    platform.mockRestore();
    save.mockRestore();
  }
});

it('offers a retry when Android stalls and reports the Downloads location after a successful retry', async () => {
  vi.useFakeTimers();
  const platform = vi.spyOn(androidPlatform, 'isNativeAndroid').mockReturnValue(true);
  let firstSave: ((result: { saved: boolean }) => void) | undefined;
  const save = vi.spyOn(androidMedia, 'saveAndroidDiscussionVideo')
    .mockImplementationOnce(() => new Promise(resolve => { firstSave = resolve; }))
    .mockResolvedValueOnce({ saved: true, location: 'downloads' });
  try {
    const file = new File(['video'], 'Запись.mp4', { type: 'video/mp4' });
    const { onClose, onStatus } = open({ file });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(screen.getByText('Сохраняем на устройстве…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);

    act(() => { vi.advanceTimersByTime(120_000); });
    expect(save.mock.calls[0][1].aborted).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Попробуйте ещё раз.');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Сохранить' })); });
    await act(async () => firstSave?.({ saved: true }));
    expect(save).toHaveBeenCalledTimes(2);
    expect(onStatus).toHaveBeenCalledExactlyOnceWith('Файл сохранён. Откройте «Файлы» → «Загрузки».');
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    platform.mockRestore();
    save.mockRestore();
    vi.useRealTimers();
  }
});

it('waits for Telegram to confirm the download request before closing', async () => {
  const downloadFile = vi.fn<(_params: { url: string; file_name: string }, callback: (accepted: boolean) => void) => void>();
  vi.stubGlobal('Telegram', { WebApp: { downloadFile, isVersionAtLeast: () => true } });
  const url = 'https://storage.example.com/video';
  const { onClose, onStatus } = open({ url,
    cache: { accountId: 'tg:1', storageKey: 'video', mimeType: 'video/mp4', sizeBytes: 5 } });

  fireEvent.click(await screen.findByRole('button', { name: 'Скачать файл' }));
  expect(downloadFile).toHaveBeenCalledExactlyOnceWith({ url, file_name: 'Видео Mezfit.mp4' }, expect.any(Function));
  expect(onClose).not.toHaveBeenCalled();
  act(() => downloadFile.mock.calls[0][1](true));
  expect(onStatus).toHaveBeenCalledWith('Запрос принят Telegram. Ищите «Видео Mezfit.mp4» в загрузках.');
  expect(onClose).toHaveBeenCalledOnce();
});

it('fetches the attachment again after a failed read and reports the storage stages', async () => {
  vi.stubGlobal('Telegram', undefined);
  const download = vi.mocked(downloadDiscussionMediaWithStatus);
  const initialCalls = download.mock.calls.length;
  download.mockResolvedValueOnce({ blob: null, yandexFailure: 'YANDEX-GET-404', r2Failure: 'R2-SIGN-403' })
    .mockResolvedValueOnce({ blob: new Blob(['video'], { type: 'video/mp4' }) });
  const url = 'https://storage.example.com/video';
  const entry = { accountId: 'tg:1', storageKey: 'video', mimeType: 'video/mp4', sizeBytes: 5 };
  open({ url, cache: entry });

  fireEvent.click(await screen.findByRole('button', { name: 'Скачать файл' }));
  expect((await screen.findByRole('alert')).textContent).toContain('YANDEX-GET-404 / R2-SIGN-403');
  fireEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
  expect(await screen.findByText('Файл готов к сохранению.')).toBeTruthy();
  expect(download.mock.calls.slice(initialCalls)).toEqual([[entry], [entry]]);
});

it('opens Telegram immediately for a published video even when the WebView reports offline', () => {
  const downloadFile = vi.fn();
  const systemShare = vi.fn();
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.stubGlobal('Telegram', { WebApp: { downloadFile, isVersionAtLeast: () => true } });
  Object.defineProperties(navigator, {
    canShare: { configurable: true, value: () => true },
    share: { configurable: true, value: systemShare },
  });
  const storage = vi.mocked(downloadDiscussionMediaWithStatus);
  const fetchesBeforeOpening = storage.mock.calls.length;
  const initialReads = vi.mocked(downloadDiscussionMedia).mock.calls.length;
  const url = 'https://storage.example.com/video';
  try {
    open({ url, cache: { accountId: 'tg:1', storageKey: 'video', mimeType: 'video/mp4', sizeBytes: 5 } });

    const button = screen.getByRole('button', { name: 'Скачать файл' });
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith({ url, file_name: 'Видео Mezfit.mp4' }, expect.any(Function));
    expect(storage.mock.calls).toHaveLength(fetchesBeforeOpening);
    expect(vi.mocked(downloadDiscussionMedia).mock.calls).toHaveLength(initialReads);
    expect(systemShare).not.toHaveBeenCalled();
  } finally {
    onLine.mockRestore();
  }
});
