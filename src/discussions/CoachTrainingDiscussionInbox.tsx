import { useCallback, useRef, type ReactNode } from 'react';
import { Button } from 'konsta/react';
import { CloudContactAvatar } from '../contacts/CloudContactAvatar';
import { Avatar, Badge, Icon, List, ListItem, Text } from '../ui';
import type { DiscussionWorkoutLabel } from '../data/cloud/discussion-workout-labels';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import { discussionAvatarFlightKey, type AvatarFlightOrigin } from '../navigation/DiscussionAvatarFlightContext';
import type { ClientDiscussionGroup, WorkoutDiscussionGroup } from './coach-training-groups';
import { discussionDateLabel, discussionLocalDate } from './feed-presentation';

type Props = {
  role: 'coach' | 'client';
  groups: readonly ClientDiscussionGroup[];
  relationshipId?: string;
  limit: number;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  labels: ReadonlyMap<string, DiscussionWorkoutLabel>;
  clientLimits: ReadonlyMap<string, number>;
  onMoreClient: (key: string) => void;
  renderRow: (row: DiscussionInboxRow, onOpen: () => void) => ReactNode;
  onOpen: (row: DiscussionInboxRow, origin: AvatarFlightOrigin | null, src?: string) => void;
  onAvatarSourceChange: (realmId: string, src: string | undefined) => void;
  hiddenAvatarKey?: string;
  workspaceAvatarSrc?: string;
};

function GroupIndicators({ unread, open }: { unread: number; open: boolean }) {
  return <span className="discussion-inbox__indicators">
    {unread > 0 ? <Badge color="blue" textVariant="caption" aria-label={`Непрочитанных в группе: ${unread}`}>{unread}</Badge> : null}
    <span className="discussion-inbox__group-chevron" data-expanded={open}>
      <Icon name="chevron-right" />
    </span>
  </span>;
}

type RenderLeaf = (row: DiscussionInboxRow) => ReactNode;

function WorkoutGroup({ group, labels, expanded, onToggle, renderRow }: {
  group: WorkoutDiscussionGroup;
  renderRow: RenderLeaf;
} & Pick<Props, 'labels' | 'expanded' | 'onToggle'>) {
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
    {open ? <div className="discussion-inbox__nested discussion-inbox__workout-branch"><List divider="full">{group.rows.map(renderRow)}</List></div> : null}
  </section>;
}

function ClientContents({ group, limit, labels, expanded, onToggle, renderRow, onMore }: {
  group: ClientDiscussionGroup;
  limit?: number;
  onMore?: () => void;
  renderRow: RenderLeaf;
} & Pick<Props, 'labels' | 'expanded' | 'onToggle'>) {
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

/** Header owns the single displayed contact avatar and exposes only its own
 * geometry. Every leaf retains its exact conversation transition key. */
function ClientGroup({ group, role, expanded, onToggle, labels, clientLimits, onMoreClient, renderRow, onOpen, onAvatarSourceChange, hiddenAvatarKey }: {
  group: ClientDiscussionGroup;
} & Omit<Props, 'groups' | 'relationshipId' | 'limit' | 'workspaceAvatarSrc'>) {
  const avatarRef = useRef<HTMLSpanElement>(null);
  const avatarSrc = useRef<string | undefined>(undefined);
  const onSourceChange = useCallback((src: string | undefined) => {
    avatarSrc.current = src;
    onAvatarSourceChange(group.key, src);
  }, [group.key, onAvatarSourceChange]);
  const key = 'client:' + group.key;
  const open = expanded.has(key);
  const personal = group.rows[0]?.thread.coachClientId === null;
  const name = group.contact?.displayName ?? (personal ? 'Личные обсуждения'
    : role === 'coach' ? 'Клиент недоступен' : 'Тренер недоступен');
  const groupLabel = role === 'coach' ? `Обсуждения клиента: ${name}`
    : personal ? name : `Обсуждения тренера: ${name}`;
  const hideAvatar = hiddenAvatarKey !== undefined && group.rows.some(row =>
    discussionAvatarFlightKey(row.thread.realmId, row.thread.anchorKey) === hiddenAvatarKey);
  const openRow = (row: DiscussionInboxRow) => {
    const rect = avatarRef.current?.getBoundingClientRect();
    const avatar = { name: group.contact?.displayName ?? 'Вы', src: avatarSrc.current };
    const origin = rect && rect.width > 0 && rect.height > 0 ? {
      key: discussionAvatarFlightKey(row.thread.realmId, row.thread.anchorKey), avatar,
      source: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    } : null;
    onOpen(row, origin, avatar.src);
  };
  return <section className="discussion-inbox__group">
    <List divider="full"><ListItem
      leading={<span ref={avatarRef} className="discussion-inbox__avatar-source"
        style={hideAvatar ? { visibility: 'hidden' } : undefined}>
        {group.contact ? <CloudContactAvatar contact={group.contact} onSourceChange={onSourceChange} /> : <Avatar name="Вы" />}
      </span>}
      title={<Text>{name}</Text>}
      subtitle={<Text variant="footnote">Тренировок: {group.workouts.length} · Обсуждений: {group.rows.length}</Text>}
      trailing={<GroupIndicators unread={group.unread} open={open} />}
      aria-label={groupLabel} aria-expanded={open}
      onClick={() => onToggle(key)} /></List>
    {open ? <div className="discussion-inbox__nested"><ClientContents group={group} limit={clientLimits.get(group.key) ?? 50}
      onMore={() => onMoreClient(group.key)} labels={labels} expanded={expanded} onToggle={onToggle}
      renderRow={row => renderRow(row, () => openRow(row))} /></div> : null}
  </section>;
}

export function CoachTrainingDiscussionInbox({ groups, relationshipId, limit, workspaceAvatarSrc, ...props }: Props) {
  if (relationshipId) {
    const group = groups.find(item => item.key === relationshipId);
    // The client workspace already shows this contact in Navbar; do not
    // manufacture another avatar or a flight from an unrelated leaf.
    return group ? <ClientContents group={group} limit={limit} labels={props.labels}
      expanded={props.expanded} onToggle={props.onToggle}
      renderRow={row => props.renderRow(row, () => props.onOpen(row, null, workspaceAvatarSrc))} /> : null;
  }
  return <>{groups.slice(0, limit).map(group => <ClientGroup key={group.key} group={group} {...props} />)}</>;
}
