// Standalone entry gateway. No account data, cookies or external login SDK.
export const MEZFIT_URL = 'https://mezfit.online/';
export const HEALTH_URL = new URL('health', MEZFIT_URL).href;
export const HEALTH_MARKER = 'mezfit-entry-ok-v1';
export const RETRY_INTERVAL_MS = 4000;

export function resolveDestination(search) {
  const values = new URLSearchParams(search).getAll('invite');
  if (values.length === 0) return MEZFIT_URL;
  // This is only transport validation; the application must validate the invite.
  if (values.length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(values[0])) return null;
  return new URL('invite/' + encodeURIComponent(values[0]), MEZFIT_URL).href;
}

export async function probeNetwork(fetchImpl = fetch, timeoutMs = 6500, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) return false;
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const response = await fetchImpl(HEALTH_URL, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.ok) return false;
    const body = await response.text();
    return !controller.signal.aborted && body === HEALTH_MARKER;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export function initializeAccessPage(
  doc = document,
  fetchImpl = fetch,
  win = window,
  retryMs = RETRY_INTERVAL_MS,
) {
  const panel = doc.getElementById('entry-panel');
  const title = doc.getElementById('page-title');
  const description = doc.getElementById('entry-description');
  const status = doc.getElementById('site-status');
  const openLink = doc.getElementById('open-mezfit');
  const retryButton = doc.getElementById('retry');
  const target = resolveDestination(win.location.search);
  const isInvite = target !== null && target !== MEZFIT_URL;
  let activeRequest;
  let timer;
  let navigating = false;

  openLink.href = target || MEZFIT_URL;
  if (!target) {
    panel.dataset.state = 'invalid';
    title.textContent = 'Некорректная ссылка';
    description.textContent = 'Попросите тренера отправить приглашение ещё раз.';
    status.textContent = '';
    openLink.textContent = 'Открыть Mezfit';
    return;
  }

  function render(state) {
    panel.dataset.state = state;
    if (state === 'down') {
      title.textContent = 'Отключите VPN';
      description.textContent = isInvite
        ? 'Вы получили приглашение в Mezfit. Если включён VPN, попробуйте отключить его.'
        : 'Не удалось подключиться к Mezfit. Если включён VPN, попробуйте отключить его.';
      status.textContent = 'Ожидание подключения…';
      retryButton.hidden = false;
      openLink.hidden = false;
    } else {
      title.textContent = isInvite ? 'Открываем приглашение' : 'Открываем Mezfit';
      description.textContent = 'Проверяем доступность сервера. Переход произойдёт автоматически.';
      status.textContent = 'Проверяем соединение…';
      retryButton.hidden = true;
      openLink.hidden = true;
    }
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    const request = activeRequest;
    activeRequest = undefined;
    request?.abort();
  }

  async function check() {
    if (navigating || activeRequest || doc.visibilityState === 'hidden') return;
    clearTimeout(timer);
    timer = undefined;
    const request = new AbortController();
    activeRequest = request;
    retryButton.disabled = true;
    const available = await probeNetwork(fetchImpl, 6500, request.signal);
    if (activeRequest !== request) return;
    activeRequest = undefined;
    retryButton.disabled = false;
    if (available) {
      navigating = true;
      win.location.replace(target);
      return;
    }
    render('down');
    timer = setTimeout(check, retryMs);
  }

  retryButton.addEventListener('click', () => { void check(); });
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') stop();
    else { void check(); }
  });
  win.addEventListener('pagehide', stop);
  win.addEventListener('pageshow', event => {
    if (event.persisted) { navigating = false; void check(); }
  });
  win.addEventListener('online', () => { void check(); });
  render('checking');
  void check();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initializeAccessPage(), { once: true });
  } else {
    initializeAccessPage();
  }
}
