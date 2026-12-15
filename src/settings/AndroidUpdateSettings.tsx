import { useEffect, useState } from 'react';
import { Button, GlassSurface, Text } from '../ui';
import { checkAndroidUpdate, installAndroidUpdate } from '../platform/android-update';

export function AndroidUpdateSettings({ glassBlur }: { glassBlur: number }) {
  const [versionCode, setVersionCode] = useState<number | null>(null);
  const [installing, setInstalling] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    checkAndroidUpdate().then(
      (version) => { if (active) setVersionCode(version); },
      () => {},
    );
    return () => { active = false; };
  }, []);

  if (versionCode === null) return null;

  async function update() {
    if (installing) return;
    setInstalling(true);
    setMessage(null);
    try {
      const { status } = await installAndroidUpdate();
      if (status === 'current') setVersionCode(null);
      if (status === 'permission-required') {
        setMessage({ text: 'Разрешите установку из Mezfit в настройках Android, затем нажмите «Обновить» ещё раз.' });
      }
    } catch {
      setMessage({ text: 'Не удалось подготовить обновление. Попробуйте ещё раз.', error: true });
    } finally {
      setInstalling(false);
    }
  }

  return (
    <GlassSurface component="section" wrapContent={false} preset="modalTuned" optics={false} blur={glassBlur} shape={{ radius: 16 }} className="settings-page__section">
      <Text variant="title">Обновление Mezfit</Text>
      <Text variant="footnote" tone="muted">Доступна сборка {versionCode}.</Text>
      {message && <Text variant="footnote" role={message.error ? 'alert' : 'status'}>{message.text}</Text>}
      <span className="settings-page__action">
        <Button onClick={update} disabled={installing}>{installing ? 'Скачиваем…' : 'Обновить'}</Button>
      </span>
    </GlassSurface>
  );
}
