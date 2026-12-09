import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDestination, initializeAccessPage, probeNetwork, MEZFIT_URL, HEALTH_URL, HEALTH_MARKER,
} from './access.js';

const healthy = () => ({ status: 200, ok: true, text: async () => HEALTH_MARKER });
const tick = () => new Promise(resolve => setImmediate(resolve));

test('only the fixed approved HTTPS health endpoint is checked without credentials or redirects', async () => {
  let observed;
  assert.equal(HEALTH_URL, 'https://mezfit.online/health');
  assert.equal(await probeNetwork(async (url, options) => {
    observed = { url, options };
    return healthy();
  }), true);
  assert.equal(observed.url, HEALTH_URL);
  assert.equal(observed.options.method, 'GET');
  assert.equal(observed.options.mode, 'cors');
  assert.equal(observed.options.credentials, 'omit');
  assert.equal(observed.options.cache, 'no-store');
  assert.equal(observed.options.redirect, 'error');
  assert.equal(observed.options.referrerPolicy, 'no-referrer');
});

test('only the exact healthy 200 response permits automatic navigation', async () => {
  for (const response of [
    { type: 'opaque', status: 0, ok: false },
    { status: 503, ok: false, text: async () => HEALTH_MARKER },
    { status: 200, ok: true, text: async () => '<html>SPA fallback</html>' },
    { status: 200, ok: true, text: async () => 'ok' },
    { status: 204, ok: true, text: async () => HEALTH_MARKER },
  ]) assert.equal(await probeNetwork(async () => response), false);
});

test('network or CORS error is recoverable and returns unavailable', async () => {
  assert.equal(await probeNetwork(async () => {
    throw new TypeError('Failed to fetch');
  }), false);
});

test('hung network request is aborted at the timeout', async () => {
  let aborted = false;
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('Aborted'));
    }, { once: true });
  });
  assert.equal(await probeNetwork(fetchImpl, 10), false);
  assert.equal(aborted, true);
});

test('a late successful response after cancellation does not permit navigation', async () => {
  const request = new AbortController();
  const result = probeNetwork(async () => {
    request.abort();
    return healthy();
  }, 1000, request.signal);
  assert.equal(await result, false);
});

test('the allowlisted invitation context is preserved and all navigation stays on Mezfit', () => {
  assert.equal(resolveDestination(''), MEZFIT_URL);
  assert.equal(resolveDestination('?invite=invite_ab12-X&next=https://evil.example'),
    'https://mezfit.online/invite/invite_ab12-X');
  assert.equal(resolveDestination('?next=https://evil.example'), MEZFIT_URL);
  for (const search of [
    '?invite=', '?invite=x&invite=y', '?invite=%2F%2Fevil.example',
    '?invite=..', '?invite=%3Fredirect%3Dhttps%3A%2F%2Fevil.example',
    '?invite=' + 'x'.repeat(129),
  ]) assert.equal(resolveDestination(search), null);
});

test('a current web invitation enters the app with its token in the URL fragment', () => {
  const token = 'aB7_-'.repeat(8) + 'Ab7';
  assert.equal(resolveDestination('?invite=' + token), 'https://mezfit.online/invite#' + token);
});

function browser(search = '') {
  const elements = new Map();
  const documentEvents = {};
  const windowEvents = {};
  const destinations = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      hidden: id === 'retry', disabled: false, textContent: '', dataset: {}, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
    });
    return elements.get(id);
  }
  const doc = {
    visibilityState: 'visible', getElementById: element,
    addEventListener(name, callback) { documentEvents[name] = callback; },
  };
  const win = {
    location: { search, replace(url) { destinations.push(url); } },
    addEventListener(name, callback) { windowEvents[name] = callback; },
  };
  return { doc, win, element, documentEvents, windowEvents, destinations };
}

test('healthy launch redirects immediately and preserves invitation', async () => {
  const b = browser('?invite=Ab7xK9');
  initializeAccessPage(b.doc, async () => healthy(), b.win);
  await tick();
  assert.deepEqual(b.destinations, ['https://mezfit.online/invite/Ab7xK9']);
  assert.equal(b.element('open-mezfit').href, b.destinations[0]);
  b.windowEvents.online();
  await tick();
  assert.equal(b.destinations.length, 1);
});

test('blocked launch shows VPN recovery, retries on foreground, and does not lose the invite', async () => {
  const b = browser('?invite=Ab7xK9');
  let works = false;
  try {
    initializeAccessPage(b.doc, async () => works ? healthy() : { status: 503, ok: false }, b.win);
    await tick();
    assert.equal(b.element('entry-panel').dataset.state, 'down');
    assert.match(b.element('entry-description').textContent, /VPN/);
    assert.equal(b.element('retry').hidden, false);
    assert.equal(b.element('open-mezfit').href, 'https://mezfit.online/invite/Ab7xK9');
    assert.deepEqual(b.destinations, []);
    b.doc.visibilityState = 'hidden';
    b.documentEvents.visibilitychange();
    works = true;
    b.doc.visibilityState = 'visible';
    b.documentEvents.visibilitychange();
    await tick();
    assert.deepEqual(b.destinations, ['https://mezfit.online/invite/Ab7xK9']);
  } finally { b.windowEvents.pagehide(); }
});

test('a failed probe hands fully populated VPN recovery content to the animation', async () => {
  const b = browser();
  let recovery;
  try {
    initializeAccessPage(b.doc, async () => { throw new TypeError('offline'); }, b.win, 4000, () => {
      recovery = {
        title: b.element('page-title').textContent,
        description: b.element('entry-description').textContent,
        retryHidden: b.element('retry').hidden,
        linkHidden: b.element('open-mezfit').hidden,
      };
    });
    await tick();
    assert.deepEqual(recovery, {
      title: 'Отключите VPN',
      description: 'Не удалось подключиться к Mezfit. Если включён VPN, попробуйте отключить его.',
      retryHidden: false,
      linkHidden: false,
    });
    assert.deepEqual(b.destinations, []);
  } finally { b.windowEvents.pagehide(); }
});

test('automatic polling retries after failure without a user gesture', async () => {
  const b = browser();
  let requests = 0;
  let navigated;
  const done = new Promise(resolve => { navigated = resolve; });
  b.win.location.replace = url => { b.destinations.push(url); navigated(); };
  const guard = setTimeout(navigated, 1000);
  try {
    initializeAccessPage(b.doc, async () => ++requests === 1 ? { status: 503 } : healthy(), b.win, 10);
    await done;
    assert.equal(requests, 2);
    assert.deepEqual(b.destinations, [MEZFIT_URL]);
  } finally {
    clearTimeout(guard);
    b.windowEvents.pagehide();
  }
});

test('manual retry is single-flight and pagehide cancels stale navigation', async () => {
  const b = browser();
  let requests = 0;
  let release;
  try {
    initializeAccessPage(b.doc, async () => {
      if (++requests === 1) return { status: 503 };
      return new Promise(resolve => { release = resolve; });
    }, b.win);
    await tick();
    b.element('retry').listeners.click();
    b.element('retry').listeners.click();
    assert.equal(requests, 2);
    assert.equal(b.element('retry').disabled, true);
    b.windowEvents.pagehide();
    release(healthy());
    await tick();
    assert.deepEqual(b.destinations, []);
  } finally { b.windowEvents.pagehide(); }
});

test('invalid invitation never automatically drops the context or probes the server', () => {
  const b = browser('?invite=../anything');
  let requests = 0;
  initializeAccessPage(b.doc, async () => { requests++; return healthy(); }, b.win);
  assert.equal(requests, 0);
  assert.equal(b.element('entry-panel').dataset.state, 'invalid');
  assert.deepEqual(b.destinations, []);
});

test('static page only links to Mezfit and does not collect credentials', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /href="https:\/\/mezfit\.online\/"/);
  assert.match(html, /id="retry"/);
  assert.match(html, /name="referrer" content="no-referrer"/);
  assert.doesNotMatch(html, /type="password"|<form|oauth\.telegram|googleapis|gtag|analytics|fetch\(/);
});
