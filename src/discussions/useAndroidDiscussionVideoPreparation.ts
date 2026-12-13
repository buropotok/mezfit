import { useEffect, useState } from 'react';
import {
  cancelAndroidVideoPreparation, watchAndroidVideoPreparation, type AndroidVideoPreparationStatus,
} from '../platform/android-discussion-media';

export function useAndroidDiscussionVideoPreparation(enabled: boolean) {
  const [status, setStatus] = useState<AndroidVideoPreparationStatus>({ state: 'idle' });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let preparing = false;
    const subscription = watchAndroidVideoPreparation(next => {
      if (!active) return;
      preparing = next.state === 'preparing';
      setStatus(next);
    }).catch(() => undefined);
    return () => {
      active = false;
      if (preparing) void cancelAndroidVideoPreparation().catch(() => undefined);
      void subscription.then(listener => listener?.remove()).catch(() => undefined);
    };
  }, [enabled]);

  const busy = enabled && status.state === 'preparing';
  let message: string | undefined;
  if (enabled && status.state === 'preparing') {
    message = status.progress === undefined ? 'Подготавливаем видео…' : `Сжимаем видео… ${status.progress}%`;
  }
  if (enabled && status.state === 'error') {
    message = status.code === 'VIDEO_DURATION' ? 'Видео должно быть не длиннее 3 минут.'
      : status.code === 'VIDEO_HARDWARE_UNAVAILABLE' ? 'Аппаратный кодировщик видео недоступен. Выберите более компактный файл.'
      : status.code === 'VIDEO_CAPTURE_PERMISSION' ? 'Разрешите Mezfit доступ к камере и микрофону в настройках Android.'
      : status.code === 'VIDEO_CAPTURE_FAILED' ? 'Не удалось записать видео. Откройте камеру ещё раз.'
      : 'Не удалось подготовить видео. Попробуйте выбрать его ещё раз.';
  }

  return { busy, message, cancel: () => { void cancelAndroidVideoPreparation().catch(() => undefined); } };
}
