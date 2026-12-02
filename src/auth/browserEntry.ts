import { ApiError, getBrowserSession, loginBrowserAccount, registerBrowserAccount } from '../api';
import { openLiquidEntry } from '../ui/html-entry/liquidEntry';
import type { PasswordBrowserIdentity } from './browserSession';

const REQUEST_TIMEOUT_MS = 15_000;

export function openBrowserEntry(entry: HTMLElement): Promise<PasswordBrowserIdentity> {
  const title = entry.querySelector<HTMLHeadingElement>('#browser-entry-title')!;
  const checking = entry.querySelector<HTMLElement>('#browser-entry-checking')!;
  const recover = entry.querySelector<HTMLElement>('#browser-entry-recovery')!;
  const retry = entry.querySelector<HTMLButtonElement>('#browser-entry-retry')!;
  const sessionError = entry.querySelector<HTMLElement>('#browser-entry-session-error')!;
  const form = entry.querySelector<HTMLFormElement>('form')!;
  const login = entry.querySelector<HTMLInputElement>('#browser-entry-login')!;
  const password = entry.querySelector<HTMLInputElement>('#browser-entry-password')!;
  const roles = entry.querySelector<HTMLFieldSetElement>('#browser-entry-roles')!;
  const submit = entry.querySelector<HTMLButtonElement>('#browser-entry-submit')!;
  const toggle = entry.querySelector<HTMLButtonElement>('#browser-entry-toggle')!;
  const created = entry.querySelector<HTMLElement>('#browser-entry-created')!;
  const formError = entry.querySelector<HTMLElement>('#browser-entry-form-error')!;
  const origin = entry.querySelector<HTMLImageElement>('.liquid-entry__origin')!;
  let mode: 'login' | 'register' = 'login';
  let active: AbortController | undefined;

  function setMode(next: typeof mode) {
    mode = next;
    const registering = next === 'register';
    title.textContent = registering ? 'Регистрация' : 'Вход в Mezfit';
    password.value = '';
    password.autocomplete = registering ? 'new-password' : 'current-password';
    roles.hidden = !registering;
    submit.textContent = registering ? 'Создать аккаунт' : 'Войти';
    toggle.textContent = registering ? 'Вернуться ко входу' : 'Зарегистрироваться';
    formError.hidden = true;
    created.hidden = true;
  }

  function showSessionError(message: string) {
    checking.hidden = true;
    sessionError.textContent = 'Не удалось проверить браузерную сессию. ' + message;
    recover.hidden = false;
  }

  return new Promise(resolve => {
    // Give the decoded, static logo a full second on screen on cold and warm loads.
    const logoReady = origin.decode?.().catch(() => undefined) ?? Promise.resolve();
    const opened = logoReady.then(() => new Promise<void>(ready => {
      requestAnimationFrame(() => { window.setTimeout(ready, 1000); });
    })).then(() => openLiquidEntry(entry));

    function enter(identity: PasswordBrowserIdentity) {
      password.value = '';
      form.hidden = true;
      checking.textContent = 'Открываем Mezfit…';
      checking.hidden = false;
      void opened.then(() => resolve(identity));
    }

    async function checkSession() {
      if (active) return;
      const request = new AbortController();
      active = request;
      checking.hidden = false;
      recover.hidden = true;
      const timeout = window.setTimeout(() => {
        if (active !== request) return;
        active = undefined;
        request.abort();
        showSessionError('Сервер не успел ответить.');
      }, REQUEST_TIMEOUT_MS);
      try {
        const identity = await getBrowserSession(request.signal);
        if (active !== request) return;
        if (identity?.telegramUserId === null) {
          enter(identity);
        } else {
          checking.hidden = true;
          form.hidden = false;
        }
      } catch (error) {
        if (active !== request) return;
        showSessionError(error instanceof ApiError
          ? 'Ошибка сервера (HTTP ' + error.status + ').'
          : 'Не удалось связаться с сервером.');
      } finally {
        window.clearTimeout(timeout);
        if (active === request) active = undefined;
      }
    }

    async function submitCredentials(event: SubmitEvent) {
      event.preventDefault();
      if (active) return;
      const role = new FormData(form).get('role');
      const credentials = { login: login.value, password: password.value };
      if (!/^[A-Za-z0-9_]{1,32}$/.test(credentials.login)
        || credentials.password.length < 8 || credentials.password.length > 128) {
        formError.textContent = 'Логин — до 32 латинских букв, цифр или знаков _. Пароль — от 8 до 128 символов.';
        formError.hidden = false;
        return;
      }

      const request = new AbortController();
      active = request;
      const timeout = window.setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
      for (const control of [login, password, roles, submit, toggle]) control.disabled = true;
      submit.textContent = 'Подождите…';
      formError.hidden = true;

      try {
        if (mode === 'register') {
          if (role !== 'client' && role !== 'coach') return;
          await registerBrowserAccount({ ...credentials, role }, request.signal);
          if (!request.signal.aborted) {
            roles.querySelector<HTMLInputElement>('input[value="client"]')!.checked = true;
            setMode('login');
            created.hidden = false;
          }
        } else {
          const identity = await loginBrowserAccount(credentials, request.signal);
          if (!request.signal.aborted) enter(identity);
        }
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        formError.textContent = status === 409 ? 'Этот логин уже занят.'
          : status === 400 ? 'Проверьте логин и пароль.'
          : status === 401 ? 'Неверный логин или пароль.'
          : mode === 'register' ? 'Регистрация временно недоступна.' : 'Вход временно недоступен.';
        formError.hidden = false;
      } finally {
        window.clearTimeout(timeout);
        active = undefined;
        for (const control of [login, password, roles, submit, toggle]) control.disabled = false;
        submit.textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
      }
    }

    retry.addEventListener('click', () => { void checkSession(); });
    toggle.addEventListener('click', () => { setMode(mode === 'login' ? 'register' : 'login'); });
    form.addEventListener('submit', event => { void submitCredentials(event); });
    void checkSession();
  });
}
