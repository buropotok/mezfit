import { useEffect, useMemo, useState } from 'react';
import type { MezfitCloudDatabase } from '../data/cloud/database';
import { observeCoachDiscussionWorkoutLabels, type DiscussionWorkoutLabel } from '../data/cloud/discussion-workout-labels';

const EMPTY_LABELS: ReadonlyMap<string, DiscussionWorkoutLabel> = new Map();

export function useCoachDiscussionWorkoutLabels(db: MezfitCloudDatabase | undefined,
  actor: string | undefined, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const scope = useMemo(() => enabled && db && actor ? { db, actor } : null,
    [enabled, db, actor, revision]);
  const [snapshot, setSnapshot] = useState<{
    scope: NonNullable<typeof scope>;
    labels: ReadonlyMap<string, DiscussionWorkoutLabel>;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const fail = () => { if (active) setSnapshot({ scope, labels: EMPTY_LABELS, failed: true }); };
    try {
      const subscription = observeCoachDiscussionWorkoutLabels(scope.db, scope.actor,
        labels => { if (active) setSnapshot({ scope, labels, failed: false }); }, fail);
      return () => { active = false; subscription.unsubscribe(); };
    } catch {
      fail();
      active = false;
    }
  }, [scope]);
  const current = snapshot?.scope === scope ? snapshot : null;
  return { labels: current?.labels ?? EMPTY_LABELS, failed: current?.failed ?? false,
    retry: () => setRevision(value => value + 1) };
}
