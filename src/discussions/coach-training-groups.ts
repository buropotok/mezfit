import type { DiscussionWorkout } from '../../shared/discussion-anchor';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import { sortDiscussionFeed } from './feed-presentation';

export function discussionWorkoutGroupKey(realmId: string, workout: DiscussionWorkout): string {
  return JSON.stringify([realmId, workout.kind, workout.id]);
}

export type WorkoutDiscussionGroup = {
  key: string;
  workout: DiscussionWorkout;
  rows: DiscussionInboxRow[];
  unread: number;
  rootTitle?: string;
};

export type ClientDiscussionGroup = {
  key: string;
  contact: DiscussionInboxRow['contact'];
  rows: DiscussionInboxRow[];
  workouts: WorkoutDiscussionGroup[];
  other: DiscussionInboxRow[];
  unread: number;
};

export function isWorkoutDiscussion(row: DiscussionInboxRow): boolean {
  const { kind } = row.thread.anchor;
  return kind === 'workout' || kind === 'exercise' || kind === 'set';
}

/** Group only the already authorized, category- and filter-scoped feed.
 * Never infer identity from names, dates, source program IDs or contact names.
 * Sort by the most recent visible message; every row belongs to one group. */
export function groupCoachTrainingDiscussions(rows: readonly DiscussionInboxRow[],
  availableRows: readonly DiscussionInboxRow[] = rows): ClientDiscussionGroup[] {
  const rootTitles = new Map<string, string>();
  for (const row of availableRows) {
    const { anchor, realmId } = row.thread;
    if (anchor.kind === 'workout') rootTitles.set(discussionWorkoutGroupKey(realmId, anchor.workout), row.thread.derivedTitleSnapshot);
  }
  const clients = new Map<string, ClientDiscussionGroup>();
  const workouts = new Map<string, WorkoutDiscussionGroup>();
  for (const row of sortDiscussionFeed(rows)) {
    // Entity headers are created on opening a sheet, even without sending.
    // Keep an unread row in the exceptional case that its preview is missing.
    if (row.thread.anchor.kind !== 'free' && !row.latest && row.unread === 0) continue;
    const { realmId, anchor } = row.thread;
    let client = clients.get(realmId);
    if (!client) {
      client = { key: realmId, contact: row.contact, rows: [], workouts: [], other: [], unread: 0 };
      clients.set(realmId, client);
    }
    client.rows.push(row);
    client.unread += row.unread;
    if (anchor.kind === 'program' || anchor.kind === 'free') {
      client.other.push(row);
      continue;
    }
    const key = discussionWorkoutGroupKey(realmId, anchor.workout);
    let workout = workouts.get(key);
    if (!workout) {
      workout = { key, workout: anchor.workout, rows: [], unread: 0, rootTitle: rootTitles.get(key) };
      workouts.set(key, workout);
      client.workouts.push(workout);
    }
    workout.rows.push(row);
    workout.unread += row.unread;
  }
  return [...clients.values()];
}
