import { useId } from 'react';
import { Text, TextInput } from '../ui';
import { BROWSER_PIN_LENGTH, BROWSER_PIN_PATTERN, normalizeBrowserPin } from './browserPin';
import './browserPin.css';

export function BrowserPinField({ label, name, value, onChange, autoComplete, disabled }: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  disabled: boolean;
}) {
  const inputId = useId();
  return <div className="browser-pin">
    <label htmlFor={inputId}><Text variant="footnote">{label}</Text></label>
    <div className="browser-pin__control" data-length={value.length}>
      <div className="browser-pin__cells" aria-hidden="true">
        <span /><span /><span /><span />
      </div>
      <div className="browser-pin__input">
        <TextInput id={inputId} name={name} type="password" inputMode="numeric" autoComplete={autoComplete}
          maxLength={BROWSER_PIN_LENGTH} pattern={BROWSER_PIN_PATTERN} required disabled={disabled}
          value={value} onChange={event => onChange(normalizeBrowserPin(event.target.value))} />
      </div>
    </div>
  </div>;
}
