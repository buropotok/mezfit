import { liveQuery } from 'dexie';
import type { DiscussionWorkout } from '../../../shared/discussion-anchor';
import type { MezfitCloudDatabase } from './database';
import { WorkoutSchedulingRepository } from './workout-scheduling';
import { AdHocWorkoutRepository } from './adhoc-workouts';

export function discussionWorkoutGroupKey(realmId: string, workout: DiscussionWorkout): string {
  return JSON.stringify([realmId, workout.kind, workout.id]);
}

export type DiscussionWorkoutLabel = { name: string; date: string };
export type DiscussionWorkoutTarget = { realmId: string; workout: DiscussionWorkout };

/** Read the existing authorized calendar/execution projections only for visible
 * group headers. No thread writes, persistence, or inferred workout dates. */
export function observeCoachDiscussionWorkoutLabels(db: MezfitCloudDatabase, actor: string,
  targets: readonly DiscussionWorkoutTarget[],
  next: (labels: ReadonlyMap<string, DiscussionWorkoutLabel>) => void,
  error: (reason: unknown) => void): { unsubscribe(): void } {
  return liveQuery(async () => {
    const labels = new Map<string, DiscussionWorkoutLabel>();
    const occurrenceKeys = new Set(targets.filter(target => target.workout.kind === 'occurrence')
      .map(target => discussionWorkoutGroupKey(target.realmId, target.workout)));
    if (occurrenceKeys.size > 0) {
      const occurrences = await new WorkoutSchedulingRepository(db, actor).listWorkspace(true);
      for (const row of occurrences) {
        if (row.entryKind === 'personal_event') continue;
        const key = discussionWorkoutGroupKey(row.realmId, { kind: 'occurrence', id: row.id });
        if (occurrenceKeys.has(key)) labels.set(key, { name: row.plan.name, date: row.startsAtUtc });
      }
    }
    const missing = targets.filter(target => target.workout.kind !== 'legacy-session'
      && !labels.has(discussionWorkoutGroupKey(target.realmId, target.workout)));
    if (!missing.length) return labels;
    const repository = new AdHocWorkoutRepository(db, actor);
    for (const { realmId, workout } of missing) {
      const row = workout.kind === 'occurrence'
        ? await repository.getOccurrenceSession(workout.id)
        : await repository.getRow(workout.id);
      if (!row || row.realmId !== realmId) continue;
      if (workout.kind === 'occurrence' ? row.occurrenceId !== workout.id : row.occurrenceId !== undefined) continue;
      labels.set(discussionWorkoutGroupKey(realmId, workout), { name: row.name, date: row.startedAt });
    }
    return labels;
  }).subscribe({ next, error });
}
