import { useState } from 'react';
import { Range } from 'konsta/react';
import { Text } from '../ui';
import {
  getVideoHardwareAccelerationPreference, setVideoHardwareAccelerationPreference,
} from '../media/videoHardwareAccelerationPreference';

export function VideoHardwareAccelerationControl() {
  const [mode, setMode] = useState(getVideoHardwareAccelerationPreference);
  const [saveError, setSaveError] = useState(false);
  const preferHardware = mode === 'prefer-hardware';

  return (
    <div className="settings-page__glass-field">
      <label htmlFor="video-hardware-acceleration-preference">
        <Text variant="body">
          Аппаратное ускорение видео: {preferHardware ? 'Предпочитать аппаратное' : 'Авто'}
        </Text>
      </label>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <Text variant="caption" tone="muted">Авто</Text>
        <Text variant="caption" tone="muted">Предпочитать аппаратное</Text>
      </div>
      <Range
        inputId="video-hardware-acceleration-preference"
        min={0}
        max={1}
        step={1}
        value={preferHardware ? 1 : 0}
        onChange={event => {
          const next = event.target.value === '1' ? 'prefer-hardware' : 'no-preference';
          if (setVideoHardwareAccelerationPreference(next)) {
            setMode(next);
            setSaveError(false);
          } else {
            setSaveError(true);
          }
        }}
      />
      <Text variant="footnote" tone="muted">
        Действует на этом устройстве при сжатии обычных видео в чате. Способ обработки выбирает браузер.
      </Text>
      {saveError && <Text variant="footnote" role="alert">Не удалось сохранить режим на устройстве.</Text>}
    </div>
  );
}
