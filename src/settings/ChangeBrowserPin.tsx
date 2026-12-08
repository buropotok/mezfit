import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, changeBrowserPasswordToPin } from '../api';
import { BrowserPinField } from '../auth/BrowserPinField';
import { BROWSER_PIN_ERROR, BROWSER_PIN_MISMATCH, isBrowserPin } from '../auth/browserPin';
import { Button, Text, TextInput } from '../ui';

export function ChangeBrowserPin() {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  function close() {
    setOpen(false);
    setPin('');
    setConfirmation('');
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const password = new FormData(event.currentTarget).get('currentPassword');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      setError('Введите текущий пароль.');
      return;
    }
    if (!isBrowserPin(pin)) {
      setError(BROWSER_PIN_ERROR);
      return;
    }
    if (pin !== confirmation) {
      setError(BROWSER_PIN_MISMATCH);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    setBusy(true);
    setError('');
    try {
      await changeBrowserPasswordToPin(password, pin, controller.signal);
      if (request.current === controller) {
        close();
        setSaved(true);
      }
    } catch (reason) {
      if (request.current !== controller) return;
      const code = reason instanceof ApiError ? reason.code : undefined;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (code === 'SESSION_REQUIRED') setError('Сессия истекла. Войдите снова.');
      else if (status === 401) setError('Текущий пароль неверный.');
      else if (status === 409) setError('Пароль уже заменён. Войдите с PIN-кодом.');
      else if (status === 429) setError('Слишком много попыток. Попробуйте позже.');
      else setError('Не удалось подтвердить смену пароля. Попробуйте ещё раз.');
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  if (saved) return <Text role="status">PIN-код сохранён. Используйте его при следующем входе.</Text>;
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>Заменить пароль на PIN-код</Button>;
  return <form className="stack" onSubmit={event => void submit(event)}>
    <Text variant="headline">Заменить пароль на PIN-код</Text>
    <TextInput label="Текущий пароль" name="currentPassword" type="password"
      autoComplete="current-password" minLength={8} maxLength={128} required disabled={busy} />
    <BrowserPinField label="Новый PIN-код" name="newPin" value={pin} onChange={setPin}
      autoComplete="new-password" disabled={busy} />
    <BrowserPinField label="Повторите PIN-код" name="confirmPin" value={confirmation} onChange={setConfirmation}
      autoComplete="new-password" disabled={busy} />
    {error && <Text variant="footnote" role="alert">{error}</Text>}
    <Button type="submit" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить PIN-код'}</Button>
    <Button type="button" variant="secondary" disabled={busy} onClick={close}>Отмена</Button>
  </form>;
}
