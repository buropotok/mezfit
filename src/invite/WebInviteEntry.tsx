import { KonstaProvider } from 'konsta/react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { acceptBrowserInvitation, ApiError, getBrowserSession, previewBrowserInvitation } from '../api';
import type { PasswordBrowserIdentity } from '../auth/browserSession';
import { openBrowserEntry } from '../auth/browserEntry';
import { Avatar, Button, Surface, Text } from '../ui/primitives';
import '../ui/konsta.css';
import '../style.css';
import '../theme.css';
import '../ui/tokens/index.css';
import './webInviteEntry.css';

type Preview = { status: 'loading' }
  | { status: 'ready'; coachName: string }
  | { status: 'error'; message: string; retry: boolean };

type InviteEntryProps = {
  token: string | null;
  authenticate: (signal: AbortSignal) => Promise<PasswordBrowserIdentity | null>;
  onAccepted: (identity: PasswordBrowserIdentity) => void;
  onDismiss: () => void;
};

export function WebInviteEntry({ token, authenticate, onAccepted, onDismiss }: InviteEntryProps) {
  const [preview, setPreview] = useState<Preview>(token ? { status: 'loading' }
    : { status: 'error', message: 'Ссылка на приглашение недействительна.', retry: false });
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const submission = useRef<AbortController | null>(null);
  const boundAccount = useRef<string | null>(null);

  useEffect(() => {
    if (!token) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => request.abort(), 15_000);
    let active = true;
    void previewBrowserInvitation(token, request.signal).then(coachName => {
      if (active) setPreview({ status: 'ready', coachName });
    }).catch((reason: unknown) => {
      if (!active) return;
      const invalid = reason instanceof ApiError && (reason.status === 404 || reason.status === 410);
      setPreview({ status: 'error', retry: !invalid, message: reason instanceof ApiError ? reason.message
        : 'Не удалось проверить приглашение. Проверьте соединение.' });
    }).finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      window.clearTimeout(timer);
      request.abort();
    };
  }, [token, revision]);

  useEffect(() => {
    const cancel = () => submission.current?.abort();
    window.addEventListener('pagehide', cancel);
    return () => {
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, []);

  async function connect() {
    if (!token || preview.status !== 'ready' || submission.current) return;
    const request = new AbortController();
    submission.current = request;
    setMessage('');
    setBusy(true);
    let timer = window.setTimeout(() => request.abort(), 15_000);
    try {
      const restored = await getBrowserSession(request.signal);
      window.clearTimeout(timer);
      if (request.signal.aborted) return;
      const identity = restored?.telegramUserId === null ? restored : await authenticate(request.signal);
      if (!identity || request.signal.aborted) return;
      if (boundAccount.current && boundAccount.current !== identity.userId) {
        setMessage('Аккаунт изменился. Откройте приглашение заново.');
        return;
      }
      if (identity.role !== 'client') {
        setMessage('Подключиться можно из аккаунта клиента. Выйдите из аккаунта тренера и откройте ссылку снова.');
        return;
      }
      boundAccount.current = identity.userId;
      timer = window.setTimeout(() => request.abort(), 45_000);
      await acceptBrowserInvitation(token, identity.userId, request.signal);
      if (request.signal.aborted) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => request.abort(), 15_000);
      const current = await getBrowserSession(request.signal);
      if (request.signal.aborted) return;
      if (current?.telegramUserId !== null || current.userId !== identity.userId || current.role !== 'client') {
        setMessage('Связь подтверждена. Сессия изменилась. Откройте Mezfit, чтобы войти в нужный аккаунт.');
        return;
      }
      onAccepted(current);
    } catch (reason: unknown) {
      setMessage(reason instanceof ApiError ? reason.message : 'Не удалось подключиться. Попробуйте ещё раз.');
    } finally {
      window.clearTimeout(timer);
      if (submission.current === request) {
        submission.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <main className="web-invitation">
      <Surface as="section" className="web-invitation__content" aria-label="Приглашение">
        <Text variant="headline">Mezfit</Text>
        {preview.status === 'ready' ? <>
          <Avatar name={preview.coachName} />
          <Text variant="title" role="heading" aria-level={1}>{preview.coachName}</Text>
          <Text>Приглашает вас к сотрудничеству</Text>
          {message && <Text role="alert">{message}</Text>}
          <Button disabled={busy} onClick={() => void connect()}>
            {busy ? 'Подключаем…' : 'Подключиться'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onDismiss}>Отклонить</Button>
        </> : preview.status === 'loading' ? (
          <Text role="status">Проверяем приглашение…</Text>
        ) : <>
          <Text role="alert">{preview.message}</Text>
          {preview.retry && <Button onClick={() => {
            setPreview({ status: 'loading' });
            setRevision(value => value + 1);
          }}>Повторить</Button>}
          <Button variant="secondary" onClick={onDismiss}>Открыть Mezfit</Button>
        </>}
      </Surface>
    </main>
  );
}

/** Keep the invite in the browser entry until a confirmed client can open the app. */
export function openWebInvitation(entry: HTMLElement, token: string | null): Promise<PasswordBrowserIdentity> {
  const rootElement = document.getElementById('root')!;
  const html = document.documentElement;
  rootElement.classList.add('k-ios', 'dark', 'safe-areas');
  html.setAttribute('data-browser-invite', '');
  const root = createRoot(rootElement);

  return new Promise(resolve => {
    root.render(<KonstaProvider theme="ios" dark>
      <WebInviteEntry token={token} authenticate={async (signal) => {
        html.removeAttribute('data-browser-invite');
        try {
          return await openBrowserEntry(entry, { signal });
        } finally {
          html.setAttribute('data-browser-invite', '');
        }
      }} onAccepted={identity => {
        history.replaceState(null, '', '/');
        root.unmount();
        html.removeAttribute('data-browser-invite');
        resolve(identity);
      }} onDismiss={() => window.location.replace('/')} />
    </KonstaProvider>);
  });
}
