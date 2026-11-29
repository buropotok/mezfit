import type { FitnessProgramerExerciseRow, FitnessProgramerGifRow, FitnessProgramerCatalogueRow } from '../exercises/fitnessProgramerCatalogue';
import { DISCUSSION_STORES, type DiscussionThread, type DiscussionMessage, type DiscussionReadState, type MessageAttachment } from './discussion-contracts';
import { CLOUD_DISCUSSIONS_ENABLED } from './discussion-activation';
import type { AdHocSessionRow, AdHocExerciseRow, AdHocSetRow } from './adhoc-workout-types';
import type { FlexAttributeRow, FlexValueRow } from './flex-attributes';
import Dexie, { type Table } from 'dexie';
import dexieCloud from 'dexie-cloud-addon';
import cloudConfig from '../../../dexie-cloud.json';
import type { ResistanceBandCode, SetLabel } from '../../workout/setEntryTypes';
import type { LocalWorkoutOccurrenceDraft } from './workout-occurrence-plan';
import { getBrowserDexieCloudTokens, getDexieCloudTokens } from '../../api';
import type { PublicExerciseRow, PublicExerciseCatalogueRow, PublicTaxonomyRow } from '../exercises/publicExerciseTypes';
import type { PublicCategoryArtworkRow } from '../exercises/publicCategoryArtwork';
import type { CoachExerciseOverrideRow, CoachExerciseDefinitionRow, CoachExerciseFavouriteRow } from '../exercises/coachExerciseTypes';
import type {
  CloudProgramPhaseRow, CloudProgramDayRow, CloudProgramExerciseRow, CloudProgramSetRow,
  CloudWorkoutOccurrenceRow, CloudSessionExerciseRow, CloudSessionFactExerciseRow, CloudSessionFactSetRow,
} from './workout-foundation-types';

/**
 * Cloud storage stays separate from legacy D1-hydrated IndexedDB until its
 * repositories have replaced the corresponding D1 domain endpoints.
 */
export const CLOUD_DATABASE_VERSION = 14;
/** Normal discussion account schema; cloud tables/ACL were installed separately by COMM-03. */
export const CLOUD_DISCUSSION_DATABASE_VERSION = 17;
export const CLOUD_ACCOUNT_DATABASE_VERSION = 18;

export interface LocalProgramSyncRow {
  id: string;
  revision: number;
  confirmedRevision: number;
  confirmed: boolean;
}

export interface CloudSharedRow {
  id: string;
  realmId: string;
  // Explicit null prevents the creator's default ownership from bypassing
  // role-limited permissions in a shared coach-client realm.
  owner: null;
}

/** Materialized, read-only contact identity inside one authorized relationship realm. */
export interface CloudContactProfileRow extends CloudSharedRow {
  userId: string;
  name: string;
  avatarVersion: string | null;
  /** Realm-scoped JPEG; Dexie Cloud Addon resolves the binary value locally. */
  /** Legacy single-image blob kept until a verified launch writes both variants. */
  avatar?: Blob | null;
  avatarSmall?: Blob | null;
  avatarLarge?: Blob | null;
  /** Verified Telegram initData auth_date in Unix milliseconds. */
  sourceAuthAt: number;
}

export type CloudProgramStatus = 'draft' | 'active' | 'finished' | 'cancelled';

export interface CloudTrainingPlanRow extends Omit<CloudSharedRow, 'owner'> {
  /** The Addon may assign PLAN headers to their authorized author. */
  owner: string | null;
  /** Retains references/history when a nonempty program is removed. */
  deletedAt?: string | null;
  /** Explicit athlete identity, independent of reserved Dexie ownership. */
  athleteUserId?: string;
  /** Null for standalone personal programs. */
  coachUserId: string | null;
  clientUserId: string | null;
  name: string;
  position: number;
  status: CloudProgramStatus;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CloudWorkoutSessionRow extends CloudSharedRow {
  coachUserId: string;
  clientUserId: string;
  trainingPlanId: string | null;
  status: 'draft' | 'active' | 'completed';
  startedAt: string | null;
  completedAt: string | null;
}

/**
 * An immutable PLAN snapshot captured by the privileged Workout Start operation.
 * The related FACT has a deterministic, independent primary key derived from this ID.
 * Neither coach nor client can change these fields through ordinary sync.
 */
export interface CloudSessionSetRow extends CloudSharedRow {
  workoutSessionId: string;
  // Stable parent from the immutable session exercise snapshot (added in the workout slice).
  sessionExerciseId: string;
  sourceProgramSetId: string | null;
  position: number;
  plannedReps: number | null;
  plannedWeightKg: number | null;
  plannedDurationSeconds: number | null;
  plannedDistanceMeters: number | null;
}

/**
 * Editable measurements only. The privileged Worker materializes the record
 * together with the snapshot (matching sessionSetId / realmId / workoutSessionId).
 * Both roles can update a strict set of FACT fields, but cannot add/delete
 * records or change their identity, ownership, or workout association.
 */
export interface CloudSessionSetFactRow extends CloudSharedRow {
  sessionSetId: string;
  workoutSessionId: string;
  actualReps: number | null;
  actualWeightKg: number | null;
  actualDurationSeconds: number | null;
  actualDistanceMeters: number | null;
  setLabel: SetLabel | null;
  rpe: number | null;
  comment: string | null;
  bands: ResistanceBandCode[];
  setStatus: 'pending' | 'completed' | 'skipped';
}

// Dexie Cloud augments Dexie with strongly typed realms and members tables.
// Do not redeclare them here: synced members can expose accepted Date or boolean,
// and privileged REST membership inputs are a separate contract.

export const CLOUD_DATABASE_STORES_V1 = {
  trainingPlans: '@id, realmId, coachUserId, clientUserId, [realmId+position]',
  workoutSessions: '@id, realmId, clientUserId, trainingPlanId, status, startedAt',
  sessionSets: '@id, realmId, workoutSessionId, sessionExerciseId, [sessionExerciseId+position]',
  // A deterministic key enforces 1:1 PLAN-to-FACT across devices. A distinct
  // `id` key (not `@id`) avoids cross-table prefix restrictions in Dexie Cloud.
  sessionSetFacts: 'id, realmId, sessionSetId, workoutSessionId',
  realms: '@realmId',
  members: '@id, realmId, userId',
  roles: '[realmId+name]',
} as const;

export const CLOUD_DATABASE_STORES_V2 = {
  ...CLOUD_DATABASE_STORES_V1,
  contactProfiles: 'id, realmId, userId',
} as const;

export const CLOUD_DATABASE_STORES_V3 = {
  ...CLOUD_DATABASE_STORES_V2,
  publicExerciseDefinitions: 'id, realmId, category, subcategory, movement_type, equipment',
  publicExerciseTaxonomy: 'id, realmId, kind, parent_id',
  publicExerciseCatalogues: 'id, realmId, sourceSha256',
} as const;

/**
 * Workout PLAN structure and FACT-only additions are distinct tables. None of
 * these tables receives write permission until the installed cloud ACL and
 * Worker lifecycle policy have been verified with two real identities.
 */
export const CLOUD_DATABASE_STORES_V4 = {
  ...CLOUD_DATABASE_STORES_V3,
  programPhases: '@id, realmId, trainingPlanId, [trainingPlanId+position]',
  programDays: '@id, realmId, programPhaseId, [programPhaseId+position]',
  programExercises: '@id, realmId, programDayId, [programDayId+position]',
  programSets: '@id, realmId, programExerciseId, [programExerciseId+position]',
  workoutOccurrences: '@id, realmId, clientUserId, programDayId, calendarDate, status, [realmId+calendarDate]',
  sessionExercises: '@id, realmId, workoutSessionId, [workoutSessionId+position]',
  sessionFactExercises: '@id, realmId, workoutSessionId, [workoutSessionId+position]',
  sessionFactSets: '@id, realmId, sessionFactExerciseId, [sessionFactExerciseId+position]',
} as const;

/** Private coach catalogue storage. Personal realm = authenticated Dexie Cloud user ID. */
export const CLOUD_DATABASE_STORES_V5 = {
  ...CLOUD_DATABASE_STORES_V4,
  coachExerciseOverrides: 'id, realmId, sourceExerciseId',
  coachExerciseDefinitions: 'id, realmId, category, subcategory, equipment',
  coachExerciseFavourites: 'id, realmId, exerciseId',
} as const;

/** Native compound indexes preserve cloud sync criteria on PLAN state changes. */
export const CLOUD_DATABASE_STORES_V6 = {
  ...CLOUD_DATABASE_STORES_V5,
  trainingPlans: '@id, realmId, coachUserId, clientUserId, [realmId+position], [realmId+status]',
  programPhases: '@id, realmId, trainingPlanId, [trainingPlanId+position], [trainingPlanId+status], [realmId+status]',
} as const;

/** Request intents are separate from privileged lifecycle rows. */
export const CLOUD_DATABASE_STORES_V8 = {
  ...CLOUD_DATABASE_STORES_V6,
  workoutOccurrences: '@id, realmId, clientUserId, programDayId, startsAtUtc, status, [realmId+startsAtUtc]',
  workoutScheduleRequests: 'id, realmId, requestKey, trainingPlanId, programDayId, targetOccurrenceId, startsAtUtc, [realmId+startsAtUtc]',
} as const;

/** Device-only draft storage; no corresponding Dexie Cloud table or ACL. */
export const CLOUD_DATABASE_STORES_V9 = {
  ...CLOUD_DATABASE_STORES_V8,
  localWorkoutOccurrenceDrafts: 'id, actorUserId, startsAtUtc, programDayId, updatedAt',
} as const;

/** Remove the retired intent table from devices upgraded from v8/v9. */
export const CLOUD_DATABASE_STORES_V10 = {
  ...CLOUD_DATABASE_STORES_V9,
  workoutScheduleRequests: null,
} as const;

/** Independent execution tables: scheduled session grants remain unchanged. */
export const CLOUD_DATABASE_STORES_V12 = {
  ...CLOUD_DATABASE_STORES_V10,
  adHocSessions: '@id, realmId, athleteUserId, status, startedAt',
  adHocExercises: '@id, realmId, sessionId, [sessionId+position]',
  adHocSets: '@id, realmId, sessionId, exerciseId, [exerciseId+position]',
} as const;

/** Realm-scoped extension attribute definitions and values; never source PLAN authority. */
export const CLOUD_DATABASE_STORES_V13 = {
  ...CLOUD_DATABASE_STORES_V12,
  flexAttributes: 'id, realmId, [realmId+key]',
  flexValues: 'id, realmId, attributeId, [realmId+attributeId], [realmId+entityType+entityId]',
} as const;

/** Public catalogue imagery is synchronized as authorized BlobRefs. */
export const CLOUD_DATABASE_STORES_V14 = {
  ...CLOUD_DATABASE_STORES_V13,
  publicExerciseCategoryArtworks: 'id, realmId, category',
} as const;

/** Additive discussion tables; historical schema versions stay registered. */
export const CLOUD_DATABASE_STORES_V15 = { ...CLOUD_DATABASE_STORES_V14, ...DISCUSSION_STORES } as const;

/** Local indexes only; cloud primary keys and ACL stay as installed by COMM-03. */
export const CLOUD_DATABASE_STORES_V16 = {
  ...CLOUD_DATABASE_STORES_V15,
  discussionThreads: CLOUD_DATABASE_STORES_V15.discussionThreads + ', [id+lastActivityAt]',
  discussionMessages: CLOUD_DATABASE_STORES_V15.discussionMessages
    + ', [realmId+threadId+createdAt+id], [id+realmId+owner+draftForRealmId]'
    + ', [id+realmId+threadId+owner+authorUserId+deletedAt], [id+realmId+owner]',
  discussionReadStates: CLOUD_DATABASE_STORES_V15.discussionReadStates + ', [id+readThrough]',
} as const;

/** Exact declarative predicate for upgrading a validated legacy read cursor. */
export const CLOUD_DATABASE_STORES_V17 = {
  ...CLOUD_DATABASE_STORES_V16,
  discussionReadStates: CLOUD_DATABASE_STORES_V16.discussionReadStates + ', [id+lastReadAt]',
} as const;

export const CLOUD_DATABASE_STORES_V18 = {
  ...CLOUD_DATABASE_STORES_V17,
  publicFitnessProgramerExercises: 'id',
  publicFitnessProgramerGifs: 'id',
  publicFitnessProgramerCatalogues: 'id',
} as const;

/**
 * Stable one-to-one FACT ID. `@id` in different Dexie Cloud tables cannot
 * reuse another table's prefix. An ordinary `id` key can safely be derived
 * from the globally unique session set ID and used for idempotent creation.
 */
export function sessionSetFactId(sessionSetId: string): string {
  if (!sessionSetId || !/^[A-Za-z0-9_-]+$/.test(sessionSetId)) {
    throw new Error('INVALID_CLOUD_SESSION_SET_ID');
  }
  return `fact:${sessionSetId}`;
}

export function cloudDatabaseName(userId: string): string {
  if (!/^[1-9]\d*$/.test(userId)) {
    throw new Error('INVALID_LOCAL_DATABASE_USER_ID');
  }
  return `mezfit-cloud:${userId}`;
}

export class MezfitCloudDatabase extends Dexie {
  discussionThreads!: Table<DiscussionThread, string>;
  discussionMessages!: Table<DiscussionMessage, string>;
  discussionReadStates!: Table<DiscussionReadState, string>;
  messageAttachments!: Table<MessageAttachment, string>;
  flexAttributes!: Table<FlexAttributeRow, string>;
  flexValues!: Table<FlexValueRow, string>;
  adHocSessions!: Table<AdHocSessionRow, string, Omit<AdHocSessionRow, 'id'>>;
  adHocExercises!: Table<AdHocExerciseRow, string, Omit<AdHocExerciseRow, 'id'>>;
  adHocSets!: Table<AdHocSetRow, string, Omit<AdHocSetRow, 'id'>>;
  localProgramSync!: Table<LocalProgramSyncRow, string>;
  localWorkoutSync!: Table<LocalProgramSyncRow, string>;
  localWorkoutOccurrenceDrafts!: Table<LocalWorkoutOccurrenceDraft, string>;
  trainingPlans!: Table<CloudTrainingPlanRow, string, Omit<CloudTrainingPlanRow, 'id'>>;
  programPhases!: Table<CloudProgramPhaseRow, string, Omit<CloudProgramPhaseRow, 'id'>>;
  programDays!: Table<CloudProgramDayRow, string, Omit<CloudProgramDayRow, 'id'>>;
  programExercises!: Table<CloudProgramExerciseRow, string, Omit<CloudProgramExerciseRow, 'id'>>;
  programSets!: Table<CloudProgramSetRow, string, Omit<CloudProgramSetRow, 'id'>>;
  workoutOccurrences!: Table<CloudWorkoutOccurrenceRow, string, Omit<CloudWorkoutOccurrenceRow, 'id'>>;
  sessionExercises!: Table<CloudSessionExerciseRow, string, Omit<CloudSessionExerciseRow, 'id'>>;
  sessionFactExercises!: Table<CloudSessionFactExerciseRow, string, Omit<CloudSessionFactExerciseRow, 'id'>>;
  sessionFactSets!: Table<CloudSessionFactSetRow, string, Omit<CloudSessionFactSetRow, 'id'>>;
  contactProfiles!: Table<CloudContactProfileRow, string>;
  workoutSessions!: Table<CloudWorkoutSessionRow, string>;
  sessionSets!: Table<CloudSessionSetRow, string>;
  sessionSetFacts!: Table<CloudSessionSetFactRow, string>;
  publicFitnessProgramerExercises!: Table<FitnessProgramerExerciseRow, string>;
  publicFitnessProgramerGifs!: Table<FitnessProgramerGifRow, string>;
  publicFitnessProgramerCatalogues!: Table<FitnessProgramerCatalogueRow, string>;
  publicExerciseDefinitions!: Table<PublicExerciseRow, string>;
  publicExerciseTaxonomy!: Table<PublicTaxonomyRow, string>;
  publicExerciseCatalogues!: Table<PublicExerciseCatalogueRow, string>;
  publicExerciseCategoryArtworks!: Table<PublicCategoryArtworkRow, string>;
  coachExerciseOverrides!: Table<CoachExerciseOverrideRow, string>;
  coachExerciseDefinitions!: Table<CoachExerciseDefinitionRow, string>;
  coachExerciseFavourites!: Table<CoachExerciseFavouriteRow, string>;

  constructor(userId: string, auth: string | { source: 'browser' }, options: { discussions?: boolean } = { discussions: CLOUD_DISCUSSIONS_ENABLED }) {
    super(cloudDatabaseName(userId), { addons: [dexieCloud] });
    this.version(1).stores(CLOUD_DATABASE_STORES_V1);
    this.version(2).stores(CLOUD_DATABASE_STORES_V2);
    this.version(3).stores(CLOUD_DATABASE_STORES_V3);
    this.version(4).stores(CLOUD_DATABASE_STORES_V4);
    this.version(5).stores(CLOUD_DATABASE_STORES_V5);
    this.version(6).stores(CLOUD_DATABASE_STORES_V6);
    this.version(7).stores({ ...CLOUD_DATABASE_STORES_V6, localProgramSync: 'id' });
    this.version(8).stores({ ...CLOUD_DATABASE_STORES_V8, localProgramSync: 'id' });
    this.version(9).stores({ ...CLOUD_DATABASE_STORES_V9, localProgramSync: 'id' });
    this.version(10).stores({ ...CLOUD_DATABASE_STORES_V10, localProgramSync: 'id' });
    this.version(11).stores({ ...CLOUD_DATABASE_STORES_V10, localProgramSync: 'id', localWorkoutSync: 'id' });
    this.version(12).stores({ ...CLOUD_DATABASE_STORES_V12, localProgramSync: 'id', localWorkoutSync: 'id' });
    this.version(13).stores({ ...CLOUD_DATABASE_STORES_V13, localProgramSync: 'id', localWorkoutSync: 'id' });
    this.version(CLOUD_DATABASE_VERSION).stores({ ...CLOUD_DATABASE_STORES_V14, localProgramSync: 'id', localWorkoutSync: 'id' });
    if (options.discussions) {
      this.version(15).stores({ ...CLOUD_DATABASE_STORES_V15, localProgramSync: 'id', localWorkoutSync: 'id' });
      this.version(16).stores({
        ...CLOUD_DATABASE_STORES_V16, localProgramSync: 'id', localWorkoutSync: 'id',
      });
      this.version(CLOUD_DISCUSSION_DATABASE_VERSION).stores({
        ...CLOUD_DATABASE_STORES_V17, localProgramSync: 'id', localWorkoutSync: 'id',
      });
      this.version(CLOUD_ACCOUNT_DATABASE_VERSION).stores({
        ...CLOUD_DATABASE_STORES_V18, localProgramSync: 'id', localWorkoutSync: 'id',
      });
    }
    this.cloud.configure({
      databaseUrl: cloudConfig.dbUrl,
      requireAuth: true,
      blobMode: 'eager',
      // Old Base 2 GIFs remain readable locally. New media is delivered by the two object stores.
      unsyncedTables: ['localProgramSync', 'localWorkoutOccurrenceDrafts', 'localWorkoutSync', 'publicFitnessProgramerGifs'],
      // Mezfit owns authentication for both Mini App and browser sessions.
      fetchTokens: (params) => typeof auth === 'string'
        ? getDexieCloudTokens(auth, params) : getBrowserDexieCloudTokens(userId, params),
    });
  }
}

/** No singleton: the app lifecycle must own and close the instance on logout/account switch. */
export function createCloudDatabase(userId: string, auth: string | { source: 'browser' }, options: { discussions?: boolean } = { discussions: CLOUD_DISCUSSIONS_ENABLED }): MezfitCloudDatabase {
  if (!auth) throw new Error('TELEGRAM_AUTH_REQUIRED');
  return new MezfitCloudDatabase(userId, auth, options);
}
