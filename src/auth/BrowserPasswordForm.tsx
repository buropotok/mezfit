import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, loginBrowserAccount, registerBrowserAccount, type Role } from '../api';
import { Button, Radio, Text, TextInput } from '../ui';
import type { PasswordBrowserIdentity } from './browserSession';

export function BrowserPasswordForm({ initialMode, onSignedIn, onBack }: {
  initialMode: 'login' | 'register';
  onSignedIn: (identity: PasswordBrowserIdentity) => void;
  onBack: () => void;
}) {
  const [mode, setMode] = useState(initialMode);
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
    if (!/^[A-Za-z0-9_]{1,32}$/.test(login) || typeof password !== 'string'
      || password.length < 8 || password.length > 128) {
      setError('Логин — до 32 латинских букв, цифр или знаков _. Пароль — от 8 до 128 символов.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setBusy(true);
    setError('');
    try {
      if (mode === 'register') {
        await registerBrowserAccount({ login, password, role }, controller.signal);
        if (!controller.signal.aborted) {
          form.reset();
          setCreated(true);
          setMode('login');
        }
      } else {
        const identity = await loginBrowserAccount({ login, password }, controller.signal);
        if (!controller.signal.aborted) onSignedIn(identity);
      }
    } catch (reason) {
      if (request.current !== controller) return;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 409) setError('Этот логин уже занят.');
      else if (status === 400) setError('Проверьте логин и пароль.');
      else if (status === 401) setError(created
        ? 'Проверьте пароль. Если данные ещё синхронизируются, повторите вход чуть позже.'
        : 'Неверный логин или пароль.');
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
    <Text variant="headline">{mode === 'register' ? 'Регистрация' : 'Вход по логину и паролю'}</Text>
    {created && <Text role="status">Аккаунт создан. Войдите с тем же логином и паролем.</Text>}
    <TextInput label="Логин" name="username" value={login} onChange={event => setLogin(event.target.value)}
      autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32} disabled={busy} />
    <TextInput key={mode} label="Пароль" name="password" type="password"
      autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
      required minLength={8} maxLength={128} disabled={busy} />
    {mode === 'register' && <fieldset className="stack">
      <Text variant="footnote">Роль</Text>
      <Radio label="Клиент" name="role" value="client" checked={role === 'client'} onChange={() => setRole('client')} disabled={busy} />
      <Radio label="Тренер" name="role" value="coach" checked={role === 'coach'} onChange={() => setRole('coach')} disabled={busy} />
    </fieldset>}
    {error && <Text role="alert">{error}</Text>}
    <Button type="submit" disabled={busy}>
      {busy ? 'Подождите…' : mode === 'register' ? 'Создать аккаунт' : 'Войти'}
    </Button>
    <Button variant="secondary" disabled={busy} onClick={onBack}>Назад</Button>
  </form>;
}
