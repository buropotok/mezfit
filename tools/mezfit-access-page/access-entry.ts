import { openLiquidEntry } from '../../src/ui/html-entry/liquidEntry';
import { initializeAccessPage } from './access.js';

const entry = document.getElementById('access-entry')!;
let opened = false;

initializeAccessPage(document, fetch, window, undefined, () => {
  if (opened) return;
  opened = true;
  void openLiquidEntry(entry);
});
