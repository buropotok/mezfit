import type { PasswordBrowserIdentity } from './auth/browserSession';
import { webInviteToken } from './invite/webInviteUrl';
import { getBootRuntime } from './bootDiagnostics';
import { applyFontFamily, loadBrowserFontFamily } from './fontFamilySettings';
import { applyTypographySettings, loadBrowserTypographySettings } from './typographySettings';

async function start() {
  if (!document.documentElement.hasAttribute('data-browser-entry')) {
    await import('./main');
    return;
  }

  const boot = getBootRuntime();
  boot?.mark('browser-entry');
  applyTypographySettings(loadBrowserTypographySettings());
  applyFontFamily(loadBrowserFontFamily());
  const entry = document.getElementById('browser-entry')!;
  boot?.pauseWatchdog?.();
  let identity: PasswordBrowserIdentity;
  if (window.location.pathname === '/invite' || window.location.pathname.startsWith('/invite/')) {
    const token = webInviteToken(window.location);
    if (token && window.location.pathname !== '/invite') history.replaceState(null, '', '/invite#' + token);
    const { openWebInvitation } = await import('./invite/WebInviteEntry');
    identity = await openWebInvitation(entry, token);
  } else {
    const { openBrowserEntry } = await import('./auth/browserEntry');
    identity = await openBrowserEntry(entry);
  }
  boot?.mark('main-module-requested');
  boot?.resumeWatchdog?.();
  const { startMezfit } = await import('./main');
  await startMezfit(identity);
}

void start();
