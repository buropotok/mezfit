import { useEffect, useState } from 'react';
import { ApiError, getBrowserSession } from '../api';
import { Button, Surface, Text } from '../ui';
import { BrowserPasswordForm } from './BrowserPasswordForm';
import type { PasswordBrowserIdentity } from './browserSession';

type BrowserAuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'unavailable'; message: string };

const SESSION_CHECK_TIMEOUT_MS = 15_000;

/** Restore only a verified password session; never launch a Telegram login. */
export function BrowserPasswordLogin({ onPasswordSession }: {
  onPasswordSession: (identity: PasswordBrowserIdentity) => void;
}) {
  const [state, setState] = useState<BrowserAuthState>({ status: 'loading' });
  const [sessionCheck, setSessionCheck] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      active = false;
      controller.abort();
      setState({ status: 'unavailable', message: 'Сервер не успел ответить.' });
    }, SESSION_CHECK_TIMEOUT_MS);
    void getBrowserSession(controller.signal).then(identity => {
      if (!active || controller.signal.aborted) return;
      if (identity?.telegramUserId === null) {
        onPasswordSession(identity);
      } else {
        // A legacy response during a rolling release never opens a workspace.
        setState({ status: 'signed-out' });
      }
    }).catch((error: unknown) => {
      if (!active) return;
      const message = controller.signal.aborted ? 'Сервер не успел ответить.'
        : error instanceof ApiError ? 'Ошибка сервера (HTTP ' + error.status + ').'
        : 'Не удалось связаться с сервером.';
      setState({ status: 'unavailable', message });
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [sessionCheck, onPasswordSession]);

  return (
    <main className="center">
      <Surface as="section">
        <div style={{ display: 'grid', gap: 16, padding: 20, width: 'min(86vw, 440px)' }}>
          <Text variant="caption">MEZFIT</Text>
          <Text variant="large-title">Вход в Mezfit</Text>
          {state.status === 'loading' ? (
            <Text role="status">Проверяем браузерную сессию…</Text>
          ) : state.status === 'unavailable' ? (
            <>
              <Text role="alert">Не удалось проверить браузерную сессию. {state.message}</Text>
              <Button onClick={() => {
                setState({ status: 'loading' });
                setSessionCheck(value => value + 1);
              }}>Повторить проверку</Button>
            </>
          ) : (
            <BrowserPasswordForm initialMode="login" onSignedIn={onPasswordSession} />
          )}
        </div>
      </Surface>
    </main>
  );
}
