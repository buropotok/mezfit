import type { ReactNode } from 'react';
import { Button } from 'konsta/react';
import { CloudContactAvatar } from '../contacts/CloudContactAvatar';
import { Avatar, Badge, Icon, List, ListItem, Text } from '../ui';
import type { DiscussionWorkoutLabel } from '../data/cloud/discussion-workout-labels';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import type { ClientDiscussionGroup, WorkoutDiscussionGroup } from './coach-training-groups';
import { discussionDateLabel, discussionLocalDate } from './feed-presentation';

type Props = {
  groups: readonly ClientDiscussionGroup[];
  relationshipId?: string;
  limit: number;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  labels: ReadonlyMap<string, DiscussionWorkoutLabel>;
  clientLimits: ReadonlyMap<string, number>;
  onMoreClient: (key: string) => void;
  renderRow: (row: DiscussionInboxRow) => ReactNode;
};

function GroupIndicators({ unread, open }: { unread: number; open: boolean }) {
  return <span className="discussion-inbox__indicators">
    {unread > 0 ? <Badge color="blue" textVariant="caption" aria-label={`Непрочитанных в группе: ${unread}`}>{unread}</Badge> : null}
    <span className="discussion-inbox__group-chevron" data-expanded={open}>
      <Icon name="chevron-right" />
    </span>
  </span>;
}

function WorkoutGroup({ group, labels, expanded, onToggle, renderRow }: {
  group: WorkoutDiscussionGroup;
} & Pick<Props, 'labels' | 'expanded' | 'onToggle' | 'renderRow'>) {
  const key = 'workout:' + group.key;
  const open = expanded.has(key);
  const label = labels.get(group.key);
  const title = label?.name || group.rootTitle || 'Тренировка';
  const date = label ? discussionDateLabel(discussionLocalDate(label.date)) : null;
  const latestContext = group.rows[0]?.thread.derivedTitleSnapshot;
  return <section className="discussion-inbox__group">
    <List divider="full"><ListItem
      leading={<span className="discussion-inbox__group-icon"><Icon name="barbell" /></span>}
      title={<Text className="discussion-inbox__ellipsis">{title}</Text>}
      subtitle={<span className="discussion-inbox__copy">
        <Text variant="footnote">{date ? date + ' · ' : ''}Обсуждений: {group.rows.length}</Text>
        {!label && !group.rootTitle && latestContext ? <Text variant="caption" className="discussion-inbox__ellipsis">{latestContext}</Text> : null}
      </span>}
      trailing={<GroupIndicators unread={group.unread} open={open} />}
      aria-label={`Тренировка: ${title}${date ? ', ' + date : !group.rootTitle && latestContext ? ', ' + latestContext : ''}`}
      aria-expanded={open} onClick={() => onToggle(key)} /></List>
    {open ? <div className="discussion-inbox__nested"><List divider="full">{group.rows.map(renderRow)}</List></div> : null}
  </section>;
}

function ClientContents({ group, limit, labels, expanded, onToggle, renderRow, onMore }: {
  group: ClientDiscussionGroup;
  limit?: number;
  onMore?: () => void;
} & Pick<Props, 'labels' | 'expanded' | 'onToggle' | 'renderRow'>) {
  const workouts = limit === undefined ? group.workouts : group.workouts.slice(0, limit);
  const other = limit === undefined ? group.other : group.other.slice(0, Math.max(0, limit - workouts.length));
  return <>
    {workouts.map(workout => <WorkoutGroup key={workout.key} group={workout} labels={labels}
      expanded={expanded} onToggle={onToggle} renderRow={renderRow} />)}
    {other.length > 0 ? <section className="discussion-inbox__group">
      <Text variant="footnote">Программы и другие обсуждения</Text>
      <List divider="full">{other.map(renderRow)}</List>
    </section> : null}
    {onMore && workouts.length + other.length < group.workouts.length + group.other.length
      ? <Button rounded tonal onClick={onMore}><Text>Показать ещё</Text></Button> : null}
  </>;
}

/** Client and workout headers are presentation only. Leaf rows keep the original
 * chat, avatar-flight, category and exact-entity actions. */
export function CoachTrainingDiscussionInbox({ groups, relationshipId, limit, expanded, onToggle, labels, clientLimits, onMoreClient, renderRow }: Props) {
  const contents = { labels, expanded, onToggle, renderRow };
  if (relationshipId) {
    const group = groups.find(item => item.key === relationshipId);
    return group ? <ClientContents group={group} limit={limit} {...contents} /> : null;
  }
  return <>{groups.slice(0, limit).map(group => {
    const key = 'client:' + group.key;
    const open = expanded.has(key);
    const name = group.contact?.displayName ?? (group.rows[0]?.thread.coachClientId === null ? 'Личные обсуждения' : 'Клиент недоступен');
    return <section key={group.key} className="discussion-inbox__group">
      <List divider="full"><ListItem
        leading={group.contact ? <CloudContactAvatar contact={group.contact} /> : <Avatar name="Вы" />}
        title={<Text>{name}</Text>}
        subtitle={<Text variant="footnote">Тренировок: {group.workouts.length} · Обсуждений: {group.rows.length}</Text>}
        trailing={<GroupIndicators unread={group.unread} open={open} />}
        aria-label={`Обсуждения клиента: ${name}`} aria-expanded={open}
        onClick={() => onToggle(key)} /></List>
      {open ? <div className="discussion-inbox__nested"><ClientContents group={group} limit={clientLimits.get(group.key) ?? 50}
        onMore={() => onMoreClient(group.key)} {...contents} /></div> : null}
    </section>;
  })}</>;
}
