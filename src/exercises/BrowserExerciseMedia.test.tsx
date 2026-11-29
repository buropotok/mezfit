// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicExerciseMedia, exerciseImageUrl } from './PublicExerciseMedia';
import { ExerciseMedia } from '../ExerciseMedia';
import { resolveExerciseMediaReference } from '../data/exercises/browserExerciseMedia';

vi.mock('./FitnessProgramerProvider', () => ({
  useExerciseMediaBrowserMode: () => true,
  useLocalFitnessProgramerGif: () => null,
}));
vi.mock('../ui', () => ({
  Icon: () => <span />,
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

const revision = '7455efae41b330c265e7cd4b78dfa848e7ce5ebd';
const reference = '/api/exercise-media/gym_keeper_apk/0001?v=' + revision;
const yandex = 'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/exercises/base1/' + revision + '/0001.gif';
const row = { id: '0001', name: 'Press', name_ru: 'Жим',
  sourceSha256: '5ce3e6b15117e115a1e10ac31573eb85eea6bf284a72971e5ca1ee02572aa40c',
  gif_url: 'original.gif' };

afterEach(cleanup);

it('loads the catalogue GIF directly from Yandex without changing the snapshot reference', () => {
  expect(exerciseImageUrl(row)).toBe(reference);
  render(<PublicExerciseMedia row={row} variant="detail" />);
  expect(screen.getByRole('img', { name: 'Жим' }).getAttribute('src')).toBe(yandex);
});

it('also resolves an existing PLAN/FACT media reference on the browser read path', () => {
  render(<ExerciseMedia exercise={{ id: row.id, name: row.name, reference_source: null, reference_key: null }}
    sourceUrl={reference} variant="detail" />);
  expect(screen.getByRole('img').getAttribute('src')).toBe(yandex);
});

it('supports legacy unversioned public references and preserves the Mini App route', () => {
  expect(resolveExerciseMediaReference('/api/exercise-media/gym_keeper_apk/0001', true)).toBe(yandex);
  expect(resolveExerciseMediaReference(reference, false)).toBe(reference);
  expect(resolveExerciseMediaReference('/api/exercise-media/gym_keeper_apk/0001?v=' + 'a'.repeat(40), true)).toBeNull();
  expect(resolveExerciseMediaReference('/api/exercise-media/gym_keeper_apk/../invalid', true)).toBeNull();
  const personal = '/api/exercise-media/personal/11111111-1111-4111-8111-111111111111?v=' + 'a'.repeat(64);
  expect(resolveExerciseMediaReference(personal, true)).toBe(personal);
});
