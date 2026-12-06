import { List, ListInput } from 'konsta/react';
import { useEffect, useId, useRef, useState } from 'react';
import { revokeBrowserInvitation } from '../api';
import { webInviteToken } from '../invite/webInviteUrl';
import { MezfitDialog, MezfitDialogButton, Text } from '../ui';

export function BrowserInviteRevokeDialog({ onClose }: { onClose: () => void }) {
  const inputId = useId();
  const request = useRef<AbortController | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => request.current?.abort(), []);

  async function revoke() {
    if (request.current) return;
    let token: string | null = null;
    try {
      const link = new URL(url.trim());
      if (link.origin === 'https://mezfit.online' && !link.username && !link.password) {
        token = webInviteToken(link);
      }
    } catch {
      // The input may still be incomplete.
    }
    if (!token) {
      setError('Вставьте полную ссылку на приглашение Mezfit.');
      return;
    }
    const operation = new AbortController();
    request.current = operation;
    const timeout = window.setTimeout(() => operation.abort(), 15_000);
    setBusy(true);
    setError('');
    try {
      await revokeBrowserInvitation(token, operation.signal);
      if (!operation.signal.aborted) setRevoked(true);
    } catch (reason) {
      setError(reason instanceof Error && !operation.signal.aborted
        ? reason.message : 'Не удалось отозвать ссылку. Попробуйте ещё раз.');
    } finally {
      window.clearTimeout(timeout);
      request.current = null;
      setBusy(false);
    }
  }

  return (
    <MezfitDialog opened title="Отозвать приглашение" onBackdropClick={busy ? undefined : onClose}
      buttons={<>
        <MezfitDialogButton disabled={busy} onClick={onClose}>{revoked ? 'Закрыть' : 'Отмена'}</MezfitDialogButton>
        {!revoked && <MezfitDialogButton strong tone="danger" disabled={busy} onClick={() => void revoke()}>
          {busy ? 'Отзываем…' : 'Отозвать ссылку'}
        </MezfitDialogButton>}
      </>}>
      {revoked ? <Text role="status">Ссылка отозвана. Подключённые клиенты сохранят доступ.</Text> : <>
        <List nested>
          <ListInput inputId={inputId} label={<label htmlFor={inputId}>Ссылка-приглашение</label>}
            type="url" value={url} disabled={busy} onChange={event => setUrl(event.target.value)} />
        </List>
        {error && <Text role="alert">{error}</Text>}
      </>}
    </MezfitDialog>
  );
}
