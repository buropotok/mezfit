import { openLiquidEntry } from '../../src/ui/html-entry/liquidEntry';
import { initializeAccessPage } from './access.js';

const entry = document.getElementById('access-entry')!;
let opened = false;

initializeAccessPage(document, fetch, window, undefined, () => {
  if (opened) return;
  opened = true;
  // Lay out the recovery content and the source circle before the first frame.
  window.requestAnimationFrame(() => { void openLiquidEntry(entry); });
});
