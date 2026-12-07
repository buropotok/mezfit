export const BROWSER_PIN_PATTERN = '[0-9]{4}';
export const BROWSER_PIN_LENGTH = 4;
export const BROWSER_PIN_ERROR = 'Введите PIN-код из четырёх цифр.';
export const BROWSER_PIN_MISMATCH = 'PIN-коды не совпадают.';

const pinPattern = new RegExp(`^${BROWSER_PIN_PATTERN}$`);

export function isBrowserPin(value: string): boolean {
  return value.length === BROWSER_PIN_LENGTH && pinPattern.test(value);
}

export function normalizeBrowserPin(value: string): string {
  return value.replace(/[^0-9]/g, '').slice(0, BROWSER_PIN_LENGTH);
}
