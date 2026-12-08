// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discussionAnchorKey, discussionParents, type DiscussionAnchor } from '../../shared/discussion-anchor';
import type { NavigationContext } from '../NavigationShell';
import { projectDexieSyncState } from '../data/cloud/sync-status';
import { DiscussionsPage, DiscussionInboxList } from './DiscussionsPage';
import type { DiscussionInboxRow } from './DiscussionsProvider';
import type { DiscussionThread } from '../data/cloud/discussion-contracts';
import type { DiscussionOrganizationSnapshot } from '../data/cloud/discussion-organization';
import type { LiquidGlassTextOnlyProps } from '../ui/LiquidGlassTextOnly';
import type { LiquidPopoverProps } from '../ui';
import { DiscussionAvatarFlightContext, discussionAvatarFlightKey } from '../navigation/DiscussionAvatarFlightContext';
import { thread, message } from './discussion-fixture.test-support';

const state = vi.hoisted(() => ({ db: {}, rows: [] as DiscussionInboxRow[], ensure: vi.fn(), getThread: vi.fn(), cloudStatus: 'ready', syncStatus: 'local' }));
vi.mock('./DiscussionsProvider', () => ({ useDiscussions: () => ({ rows: state.rows, unread: 0, loading: false, error: '', retry: vi.fn() }) }));
vi.mock('../data/cloud/discussion-workout-labels', async importOriginal => {
  const actual = await importOriginal<typeof import('../data/cloud/discussion-workout-labels')>();
  return { ...actual, observeCoachDiscussionWorkoutLabels: (_db: unknown, _actor: string, _targets: readonly unknown[],
    next: (labels: ReadonlyMap<string, { name: string; date: string }>) => void) => {
    next(new Map([[actual.discussionWorkoutGroupKey('pair', { kind: 'occurrence', id: 'workout-a' }),
      { name: 'Грудь', date: new Date(2026, 10, 7, 10).toISOString() }]]));
    return { unsubscribe: vi.fn() };
  } };
});

vi.mock('../data/cloud/discussion-organization', async importOriginal => ({
  ...await importOriginal<typeof import('../data/cloud/discussion-organization')>(),
  DiscussionOrganizationRepository: class {
    observe(threads: readonly DiscussionThread[], next: (value: DiscussionOrganizationSnapshot) => void) {
      // These inbox tests exercise navigation/feed behavior; classification
      // precedence and delayed snapshots have their own domain/category tests.
      next({ categories: [], diagnostics: [], threads: threads.map(thread => ({
        thread, category: thread.anchor.kind === 'free' ? 'uncategorized' : 'training',
        ownAssignment: null, peerCategorized: false, diagnostics: [],
      })) });
      return { unsubscribe: vi.fn() };
    }
  },
}));
vi.mock('../ui/LiquidGlassTextOnly', () => ({
  LiquidGlassTextOnly: ({ tabs, value, onValueChange, actionTab, hidden }: LiquidGlassTextOnlyProps) =>
    <div role="tablist" hidden={hidden}>
      {tabs.map(tab => <button key={tab.value} role="tab" aria-selected={value === tab.value}
        onClick={() => onValueChange(tab.value)}>{tab.label}</button>)}
      {actionTab ? <button aria-label={actionTab.ariaLabel} onClick={actionTab.onClick}>{actionTab.label}</button> : null}
    </div>,
}));

vi.mock('../navigation/NavigationSurfaceContext', () => ({ useNavigationSurfaceContext: () => null }));
vi.mock('../data/cloud/CloudConnectionsProvider', () => ({ useCloudConnections: () => ({ db: state.db, actorUserId: 'tg:11',
  clients: [peer('pair', 'Анна'), peer('other-pair', 'Ольга')],
  coaches: [peer('pair', 'Анна'), peer('other-pair', 'Ольга')], status: state.cloudStatus, syncStatus: state.syncStatus }) }));
vi.mock('../contacts/CloudContactAvatar', () => ({ CloudContactAvatar: ({ contact, onSourceChange }: {
  contact: { displayName: string }; onSourceChange?: (src: string) => void;
}) => {
  useEffect(() => { onSourceChange?.('test-avatar:' + contact.displayName); }, [contact.displayName, onSourceChange]);
  return <span>{contact.displayName}</span>;
} }));
vi.mock('../data/cloud/discussions', () => ({ DiscussionRepository: class { ensureEntityThread = state.ensure; getThread = state.getThread; } }));
vi.mock('./DiscussionSheet', () => ({ DiscussionSheet: ({ threadId, onClose, onNavigationContextChange }: {
  threadId: string; onClose: () => void; onNavigationContextChange: (value: NavigationContext | null) => void;
}) => {
  useEffect(() => { onNavigationContextChange({ level: 2, title: 'Чат', onBack: onClose }); }, [onClose, onNavigationContextChange]);
  return <div role="dialog" aria-label={threadId}><button onClick={onClose}>Закрыть диалог</button></div>;
} }));
vi.mock('./DiscussionEntity', () => ({ DiscussionEntity: ({ thread, onBack }: { thread: { id: string }; onBack: () => void }) =>
  <div>Сущность {thread.id}<button onClick={onBack}>Назад в список</button></div> }));
vi.mock('../ui', async importOriginal => {
  const actual = await importOriginal<typeof import('../ui')>();
  return { ...actual,
    MezfitBottomSheet: ({ opened, children }: { opened: boolean; children: import('react').ReactNode }) => opened ? <div>{children}</div> : null,
    GlassSurface: ({ children }: { children: import('react').ReactNode }) => <div>{children}</div>,
    // Exercise the product menu contract without WebView-specific canvas motion.
    LiquidPopover: ({ isOpen, onOpenChange, onPresentationChange, items, label, trigger }: LiquidPopoverProps) => {
      useEffect(() => { onPresentationChange?.(isOpen); }, [isOpen, onPresentationChange]);
      return <>
        <button aria-label={label} disabled={trigger.props.disabled} onClick={() => onOpenChange(!isOpen)} />
        {isOpen ? <div role="menu" aria-label={label}>{items?.map(item =>
          <button key={item.id} role="menuitem" disabled={item.disabled} data-icon={item.icon}
            onClick={() => { item.onSelect?.(); onOpenChange(false); }}>{item.label}</button>)}</div> : null}
      </>;
    },
    DatePicker: ({ opened, onChange }: { opened: boolean; onChange: (value: string) => void }) => opened
    ? <button onClick={() => onChange('2026-11-07')}>Выбрать 7 ноября</button> : null };
});
function peer(relationshipId: string, displayName: string) {
  return { relationshipId, displayName, userId: relationshipId === 'pair' ? 'tg:22' : 'tg:44', telegramUserId: '22' };
}
function row(id: string, realmId = 'pair', instant = new Date(2026, 10, 7, 10).toISOString()): DiscussionInboxRow {
  return { thread: { ...thread, id, realmId, coachClientId: realmId, anchorKey: id, derivedTitleSnapshot: 'Контекст ' + id },
    latest: { ...message(id, 'Начало последнего сообщения'), createdAt: instant }, unread: 3,
    hasAttachments: true, contact: peer(realmId, realmId === 'pair' ? 'Анна' : 'Ольга') };
}
function expandClient(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Обсуждения клиента: ${name}` }));
}
function openGroupEntity(title: string, label: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Действия обсуждения: ' + title }));
  const action = within(screen.getByRole('menu', { name: 'Действия обсуждения: ' + title })).getByRole('menuitem', { name: label });
  expect(action.getAttribute('data-icon')).toBe('login-2');
  fireEvent.click(action);
}
function anchoredRow(id: string, anchor: DiscussionAnchor, realmId = 'pair', instant?: string): DiscussionInboxRow {
  const item = row(id, realmId, instant);
  return { ...item, thread: { ...item.thread, owner: realmId, anchor,
    anchorKey: discussionAnchorKey(item.thread, anchor), contextPath: discussionParents(anchor) } };
}
function selectClients(...names: string[]) {
  fireEvent.click(screen.getByRole('button', { name: 'Поиск клиента' }));
  for (const name of names) fireEvent.click(screen.getByRole('button', { name: `Выбрать клиента ${name}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Применить фильтр' }));
}
afterEach(() => { cleanup(); state.rows = []; state.syncStatus = 'local'; state.ensure.mockReset(); state.getThread.mockReset(); vi.restoreAllMocks(); });

describe('COMM-08 shared inbox surfaces', () => {
  it.each([
    ['initial', 'offline', 'Локально'],
    ['pushing', 'offline', 'Синхронизация'],
    ['pulling', 'offline', 'Синхронизация'],
    ['in-sync', 'offline', 'Синхронизировано'],
    ['in-sync', 'connected', 'Синхронизировано'],
    ['error', 'connected', 'Ошибка'],
  ] as const)('shows global %s / %s on the inbox as %s', (phase, transport, label) => {
    state.syncStatus = projectDexieSyncState({ phase, status: transport } as Parameters<typeof projectDexieSyncState>[0]).status;
    render(<DiscussionsPage role="client" onNavigationContextChange={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toBe(label);
    expect(screen.queryByText(/Нет соединения/)).toBeNull();
  });

  it.each(['period', 'client'] as const)('cancels a pending conversation opening when changing the %s filter', async filter => {
    state.rows = [row('first')];
    let resolve: ((value: typeof thread) => void) | undefined;
    state.ensure.mockImplementation(() => new Promise<typeof thread>(done => { resolve = done; }));
    render(<DiscussionsPage role="coach" onNavigationContextChange={vi.fn()} />);
    expandClient('Анна');
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст first' }));
    if (filter === 'period') fireEvent.click(screen.getByText('С даты'));
    else selectClients('Ольга');
    await act(async () => { resolve?.(state.rows[0].thread); });
    expect(screen.queryByRole('dialog')).toBeNull();
    if (filter === 'period') expect(screen.getByText('Выбрать 7 ноября')).toBeTruthy();
    else expect(screen.queryByText('Контекст first')).toBeNull();
  });

  it('keeps the primary discussion action independent from the entity action and exposes metadata', () => {
    const open = vi.fn(), entity = vi.fn();
    const first = row('first');
    render(<DiscussionInboxList rows={[first]} onOpen={open} onEntity={entity} />);
    fireEvent.click(screen.getByRole('button', { name: 'К программе: Контекст first' }));
    expect(entity).toHaveBeenCalledWith(first); expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст first' }));
    expect(open).toHaveBeenCalledWith(first);
    expect(screen.getByLabelText('Непрочитанных: 3')).toBeTruthy();
    expect(screen.getByLabelText('Есть вложения')).toBeTruthy();
    expect(screen.getByText('Начало последнего сообщения').className).toContain('ellipsis');
    expect(document.querySelector('time')?.dateTime).toBe(first.latest?.createdAt);
    expect(document.querySelector('button button')).toBeNull();
  });
  it('opens the existing sheet, routes Back to the same local list, and returns from the exact entity', async () => {
    state.rows = [row('first')]; state.ensure.mockResolvedValue(state.rows[0].thread);
    const navigation = vi.fn();
    render(<DiscussionsPage role="client" onNavigationContextChange={navigation} />);
    expect(screen.getByRole('status').textContent).toBe('Локально');
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст first' }));
    await screen.findByRole('dialog', { name: 'first' });
    expect(state.ensure).toHaveBeenCalledTimes(1);
    const context = navigation.mock.calls.at(-1)?.[0] as NavigationContext;
    expect(context.onBack).toBeTypeOf('function');
    act(() => context.onBack?.());
    expect(screen.queryByRole('dialog')).toBeNull();
    openGroupEntity('Контекст first', 'К программе');
    expect(screen.getByText('Сущность first')).toBeTruthy();
    fireEvent.click(screen.getByText('Назад в список'));
    expect(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст first' })).toBeTruthy();
    expect(state.ensure).toHaveBeenCalledTimes(1);
  });
  it('scopes the client tab to its relationship and filters Coach by relationship and local dates', async () => {
    state.rows = [row('first'), row('other', 'other-pair'), row('yesterday', 'pair', new Date(2026, 10, 6, 23).toISOString())];
    const view = render(<DiscussionsPage role="coach" relationshipId="pair" onNavigationContextChange={vi.fn()} />);
    expect(screen.queryByText('Контекст other')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Поиск клиента' })).toBeNull();
    view.unmount();
    render(<DiscussionsPage role="coach" onNavigationContextChange={vi.fn()} />);
    selectClients('Анна');
    expandClient('Анна');
    fireEvent.click(screen.getByText('С даты'));
    fireEvent.click(screen.getByText('Выбрать 7 ноября'));
    await waitFor(() => expect(screen.queryByText('Контекст yesterday')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeNull();
    expect(screen.queryByText('Контекст other')).toBeNull();
    expect(screen.getByText('Контекст first')).toBeTruthy();
    fireEvent.click(screen.getByText('Сбросить'));
    expandClient('Ольга');
    expect(screen.getByText('Контекст other')).toBeTruthy();
  });
  it.each([
    [{ kind: 'program', trainingPlanId: 'exact-program' }, 'К программе'],
    [{ kind: 'workout', workout: { kind: 'occurrence', id: 'exact-occurrence' } }, 'К тренировке'],
    [{ kind: 'exercise', workout: { kind: 'session', id: 'exact-session' }, exercise: { kind: 'execution', id: 'exact-exercise' } }, 'К упражнению'],
    [{ kind: 'set', workout: { kind: 'session', id: 'exact-session' }, exercise: { kind: 'execution', id: 'exact-exercise' }, set: { kind: 'execution', id: 'exact-set' } }, 'К подходу'],
  ] satisfies [DiscussionAnchor, string][])('labels and opens the exact %s anchor independently of discussion text', (anchor, label) => {
    const first = row('first'); first.thread.anchor = anchor;
    const open = vi.fn(), entity = vi.fn();
    render(<DiscussionInboxList rows={[first]} onOpen={open} onEntity={entity} />);
    const action = screen.getByRole('button', { name: `${label}: Контекст first` });
    expect(within(action).getByText(label)).toBeTruthy();
    fireEvent.click(action);
    expect(entity).toHaveBeenCalledWith(first);
    expect(entity.mock.calls[0][0].thread.anchor).toEqual(anchor);
    expect(open).not.toHaveBeenCalled();
    expect(document.querySelector('button button')).toBeNull();
  });

  it('reuses schedule multi-selection, keeps drafts unapplied on Back, and restores all clients on reset', () => {
    state.rows = [row('first'), row('other', 'other-pair')];
    const navigation = vi.fn();
    render(<DiscussionsPage role="coach" onNavigationContextChange={navigation} />);
    expect(screen.getByText('Все клиенты')).toBeTruthy();
    selectClients('Анна');
    expandClient('Анна');
    expect(screen.queryByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeNull();
    expect(screen.queryByText('Контекст other')).toBeNull();
    expect(screen.queryByRole('button', { name: 'К программе: Контекст first' })).toBeNull();
    openGroupEntity('Контекст first', 'К программе');
    fireEvent.click(screen.getByText('Назад в список'));
    expect(screen.queryByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeNull();
    expect(screen.queryByText('Контекст other')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Поиск клиента' }));
    fireEvent.change(screen.getByPlaceholderText('Поиск клиента'), { target: { value: 'Ольга' } });
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать клиента Ольга' }));
    act(() => (navigation.mock.calls.at(-1)?.[0] as NavigationContext).onBack?.());
    expect(screen.queryByPlaceholderText('Поиск клиента')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeNull();
    expect(screen.queryByText('Контекст other')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Поиск клиента' }));
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все' }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить фильтр' }));
    expandClient('Ольга');
    expect(screen.getByText('Контекст other')).toBeTruthy();
    fireEvent.click(screen.getByText('Сбросить'));
    expect(screen.getByText('Все клиенты')).toBeTruthy();
    expect(screen.getByText('Контекст first')).toBeTruthy();
    expect(screen.getByText('Контекст other')).toBeTruthy();
  });

  it('shows only clients initially, then exact workouts and leaf actions, preserving expansion on Back', async () => {
    const workout = { kind: 'occurrence', id: 'workout-a' } as const;
    const exercise = { kind: 'occurrence', id: 'exercise-a' } as const;
    const first = anchoredRow('exercise-a', { kind: 'exercise', workout, exercise });
    const set = anchoredRow('set-a', { kind: 'set', workout, exercise, set: { kind: 'occurrence', id: 'set-a' } });
    const sameIdOther = anchoredRow('other-workout', { kind: 'workout', workout }, 'other-pair');
    const empty = { ...anchoredRow('empty', { kind: 'workout', workout: { kind: 'occurrence', id: 'empty' } }), latest: null, unread: 0 };
    state.rows = [first, set, sameIdOther, empty];
    state.ensure.mockResolvedValue(first.thread);
    render(<DiscussionsPage role="coach" onNavigationContextChange={vi.fn()} />);
    const client = screen.getByRole('button', { name: 'Обсуждения клиента: Анна' });
    expect(client.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Тренировка:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^К подходу:/ })).toBeNull();
    expect(screen.getAllByLabelText('Непрочитанных в группе: 6')).toHaveLength(1);
    expandClient('Анна');
    const group = await screen.findByRole('button', { name: /^Тренировка: Грудь,/ });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('button', { name: /^Тренировка:/ })).toHaveLength(1);
    expect(screen.queryByText('Контекст empty')).toBeNull();
    fireEvent.click(group);
    expect(screen.getByRole('button', { name: 'Действия обсуждения: Контекст exercise-a' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'К упражнению: Контекст exercise-a' })).toBeNull();
    expect(screen.queryByText('Контекст other-workout')).toBeNull();
    openGroupEntity('Контекст set-a', 'К подходу');
    expect(screen.getByText('Сущность set-a')).toBeTruthy();
    expect(state.ensure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Назад в список'));
    expect(screen.getByRole('button', { name: /^Тренировка: Грудь,/ }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст exercise-a' }));
    await screen.findByRole('dialog', { name: first.thread.id });
    expect(state.ensure).toHaveBeenCalledWith(first.thread.anchor, first.thread.derivedTitleSnapshot);
  });

  it.each(['coach', 'client'] as const)('renders connected typed leaves and flies from the correct peer header in %s, not a chat row', async role => {
    const workout = { kind: 'occurrence', id: 'workout-a' } as const;
    const exercise = { kind: 'occurrence', id: 'exercise-a' } as const;
    const first = anchoredRow('workout-a', { kind: 'workout', workout });
    const child = anchoredRow('exercise-a', { kind: 'exercise', workout, exercise });
    const set = anchoredRow('set-a', { kind: 'set', workout, exercise, set: { kind: 'occurrence', id: 'set-a' } });
    state.rows = [first, child, set, anchoredRow('other-workout', { kind: 'workout', workout }, 'other-pair')];
    state.ensure.mockResolvedValue(set.thread);
    const begin = vi.fn(), cancel = vi.fn();
    render(<DiscussionAvatarFlightContext.Provider value={{ begin, cancel }}>
      <DiscussionsPage role={role} onNavigationContextChange={vi.fn()} />
    </DiscussionAvatarFlightContext.Provider>);
    const prefix = role === 'coach' ? 'Обсуждения клиента: ' : 'Обсуждения тренера: ';
    const header = screen.getByRole('button', { name: prefix + 'Анна' });
    expect(screen.getByRole('button', { name: prefix + 'Ольга' })).toBeTruthy();
    if (role === 'client') expect(screen.queryByRole('button', { name: 'Поиск клиента' })).toBeNull();
    const source = header.querySelector('.discussion-inbox__avatar-source');
    if (!source) throw Error('Missing header avatar source');
    const rect = { x: 18, y: 120, left: 18, top: 120, width: 40, height: 40, right: 58, bottom: 160, toJSON: () => ({}) };
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(rect);
    fireEvent.click(header);
    expect(screen.getAllByRole('button', { name: /^Тренировка:/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^Тренировка: Грудь,/ }));
    expect(screen.queryByRole('button', { name: 'Обсуждение: Ольга, Контекст other-workout' })).toBeNull();
    const rows = [first, child, set].map(row => screen.getByRole('button', { name: 'Обсуждение: Анна, ' + row.thread.derivedTitleSnapshot }));
    const branch = rows[0].closest('.discussion-inbox__workout-branch');
    expect(branch).toBeTruthy();
    for (const [index, label, color] of [[0, 'Тренировка', 'blue'], [1, 'Упражнение', 'green'], [2, 'Подход', 'purple']] as const) {
      expect(rows[index].closest('.discussion-inbox__workout-branch')).toBe(branch);
      expect(rows[index].querySelector('.discussion-inbox__avatar-source')).toBeNull();
      expect(within(rows[index]).getByLabelText('Тип обсуждения: ' + label).className).toContain('ui-badge--' + color);
      expect(rows[index].querySelector('.discussion-inbox__leaf-meta time')?.getAttribute('datetime')).toBe(state.rows[index].latest?.createdAt);
    }
    fireEvent.click(rows[2]);
    await screen.findByRole('dialog', { name: set.thread.id });
    expect(begin).toHaveBeenCalledExactlyOnceWith({
      key: discussionAvatarFlightKey(set.thread.realmId, set.thread.anchorKey),
      avatar: { name: 'Анна', src: 'test-avatar:Анна' },
      source: { left: 18, top: 120, width: 40, height: 40 },
    });
  });

  it('omits the client level in a scoped Coach workspace and leaves All chats flat in both roles', () => {
    const workout = { kind: 'occurrence', id: 'workout-a' } as const;
    const first = anchoredRow('workout-a', { kind: 'workout', workout });
    state.rows = [first, anchoredRow('other-workout', { kind: 'workout', workout }, 'other-pair')];
    const view = render(<DiscussionsPage role="coach" relationshipId="pair" onNavigationContextChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Обсуждения клиента:/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Тренировка:/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^Тренировка:/ }));
    expect(screen.getByRole('button', { name: 'Действия обсуждения: Контекст workout-a' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'К тренировке: Контекст workout-a' })).toBeNull();
    expect(screen.queryByText('Контекст other-workout')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Все чаты' }));
    expect(screen.queryByRole('button', { name: /^Тренировка:/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'К тренировке: Контекст workout-a' })).toBeTruthy();
    view.unmount();
    render(<DiscussionsPage role="client" onNavigationContextChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Обсуждения клиента:/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Обсуждения тренера: Ольга' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Тренировка:/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' }));
    fireEvent.click(screen.getByRole('button', { name: /^Тренировка:/ }));
    expect(screen.getByRole('button', { name: 'Действия обсуждения: Контекст workout-a' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'К тренировке: Контекст workout-a' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Все чаты' }));
    expect(screen.queryByRole('button', { name: /^Тренировка:/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'К тренировке: Контекст workout-a' })).toBeTruthy();
  });

  it('does not carry a Coach-only client filter into Client training discussions', () => {
    state.rows = [row('first'), row('other', 'other-pair')];
    const navigation = vi.fn();
    const view = render(<DiscussionsPage role="coach" onNavigationContextChange={navigation} />);
    selectClients('Анна');
    expect(screen.getByRole('button', { name: 'Обсуждения клиента: Анна' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Обсуждения клиента: Ольга' })).toBeNull();
    view.rerender(<DiscussionsPage role="client" onNavigationContextChange={navigation} />);
    expect(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Обсуждения тренера: Ольга' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Поиск клиента' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сбросить' })).toBeNull();
  });

  it('keeps Client personal training discussions separate from the coach relationship', async () => {
    const workout = { kind: 'session', id: 'personal-session' } as const;
    const personal = anchoredRow('personal-workout', { kind: 'workout', workout }, 'tg:11');
    const scope = { realmId: 'tg:11', coachClientId: null };
    personal.contact = null;
    personal.thread = { ...personal.thread, ...scope, owner: 'tg:11',
      anchorKey: discussionAnchorKey(scope, personal.thread.anchor) };
    const shared = anchoredRow('shared-workout', { kind: 'workout', workout });
    state.rows = [personal, shared];
    state.ensure.mockResolvedValue(personal.thread);
    render(<DiscussionsPage role="client" onNavigationContextChange={vi.fn()} />);
    const ownHeader = screen.getByRole('button', { name: 'Личные обсуждения' });
    expect(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Тренировка:/ })).toBeNull();
    fireEvent.click(ownHeader);
    fireEvent.click(screen.getByRole('button', { name: 'Тренировка: Контекст personal-workout' }));
    expect(screen.queryByRole('button', { name: 'Обсуждение: Анна, Контекст shared-workout' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Вы, Контекст personal-workout' }));
    await screen.findByRole('dialog', { name: personal.thread.id });
    expect(state.ensure).toHaveBeenCalledExactlyOnceWith(personal.thread.anchor, personal.thread.derivedTitleSnapshot);
  });

  it('preserves date sections and requests the standard full list separators', () => {
    render(<DiscussionInboxList rows={[row('first'), row('second'), row('yesterday', 'pair', new Date(2026, 10, 6, 10).toISOString())]}
      onOpen={vi.fn()} onEntity={vi.fn()} />);
    const lists = screen.getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(within(lists[0]).getAllByRole('listitem')).toHaveLength(2);
    expect(within(lists[1]).getAllByRole('listitem')).toHaveLength(1);
    for (const list of lists) expect(list.className).toContain('ui-list--divider-full');
  });

  it.each(['Тренировки', 'Все чаты'] as const)('paginates %s without duplicates and rejects a late opening after navigating to another entity', async tab => {
    state.rows = Array.from({ length: 51 }, (_, index) => row('row-' + index));
    let resolve: ((value: typeof thread) => void) | undefined;
    state.ensure.mockImplementation(() => new Promise<typeof thread>(done => { resolve = done; }));
    render(<DiscussionsPage role="client" onNavigationContextChange={vi.fn()} />);
    const grouped = tab === 'Тренировки';
    if (grouped) {
      expect(screen.getAllByRole('listitem')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Обсуждения тренера: Анна' }));
      expect(screen.queryByRole('button', { name: 'Обсуждение: Анна, Контекст row-50' })).toBeNull();
    } else {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
    }
    const headerCount = grouped ? 1 : 0;
    expect(screen.getAllByRole('listitem')).toHaveLength(headerCount + 50);
    fireEvent.click(screen.getByText('Показать ещё'));
    expect(screen.getAllByRole('listitem')).toHaveLength(headerCount + 51);
    expect(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст row-50' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Контекст row-0' }));
    if (grouped) openGroupEntity('Контекст row-1', 'К программе');
    else fireEvent.click(screen.getByRole('button', { name: 'К программе: Контекст row-1' }));
    resolve?.(state.rows[0].thread);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Сущность row-1')).toBeTruthy();
  });
});

it('shows an empty free chat without an entity action and opens its saved ID', async () => {
  const id = 'free-discussion:00000000-0000-4000-8000-000000000001';
  const free = row(id);
  free.thread = { ...free.thread, anchor: { kind: 'free', threadId: id }, derivedTitleSnapshot: 'Питание' };
  free.latest = null;
  state.rows = [free];
  state.getThread.mockResolvedValue(free.thread);
  render(<DiscussionsPage role="client" onNavigationContextChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Все чаты' }));
  expect(screen.getByText('Сообщений пока нет')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^К / })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Обсуждение: Анна, Питание' }));
  await screen.findByRole('dialog', { name: id });
  expect(state.getThread).toHaveBeenCalledWith(id);
  expect(state.ensure).not.toHaveBeenCalled();
});
