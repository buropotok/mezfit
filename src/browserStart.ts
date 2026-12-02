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
  const { openBrowserEntry } = await import('./auth/browserEntry');
  boot?.pauseWatchdog?.();
  const identity = await openBrowserEntry(entry);
  boot?.mark('main-module-requested');
  boot?.resumeWatchdog?.();
  const { startMezfit } = await import('./main');
  await startMezfit(identity);
}

void start();
