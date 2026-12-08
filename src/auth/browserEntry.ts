import { ApiError, getBrowserSession, loginBrowserAccount, registerBrowserAccount } from '../api';
import { openLiquidEntry } from '../ui/html-entry/liquidEntry';
import { BROWSER_PIN_ERROR, BROWSER_PIN_MISMATCH, isBrowserPin, normalizeBrowserPin } from './browserPin';
import type { PasswordBrowserIdentity } from './browserSession';

const REQUEST_TIMEOUT_MS = 15_000;

type InvitationLogin = { signal: AbortSignal };

export function openBrowserEntry(entry: HTMLElement): Promise<PasswordBrowserIdentity>;
export function openBrowserEntry(entry: HTMLElement, invitation: InvitationLogin): Promise<PasswordBrowserIdentity | null>;
export function openBrowserEntry(entry: HTMLElement, invitation?: InvitationLogin): Promise<PasswordBrowserIdentity | null> {
  const title = entry.querySelector<HTMLHeadingElement>('#browser-entry-title')!;
  const checking = entry.querySelector<HTMLElement>('#browser-entry-checking')!;
  const recover = entry.querySelector<HTMLElement>('#browser-entry-recovery')!;
  const retry = entry.querySelector<HTMLButtonElement>('#browser-entry-retry')!;
  const sessionError = entry.querySelector<HTMLElement>('#browser-entry-session-error')!;
  const form = entry.querySelector<HTMLFormElement>('form')!;
  const login = entry.querySelector<HTMLInputElement>('#browser-entry-login')!;
  const password = entry.querySelector<HTMLInputElement>('#browser-entry-password')!;
  const pin = entry.querySelector<HTMLInputElement>('#browser-entry-pin')!;
  const pinLabel = entry.querySelector<HTMLElement>('#browser-entry-pin-label')!;
  const confirmation = entry.querySelector<HTMLInputElement>('#browser-entry-confirmation')!;
  const legacyToggle = entry.querySelector<HTMLButtonElement>('#browser-entry-legacy-toggle')!;
  const roles = entry.querySelector<HTMLFieldSetElement>('#browser-entry-roles')!;
  const submit = entry.querySelector<HTMLButtonElement>('#browser-entry-submit')!;
  const toggle = entry.querySelector<HTMLButtonElement>('#browser-entry-toggle')!;
  const back = entry.querySelector<HTMLButtonElement>('#browser-entry-invite-back');
  const created = entry.querySelector<HTMLElement>('#browser-entry-created')!;
  const formError = entry.querySelector<HTMLElement>('#browser-entry-form-error')!;
  const origin = entry.querySelector<HTMLImageElement>('.liquid-entry__origin')!;
  let mode: 'login' | 'register' = 'login';
  let legacyPassword = false;
  let active: AbortController | undefined;
  let registeredLogin: string | null = null;

  function updatePin(input: HTMLInputElement, value: string) {
    input.value = normalizeBrowserPin(value);
    input.parentElement!.dataset.length = String(input.value.length);
  }

  function clearSecrets() {
    password.value = '';
    updatePin(pin, '');
    updatePin(confirmation, '');
  }

  function updateControls(busy: boolean) {
    password.closest('label')!.hidden = !legacyPassword;
    pin.closest('label')!.hidden = legacyPassword;
    confirmation.closest('label')!.hidden = mode !== 'register';
    password.disabled = busy || !legacyPassword;
    pin.disabled = busy || legacyPassword;
    confirmation.disabled = busy || mode !== 'register';
    legacyToggle.hidden = mode === 'register';
    legacyToggle.textContent = legacyPassword ? 'Войти с PIN-кодом' : 'Войти с паролем';
    for (const control of [login, roles, submit, toggle, legacyToggle]) control.disabled = busy;
  }

  function setMode(next: typeof mode) {
    mode = next;
    legacyPassword = false;
    const registering = next === 'register';
    title.textContent = registering ? 'Регистрация' : 'Вход в Mezfit';
    pinLabel.textContent = registering ? 'Придумайте PIN-код' : 'PIN-код';
    pin.autocomplete = registering ? 'new-password' : 'current-password';
    clearSecrets();
    updateControls(Boolean(active));
    roles.hidden = !registering || Boolean(invitation);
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
    if (invitation?.signal.aborted) { resolve(null); return; }
    const listeners = new AbortController();
    // Give the decoded, static logo a full second on screen on cold and warm loads.
    const logoReady = origin.decode?.().catch(() => undefined) ?? Promise.resolve();
    const panelAlreadyOpen = invitation && !entry.querySelector<HTMLElement>('.liquid-entry__panel')?.hidden;
    const opened = panelAlreadyOpen ? Promise.resolve() : logoReady.then(() => new Promise<void>(ready => {
      requestAnimationFrame(() => { window.setTimeout(ready, 1000); });
    })).then(() => {
      if (!listeners.signal.aborted) return openLiquidEntry(entry);
    });

    function finish(identity: PasswordBrowserIdentity | null) {
      listeners.abort();
      invitation?.signal.removeEventListener('abort', cancel);
      if (back) back.hidden = true;
      resolve(identity);
    }

    function cancel() {
      active?.abort();
      active = undefined;
      clearSecrets();
      finish(null);
    }
    invitation?.signal.addEventListener('abort', cancel, { once: true });

    function enter(identity: PasswordBrowserIdentity) {
      clearSecrets();
      form.hidden = true;
      checking.textContent = 'Открываем Mezfit…';
      checking.hidden = false;
      void opened.then(() => { if (!listeners.signal.aborted) finish(identity); });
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
      const role = invitation ? 'client' : new FormData(form).get('role');
      const credentials = legacyPassword
        ? { login: login.value, password: password.value }
        : { login: login.value, pin: pin.value };
      let validationError = '';
      if (!/^[A-Za-z0-9_]{1,32}$/.test(credentials.login)) {
        validationError = 'Логин — до 32 латинских букв, цифр или знаков _.';
      } else if (legacyPassword && (password.value.length < 8 || password.value.length > 128)) {
        validationError = 'Пароль — от 8 до 128 символов.';
      } else if (!legacyPassword && !isBrowserPin(pin.value)) {
        validationError = BROWSER_PIN_ERROR;
      } else if (mode === 'register' && pin.value !== confirmation.value) {
        validationError = BROWSER_PIN_MISMATCH;
      }
      if (validationError) {
        formError.textContent = validationError;
        formError.hidden = false;
        return;
      }

      const request = new AbortController();
      active = request;
      const timeout = window.setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
      updateControls(true);
      submit.textContent = 'Подождите…';
      formError.hidden = true;

      try {
        if (mode === 'register') {
          if (role !== 'client' && role !== 'coach') return;
          await registerBrowserAccount({ ...credentials, role }, request.signal);
          if (!request.signal.aborted) {
            if (invitation) registeredLogin = credentials.login.toLowerCase();
            roles.querySelector<HTMLInputElement>('input[value="client"]')!.checked = true;
            setMode('login');
            created.hidden = false;
          }
        } else {
          if (registeredLogin && registeredLogin !== credentials.login.toLowerCase()) {
            formError.textContent = 'Войдите в созданный аккаунт или вернитесь к приглашению.';
            formError.hidden = false;
            return;
          }
          const identity = invitation
            ? await loginBrowserAccount(credentials, request.signal, { bindSessionToLogin: true })
            : await loginBrowserAccount(credentials, request.signal);
          if (!request.signal.aborted) enter(identity);
        }
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        if (listeners.signal.aborted) return;
        formError.textContent = status === 409 && mode === 'register' ? 'Этот логин уже занят.'
          : status === 409 ? 'Аккаунт изменился. Вернитесь к приглашению.'
          : status === 400 ? (legacyPassword ? 'Проверьте логин и пароль.' : 'Проверьте логин и PIN-код.')
          : status === 401 ? (legacyPassword ? 'Неверный логин или пароль.' : 'Неверный логин или PIN-код.')
          : status === 429 ? 'Слишком много попыток. Попробуйте позже.'
          : mode === 'register' ? 'Регистрация временно недоступна.' : 'Вход временно недоступен.';
        formError.hidden = false;
      } finally {
        window.clearTimeout(timeout);
        if (active === request) {
          active = undefined;
          updateControls(false);
          submit.textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
        }
      }
    }

    const options = { signal: listeners.signal };
    for (const input of [pin, confirmation]) {
      input.addEventListener('input', () => updatePin(input, input.value), options);
    }
    legacyToggle.addEventListener('click', () => {
      legacyPassword = !legacyPassword;
      clearSecrets();
      updateControls(false);
      formError.hidden = true;
      created.hidden = true;
    }, options);
    retry.addEventListener('click', () => { void checkSession(); }, options);
    toggle.addEventListener('click', () => { setMode(mode === 'login' ? 'register' : 'login'); }, options);
    form.addEventListener('submit', event => { void submitCredentials(event); }, options);
    if (invitation) {
      setMode('login');
      login.value = '';
      recover.hidden = true;
      checking.hidden = true;
      form.hidden = false;
      if (back) {
        back.hidden = false;
        back.addEventListener('click', cancel, options);
      }
    } else {
      setMode('login');
      void checkSession();
    }
  });
}
