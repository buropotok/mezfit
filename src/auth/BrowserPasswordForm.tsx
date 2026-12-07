import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, loginBrowserAccount, registerBrowserAccount, type Role } from '../api';
import { Button, Radio, Text, TextInput } from '../ui';
import { BrowserPinField } from './BrowserPinField';
import { BROWSER_PIN_ERROR, BROWSER_PIN_MISMATCH, isBrowserPin } from './browserPin';
import type { PasswordBrowserIdentity } from './browserSession';

export function BrowserPasswordForm({ initialMode, onSignedIn }: {
  initialMode: 'login' | 'register';
  onSignedIn: (identity: PasswordBrowserIdentity) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [legacyPassword, setLegacyPassword] = useState(false);
  const [pin, setPin] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<Role>('client');
  const [error, setError] = useState('');
  const [created, setCreated] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const form = event.currentTarget;
    const password = new FormData(form).get('password');
    if (!/^[A-Za-z0-9_]{1,32}$/.test(login)) {
      setError('Логин — до 32 латинских букв, цифр или знаков _.');
      return;
    }
    if (legacyPassword) {
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
        setError('Пароль — от 8 до 128 символов.');
        return;
      }
    } else if (!isBrowserPin(pin)) {
      setError(BROWSER_PIN_ERROR);
      return;
    }
    if (mode === 'register' && pin !== confirmation) {
      setError(BROWSER_PIN_MISMATCH);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setBusy(true);
    setError('');
    try {
      if (mode === 'register') {
        await registerBrowserAccount({ login, pin, role }, controller.signal);
        if (!controller.signal.aborted) {
          setPin('');
          setConfirmation('');
          setRole('client');
          setCreated(true);
          setMode('login');
        }
      } else {
        const identity = await loginBrowserAccount(
          legacyPassword && typeof password === 'string' ? { login, password } : { login, pin },
          controller.signal,
        );
        if (!controller.signal.aborted) onSignedIn(identity);
      }
    } catch (reason) {
      if (request.current !== controller) return;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 409) setError('Этот логин уже занят.');
      else if (status === 400) setError(legacyPassword ? 'Проверьте логин и пароль.' : 'Проверьте логин и PIN-код.');
      else if (status === 401) setError(legacyPassword ? 'Неверный логин или пароль.' : 'Неверный логин или PIN-код.');
      else if (status === 429) setError('Слишком много попыток. Попробуйте позже.');
      else setError(mode === 'register' ? 'Регистрация временно недоступна.' : 'Вход временно недоступен.');
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <form className="stack" onSubmit={event => void submit(event)}>
    {mode === 'register' && <Text variant="headline">Регистрация</Text>}
    {created && <Text role="status">Аккаунт создан. Войдите с тем же логином и PIN-кодом.</Text>}
    <TextInput label="Логин" name="username" value={login} onChange={event => setLogin(event.target.value)}
      autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32} disabled={busy} />
    {legacyPassword
      ? <TextInput label="Пароль" name="password" type="password" autoComplete="current-password"
          required minLength={8} maxLength={128} disabled={busy} />
      : <BrowserPinField label={mode === 'register' ? 'Придумайте PIN-код' : 'PIN-код'} name="pin"
          value={pin} onChange={setPin} autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          disabled={busy} />}
    {mode === 'register' && <BrowserPinField label="Повторите PIN-код" name="pinConfirmation"
      value={confirmation} onChange={setConfirmation} autoComplete="new-password" disabled={busy} />}
    {mode === 'register' && <fieldset className="stack">
      <Text variant="footnote">Роль</Text>
      <Radio label="Клиент" name="role" value="client" checked={role === 'client'} onChange={() => setRole('client')} disabled={busy} />
      <Radio label="Тренер" name="role" value="coach" checked={role === 'coach'} onChange={() => setRole('coach')} disabled={busy} />
    </fieldset>}
    {error && <Text role="alert">{error}</Text>}
    <Button type="submit" disabled={busy}>
      {busy ? 'Подождите…' : mode === 'register' ? 'Создать аккаунт' : 'Войти'}
    </Button>
    {mode === 'login' && <Button type="button" variant="secondary" disabled={busy} onClick={() => {
      setError('');
      setCreated(false);
      setPin('');
      setLegacyPassword(!legacyPassword);
    }}>{legacyPassword ? 'Войти с PIN-кодом' : 'Войти с паролем'}</Button>}
    <Button type="button" variant="secondary" disabled={busy} onClick={() => {
      setPin('');
      setConfirmation('');
      setLegacyPassword(false);
      setError('');
      setCreated(false);
      setMode(mode === 'login' ? 'register' : 'login');
    }}>{mode === 'login' ? 'Зарегистрироваться' : 'Вернуться ко входу'}</Button>
  </form>;
}
