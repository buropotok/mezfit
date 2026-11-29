import approvedMediaRelease from '../../../shared/approved-exercise-media.json';

const STORAGE = 'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/exercises/';
const BASE1_REFERENCE = /^\/api\/exercise-media\/gym_keeper_apk\/(\d{4})(?:\?v=([a-f0-9]{40}))?$/;

export const BASE2_YANDEX_MEDIA = STORAGE + 'base2/v1/';

/** Resolve at the read boundary, never persist a hosting-specific URL in PLAN/FACT. */
export function resolveExerciseMediaReference(reference: string | null, browserSession: boolean): string | null {
  if (!browserSession || !reference) return reference;
  const match = BASE1_REFERENCE.exec(reference);
  if (!match) return reference.startsWith('/api/exercise-media/gym_keeper_apk/') ? null : reference;
  const revision = approvedMediaRelease.datasetGitRevision;
  if (match[2] && match[2] !== revision) return null;
  return STORAGE + 'base1/' + revision + '/' + match[1] + '.gif';
}
