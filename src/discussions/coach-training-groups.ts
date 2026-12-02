import type { DiscussionWorkout } from '../../shared/discussion-anchor';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import { discussionWorkoutGroupKey } from '../data/cloud/discussion-workout-labels';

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
  // The provider already owns the canonical tie order. A stable activity sort
  // preserves that order instead of changing which rows fall on a page boundary.
  const ordered = [...rows].sort((a, b) => (b.latest?.createdAt ?? '').localeCompare(a.latest?.createdAt ?? ''));
  for (const row of ordered) {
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
