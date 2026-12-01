import { getGlobalTheme } from './lib/app-config';
import { resolveInviteStartParam } from './lib/invite-launch';
import { handleCoachExerciseCatalogueRoute } from './lib/coach-exercise-api';
import { handleBase2MediaRoute, handleExerciseMediaRoute } from './lib/exercise-media';
import { handlePersonalExerciseMedia } from './lib/personal-exercise-media';
import {
  createExerciseForClient,
  hasActiveCoachClient,
  listExercisesForClient,
  type ExerciseCategoryCode,
  type ExerciseEquipmentCode,
  type TrackingType,
} from './lib/exercises';
import { duplicateProgram, getProgramOwnerIds, reorderPrograms } from './lib/program-actions';
import { createProgramForUser } from './lib/program-create';
import { createProgramPhase } from './lib/program-phase-create';
import { deleteProgramPhase } from './lib/program-phase-delete';
import { getCoachProgramDetails } from './lib/program-details';
import { handleCoachProgramSetRoute } from './lib/program-set-api';
import { listClientProgramsForCoach, listProgramsForUserByCoach } from './lib/programs';
import { createOpaqueToken, sha256Hex } from './lib/tokens';
import { TelegramAuthError, validateTelegramInitData, type TelegramInitUser } from './lib/telegram';
import { BOT_WEBHOOK_PATH, botInviteLinksEnabled, handleTelegramBotWebhook, InviteAcceptanceError } from './lib/telegram-bot-webhook';
import { completeInviteConsent } from './lib/telegram-invite-consent';
import { telegramChatIsActivated } from './lib/telegram-chat-activation';
import { handleWorkoutSessionRoute } from './lib/workout-session-api';
import { handleScheduleRoute } from './lib/schedule-api';
import { internalUserIdFromCloudId } from '../shared/approved-relationship';
import { cloudIdForVerifiedTelegram, passwordCredentials } from './lib/password-credentials';
import { handleDexieCloudTokenRoute } from './lib/dexie-cloud-tokens';
import { handleCloudSchedulingConfirm } from './lib/cloud-scheduling-api';
export { ScheduleReservationCoordinator } from './lib/schedule-reservation-coordinator';
import { CloudMembershipError, provisionInviteMembership, requireCloudMembershipConfiguration } from './lib/dexie-cloud-membership';
import { currentTelegramAvatarSource, syncOwnContactProfile } from './lib/cloud-contact-profiles';
import { sendWorkoutReminders } from './lib/workout-reminders';
import { handleBrowserVideoRecordingDiagnostic, handleVideoRecordingDiagnostic } from './lib/video-recording-diagnostic';
import { handleDiscussionR2MediaRoute } from './lib/discussion-media-r2';
import { parseNotificationStartParam } from '../shared/telegram-notification-link';
import { dismissTelegramNotification } from './lib/coach-telegram';
import { receiveDiscussionNotifications, sendDiscussionNotifications } from './lib/discussion-notifications';
import { resetTestCloudRelationship } from './lib/test-relationship-reset';
import { resetLegacyTestRelationship } from './lib/test-legacy-relationship-reset';

import { userView, type Role, type UserRow } from './lib/account-profile';
import { deliverAccountReplicas, queueImmediateAccountDelivery } from './lib/account-replication';

interface AuthContext {
  row: UserRow;
  roles: Role[];
  startParam?: string;
}

interface InviteRow {
  id: number;
  coach_user_id: number;
  coach_telegram_user_id: string;
  label: string | null;
  expires_at: string;
  coach_first_name: string;
  coach_last_name: string | null;
  coach_username: string | null;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('cache-control', 'no-store');
  return new Response(JSON.stringify(data), { ...init, headers });
}

async function resolveUser(db: D1Database, telegramUser: TelegramInitUser): Promise<UserRow & { wasCreated?: boolean }> {
  const telegramUserId = String(telegramUser.id);
  const existing = await db
    .prepare(`
      SELECT id, telegram_user_id, username, first_name, last_name, language_code, photo_url, is_premium
      FROM app_user
      WHERE telegram_user_id = ?
    `)
    .bind(telegramUserId)
    .first<UserRow>();

  if (existing) return existing;

  const insert = await db
    .prepare(`
      INSERT INTO app_user (
        telegram_user_id, username, first_name, last_name, language_code, photo_url, is_premium
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(telegram_user_id) DO NOTHING
    `)
    .bind(
      telegramUserId,
      telegramUser.username ?? null,
      telegramUser.first_name,
      telegramUser.last_name ?? null,
      telegramUser.language_code ?? null,
      telegramUser.photo_url ?? null,
      telegramUser.is_premium ? 1 : 0,
    )
    .run();

  const row = await db
    .prepare(`
      SELECT id, telegram_user_id, username, first_name, last_name, language_code, photo_url, is_premium
      FROM app_user
      WHERE telegram_user_id = ?
    `)
    .bind(telegramUserId)
    .first<UserRow>();

  if (!row) throw new Error('Failed to resolve persisted user');
  return { ...row, wasCreated: insert.meta.changes > 0 };
}

async function ensureTelegramAccountMapping(db: D1Database, row: UserRow): Promise<void> {
  const telegramId = Number(row.telegram_user_id);
  const credentials = passwordCredentials(db);
  const mapping = await credentials.resolveByVerifiedTelegramId(telegramId)
    ?? await credentials.createIdentityForExistingTelegramAccount(row, telegramId, { onlyIfNeverReplicated: true });
  if (mapping.appUserId !== row.id) throw new Error('TELEGRAM_ACCOUNT_MAPPING_CONFLICT');
}

async function getRoles(db: D1Database, userId: number): Promise<Role[]> {
  const result = await db
    .prepare('SELECT role FROM user_role WHERE user_id = ? ORDER BY role')
    .bind(userId)
    .all<{ role: Role }>();
  return result.results.map(({ role }) => role);
}

async function requireUser(request: Request, env: Env, ctx?: ExecutionContext): Promise<AuthContext> {
  const initData = request.headers.get('x-telegram-init-data') ?? '';
  const validated = await validateTelegramInitData(initData, env.TELEGRAM_BOT_TOKEN);
  const row = await resolveUser(env.DB_BINDING, validated.user);
  if (row.wasCreated) queueImmediateAccountDelivery(env, ctx, row.telegram_user_id);
  return {
    row,
    roles: await getRoles(env.DB_BINDING, row.id),
    startParam: validated.startParam,
  };
}

function requireRole(auth: AuthContext, role: Role): void {
  if (!auth.roles.includes(role)) {
    throw new HttpError(403, 'ROLE_REQUIRED', `${role} role is required`);
  }
}

async function requireCoachClient(db: D1Database, coachUserId: number, clientUserId: number): Promise<void> {
  if (!(await hasActiveCoachClient(db, coachUserId, clientUserId))) {
    throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Client is not linked to this coach');
  }
}

async function requireProgramOwner(db: D1Database, coachUserId: number, programId: number): Promise<number> {
  const owner = await getProgramOwnerIds(db, programId);
  if (!owner || owner.coachUserId !== coachUserId) {
    throw new HttpError(404, 'PROGRAM_NOT_FOUND', 'Program not found');
  }
  if (owner.userId !== coachUserId) await requireCoachClient(db, coachUserId, owner.userId);
  return owner.userId;
}

function inviteTokenFromStartParam(startParam?: string): string | null {
  if (!startParam?.startsWith('invite_')) return null;
  const token = startParam.slice('invite_'.length);
  return /^[a-f0-9]{36}$/i.test(token) ? token.toLowerCase() : null;
}

async function findInvite(db: D1Database, token: string): Promise<InviteRow | null> {
  return findInviteByHash(db, await sha256Hex(token));
}

async function findInviteByHash(db: D1Database, tokenHash: string): Promise<InviteRow | null> {
  return db
    .prepare(`
      SELECT
        i.id,
        i.coach_user_id,
        coach.telegram_user_id AS coach_telegram_user_id,
        i.label,
        i.expires_at,
        coach.first_name AS coach_first_name,
        coach.last_name AS coach_last_name,
        coach.username AS coach_username
      FROM coach_client_invite i
      JOIN app_user coach ON coach.id = i.coach_user_id
      WHERE i.token_hash = ?
        AND i.revoked_at IS NULL
        AND i.expires_at > CURRENT_TIMESTAMP
    `)
    .bind(tokenHash)
    .first<InviteRow>();
}

function inviteCoachName(invite: InviteRow): string {
  return [invite.coach_first_name, invite.coach_last_name].filter(Boolean).join(' ');
}

async function previewBotInvite(env: Env, parameter: string, actor: string) {
  const token = inviteTokenFromStartParam(parameter);
  const invite = token && await findInvite(env.DB_BINDING, token);
  if (!invite) throw new InviteAcceptanceError('INVITE_UNAVAILABLE');
  if (invite.coach_telegram_user_id === actor) throw new InviteAcceptanceError('SELF_LINK');
  return { id: invite.id, coachName: inviteCoachName(invite) };
}

async function acceptClientInvite(
  env: Env, ctx: ExecutionContext | undefined, tokenHash: string,
  actor: { row: UserRow } | { telegramUser: TelegramInitUser; consentId: string },
): Promise<void> {
  const db = env.DB_BINDING;
  const invite = await findInviteByHash(db, tokenHash);
  if (!invite) throw new InviteAcceptanceError('INVITE_UNAVAILABLE');
  const telegramId = 'row' in actor ? actor.row.telegram_user_id : String(actor.telegramUser.id);
  if (invite.coach_telegram_user_id === telegramId || ('row' in actor && invite.coach_user_id === actor.row.id)) {
    throw new InviteAcceptanceError('SELF_LINK');
  }

  requireCloudMembershipConfiguration(env);
  const client = 'row' in actor ? actor.row : await resolveUser(db, actor.telegramUser);
  if (invite.coach_user_id === client.id) throw new InviteAcceptanceError('SELF_LINK');

  const [coachCloudId, clientCloudId] = await Promise.all([
    cloudIdForVerifiedTelegram(db, Number(invite.coach_telegram_user_id)),
    ensureTelegramAccountMapping(db, client)
      .then(() => cloudIdForVerifiedTelegram(db, Number(client.telegram_user_id))),
  ]).catch(() => [null, null]);
  const coachInternalId = coachCloudId && internalUserIdFromCloudId(coachCloudId);
  const clientInternalId = clientCloudId && internalUserIdFromCloudId(clientCloudId);
  if (!coachInternalId || !clientInternalId) throw new CloudMembershipError('CLOUD_MEMBERSHIP_UNAVAILABLE', 503);

  // Bound the bot provisioning request so a failed attempt can release the consent for retry.
  const signal = 'consentId' in actor ? AbortSignal.timeout(25_000) : undefined;
  const cloudFetch: typeof fetch = signal ? (input, init) => fetch(input, { ...init, signal }) : fetch;
  await provisionInviteMembership(env, coachInternalId, clientInternalId, cloudFetch, {
    coach: inviteCoachName(invite),
    client: [client.first_name, client.last_name].filter(Boolean).join(' '),
  });

  // Dexie readback precedes the legacy projection. The bot receipt, role, link
  // and outbox (including missing rows for legacy clients) commit together.
  const statements = [
    db.prepare(`
      INSERT INTO coach_client (coach_user_id, client_user_id, invite_id)
      VALUES (?, ?, ?)
      ON CONFLICT(coach_user_id, client_user_id) DO UPDATE SET
        status = 'active',
        updated_at = CURRENT_TIMESTAMP
    `).bind(invite.coach_user_id, client.id, invite.id),
    db.prepare("INSERT OR IGNORE INTO user_role (user_id, role) VALUES (?, 'client')").bind(client.id),
  ];
  if ('consentId' in actor) {
    statements.push(
      db.prepare(`
        INSERT INTO account_replication_outbox (telegram_user_id, revision, next_attempt_at)
        VALUES (?, 1, ?) ON CONFLICT (telegram_user_id) DO NOTHING
      `).bind(clientInternalId, Date.now()),
      completeInviteConsent(db, actor.consentId, client.telegram_user_id),
    );
  }
  const [, roleInsert] = await db.batch(statements);
  if ('consentId' in actor) {
    // The required mutations are already durable. The existing cron recovers
    // delivery if this Worker ends before immediate delivery finishes.
    await deliverAccountReplicas(env, client.telegram_user_id).catch(() => {
      console.warn('TELEGRAM_INVITE_REPLICATION_ATTEMPT_FAILED');
    });
  } else if ((roleInsert?.meta.changes ?? 0) > 0) {
    queueImmediateAccountDelivery(env, ctx, client.telegram_user_id);
  }
}

const trackingTypes = new Set<TrackingType>(['weight_reps', 'time', 'time_distance', 'time_reps', 'time_weight']);
const exerciseCategoryCodes = new Set<ExerciseCategoryCode>([
  'chest', 'arms', 'back', 'legs', 'shoulders', 'core', 'full_body', 'cardio', 'other',
]);
const exerciseEquipmentCodes = new Set<ExerciseEquipmentCode>([
  'bodyweight', 'barbell', 'dumbbell_single', 'dumbbell_pair', 'cable', 'machine', 'other',
]);

function isTrackingType(value: unknown): value is TrackingType {
  return typeof value === 'string' && trackingTypes.has(value as TrackingType);
}

function isExerciseCategoryCode(value: unknown): value is ExerciseCategoryCode {
  return typeof value === 'string' && exerciseCategoryCodes.has(value as ExerciseCategoryCode);
}

function isExerciseEquipmentCode(value: unknown): value is ExerciseEquipmentCode {
  return typeof value === 'string' && exerciseEquipmentCodes.has(value as ExerciseEquipmentCode);
}

async function handleExerciseRoute(request: Request, env: Env, clientUserId: number, ctx?: ExecutionContext): Promise<Response> {
  const auth = await requireUser(request, env, ctx);
  requireRole(auth, 'coach');
  await requireCoachClient(env.DB_BINDING, auth.row.id, clientUserId);

  const url = new URL(request.url);
  if (request.method === 'GET') {
    const search = (url.searchParams.get('search') ?? '').trim().slice(0, 100);
    const exercises = await listExercisesForClient(env.DB_BINDING, auth.row.id, clientUserId, search);
    return json({ exercises });
  }

  if (request.method === 'POST') {
    let body: {
      scope?: unknown;
      name?: unknown;
      description?: unknown;
      trackingType?: unknown;
      categoryCode?: unknown;
      equipmentCode?: unknown;
    } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
    }

    if (body.scope !== 'coach' && body.scope !== 'client') {
      throw new HttpError(400, 'INVALID_SCOPE', 'Exercise scope must be coach or client');
    }
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (!name) throw new HttpError(400, 'INVALID_NAME', 'Exercise name is required');
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) || null : null;
    if (!isTrackingType(body.trackingType)) {
      throw new HttpError(400, 'INVALID_TRACKING_TYPE', 'Unsupported exercise tracking type');
    }
    if (!isExerciseCategoryCode(body.categoryCode)) {
      throw new HttpError(400, 'INVALID_CATEGORY', 'Unsupported exercise category');
    }
    if (!isExerciseEquipmentCode(body.equipmentCode)) {
      throw new HttpError(400, 'INVALID_EQUIPMENT', 'Unsupported exercise equipment');
    }

    const exercise = await createExerciseForClient(env.DB_BINDING, auth.row.id, clientUserId, {
      scope: body.scope,
      name,
      description,
      trackingType: body.trackingType,
      categoryCode: body.categoryCode,
      equipmentCode: body.equipmentCode,
    });

    if (!exercise) throw new HttpError(409, 'EXERCISE_EXISTS', 'An exercise with this name already exists in this scope');
    return json({ exercise }, { status: 201 });
  }

  throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
}

async function handleApi(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === '/api/auth/password/register') {
    return json({ error: { code: 'PASSWORD_REGISTRATION_MOVED' } }, {
      status: 410, headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (url.pathname.startsWith('/api/discussion-media/')) {
    return handleDiscussionR2MediaRoute(request, env);
  }

  if (url.pathname === '/api/diagnostics/browser-video-recording') {
    return handleBrowserVideoRecordingDiagnostic(request, env);
  }

  if (url.pathname === '/api/diagnostics/video-recording') {
    return handleVideoRecordingDiagnostic(request, env);
  }

  if (url.pathname === '/api/dexie-cloud/tokens') {
    return handleDexieCloudTokenRoute(request, env);
  }

  if (url.pathname === '/api/cloud/profile/source') {
    return currentTelegramAvatarSource(request, env);
  }
  if (url.pathname === '/api/cloud/profile/sync') {
    return syncOwnContactProfile(request, env);
  }

  if (url.pathname === '/api/cloud/schedule/confirm') {
    return handleCloudSchedulingConfirm(request, env);
  }

  if (url.pathname === '/api/config' && request.method === 'GET') {
    return json({ theme: await getGlobalTheme(env.DB_BINDING) });
  }

  if (url.pathname.startsWith('/api/workout-sessions')) {
    const auth = await requireUser(request, env, ctx);
    return handleWorkoutSessionRoute(request, env.DB_BINDING, auth.row.id);
  }

  if (url.pathname.startsWith('/api/schedule')) {
    const auth = await requireUser(request, env, ctx);
    return handleScheduleRoute(request, env.DB_BINDING, auth.row.id, auth.roles);
  }

  if (url.pathname === '/api/exercise-media/personal') {
    return handlePersonalExerciseMedia(request, env);
  }
  const personalMediaMatch = url.pathname.match(/^\/api\/exercise-media\/personal\/([^/]+)$/);
  if (personalMediaMatch) return handlePersonalExerciseMedia(request, env, personalMediaMatch[1]);

  const base2MediaMatch = url.pathname.match(/^\/api\/exercise-media\/base2\/v1\/([a-f0-9]{64}\.(?:gif|webp))$/);
  if (base2MediaMatch) {
    return handleBase2MediaRoute(request, env.R2_BINDING_MEZFIT, base2MediaMatch[1]);
  }

  const mediaMatch = url.pathname.match(/^\/api\/exercise-media\/gym_keeper_apk\/([^/]+)$/);
  if (mediaMatch) {
    let referenceKey = '';
    try {
      referenceKey = decodeURIComponent(mediaMatch[1]);
    } catch {
      return new Response(null, { status: 404 });
    }
    return handleExerciseMediaRoute(request, env.DB_BINDING, env.R2_BINDING_MEZFIT, referenceKey);
  }

  if (url.pathname === '/api/coach/exercises' || /^\/api\/coach\/exercises\/\d+(?:\/favourite)?$/.test(url.pathname)) {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    return handleCoachExerciseCatalogueRoute(request, env.DB_BINDING, auth.row.id);
  }

  const exerciseMatch = url.pathname.match(/^\/api\/coach\/clients\/(\d+)\/exercises$/);
  if (exerciseMatch) return handleExerciseRoute(request, env, Number(exerciseMatch[1]), ctx);

  const programSetMatch = url.pathname.match(/^\/api\/coach\/program-exercises\/(\d+)\/sets$/);
  if (programSetMatch) {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    return handleCoachProgramSetRoute(request, env.DB_BINDING, auth.row.id, Number(programSetMatch[1]));
  }

  if (url.pathname === '/api/coach/programs' && request.method === 'GET') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const [programs, clients] = await Promise.all([
      listProgramsForUserByCoach(env.DB_BINDING, auth.row.id, auth.row.id),
      listClientProgramsForCoach(env.DB_BINDING, auth.row.id),
    ]);
    return json({ programs, clients });
  }

  if (url.pathname === '/api/coach/programs' && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
    }
    if (typeof parsedBody !== 'object' || parsedBody === null || Array.isArray(parsedBody)) {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
    }
    const body = parsedBody as { name?: unknown; owner?: unknown };

    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (!name) throw new HttpError(400, 'INVALID_PROGRAM_NAME', 'Program name is required');

    const owner = body.owner;
    let ownerUserId: number;
    if (typeof owner === 'object' && owner !== null && 'type' in owner && owner.type === 'self') {
      ownerUserId = auth.row.id;
    } else if (
      typeof owner === 'object'
      && owner !== null
      && 'type' in owner
      && owner.type === 'client'
      && 'clientUserId' in owner
      && typeof owner.clientUserId === 'number'
      && Number.isInteger(owner.clientUserId)
      && owner.clientUserId > 0
    ) {
      ownerUserId = owner.clientUserId;
      await requireCoachClient(env.DB_BINDING, auth.row.id, ownerUserId);
    } else {
      throw new HttpError(400, 'INVALID_PROGRAM_OWNER', 'Program owner is required');
    }

    const program = await createProgramForUser(env.DB_BINDING, ownerUserId, auth.row.id, name);
    return json({ program }, { status: 201 });
  }

  const programDetailsMatch = url.pathname.match(/^\/api\/coach\/programs\/(\d+)$/);
  if (programDetailsMatch && request.method === 'GET') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const programId = Number(programDetailsMatch[1]);
    await requireProgramOwner(env.DB_BINDING, auth.row.id, programId);
    const details = await getCoachProgramDetails(env.DB_BINDING, programId, auth.row.id);
    if (!details) throw new HttpError(404, 'PROGRAM_NOT_FOUND', 'Program not found');
    return json({ details });
  }

  const programPhaseCreateMatch = url.pathname.match(/^\/api\/coach\/programs\/(\d+)\/phases$/);
  if (programPhaseCreateMatch && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const programId = Number(programPhaseCreateMatch[1]);
    await requireProgramOwner(env.DB_BINDING, auth.row.id, programId);

    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
    }
    if (typeof parsedBody !== 'object' || parsedBody === null || Array.isArray(parsedBody)) {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be a JSON object');
    }
    const body = parsedBody as { name?: unknown };
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    if (!name) throw new HttpError(400, 'INVALID_PHASE_NAME', 'Phase name is required');

    const phase = await createProgramPhase(env.DB_BINDING, programId, auth.row.id, name);
    if (!phase) throw new HttpError(404, 'PROGRAM_NOT_FOUND', 'Program not found');
    return json({ phase }, { status: 201 });
  }

  const programPhaseDeleteMatch = url.pathname.match(/^\/api\/coach\/programs\/(\d+)\/phases\/(\d+)$/);
  if (programPhaseDeleteMatch && request.method === 'DELETE') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const programId = Number(programPhaseDeleteMatch[1]);
    const phaseId = Number(programPhaseDeleteMatch[2]);
    await requireProgramOwner(env.DB_BINDING, auth.row.id, programId);
    if (!(await getCoachProgramDetails(env.DB_BINDING, programId, auth.row.id))) {
      throw new HttpError(404, 'PROGRAM_NOT_FOUND', 'Program not found');
    }

    const result = await deleteProgramPhase(env.DB_BINDING, programId, phaseId);
    if (result === 'not_found') throw new HttpError(404, 'PHASE_NOT_FOUND', 'Phase not found');
    if (result === 'in_use') throw new HttpError(409, 'PHASE_IN_USE', 'Phase has workout history and cannot be deleted');

    const details = await getCoachProgramDetails(env.DB_BINDING, programId, auth.row.id);
    if (!details) throw new HttpError(404, 'PROGRAM_NOT_FOUND', 'Program not found');
    return json({ details });
  }

  const duplicateProgramMatch = url.pathname.match(/^\/api\/coach\/programs\/(\d+)\/duplicate$/);
  if (duplicateProgramMatch && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const programId = Number(duplicateProgramMatch[1]);
    await requireProgramOwner(env.DB_BINDING, auth.row.id, programId);
    const program = await duplicateProgram(env.DB_BINDING, programId, auth.row.id);
    return json({ program }, { status: 201 });
  }

  if (url.pathname === '/api/coach/programs/reorder' && request.method === 'PUT') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
    }
    if (typeof parsedBody !== 'object' || parsedBody === null || Array.isArray(parsedBody) || !('programIds' in parsedBody)) {
      throw new HttpError(400, 'INVALID_PROGRAM_ORDER', 'Program order is required');
    }
    const programIds = parsedBody.programIds;
    if (!Array.isArray(programIds) || programIds.length === 0 || !programIds.every((id) => Number.isInteger(id) && id > 0)) {
      throw new HttpError(400, 'INVALID_PROGRAM_ORDER', 'Program order is invalid');
    }
    const ownerUserId = await requireProgramOwner(env.DB_BINDING, auth.row.id, programIds[0]);
    try {
      await reorderPrograms(env.DB_BINDING, ownerUserId, auth.row.id, programIds);
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_PROGRAM_ORDER') {
        throw new HttpError(400, 'INVALID_PROGRAM_ORDER', 'Program order is invalid');
      }
      throw error;
    }
    return json({ ok: true });
  }

  if (url.pathname === '/api/health' && request.method === 'GET') {
    const result = await env.DB_BINDING.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    return json({
      ok: result?.ok === 1,
      service: 'mezfit',
      d1: result?.ok === 1 ? 'connected' : 'unexpected',
      r2: env.R2_BINDING_MEZFIT ? 'bound' : 'missing',
    });
  }

  if (url.pathname === '/api/telegram/notification-opened' && request.method === 'POST') {
    const initData = request.headers.get('x-telegram-init-data') ?? '';
    const auth = await validateTelegramInitData(initData, env.TELEGRAM_BOT_TOKEN);
    const receipt = parseNotificationStartParam(auth.startParam ?? null)?.receipt;
    if (receipt) {
      const dismissal = dismissTelegramNotification(env, String(auth.user.id), receipt).catch(() => {
        console.error('TELEGRAM_NOTIFICATION_DISMISS_FAILED');
      });
      if (ctx) ctx.waitUntil(dismissal);
      else await dismissal;
    }
    return json({ ok: true });
  }

  if (url.pathname === '/api/me' && request.method === 'GET') {
    const auth = await requireUser(request, env, ctx);
    try {
      await ensureTelegramAccountMapping(env.DB_BINDING, auth.row);
    } catch {
      // A temporary mapping failure must not prevent access to the legacy profile.
      // Telegram-only operations will retry or fail closed until the link is ready.
      console.warn('TELEGRAM_ACCOUNT_MAPPING_UNAVAILABLE');
    }
    return json({ user: userView(auth.row), roles: auth.roles });
  }

  if (url.pathname === '/api/telegram/chat-activation' && request.method === 'GET') {
    const auth = await requireUser(request, env, ctx);
    try {
      const activated = await telegramChatIsActivated(auth.row.telegram_user_id, env.TELEGRAM_BOT_TOKEN);
      return json({ activated });
    } catch {
      throw new HttpError(503, 'TELEGRAM_CHAT_CHECK_UNAVAILABLE', 'Не удалось проверить активацию Mezfit. Повторите попытку.');
    }
  }

  if (url.pathname === '/api/me/roles' && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    let body: { role?: string } = {};
    try {
      body = (await request.json()) as { role?: string };
    } catch {
      // Validation below returns a stable 400 response.
    }

    if (body.role !== 'coach' && body.role !== 'client') {
      throw new HttpError(400, 'INVALID_ROLE', 'Role must be coach or client');
    }

    const insert = await env.DB_BINDING
      .prepare('INSERT OR IGNORE INTO user_role (user_id, role) VALUES (?, ?)')
      .bind(auth.row.id, body.role)
      .run();
    if (insert.meta.changes > 0) queueImmediateAccountDelivery(env, ctx, auth.row.telegram_user_id);

    return json({ user: userView(auth.row), roles: await getRoles(env.DB_BINDING, auth.row.id) });
  }

  const testResetMatch = url.pathname.match(/^\/api\/coach\/clients\/([1-9]\d*)\/test-relationship$/);
  if (testResetMatch && request.method === 'DELETE') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');
    const clientInternalId = internalUserIdFromCloudId('tg:' + testResetMatch[1]);
    if (!clientInternalId) throw new HttpError(400, 'INVALID_CLIENT', 'Invalid client identity');
    // Destructive test capability is disabled by default. Grant it only to
    // explicitly listed verified test coaches in Worker secret/vars.
    const resetConfig = env as Env & { TEST_CONNECTION_RESET_COACH_IDS?: string };
    if (!resetConfig.TEST_CONNECTION_RESET_COACH_IDS?.split(',')
      .some(value => value.trim() === auth.row.telegram_user_id)) {
      throw new HttpError(403, 'TEST_RESET_FORBIDDEN', 'Test relationship reset is not enabled for this coach');
    }
    const coachCloudId = await cloudIdForVerifiedTelegram(env.DB_BINDING, Number(auth.row.telegram_user_id))
      .catch(() => null);
    const coachInternalId = coachCloudId && internalUserIdFromCloudId(coachCloudId);
    if (!coachInternalId) throw new HttpError(503, 'ACCOUNT_IDENTITY_UNAVAILABLE', 'Account identity unavailable');
    if (clientInternalId === coachInternalId) throw new HttpError(400, 'INVALID_CLIENT', 'Invalid client identity');

    const pair = await env.DB_BINDING.prepare(`
      SELECT cc.client_user_id AS id FROM coach_client cc
      JOIN password_credentials AS identity ON identity.app_user_id = cc.client_user_id
      WHERE cc.coach_user_id = ? AND identity.user_id = ? AND cc.status = 'active'
    `).bind(auth.row.id, Number(clientInternalId)).first<{ id: number }>();
    if (!pair) throw new HttpError(404, 'CLIENT_NOT_FOUND', 'Client is not linked to this coach');

    await resetTestCloudRelationship(env, coachInternalId, clientInternalId, fetch);
    // D1 legacy history is deliberately test-only disposable. Delete only
    // this pair's old graph and deactivate the link atomically after Cloud
    // deletion; a D1 failure leaves the link active for an authorized retry.
    await resetLegacyTestRelationship(env.DB_BINDING, auth.row.id, pair.id);
    return json({ ok: true });
  }

  if (url.pathname === '/api/coach/client-invites' && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    requireRole(auth, 'coach');

    let body: { label?: string } = {};
    try {
      body = (await request.json()) as { label?: string };
    } catch {
      // An empty label is allowed.
    }
    const label = body.label?.trim().slice(0, 120) || null;
    const token = createOpaqueToken();
    const tokenHash = await sha256Hex(token);

    await env.DB_BINDING
      .prepare(`
        INSERT INTO coach_client_invite (coach_user_id, token_hash, label, expires_at)
        VALUES (?, ?, ?, datetime('now', '+30 days'))
      `)
      .bind(auth.row.id, tokenHash, label)
      .run();

    const startParam = `invite_${token}`;
    const launch = botInviteLinksEnabled(env) ? 'start' : 'startapp';
    return json({
      startParam,
      telegramUrl: `https://t.me/${env.TELEGRAM_BOT_USERNAME}?${launch}=${startParam}`,
      expiresInDays: 30,
    }, { status: 201 });
  }

  if (url.pathname === '/api/invite/current' && request.method === 'GET') {
    const auth = await requireUser(request, env, ctx);
    const token = inviteTokenFromStartParam(resolveInviteStartParam(request, auth.startParam));
    if (!token) return json({ invite: null });

    const invite = await findInvite(env.DB_BINDING, token);
    // A legacy D1 relationship does not prove Dexie Cloud membership after cutover.
    // Keep explicit consent available so the accept route can repair a missing realm.
    if (!invite || invite.coach_user_id === auth.row.id) return json({ invite: null });

    return json({
      invite: {
        label: invite.label,
        expiresAt: invite.expires_at,
        coach: {
          firstName: invite.coach_first_name,
          lastName: invite.coach_last_name,
          username: invite.coach_username,
        },
      },
    });
  }

  if (url.pathname === '/api/invite/current/accept' && request.method === 'POST') {
    const auth = await requireUser(request, env, ctx);
    const token = inviteTokenFromStartParam(resolveInviteStartParam(request, auth.startParam));
    if (!token) throw new HttpError(400, 'INVITE_MISSING', 'No invite is attached to this Mini App launch');

    try {
      await acceptClientInvite(env, ctx, await sha256Hex(token), auth);
    } catch (error) {
      if (error instanceof InviteAcceptanceError) {
        if (error.code === 'INVITE_UNAVAILABLE') {
          throw new HttpError(410, error.code, 'Invite is invalid, revoked, or expired');
        }
        throw new HttpError(400, error.code, 'Coach cannot accept their own invite');
      }
      throw error;
    }

    return json({ ok: true, roles: await getRoles(env.DB_BINDING, auth.row.id) });
  }

  throw new HttpError(404, 'NOT_FOUND', 'API route not found');
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname === BOT_WEBHOOK_PATH) {
      return handleTelegramBotWebhook(request, env, {
        preview: (parameter, actor) => previewBotInvite(env, parameter, actor),
        accept: (tokenHash, telegramUser, consentId) =>
          acceptClientInvite(env, ctx, tokenHash, { telegramUser, consentId }),
      });
    }

    try {
      return (await receiveDiscussionNotifications(request, env, ctx)) ?? await handleApi(request, env, ctx);
    } catch (error) {
      if (error instanceof TelegramAuthError) {
        return json({ error: { code: 'UNAUTHORIZED', message: error.message } }, { status: 401 });
      }
      if (error instanceof CloudMembershipError) {
        return json({ error: { code: error.code, message: url.pathname.includes('/test-relationship')
          ? 'Не удалось завершить сброс связи. Повторите попытку.'
          : 'Не удалось подключиться к тренеру. Повторите попытку.' } },
          { status: error.status });
      }
      if (error instanceof HttpError) {
        return json({ error: { code: error.code, message: error.message } }, { status: error.status });
      }

      console.error('Unhandled API error', error);
      return json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } }, { status: 500 });
    }
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const [replication, ...notifications] = await Promise.allSettled([
      deliverAccountReplicas(env),
      // Real delivery time, not the nominal Cron timestamp, prevents stale reminders after delays.
      sendWorkoutReminders(env, Date.now()),
      sendDiscussionNotifications(env),
      Promise.resolve().then(() => env.DB_BINDING.prepare(
        'DELETE FROM telegram_notification_receipts WHERE expires_at <= ?',
      ).bind(Date.now()).run()),
    ]);
    if (replication.status === 'rejected') console.error('ACCOUNT_REPLICATION_TICK_FAILED');
    if (notifications.some(result => result.status === 'rejected')) {
      console.error('NOTIFICATIONS_TICK_FAILED');
      throw new Error('NOTIFICATIONS_TICK_FAILED');
    }
    if (replication.status === 'rejected') throw new Error('ACCOUNT_REPLICATION_TICK_FAILED');
  },
} satisfies ExportedHandler<Env>;
