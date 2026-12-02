import { liveQuery } from 'dexie';
import type { DiscussionWorkout } from '../../../shared/discussion-anchor';
import type { MezfitCloudDatabase } from './database';
import { WorkoutSchedulingRepository } from './workout-scheduling';
import { AdHocWorkoutRepository } from './adhoc-workouts';

export function discussionWorkoutGroupKey(realmId: string, workout: DiscussionWorkout): string {
  return JSON.stringify([realmId, workout.kind, workout.id]);
}

export type DiscussionWorkoutLabel = { name: string; date: string };

/** Read the existing authorized calendar/execution projections. No thread writes,
 * no extra persistence, and no guessing a workout date from a message timestamp. */
export function observeCoachDiscussionWorkoutLabels(db: MezfitCloudDatabase, actor: string,
  next: (labels: ReadonlyMap<string, DiscussionWorkoutLabel>) => void,
  error: (reason: unknown) => void): { unsubscribe(): void } {
  return liveQuery(async () => {
    const labels = new Map<string, DiscussionWorkoutLabel>();
    const occurrences = await new WorkoutSchedulingRepository(db, actor).listWorkspace(true);
    for (const row of occurrences) {
      if (row.entryKind === 'personal_event') continue;
      labels.set(discussionWorkoutGroupKey(row.realmId, { kind: 'occurrence', id: row.id }),
        { name: row.plan.name, date: row.startsAtUtc });
    }
    const sessions = await new AdHocWorkoutRepository(db, actor).listForCalendar();
    for (const row of sessions) {
      const workout: DiscussionWorkout = row.occurrenceId
        ? { kind: 'occurrence', id: row.occurrenceId } : { kind: 'session', id: row.id };
      const key = discussionWorkoutGroupKey(row.realmId, workout);
      // The scheduled date/title wins when the calendar row is still available.
      if (!labels.has(key)) labels.set(key, { name: row.name, date: row.startedAt });
    }
    return labels;
  }).subscribe({ next, error });
}
