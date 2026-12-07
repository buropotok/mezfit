import { useEffect, useId, useRef, useState } from 'react';
import { List, ListInput } from 'konsta/react';
import { requestTelegramInviteShare } from '../telegram';
import { MezfitDialog, MezfitDialogButton, Text } from '../ui';

// Legacy synchronous clipboard fallback for Telegram WebViews that reject Clipboard API writes.
function copyTextUsingSelection(value: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;

  const field = document.createElement('textarea');
  field.value = value;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute('aria-hidden', 'true');
  field.style.position = 'fixed';
  field.style.left = '0';
  field.style.top = '0';
  field.style.opacity = '0';
  document.body.appendChild(field);

  try {
    field.focus();
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

export function CoachInviteDialog({
  url, onClose, onRevoke, previewManualFallback = false,
}: {
  url: string | null;
  onClose: () => void;
  onRevoke?: () => Promise<void>;
  previewManualFallback?: boolean;
}) {
  const browser = onRevoke !== undefined;
  const canShare = browser && typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const inputId = useId();
  const latestUrl = useRef(url);
  const [actionError, setActionError] = useState('');
  const [copyBusy, setCopyBusy] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyInFlight = useRef(false);
  const fallbackMessage = actionError || (previewManualFallback
    ? 'Не удалось скопировать ссылку. Попробуйте «Скопировать текст» или выделите её ниже.'
    : '');
  const showManualFallback = Boolean(url && fallbackMessage);

  useEffect(() => {
    latestUrl.current = url;
    setActionError('');
    setCopied(false);
    return () => { latestUrl.current = null; };
  }, [url]);

  const share = async () => {
    if (!url) return;
    setActionError('');
    if (browser) {
      try {
        await navigator.share({ url, title: 'Приглашение в Mezfit' });
      } catch (reason) {
        if (latestUrl.current === url && !(reason instanceof DOMException && reason.name === 'AbortError')) {
          setActionError('Не удалось открыть меню отправки. Скопируйте ссылку.');
        }
      }
      return;
    }
    if (!requestTelegramInviteShare(url)) {
      setActionError('Не удалось открыть отправку в Telegram. Скопируйте ссылку или выделите её ниже.');
    }
  };

  const afterCopy = () => {
    if (browser) setCopied(true);
    else onClose();
  };

  const revoke = async () => {
    if (!url || !onRevoke || revokeBusy) return;
    setRevokeBusy(true);
    try {
      await onRevoke();
      if (latestUrl.current === url) onClose();
    } catch (reason) {
      if (latestUrl.current === url) setActionError(reason instanceof Error ? reason.message : 'Не удалось отозвать ссылку.');
    } finally {
      setRevokeBusy(false);
    }
  };

  const copy = async () => {
    if (!url || copyInFlight.current) return;
    copyInFlight.current = true;
    setCopyBusy(true);
    setActionError('');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(url);
      if (latestUrl.current === url) afterCopy();
    } catch {
      if (latestUrl.current === url) {
        if (copyTextUsingSelection(url)) afterCopy();
        else setActionError('Не удалось скопировать ссылку. Попробуйте «Скопировать текст» или выделите её ниже.');
      }
    } finally {
      copyInFlight.current = false;
      setCopyBusy(false);
    }
  };

  const copyVisibleText = () => {
    if (!url || copyBusy || latestUrl.current !== url) return;
    if (copyTextUsingSelection(url)) afterCopy();
    else setActionError('Автоматическое копирование недоступно. Выделите ссылку ниже и скопируйте вручную.');
  };

  const actions = (
    <>
      {!previewManualFallback ? <>
        {!browser || canShare ? <MezfitDialogButton strong disabled={revokeBusy} onClick={() => void share()}>
          {browser ? 'Поделиться' : 'Отправить в Telegram'}
        </MezfitDialogButton> : null}
        <MezfitDialogButton strong={browser && !canShare} disabled={copyBusy || revokeBusy} onClick={() => { void copy(); }}>
          Копировать ссылку
        </MezfitDialogButton>
      </> : null}
      {showManualFallback ? <MezfitDialogButton disabled={copyBusy} onClick={copyVisibleText}>Скопировать текст</MezfitDialogButton> : null}
      {browser && <MezfitDialogButton disabled={revokeBusy || copyBusy} onClick={() => void revoke()}>
        {revokeBusy ? 'Отзываем…' : 'Отозвать ссылку'}
      </MezfitDialogButton>}
    </>
  );

  return (
    <MezfitDialog
      opened={Boolean(url)}
      title="Пригласить клиента"
      content={<Text variant="body">{browser ? 'Ссылка действует 30 дней.'
        : 'Отправьте ссылку клиенту в Telegram. Ею могут воспользоваться несколько клиентов в течение 30 дней.'}</Text>}
      buttons={browser ? <div className="grid w-full grid-cols-1 gap-2">{actions}</div> : actions}
      onBackdropClick={revokeBusy ? undefined : onClose}
      role="alertdialog"
      aria-modal="true"
      aria-hidden={!url}
      aria-label="Пригласить клиента"
    >
      {copied && !fallbackMessage && <Text variant="footnote" role="status">Ссылка скопирована.</Text>}
      {showManualFallback && url ? <>
        <Text variant="footnote" className="invite-copy-error error-text" role="alert">{fallbackMessage}</Text>
        <List nested>
          <ListInput
            inputId={inputId}
            label={<label htmlFor={inputId}>Ссылка-приглашение</label>}
            type="text"
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </List>
      </> : null}
    </MezfitDialog>
  );
}
