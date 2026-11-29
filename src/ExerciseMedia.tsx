import { fitnessProgramerGifFromReference } from './data/exercises/fitnessProgramerCatalogue';
import { useExerciseMediaBrowserMode, useLocalFitnessProgramerGif } from './exercises/FitnessProgramerProvider';
import { resolveExerciseMediaReference } from './data/exercises/browserExerciseMedia';
import { useEffect, useState, type CSSProperties } from 'react';
import type { ExerciseDefinition } from './api';
import { exerciseDisplayName } from './exerciseLocalization';
import { gymKeeperIcons } from './gymKeeperIcons';

export type ExerciseMediaSource = Pick<ExerciseDefinition, 'name' | 'reference_source' | 'reference_key'> & { id: string | number };

export type ExerciseMediaVariant = 'thumbnail' | 'detail' | 'editor';

function iconStyle(url: string): CSSProperties {
  return { '--exercise-action-icon': url } as CSSProperties;
}

export function exerciseMediaUrl(exercise: Pick<ExerciseDefinition, 'reference_source' | 'reference_key'>): string | null {
  if (exercise.reference_source !== 'github_exercises_dataset' || !exercise.reference_key) return null;
  return `/api/exercise-media/gym_keeper_apk/${encodeURIComponent(exercise.reference_key)}`;
}

export function ExerciseMedia({
  exercise,
  variant = 'thumbnail',
  layout = 'default',
  decorative = variant !== 'detail',
  sourceUrl,
}: {
  exercise: ExerciseMediaSource;
  sourceUrl?: string | null;
  variant?: ExerciseMediaVariant;
  layout?: 'default' | 'square';
  decorative?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const reference = sourceUrl ?? exerciseMediaUrl(exercise);
  const gifId = fitnessProgramerGifFromReference(reference);
  const localGif = useLocalFitnessProgramerGif(gifId);
  const browserSession = useExerciseMediaBrowserMode();
  const mediaUrl = gifId ? localGif : resolveExerciseMediaReference(reference, browserSession);

  useEffect(() => {
    setFailed(false);
  }, [exercise.id, mediaUrl]);

  if (mediaUrl && !failed) {
    return (
      <img
        className={`exercise-media-image exercise-media-image-${variant}${variant === 'detail' && layout === 'square' ? ' exercise-media-image-detail--square' : ''}`}
        src={mediaUrl}
        alt={decorative ? '' : exerciseDisplayName(exercise)}
        loading={variant === 'detail' ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span
      className={`exercise-action-icon exercise-media-icon exercise-media-fallback exercise-media-fallback-${variant}`}
      style={iconStyle(gymKeeperIcons.exercises)}
      aria-hidden="true"
    />
  );
}
