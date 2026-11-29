import { FitnessProgramerProvider } from '../../exercises/FitnessProgramerProvider';
import { UserAvatarSources } from './user-avatar-sources';
import { UserAvatarRepository } from './user-avatar';
import { resolveContactNames } from './contact-presentation';
import { ContactAvatarUrls } from './contact-avatar-urls';
import { observeWorkoutSyncConfirmation } from './workout-sync';
import { confirmProgramSync, observeProgramSyncConfirmation } from './program-sync';
import { createSyncNotificationBudget, SyncNotificationBudgetContext } from './sync-notification-budget';
import { SessionSyncHistory } from './session-sync-history';
import { projectDexieSyncState, type CloudSyncStatus } from './sync-status';
export type { CloudSyncStatus } from './sync-status';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { liveQuery } from 'dexie';
import { isApprovedAssignedPair } from './assigned-programs';
import { stableCloudRelationshipId } from '../../../shared/relationship-id';
import { createCloudDatabase, type MezfitCloudDatabase } from './database';
import { syncCloudContactProfile } from '../../api';
import { loadContactAvatar } from './contact-avatar-cache';

/** Contact identity and access come from the authorized Dexie relationship. */
export interface CloudContact {
  relationshipId: string;
  userId: string;
  telegramUserId?: string;
  displayName: string;
  avatarVersion?: string | null;
  avatarMode?: string;
  userAvatar?: boolean;
}

/** One phase-only projection shared by every Mezfit surface. */
export function projectCloudSyncState(state: MezfitCloudDatabase['cloud']['syncState']['value']): {
  status: CloudSyncStatus;
  error: string;
} {
  return projectDexieSyncState(state);
}

interface CloudConnectionsValue {
  db: MezfitCloudDatabase;
  actorUserId: string;
  browserSession?: boolean;
  clients: CloudContact[];
  coaches: CloudContact[];
  /** Own profile, scoped to each server-validated coach/client relationship. */
  selfAvatars?: CloudContact[];
  status: 'loading' | 'ready' | 'error';
  error: string;
  /** Phase-derived Dexie Cloud state; contacts can be available from the local cache. */
  syncStatus: CloudSyncStatus;
  syncError: string;
  /** Session-local technical state changes; never part of Dexie Cloud. */
  syncHistory?: SessionSyncHistory;
  refresh: () => Promise<void>;
  retrySync: () => Promise<void>;
  loadAvatar: (contact: CloudContact, variant?: 'small' | 'large') => Promise<Blob | null>;
  avatarUrls?: ContactAvatarUrls;
  userAvatarSources?: UserAvatarSources;
  /** Incremented when Dexie Cloud finishes downloading pending avatar blobs. */
  avatarLoadRevision?: number;
}

const Context = createContext<CloudConnectionsValue | null>(null);

function contact(realmId: string, member: { userId?: string; name?: string; avatarVersion?: string | null; avatarMode?: string }, fallback: string): CloudContact | null {
  const userId = member.userId;
  if (!userId || !/^tg:[1-9]\d*$/.test(userId)) return null;
  return {
    relationshipId: realmId,
    userId,
    displayName: member.name?.trim() || fallback,
    avatarMode: member.avatarMode,
    avatarVersion: typeof member.avatarVersion === 'string' && /^[a-f0-9]{64}$/.test(member.avatarVersion)
      ? member.avatarVersion : null,
  };
}

type RealmView = { realmId: string; name?: string; owner?: unknown };
type MemberView = {
  id: string;
  realmId: string;
  userId?: string;
  name?: string;
  roles?: string[];
  owner?: unknown;
  // Raw synced memberships can expose the Worker's accepted:true marker.
  accepted?: Date | boolean;
  invite?: boolean;
  permissions?: unknown;
};

type ProfileView = {
  id: string;
  realmId: string;
  owner?: unknown;
  userId: string;
  name: string;
  avatarVersion: string | null;
  avatar?: unknown;
  avatarSmall?: unknown;
  avatarLarge?: unknown;
};

/** Dexie Cloud can sync an authenticated BlobRef before the image bytes are ready. */
function profileAvatarKind(value: unknown): '1' | 'r' | '0' {
  if (value instanceof Blob) return value.size >= 16 ? '1' : '0';
  if (value && typeof value === 'object') {
    const ref = value as Record<string, unknown>;
    if (ref._bt === 'Blob' && typeof ref.ref === 'string'
      && /^[0-9]+:[a-zA-Z0-9_-]{6,}$/.test(ref.ref)
      && typeof ref.size === 'number' && ref.size >= 16 && ref.size <= 256_000
      && ref.ct === 'image/jpeg') return 'r';
  }
  return '0';
}

/** Derived presentation only: server-enforced memberships remain the access boundary. */
export async function deriveCloudContacts(
  actorUserId: string,
  realms: readonly RealmView[],
  members: readonly MemberView[],
  profiles: readonly ProfileView[] = [],
): Promise<{ clients: CloudContact[]; coaches: CloudContact[] }> {
  const realmById = new Map(realms.map((realm) => [realm.realmId, realm]));
  const own = members.filter((member) => member.userId === actorUserId);
  const links = await Promise.all(own.map(async (mine) => {
    const partner = members.find((member) => member.realmId === mine.realmId
      && member.userId !== actorUserId);
    if (!partner?.userId) return null;
    const asCoach = mine.roles?.includes('coach') === true && partner.roles?.includes('client') === true;
    const asClient = mine.roles?.includes('client') === true && partner.roles?.includes('coach') === true;
    if (!asCoach && !asClient) return null;
    const coachUserId = asCoach ? actorUserId : partner.userId;
    const clientUserId = asCoach ? partner.userId : actorUserId;
    if (!await isApprovedAssignedPair(realmById.get(mine.realmId), members, coachUserId, clientUserId)) {
      return null;
    }
    const profileId = await stableCloudRelationshipId('prf', mine.realmId + ':' + partner.userId);
    const profile = profiles.find((row) => row.id === profileId
      && row.realmId === mine.realmId && row.userId === partner.userId && row.owner === null);
    const peer = contact(mine.realmId, {
      userId: partner.userId,
      name: profile?.name || partner.name,
      // An authorized cloud BlobRef advertises the version even before lazy/eager
      // binary hydration. The loader will resolve it through the Dexie Addon.
      avatarVersion: profile && [profile.avatarSmall, profile.avatarLarge, profile.avatar]
        .some(value => profileAvatarKind(value) !== '0') ? profile.avatarVersion : null,
      avatarMode: profile ? [profile.avatarSmall, profile.avatarLarge, profile.avatar]
        .map(profileAvatarKind).join('') : '000',
    }, asCoach ? 'Клиент Mezfit' : 'Тренер Mezfit');
    return peer ? { peer, asCoach } : null;
  }));
  const connections = links.filter((link): link is { peer: CloudContact; asCoach: boolean } => link !== null);
  return {
    clients: connections.filter((link) => link.asCoach).map((link) => link.peer),
    coaches: connections.filter((link) => !link.asCoach).map((link) => link.peer),
  };
}

/** Own portrait uses the same authorized realm-scoped contactProfiles source as peer portraits. */
export async function deriveCloudSelfAvatars(
  actorUserId: string,
  authorizedPeers: readonly CloudContact[],
  profiles: readonly ProfileView[],
): Promise<CloudContact[]> {
  const realms = [...new Set(authorizedPeers.map(peer => peer.relationshipId))];
  return (await Promise.all(realms.map(async realmId => {
    const profileId = await stableCloudRelationshipId('prf', realmId + ':' + actorUserId);
    const profile = profiles.find(row => row.id === profileId && row.realmId === realmId
      && row.userId === actorUserId && row.owner === null);
    if (!profile) return null;
    return contact(realmId, {
      userId: actorUserId,
      name: profile.name,
      avatarVersion: [profile.avatarSmall, profile.avatarLarge, profile.avatar]
        .some(value => profileAvatarKind(value) !== '0') ? profile.avatarVersion : null,
      avatarMode: [profile.avatarSmall, profile.avatarLarge, profile.avatar]
        .map(profileAvatarKind).join(''),
    }, 'Вы');
  }))).filter((self): self is CloudContact => self !== null);
}

/** One local snapshot; access control still belongs to Dexie Cloud server. */
async function readContactSnapshot(db: MezfitCloudDatabase, actorUserId: string) {
  const [realms, members, profiles] = await Promise.all([
    db.realms.toArray(), db.members.toArray(),
    // Missing/older profile projection must not hide an otherwise valid membership.
    db.contactProfiles?.toArray() ?? Promise.resolve([]),
  ]);
  const original = await deriveCloudContacts(actorUserId, realms, members, profiles);
  const contacts = db.flexValues && db.flexAttributes ? {
    clients: await resolveContactNames(db, actorUserId, original.clients),
    coaches: await resolveContactNames(db, actorUserId, original.coaches),
  } : original;
  const selfAvatars = await deriveCloudSelfAvatars(actorUserId, [...contacts.clients, ...contacts.coaches], profiles);
  if (db.flexValues && db.flexAttributes) {
    try {
      const own = await new UserAvatarRepository(db, actorUserId).read();
      if (own.value?.small || own.incomplete) {
        for (const realmId of new Set([actorUserId, ...contacts.clients.map(item => item.relationshipId), ...contacts.coaches.map(item => item.relationshipId)])) {
          const existing = selfAvatars.find(item => item.relationshipId === realmId);
          if (existing) existing.userAvatar = true;
          else selfAvatars.push({ relationshipId: realmId, userId: actorUserId, displayName: 'Вы', userAvatar: true });
        }
      }
    } catch { /* Avatar failure must not disable contacts or cloud transport. */ }
  }
  return {
    contacts,
    selfAvatars,
    hasRelationshipMembership: members.some((member) => member.userId === actorUserId
      && (member.roles?.includes('coach') || member.roles?.includes('client'))),
  };
}

function hasRejectedContacts(snapshot: Pick<Awaited<ReturnType<typeof readContactSnapshot>>, 'contacts' | 'hasRelationshipMembership'>): boolean {
  return snapshot.hasRelationshipMembership
    && snapshot.contacts.clients.length === 0 && snapshot.contacts.coaches.length === 0;
}

const INVALID_CONTACTS_MESSAGE = 'Облачная связь найдена, но не прошла проверку. Повторите синхронизацию.';

type CloudConnectionsProps = { children: ReactNode } & (
  { telegramUserId: string; initData: string; browserUserId?: never }
  | { browserUserId: string; telegramUserId?: never; initData?: never }
);

export function CloudConnectionsProvider({ telegramUserId, browserUserId, initData, children }: CloudConnectionsProps) {
  const userId = browserUserId ?? telegramUserId;
  const db = useMemo(() => browserUserId !== undefined
    ? createCloudDatabase(browserUserId, { source: 'browser' })
    : createCloudDatabase(telegramUserId, initData), [browserUserId, initData, telegramUserId]);
  const avatarUrls = useMemo(() => new ContactAvatarUrls(), [db]);
  useEffect(() => () => avatarUrls.dispose(), [avatarUrls]);
  const notificationBudget = useMemo(() => createSyncNotificationBudget(), []);
  const actorUserId = `tg:${userId}`;
  const browserSession = browserUserId !== undefined;
  const userAvatarSources = useMemo(() => new UserAvatarSources(new UserAvatarRepository(db, actorUserId), actorUserId), [db, actorUserId]);
  useEffect(() => () => userAvatarSources.dispose(), [userAvatarSources]);
  const syncHistory = useMemo(() => new SessionSyncHistory(actorUserId), [actorUserId]);
  const [clients, setClients] = useState<CloudContact[]>([]);
  const [coaches, setCoaches] = useState<CloudContact[]>([]);
  const [selfAvatars, setSelfAvatars] = useState<CloudContact[]>([]);
  const [status, setStatus] = useState<CloudConnectionsValue['status']>('loading');
  const [error, setError] = useState('');
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('local');
  const [syncError, setSyncError] = useState('');
  const [avatarLoadRevision, setAvatarLoadRevision] = useState(0);
  useEffect(() => { userAvatarSources.refresh(); }, [userAvatarSources, avatarLoadRevision]);
  const alive = useRef(false);
  const initialPullSucceededRef = useRef(false);
  const reconcileAvatarPermissions = useCallback((
    next: { clients: CloudContact[]; coaches: CloudContact[] },
    own: readonly CloudContact[],
  ) => {
    // Revoked or replaced portraits lose their in-memory blob URL immediately.
    // The only persistent image cache is the realm-authorized Dexie Cloud subset.
    avatarUrls.retain([...next.clients, ...next.coaches, ...own]);
    userAvatarSources.retain([...next.clients, ...next.coaches, ...own]);
  }, [avatarUrls, userAvatarSources]);

  useEffect(() => {
    alive.current = true;
    let active = true;
    initialPullSucceededRef.current = false;
    let locallyAvailable = false;

    const publish = (next: { contacts: { clients: CloudContact[]; coaches: CloudContact[] }; selfAvatars?: CloudContact[] }) => {
      const { contacts: directory } = next;
      const own = next.selfAvatars ?? [];
      if (!active) return;
      const hasContacts = directory.clients.length > 0 || directory.coaches.length > 0;
      // An empty IndexedDB is not evidence that the cloud has no relationships.
      // Personal portraits remain usable offline even before relationships hydrate.
      setSelfAvatars(own);
      // Once a local directory was known, an empty local result also revokes
      // its previous access scopes, even when the first pull is still pending.
      if (!initialPullSucceededRef.current && !hasContacts && !locallyAvailable) return;
      locallyAvailable = hasContacts;
      reconcileAvatarPermissions(directory, own);
      setClients(directory.clients);
      setCoaches(directory.coaches);
      setError('');
      setStatus('ready');
    };

    const readContacts = () => readContactSnapshot(db, actorUserId);

    const subscription = liveQuery(readContacts).subscribe({
      next: (snapshot) => {
        const { contacts, hasRelationshipMembership } = snapshot;
        if (!active) return;
        publish(snapshot);
        if (initialPullSucceededRef.current && hasRejectedContacts({ contacts, hasRelationshipMembership })) {
          setError(INVALID_CONTACTS_MESSAGE);
          setStatus('error');
        }
      },
      error: (reason: unknown) => {
        if (!active) return;
        setStatus('error');
        setError(reason instanceof Error ? reason.message : 'Не удалось открыть список связей');
      },
    });

    // The addon normally syncs eagerly, but the first local read can be empty.
    // Explicit pull gives us a confirmed initial hydration or a real error.
    void (async () => {
      try {
        // Await a real Dexie table read: this opens the database (and starts the
        // cloud sync worker) before sending the first pull signal.
        await db.realms.toArray();
        if (!active) return;
        await db.cloud.sync({ purpose: 'pull', wait: true });
        if (!active) return;
        const snapshot = await readContacts();
        const { contacts, hasRelationshipMembership } = snapshot;
        if (!active) return;
        initialPullSucceededRef.current = true;
        publish(snapshot);
        if (hasRejectedContacts({ contacts, hasRelationshipMembership })) {
          setError(INVALID_CONTACTS_MESSAGE);
          setStatus('error');
        }
      } catch {
        if (!active) return;
        // A failed pull cannot authorize an empty-state claim on later local updates.
        // Previously synced contacts must stay usable without connectivity.
        if (!locallyAvailable && !initialPullSucceededRef.current) {
          setStatus('error');
          setError('Не удалось синхронизировать связи с Mezfit облаком. Проверьте соединение и повторите.');
        }
      }
    })();

    return () => {
      active = false;
      alive.current = false;
      subscription.unsubscribe();
      // React StrictMode re-runs effects with the same memoized db instance.
      // Preserve Dexie 4 auto-open so the next liveQuery can reopen it.
      db.close({ disableAutoOpen: false });
    };
  }, [db, actorUserId, reconcileAvatarPermissions]);

  // Observe actual Addon push/pull state, not cached-contact hydration.
  // This subscription does not affect the lifetime of the memoized Dexie instance.
  useEffect(() => {
    setSyncStatus('local');
    setSyncError('');
    const subscription = db.cloud.syncState?.subscribe({
      next: (state) => {
        syncHistory.recordSync(state.phase, state.status);
        const next = projectCloudSyncState(state);
        if (next.status === 'synced') notificationBudget.reset();
        setSyncStatus(next.status);
        setSyncError(next.error);
      },
      error: (reason: unknown) => {
        setSyncStatus('error');
        setSyncError(reason instanceof Error ? reason.message : 'Не удалось отследить синхронизацию с Mezfit облаком.');
      },
    });
    const webSocketSubscription = db.cloud.webSocketStatus?.subscribe((status) => {
      syncHistory.recordWebSocket(status);
    });
    return () => { subscription?.unsubscribe(); webSocketSubscription?.unsubscribe(); };
  }, [db, notificationBudget, syncHistory]);

  // Blob downloads are independent of contact metadata sync. A first lookup may
  // observe a BlobRef before its bytes are available; retry after hydration.
  useEffect(() => {
    let previousRemaining: number | undefined;
    const subscription = db.cloud.blobProgress?.subscribe({
      next: (progress) => {
        if (previousRemaining !== undefined && progress.blobsRemaining < previousRemaining) {
          setAvatarLoadRevision((revision) => revision + 1);
        }
        previousRemaining = progress.blobsRemaining;
      },
    });
    return () => subscription?.unsubscribe();
  }, [db]);

  useEffect(() => observeProgramSyncConfirmation(db, (reason) => {
    setSyncStatus('error');
    setSyncError(reason instanceof Error ? reason.message : 'Не удалось подтвердить синхронизацию программ');
  }), [db]);

  useEffect(() => observeWorkoutSyncConfirmation(db, reason => {
    setSyncStatus('error');
    setSyncError(reason instanceof Error ? reason.message : 'Не удалось синхронизировать тренировки');
  }), [db]);

  // Profile writes are privileged and change-only; failures must not block offline lists.
  // Telegram may keep the WebView mounted while the user changes their photo.
  // Refresh the signed user's profile once more when returning to the Mini App.
  useEffect(() => {
    const telegramAuth = initData;
    if (!telegramAuth) return;
    let active = true;
    let running = false;
    let rerunWhenIdle = false;
    let wasHidden = document.visibilityState === 'hidden';
    const refreshOwnProfile = () => {
      if (!active) return;
      if (running) {
        rerunWhenIdle = true;
        return;
      }
      running = true;
      void syncCloudContactProfile(telegramAuth)
        .then((changed) => {
          if (active && changed) void db.cloud.sync({ purpose: 'pull', wait: false }).catch(() => {});
        })
        .catch(() => {
          // Offline contact lists stay readable; an explicit diagnostic surfaces the failure stage.
        })
        .finally(() => {
          running = false;
          if (active && rerunWhenIdle) {
            rerunWhenIdle = false;
            refreshOwnProfile();
          }
        });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
      } else if (wasHidden) {
        wasHidden = false;
        // A resumed Mini App may have missed new memberships while hidden.
        // Refresh relationships independently of the optional Telegram profile request.
        void db.realms.toArray()
          .then(() => {
            if (active) return db.cloud.sync({ purpose: 'pull', wait: false });
          })
          .catch(() => {});
        refreshOwnProfile();
      }
    };
    refreshOwnProfile();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [db, initData]);

  const loadAvatar = useCallback((peer: CloudContact, variant: 'small' | 'large' = 'small') =>
    loadContactAvatar(db, peer, undefined, variant), [db]);

  const refresh = useCallback(async () => {
    try {
      // Invite acceptance must refresh memberships even when Telegram profile
      // or avatar requests are slow or unavailable. Opening IndexedDB is the
      // only prerequisite; it starts the Addon's worker on a cold launch.
      await db.realms.toArray();
      if (!alive.current) return;
      await db.cloud.sync({ purpose: 'pull', wait: true });
      const snapshot = await readContactSnapshot(db, actorUserId);
      if (!alive.current) return;
      initialPullSucceededRef.current = true;
      reconcileAvatarPermissions(snapshot.contacts, snapshot.selfAvatars);
      userAvatarSources.refresh();
      setClients(snapshot.contacts.clients);
      setCoaches(snapshot.contacts.coaches);
      setSelfAvatars(snapshot.selfAvatars);
      if (hasRejectedContacts(snapshot)) throw new Error(INVALID_CONTACTS_MESSAGE);
      setError('');
      setStatus('ready');
    } catch (reason) {
      if (alive.current) {
        setStatus('error');
        setError(reason instanceof Error ? reason.message : 'Не удалось синхронизировать связи');
      }
      throw reason;
    }
  }, [db, actorUserId, reconcileAvatarPermissions, userAvatarSources]);

  const retrySync = useCallback(async () => {
    setSyncStatus('local');
    setSyncError('');
    try {
      // Contacts-only pull does not retry queued PLAN writes.
      await db.cloud.sync({ purpose: 'push', wait: true });
      await db.cloud.sync({ purpose: 'pull', wait: true });
      await confirmProgramSync(db, () => alive.current);
      // Wait for db.cloud.syncState to confirm 'in-sync'; do not fabricate success.
    } catch (reason) {
      setSyncStatus('error');
      setSyncError(reason instanceof Error ? reason.message : 'Не удалось повторить синхронизацию с Mezfit облаком.');
      throw reason;
    }
  }, [db]);

  const value = useMemo<CloudConnectionsValue>(() => ({
    db, actorUserId, browserSession, clients, coaches, selfAvatars, status, error, syncStatus, syncError, syncHistory,
    refresh, retrySync, loadAvatar, avatarUrls, userAvatarSources, avatarLoadRevision,
  }), [db, actorUserId, browserSession, clients, coaches, selfAvatars, status, error, syncStatus, syncError, syncHistory,
    refresh, retrySync, loadAvatar, avatarUrls, userAvatarSources, avatarLoadRevision]);

  return <Context.Provider value={value}>
    <SyncNotificationBudgetContext.Provider value={notificationBudget}>
      <FitnessProgramerProvider db={db} cloudError={status === 'error'} browserSession={browserSession}>{children}</FitnessProgramerProvider>
    </SyncNotificationBudgetContext.Provider>
  </Context.Provider>;
}

export function useCloudConnections(): CloudConnectionsValue | null {
  return useContext(Context);
}
