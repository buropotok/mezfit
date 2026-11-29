import { expect, it } from 'vitest';
import { initialExerciseMediaUrls } from './PublicExerciseMediaPrefetch';
import type { PublicExerciseRow } from '../data/exercises/publicExerciseTypes';

it('warms direct Yandex GIF URLs only for the browser session', () => {
  const row = { id: '0001', category: 'chest', gif_url: 'videos/0001.gif',
    sourceSha256: '5ce3e6b15117e115a1e10ac31573eb85eea6bf284a72971e5ca1ee02572aa40c' } as PublicExerciseRow;
  const revision = '7455efae41b330c265e7cd4b78dfa848e7ce5ebd';
  expect(initialExerciseMediaUrls([row], 1, true)).toEqual([
    'https://storage.yandexcloud.net/mezfit-comm-poc-20261106/exercises/base1/' + revision + '/0001.gif',
  ]);
  expect(initialExerciseMediaUrls([row])).toEqual(['/api/exercise-media/gym_keeper_apk/0001?v=' + revision]);
});
