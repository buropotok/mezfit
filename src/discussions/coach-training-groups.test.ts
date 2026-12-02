import { describe, expect, it } from 'vitest';
import { discussionAnchorKey, discussionParents, type DiscussionAnchor } from '../../shared/discussion-anchor';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import { groupCoachTrainingDiscussions } from './coach-training-groups';
import { discussionWorkoutGroupKey } from '../data/cloud/discussion-workout-labels';
import { thread, message } from './discussion-fixture.test-support';

function row(id: string, anchor: DiscussionAnchor, realmId = 'pair', offset = 0, unread = 1): DiscussionInboxRow {
  const scope = { realmId, coachClientId: realmId };
  return {
    thread: { ...thread, ...scope, id, owner: realmId, anchor, anchorKey: discussionAnchorKey(scope, anchor),
      contextPath: discussionParents(anchor), derivedTitleSnapshot: id },
    contact: { relationshipId: realmId, userId: 'tg:2', telegramUserId: '2', displayName: 'Одинаковое имя' },
    latest: { ...message(id, id, 'tg:2', offset), threadId: id }, unread, hasAttachments: false,
  };
}

describe('coach training groups', () => {
  it('uses realm and typed workout identity, never title, date or reusable program identity', () => {
    const workout = { kind: 'occurrence', id: 'same' } as const;
    const exercise = { kind: 'occurrence', id: 'exercise' } as const;
    const exerciseRow = row('Жим', { kind: 'exercise', workout, exercise }, 'pair', 10, 3);
    const setRow = row('Подход', { kind: 'set', workout, exercise, set: { kind: 'occurrence', id: 'set' } }, 'pair', 11, 2);
    const root = row('Название тренировки', { kind: 'workout', workout }, 'pair', 1, 0);
    const secondRealm = row('Вторая пара', { kind: 'workout', workout }, 'other-pair', 12, 4);
    const session = row('Внеплановая', { kind: 'workout', workout: { kind: 'session', id: workout.id } }, 'pair', 8, 1);
    const legacy = row('История', { kind: 'workout', workout: { kind: 'legacy-session', id: workout.id } }, 'pair', 7, 0);
    const program = row('Программа', { kind: 'program', trainingPlanId: 'same' }, 'pair', 3, 5);
    const groups = groupCoachTrainingDiscussions([root, exerciseRow, setRow, secondRealm, session, legacy, program]);
    expect(groups.map(group => group.key)).toEqual(['other-pair', 'pair']);
    const [other, client] = groups;
    expect(other.unread).toBe(4);
    expect(client.unread).toBe(11);
    expect(client.workouts.map(group => group.workout.kind)).toEqual(['occurrence', 'session', 'legacy-session']);
    expect(client.workouts[0].rows).toEqual([setRow, exerciseRow, root]);
    expect(client.workouts[0].rootTitle).toBe('Название тренировки');
    expect(client.workouts[0].unread).toBe(5);
    expect(client.other).toEqual([program]);
    expect(client.workouts[0].key).toBe(discussionWorkoutGroupKey('pair', workout));
    expect(other.workouts[0].key).not.toBe(client.workouts[0].key);
    expect(groups.flatMap(group => group.rows)).toHaveLength(7);
  });

  it('does not render empty entity headers, but uses an available root title and keeps free and unread rows', () => {
    const workout = { kind: 'occurrence', id: 'workout' } as const;
    const root = { ...row('Корень', { kind: 'workout', workout }), latest: null, unread: 0 };
    const child = row('Упражнение', { kind: 'exercise', workout, exercise: { kind: 'occurrence', id: 'exercise' } });
    const empty = { ...row('Пустой', { kind: 'workout', workout: { kind: 'occurrence', id: 'other' } }, 'empty-pair'), latest: null, unread: 0 };
    const unread = { ...row('Непрочитанное', { kind: 'workout', workout: { kind: 'session', id: 'unread' } }), latest: null, unread: 2 };
    const freeId = 'free-discussion:00000000-0000-4000-8000-000000000001';
    const free = { ...row(freeId, { kind: 'free', threadId: freeId }), latest: null, unread: 0 };
    const groups = groupCoachTrainingDiscussions([root, child, empty, unread, free]);
    expect(groups).toHaveLength(1);
    expect(groups[0].rows).toHaveLength(3);
    expect(groups[0].workouts[0].rootTitle).toBe('Корень');
    expect(groups[0].workouts[0].rows).toEqual([child]);
    expect(groups[0].workouts[1].rows).toEqual([unread]);
    expect(groups[0].other).toEqual([free]);
    expect(groups[0].unread).toBe(3);
  });
});
