import { isWebInviteToken, webInviteUrl } from './invite/webInviteUrl';
import type { DexieCloudOptions } from 'dexie-cloud-addon';
import type { VideoRecordingDiagnostic } from '../shared/video-recording-diagnostic';
import { isPasswordUserId, parseBrowserSession, type BrowserSession, type PasswordBrowserIdentity } from './auth/browserSession';
import { requestAndroidAuth } from './auth/androidAuth';
import { isNativeAndroid } from './platform/capacitor';
import { compressTelegramAvatar } from './media/telegram-avatar-compress';
import { localizeBundledExerciseName } from './exerciseLocalization';
import type { SetEntryFactDraft } from './workout/setEntryTypes';
import type { ActiveWorkoutSession, OpenWorkoutSessionSummary, WorkoutSessionState, WorkoutStartInput } from './workout/workoutSessionTypes';

export type Role = 'coach' | 'client';
export type ExerciseScope = 'global' | 'coach' | 'client';
export type TrackingType = 'weight_reps' | 'time' | 'time_distance' | 'time_reps' | 'time_weight';
export type ExerciseCategoryCode = 'chest' | 'arms' | 'back' | 'legs' | 'shoulders' | 'core' | 'full_body' | 'cardio' | 'other';
export type ExerciseEquipmentCode = 'bodyweight' | 'barbell' | 'dumbbell_single' | 'dumbbell_pair' | 'cable' | 'machine' | 'other';
export type ExerciseSort = 'alphabetical' | 'reference';
export type ProgramStatus = 'active' | 'draft' | 'finished';
export type ProgramPhaseStatus = 'pending' | 'active' | 'finished';
export type CreateCoachProgramOwner = { type: 'self' } | { type: 'client'; clientUserId: number };

export type ScheduleOccurrenceStatus = 'scheduled' | 'in_progress' | 'completed';

export interface SchedulePersonSummary {
  id: number;
  firstName: string;
  lastName: string | null;
  username: string | null;
  photoUrl: string | null;
}

export interface ScheduleOccurrence {
  id: number;
  calendarDate: string;
  dateKey: number;
  startMinute: number;
  durationMinutes: number;
  status: ScheduleOccurrenceStatus;
  createdByUserId: number;
  program: { id: number; name: string };
  phase: { id: number; name: string };
  day: { id: number; name: string; position: number };
  coach: SchedulePersonSummary;
  client: SchedulePersonSummary;
  sessionId: number | null;
}

export interface ScheduleOccurrenceTimingInput {
  date: string;
  startMinute: number;
  durationMinutes: number;
}

export interface AppUser {
  id: number;
  telegramUserId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  languageCode: string | null;
  photoUrl: string | null;
  isPremium: boolean;
}

export interface MeResponse {
  user: AppUser;
  roles: Role[];
}

export interface ClientInvitePreview {
  label: string | null;
  expiresAt: string;
  coach: {
    firstName: string;
    lastName: string | null;
    username: string | null;
  };
}

export interface ProgramListItem {
  id: number;
  userId: number;
  name: string;
  status: ProgramStatus;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ProgramOwner {
  id: number;
  firstName: string;
  lastName: string | null;
  username: string | null;
  photoUrl: string | null;
}

export interface ProgramOwnerGroup {
  owner: ProgramOwner;
  programs: ProgramListItem[];
}

export interface ProgramPhaseExerciseDetails {
  programExerciseId: number;
  dayId: number;
  dayName: string;
  dayPosition: number;
  position: number;
  setCount: number;
  completed: boolean;
  notes: string | null;
  exercise: ExerciseDefinition;
}

export interface ProgramPhaseDetails {
  id: number;
  name: string;
  position: number;
  status: ProgramPhaseStatus;
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  completedExerciseCount: number;
  exerciseCount: number;
  progressPercent: number;
  exercises: ProgramPhaseExerciseDetails[];
}

export interface CoachProgramDetails {
  program: ProgramListItem;
  owner: ProgramOwner;
  ownerType: 'self' | 'client';
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  completedExerciseCount: number;
  exerciseCount: number;
  progressPercent: number;
  phases: ProgramPhaseDetails[];
}

export interface PlannedSetInput {
  setNumber: number;
  weightKg: number | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceMeters: number | null;
}

export interface PlannedSet extends PlannedSetInput {
  id: number;
  programExerciseId: number;
}

export interface ExerciseDefinition {
  id: number;
  scope: ExerciseScope;
  name: string;
  description: string | null;
  tracking_type: TrackingType;
  category_code: ExerciseCategoryCode | null;
  equipment_code: ExerciseEquipmentCode | null;
  reference_source: string | null;
  reference_key: string | null;
  reference_media_url: string | null;
  is_favourite: boolean;
  can_edit: boolean;
}

export interface ExerciseDefinitionInput {
  name: string;
  description?: string;
  trackingType: TrackingType;
  categoryCode: ExerciseCategoryCode;
  equipmentCode: ExerciseEquipmentCode;
}

export interface CoachExerciseFilters {
  search?: string;
  categoryCode?: ExerciseCategoryCode | '';
  trackingType?: TrackingType | '';
  favouritesOnly?: boolean;
  sort?: ExerciseSort;
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

const russianApiErrors: Record<string, string> = {
  EXERCISE_EXISTS: 'Упражнение с таким названием уже существует',
  EXERCISE_READ_ONLY: 'Базовое упражнение нельзя изменять',
  EXERCISE_NOT_FOUND: 'Упражнение не найдено',
  INVALID_EXERCISE: 'Выберите хотя бы одно упражнение',
  INVALID_NAME: 'Укажите название упражнения',
  INVALID_TRACKING_TYPE: 'Выбран неподдерживаемый тип учёта результата',
  INVALID_CATEGORY: 'Выбрана неподдерживаемая категория',
  INVALID_EQUIPMENT: 'Выбран неподдерживаемый тип оборудования',
  INVALID_FAVOURITE: 'Не удалось изменить избранное',
  INVALID_PROGRAM_NAME: 'Укажите название программы',
  INVALID_PROGRAM_OWNER: 'Выберите владельца программы',
  INVALID_PHASE_NAME: 'Укажите название фазы',
  INVALID_SET_NUMBER: 'Номер подхода указан неверно',
  INVALID_SET_METRICS: 'Параметры подхода указаны неверно',
  INVALID_PROGRAM: 'Выбранная программа недоступна',
  PROGRAM_NOT_FOUND: 'Программа не найдена',
  PROGRAM_EXERCISE_NOT_FOUND: 'Упражнение программы не найдено',
  PHASE_NOT_FOUND: 'Фаза не найдена',
  PHASE_IN_USE: 'Фазу с историей тренировок нельзя удалить',
  PROGRAM_SELECTION_REQUIRED: 'Выберите программу для тренировки',
  PROGRAM_DAY_INVALID: 'Выбранный день программы больше недоступен',
  INVALID_WORKOUT_TYPE: 'Выберите тип тренировки',
  WORKOUT_NOT_FOUND: 'Тренировка не найдена',
  WORKOUT_STATE_INVALID: 'Тренировка находится в неподходящем состоянии',
  SET_NOT_FOUND: 'Подход не найден',
  INVALID_SET_FACT: 'Не удалось сохранить данные подхода',
  INVALID_EXERCISE_ORDER: 'Не удалось сохранить порядок упражнений',
  INVALID_SCHEDULE_REQUEST: 'Не удалось сохранить параметры тренировки',
  SCHEDULE_TOO_LARGE: 'План тренировки слишком большой. Уменьшите количество упражнений или материалов',
  SCHEDULE_FORBIDDEN: 'Нет доступа к расписанию этого спортсмена',
  SCHEDULE_COACH_REQUIRED: 'Тренировку с тренером может назначить только этот тренер',
  SCHEDULE_EXERCISE_UNAVAILABLE: 'Одно из упражнений недоступно для этой тренировки',
  SCHEDULE_KEY_CONFLICT: 'Этот черновик уже был отправлен с другими параметрами. Откройте расписание заново',
  CLOUD_BOOKING_UNAVAILABLE: 'Облако временно недоступно. Черновик сохранён, попробуйте ещё раз',
  CLOUD_BOOKING_INVALID_RESPONSE: 'Не удалось получить подтверждение из облака. Черновик сохранён',
  CLOUD_BOOKING_INTEGRITY_ERROR: 'Не удалось проверить сохранённую тренировку. Черновик сохранён',
  CLOUD_BOOKING_NOT_CONFIRMED: 'Сохранение тренировки пока не подтверждено. Черновик сохранён, попробуйте ещё раз',
  BOOKING_FAILED: 'Не удалось сохранить тренировку. Черновик сохранён, попробуйте ещё раз',
  INVALID_ACTOR: 'Не удалось подтвердить пользователя. Откройте приложение заново',
  INVALID_JSON: 'Не удалось отправить параметры тренировки',
  METHOD_NOT_ALLOWED: 'Это действие сейчас недоступно',
  INVALID_SCHEDULE_ROLE: 'Режим расписания недоступен',
  INVALID_SCHEDULE_RANGE: 'Выбран слишком большой диапазон расписания',
  INVALID_SCHEDULE_TARGET: 'Не удалось определить клиента или день программы',
  INVALID_SCHEDULE_TIME: 'Время тренировки указано неверно',
  SCHEDULE_TARGET_NOT_FOUND: 'День программы недоступен для этого клиента',
  SCHEDULE_DATE_NOT_FOUND: 'Дата находится вне календарного справочника',
  SCHEDULE_OCCURRENCE_NOT_FOUND: 'Тренировка в расписании не найдена',
  SCHEDULE_OCCURRENCE_LOCKED: 'Начатую или завершённую тренировку нельзя переносить',
  INVALID_SCHEDULE_DATE: 'Дата тренировки указана неверно',
  SCHEDULE_OCCURRENCE_INVALID: 'Запланированная тренировка больше недоступна',
  TEST_RESET_FORBIDDEN: 'Сброс доступен только разрешённым тестовым тренерам',
  INVALID_CLIENT: 'Некорректный идентификатор клиента',
  CLIENT_NOT_FOUND: 'Клиент не найден или больше не связан с тренером',
  COACH_NOT_FOUND: 'Тренер не найден или больше не связан с клиентом',
  ROLE_REQUIRED: 'Для этого действия требуется другой режим приложения',
  UNAUTHORIZED: 'Не удалось подтвердить Telegram-сессию',
  NOT_FOUND: 'Запрошенный раздел не найден',
};

const INVITE_START_PARAM_HEADER = 'x-mezfit-invite-start-param';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function localizeExercise(exercise: ExerciseDefinition): ExerciseDefinition {
  return {
    ...exercise,
    name: localizeBundledExerciseName(exercise.name, exercise.reference_source),
  };
}

function isValidOccurrenceId(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}

function validateWorkoutOccurrenceIdentity(session: WorkoutSessionState): void {
  if (session.status === 'draft') {
    const suggestedDay = session.suggestedDay;
    if (suggestedDay) {
      const occurrenceId = suggestedDay.occurrenceId;
      const occurrenceIsValid = suggestedDay.resolution === 'scheduled_today'
        ? typeof occurrenceId === 'number' && Number.isInteger(occurrenceId) && occurrenceId > 0
        : occurrenceId === null;
      if (!occurrenceIsValid) {
        throw new ApiError(502, 'Некорректный ответ тренировки', 'INVALID_API_RESPONSE');
      }
    }
    return;
  }
  if (!isValidOccurrenceId(session.occurrenceId)) {
    throw new ApiError(502, 'Некорректный ответ тренировки', 'INVALID_API_RESPONSE');
  }
}

function localizeWorkoutSession(session: ActiveWorkoutSession): ActiveWorkoutSession {
  validateWorkoutOccurrenceIdentity(session);
  return {
    ...session,
    exercises: session.exercises.map((sessionExercise) => ({
      ...sessionExercise,
      exercise: localizeExercise(sessionExercise.exercise),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeSchedulePerson(value: unknown): SchedulePersonSummary | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'number'
    || !Number.isInteger(value.id)
    || value.id <= 0
    || typeof value.firstName !== 'string'
    || (value.lastName !== null && typeof value.lastName !== 'string')
    || (value.username !== null && typeof value.username !== 'string')
    || (value.photoUrl !== null && typeof value.photoUrl !== 'string')
  ) return null;

  return {
    id: value.id,
    firstName: value.firstName,
    lastName: value.lastName as string | null,
    username: value.username as string | null,
    photoUrl: value.photoUrl as string | null,
  };
}

function decodeScheduleNamed(value: unknown): { id: number; name: string } | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'number'
    || !Number.isInteger(value.id)
    || value.id <= 0
    || typeof value.name !== 'string'
  ) return null;
  return { id: value.id, name: value.name };
}

function decodeScheduleOccurrence(value: unknown): ScheduleOccurrence | null {
  if (!isRecord(value)) return null;
  const program = decodeScheduleNamed(value.program);
  const phase = decodeScheduleNamed(value.phase);
  const day = decodeScheduleNamed(value.day);
  const coach = decodeSchedulePerson(value.coach);
  const client = decodeSchedulePerson(value.client);
  const status = value.status;
  if (
    !program
    || !phase
    || !day
    || !coach
    || !client
    || !isRecord(value.day)
    || typeof value.day.position !== 'number'
    || !Number.isInteger(value.day.position)
    || value.day.position < 0
    || typeof value.id !== 'number'
    || !Number.isInteger(value.id)
    || value.id <= 0
    || typeof value.calendarDate !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(value.calendarDate)
    || typeof value.dateKey !== 'number'
    || !Number.isInteger(value.dateKey)
    || typeof value.startMinute !== 'number'
    || !Number.isInteger(value.startMinute)
    || value.startMinute < 0
    || value.startMinute > 1439
    || typeof value.durationMinutes !== 'number'
    || !Number.isInteger(value.durationMinutes)
    || value.durationMinutes <= 0
    || value.startMinute + value.durationMinutes > 1440
    || (status !== 'scheduled' && status !== 'in_progress' && status !== 'completed')
    || typeof value.createdByUserId !== 'number'
    || !Number.isInteger(value.createdByUserId)
    || value.createdByUserId <= 0
    || (value.sessionId !== null && (
      typeof value.sessionId !== 'number'
      || !Number.isInteger(value.sessionId)
      || value.sessionId <= 0
    ))
  ) return null;

  const expectedDateKey = Number(value.calendarDate.replaceAll('-', ''));
  if (value.dateKey !== expectedDateKey) return null;

  return {
    id: value.id,
    calendarDate: value.calendarDate,
    dateKey: value.dateKey,
    startMinute: value.startMinute,
    durationMinutes: value.durationMinutes,
    status,
    createdByUserId: value.createdByUserId,
    program,
    phase,
    day: { ...day, position: value.day.position },
    coach,
    client,
    sessionId: value.sessionId as number | null,
  };
}

function decodeScheduleOccurrencesResponse(value: unknown): { occurrences: ScheduleOccurrence[] } {
  if (!isRecord(value) || !Array.isArray(value.occurrences)) {
    throw new ApiError(502, 'Некорректный ответ расписания', 'INVALID_API_RESPONSE');
  }
  const occurrences = value.occurrences.map(decodeScheduleOccurrence);
  if (occurrences.some((occurrence) => occurrence === null)) {
    throw new ApiError(502, 'Некорректный ответ расписания', 'INVALID_API_RESPONSE');
  }
  return { occurrences: occurrences as ScheduleOccurrence[] };
}

function decodeScheduleOccurrenceResponse(value: unknown): { occurrence: ScheduleOccurrence } {
  if (!isRecord(value)) {
    throw new ApiError(502, 'Некорректный ответ расписания', 'INVALID_API_RESPONSE');
  }
  const occurrence = decodeScheduleOccurrence(value.occurrence);
  if (!occurrence) {
    throw new ApiError(502, 'Некорректный ответ расписания', 'INVALID_API_RESPONSE');
  }
  return { occurrence };
}

async function apiRequest<T>(initData: string, path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('x-telegram-init-data', initData);
  if (init?.body) headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    let payload: ApiErrorPayload = {};
    try {
      payload = (await response.json()) as ApiErrorPayload;
    } catch {
      // Keep the generic HTTP error below when the server did not return JSON.
    }
    const code = payload.error?.code;
    throw new ApiError(
      response.status,
      (code && russianApiErrors[code]) ?? payload.error?.message ?? `Ошибка запроса: ${response.status}`,
      code,
    );
  }
  return response.json<T>();
}

async function browserAuthRequest(action: 'session' | 'logout', signal?: AbortSignal): Promise<Response> {
  const response = isNativeAndroid() ? await requestAndroidAuth({ operation: action }, signal) : await fetch(`/auth/${action}`, {
    method: action === 'session' ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (!response.ok && !(action === 'session' && response.status === 401)) {
    throw new ApiError(response.status, 'Запрос браузерной авторизации не выполнен');
  }
  return response;
}

export async function getBrowserSession(signal?: AbortSignal): Promise<BrowserSession | null> {
  const response = await browserAuthRequest('session', signal);
  if (response.status === 401) return null;

  const value: unknown = await response.json().catch(() => null);
  const identity = parseBrowserSession(value);
  if (!identity) {
    throw new ApiError(502, 'Некорректный ответ браузерной авторизации', 'INVALID_API_RESPONSE');
  }
  return identity;
}

export async function logoutBrowserSession(): Promise<void> {
  const response = await browserAuthRequest('logout');
  const value: unknown = await response.json().catch(() => null);
  if (!isRecord(value) || value.authenticated !== false) {
    throw new ApiError(502, 'Некорректное подтверждение выхода', 'INVALID_API_RESPONSE');
  }
}

type BrowserCredentials = { login: string } & (
  { password: string; pin?: never } | { pin: string; password?: never }
);

export async function registerBrowserAccount(
  input: BrowserCredentials & { role: Role }, signal: AbortSignal,
): Promise<void> {
  const response = await fetch('/auth/password/register', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (response.status !== 201) throw new ApiError(response.status, 'Не удалось зарегистрироваться');
  const value: unknown = await response.json().catch(() => null);
  if (!isRecord(value) || !isPasswordUserId(value.userId)) {
    throw new ApiError(502, 'Некорректное подтверждение регистрации', 'INVALID_API_RESPONSE');
  }
}

export async function loginBrowserAccount(
  input: BrowserCredentials, signal: AbortSignal,
  options?: { bindSessionToLogin: boolean },
): Promise<PasswordBrowserIdentity> {
  const android = isNativeAndroid();
  const bindSessionToLogin = android || options?.bindSessionToLogin;
  let response: Response;
  if (android) {
    if (input.pin === undefined) throw new ApiError(400, 'Для входа нужен PIN-код');
    response = await requestAndroidAuth({ operation: 'login', body: { login: input.login, pin: input.pin } }, signal);
  } else {
    response = await fetch('/auth/password/login', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
  }
  if (!response.ok) throw new ApiError(response.status, 'Не удалось войти');
  const submitted = bindSessionToLogin
    ? parseBrowserSession(await response.json().catch(() => null)) : null;
  const identity = await getBrowserSession(signal);
  if (!identity || identity.telegramUserId !== null) {
    throw new ApiError(502, android ? 'Не удалось сохранить сессию Mezfit' : 'Браузер не сохранил сессию Mezfit');
  }
  if (bindSessionToLogin && (!submitted || submitted.telegramUserId !== null
    || submitted.userId !== identity.userId || identity.login !== input.login.toLowerCase())) {
    if (android) throw new ApiError(502, 'Не удалось подтвердить аккаунт Mezfit');
    throw new ApiError(409, webInviteErrors.WEB_INVITE_ACCOUNT_CHANGED, 'WEB_INVITE_ACCOUNT_CHANGED');
  }
  return identity;
}

export async function changeBrowserPasswordToPin(currentPassword: string, newPin: string, signal: AbortSignal): Promise<void> {
  const response = await fetch('/auth/password/login', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'change-pin', currentPassword, newPin }),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, 'Не удалось сохранить PIN-код',
      isRecord(result) && typeof result.error === 'string' ? result.error : undefined);
  }
  if (!isRecord(result) || result.changed !== true) throw new ApiError(502, 'Сервер не подтвердил смену пароля');
}

type BrowserInvitationRequest =
  | { action: 'create'; coachName: string }
  | { action: 'preview' | 'revoke'; token: string }
  | { action: 'accept'; token: string; expectedUserId: string };

const webInviteErrors: Record<string, string> = {
  WEB_INVITE_INVALID: 'Ссылка на приглашение недействительна.',
  WEB_INVITE_EXPIRED: 'Срок действия приглашения истёк.',
  WEB_INVITE_REVOKED: 'Тренер отозвал приглашение.',
  WEB_INVITE_SIGN_IN_REQUIRED: 'Сессия истекла. Войдите снова.',
  WEB_INVITE_ROLE_REQUIRED: 'Для этого действия нужна подходящая роль в Mezfit.',
  WEB_INVITE_ACCOUNT_CHANGED: 'Аккаунт изменился. Откройте приглашение заново.',
  WEB_INVITE_SELF: 'Нельзя подключиться к себе.',
  WEB_INVITE_RELATIONSHIP_CONFLICT: 'Не удалось подтвердить доступ к связи с тренером.',
  WEB_INVITE_UNAVAILABLE: 'Приглашения временно недоступны. Попробуйте ещё раз.',
};

async function browserInvitation(input: BrowserInvitationRequest, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch('/api/browser-invitations', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'strict-origin', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = isRecord(value) && typeof value.error === 'string' ? value.error : '';
    throw new ApiError(response.status,
      Object.hasOwn(webInviteErrors, code) ? webInviteErrors[code] : webInviteErrors.WEB_INVITE_UNAVAILABLE,
      code);
  }
  return value;
}

function invalidWebInviteResponse(): never {
  throw new ApiError(502, 'Некорректный ответ сервера приглашений.', 'INVALID_API_RESPONSE');
}

export async function createBrowserInvitation(coachName: string, signal?: AbortSignal): Promise<string> {
  const value = await browserInvitation({ action: 'create', coachName }, signal);
  if (!isRecord(value) || !isWebInviteToken(value.token)) invalidWebInviteResponse();
  return webInviteUrl(value.token);
}

export async function previewBrowserInvitation(token: string, signal?: AbortSignal): Promise<string> {
  const value = await browserInvitation({ action: 'preview', token }, signal);
  if (!isRecord(value) || typeof value.coachName !== 'string' || !value.coachName.trim()
    || value.coachName.length > 120) invalidWebInviteResponse();
  return value.coachName;
}

export async function acceptBrowserInvitation(
  token: string, expectedUserId: string, signal?: AbortSignal,
): Promise<string> {
  const value = await browserInvitation({ action: 'accept', token, expectedUserId }, signal);
  if (!isRecord(value) || typeof value.realmId !== 'string' || !/^rlm[a-f0-9]{28}$/.test(value.realmId)) {
    invalidWebInviteResponse();
  }
  return value.realmId;
}

export async function revokeBrowserInvitation(token: string, signal?: AbortSignal): Promise<void> {
  const value = await browserInvitation({ action: 'revoke', token }, signal);
  if (!isRecord(value) || value.revoked !== true) invalidWebInviteResponse();
}

export interface DiscussionMediaObjectInput {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
}
export type DiscussionR2MediaInput = DiscussionMediaObjectInput & (
  { initData: string; browserSubject?: never } | { browserSubject: string; initData?: never }
);

export interface DiscussionR2SignedPut {
  storageKey: string;
  putUrl: string;
  expiresAt: number;
}

export type DiscussionR2ReadInput = DiscussionR2MediaInput & {
  realmId: string;
  messageId: string;
  attachmentId: string;
};

export interface DiscussionR2SignedGet {
  storageKey: string;
  getUrl: string;
  expiresAt: number;
}

export type BrowserDiscussionMediaRequest = DiscussionMediaObjectInput & {
  operation: 'yandex-sign' | 'r2-sign' | 'r2-verify' | 'r2-read';
  expectedSubject: string;
};

/** The supplied subject is a consistency check. The server derives the actor
 * from the verified browser or Android session.
 */
export async function requestBrowserDiscussionMedia(
  operation: BrowserDiscussionMediaRequest['operation'],
  input: DiscussionMediaObjectInput, expectedSubject: string, signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const body: BrowserDiscussionMediaRequest = { ...input, operation, expectedSubject };
  const response = isNativeAndroid()
    ? await requestAndroidAuth({ operation: 'discussionMedia', body }, signal)
    : await fetch('/api/discussion-media/browser', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal,
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new ApiError(response.status, 'Не удалось подтвердить медиаоперацию', 'DISCUSSION_MEDIA_HTTP');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!isRecord(payload)) throw new ApiError(502, 'Некорректный ответ медиаоперации', 'INVALID_API_RESPONSE');
  return payload;
}

/** Typed API boundary for privileged media signing and verification.
 * File bytes never transit through the backend; only upload metadata does.
 */
async function discussionR2Request(
  action: 'sign' | 'verify' | 'read', input: DiscussionR2MediaInput, signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (typeof input.browserSubject === 'string') {
    const { browserSubject, ...metadata } = input;
    const operation = action === 'sign' ? 'r2-sign' : action === 'verify' ? 'r2-verify' : 'r2-read';
    return requestBrowserDiscussionMedia(operation, metadata, browserSubject, signal);
  }
  const response = await fetch('/api/discussion-media/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input), signal, credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new ApiError(response.status, 'Не удалось подтвердить загрузку медиа', 'DISCUSSION_R2_HTTP');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!isRecord(payload)) {
    throw new ApiError(502, 'Некорректный ответ загрузки медиа', 'INVALID_API_RESPONSE');
  }
  return payload;
}

export async function requestDiscussionR2Signature(
  input: DiscussionR2MediaInput, signal?: AbortSignal,
): Promise<DiscussionR2SignedPut> {
  const result = await discussionR2Request('sign', input, signal);
  if (typeof result.storageKey !== 'string' || typeof result.putUrl !== 'string'
    || typeof result.expiresAt !== 'number' || !Number.isSafeInteger(result.expiresAt)) {
    throw new ApiError(502, 'Некорректная подпись загрузки медиа', 'INVALID_API_RESPONSE');
  }
  return { storageKey: result.storageKey, putUrl: result.putUrl, expiresAt: result.expiresAt };
}

/** The Worker checks the verified identity, realm membership and the exact attachment
 * before issuing a short-lived private GET URL. The response never carries a token.
 */
export async function requestDiscussionR2ReadUrl(
  input: DiscussionR2ReadInput, signal?: AbortSignal,
): Promise<DiscussionR2SignedGet> {
  const result = await discussionR2Request('read', input, signal);
  if (result.storageKey !== input.storageKey || typeof result.getUrl !== 'string'
    || typeof result.expiresAt !== 'number' || !Number.isSafeInteger(result.expiresAt)) {
    throw new ApiError(502, 'Некорректная ссылка чтения медиа', 'INVALID_API_RESPONSE');
  }
  return { storageKey: input.storageKey, getUrl: result.getUrl, expiresAt: result.expiresAt };
}

export async function verifyDiscussionR2Upload(
  input: DiscussionR2MediaInput, signal?: AbortSignal,
): Promise<void> {
  const result = await discussionR2Request('verify', input, signal);
  if (result.present !== true) {
    throw new ApiError(502, 'Некорректное подтверждение файла', 'INVALID_API_RESPONSE');
  }
}

/** One-way authenticated technical error report. Never returns private data. */
export async function sendVideoRecordingDiagnostic(initData: string, report: VideoRecordingDiagnostic, expectedSubject?: string): Promise<void> {
  if (!initData) {
    // The existing private Browser Auth gateway verifies the same-origin session.
    const response = await fetch('/api/discussion-media/browser', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'diagnostic', report, expectedSubject }),
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new ApiError(response.status, 'Не удалось отправить диагностику', 'DISCUSSION_MEDIA_HTTP');
    }
    const result: unknown = await response.json().catch(() => null);
    if (!isRecord(result) || result.ok !== true) {
      throw new ApiError(502, 'Не удалось отправить диагностику', 'INVALID_API_RESPONSE');
    }
    return;
  }
  const response = await apiRequest<unknown>(initData, '/api/diagnostics/video-recording', {
    method: 'POST',
    body: JSON.stringify(report),
  });
  if (!isRecord(response) || response.ok !== true) {
    throw new ApiError(502, 'Не удалось отправить диагностику видеозаписи', 'INVALID_API_RESPONSE');
  }
}

type CloudFetchTokens = NonNullable<DexieCloudOptions['fetchTokens']>;
export type CloudTokenResponse = Awaited<ReturnType<CloudFetchTokens>>;

function isCloudTokenResponse(value: unknown): value is CloudTokenResponse {
  if (!isRecord(value) || !isRecord(value.claims)) return false;
  return value.type === 'tokens'
    && typeof value.claims.sub === 'string'
    && typeof value.accessToken === 'string'
    && value.accessToken.length > 0
    && typeof value.accessTokenExpiration === 'number'
    && ['demo', 'eval', 'prod', 'client'].includes(String(value.userType));
}

function requestBrowserDexieToken(publicKey: string, signal?: AbortSignal): Promise<Response> {
  if (isNativeAndroid()) return requestAndroidAuth({ operation: 'dexieTokens', body: { public_key: publicKey } }, signal);
  return fetch('/api/dexie-cloud/tokens', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ public_key: publicKey }),
    signal,
  });
}

export async function getBrowserDexieCloudTokens(
  userId: string,
  params: Parameters<CloudFetchTokens>[0],
): Promise<CloudTokenResponse> {
  const { public_key: publicKey } = params;
  if (!publicKey) throw new ApiError(400, 'Не найден публичный ключ устройства Dexie Cloud');
  const response = await requestBrowserDexieToken(publicKey);
  if (!response.ok) throw new ApiError(response.status, 'Не удалось подключить Dexie Cloud');
  const token: unknown = await response.json().catch(() => null);
  if (!isCloudTokenResponse(token) || token.claims.sub !== `tg:${userId}`) {
    throw new ApiError(502, 'Некорректный ответ авторизации Dexie Cloud', 'INVALID_API_RESPONSE');
  }
  return token;
}

export type BrowserDexieTokenIdentity = string | { expectedSubject: string };

export async function checkBrowserDexieCloudToken(
  publicKey: string,
  identity: BrowserDexieTokenIdentity,
  signal: AbortSignal,
): Promise<{ status: number; subjectMatches: boolean | null }> {
  // The legacy Telegram diagnostic supplies a numeric ID. Password sessions
  // supply the canonical subject already owned by the account provider.
  const expectedSubject = typeof identity === 'string' ? `tg:${identity}` : identity.expectedSubject;
  const response = await requestBrowserDexieToken(publicKey, signal);
  if (response.status !== 200) return { status: response.status, subjectMatches: null };

  const value: unknown = await response.json().catch(() => null);
  return {
    status: response.status,
    subjectMatches: isCloudTokenResponse(value) ? value.claims.sub === expectedSubject : null,
  };
}

/** Privileged Telegram-authenticated token exchange; ordinary reads/writes use local Dexie. */
export async function getDexieCloudTokens(
  initData: string,
  params: Parameters<CloudFetchTokens>[0],
): Promise<CloudTokenResponse> {
  const result = await apiRequest<unknown>(initData, '/api/dexie-cloud/tokens', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (!isCloudTokenResponse(result)) {
    throw new ApiError(502, 'Некорректный ответ авторизации Dexie Cloud', 'INVALID_API_RESPONSE');
  }
  return result;
}

/** Explicit read-only source inspection; the Bot API image never enters application storage. */
export type TelegramAvatarSourceComparison = 'same' | 'different' | 'mixed' | 'not-stored';

export async function inspectTelegramAvatarSource(
  initData: string, signal?: AbortSignal,
): Promise<
  | { comparison: 'no-photo'; image: null }
  | { comparison: TelegramAvatarSourceComparison; image: Blob }
> {
  if (!initData) throw new ApiError(401, 'Не удалось подтвердить Telegram авторизацию', 'TELEGRAM_AUTH_REQUIRED');
  const response = await fetch('/api/cloud/profile/source?diagnostic=1', {
    method: 'POST', headers: { 'x-telegram-init-data': initData }, signal,
  });
  if (response.status === 204) {
    if (response.headers.get('x-mezfit-photo-status') !== 'no-photo') {
      throw new ApiError(502, 'Некорректный ответ проверки фотографии Telegram', 'INVALID_API_RESPONSE');
    }
    return { comparison: 'no-photo', image: null };
  }
  if (!response.ok) {
    throw new ApiError(response.status, 'Не удалось получить фотографию Telegram', 'TELEGRAM_AVATAR_SOURCE_FAILED');
  }
  const comparison = response.headers.get('x-mezfit-photo-comparison');
  const length = Number(response.headers.get('content-length') ?? '0');
  if (response.status !== 200 || response.headers.get('content-type') !== 'image/jpeg'
    || (comparison !== 'same' && comparison !== 'different'
      && comparison !== 'mixed' && comparison !== 'not-stored')
    || !Number.isFinite(length) || length > 20_000_000) {
    throw new ApiError(502, 'Некорректный ответ проверки фотографии Telegram', 'INVALID_API_RESPONSE');
  }
  const image = await response.blob();
  if (image.type !== 'image/jpeg' || image.size < 16 || image.size > 20_000_000) {
    throw new ApiError(502, 'Некорректная фотография Telegram', 'INVALID_TELEGRAM_AVATAR_SOURCE');
  }
  return { comparison, image };
}

/** Browser-only image encoding; Worker only authenticates, fetches Telegram bytes and writes cloud references. */
async function clientCompressedProfileSync(initData: string, diagnostic: boolean): Promise<unknown> {
  if (!initData) throw new ApiError(401, 'Не удалось подтвердить Telegram авторизацию', 'TELEGRAM_AUTH_REQUIRED');
  const source = await fetch('/api/cloud/profile/source', {
    method: 'POST',
    headers: { 'x-telegram-init-data': initData },
  });
  let sourceFailure: 'telegram-unavailable' | 'download-failed' | null = null;
  if (source.status === 502) {
    // Telegram can temporarily fail while the verified user's profile name
    // remains writable. Only fall back for explicitly classified photo failures.
    const errorPayload: unknown = await source.json().catch(() => null);
    const code = isRecord(errorPayload) && isRecord(errorPayload.error)
      ? errorPayload.error.code : null;
    if (code === 'TELEGRAM_PROFILE_UNAVAILABLE') sourceFailure = 'telegram-unavailable';
    else if (code === 'TELEGRAM_PHOTO_DOWNLOAD_FAILED') sourceFailure = 'download-failed';
  }
  if (source.status !== 200 && source.status !== 204 && !sourceFailure) {
    throw new ApiError(source.status, 'Не удалось получить фотографию Telegram', 'TELEGRAM_AVATAR_SOURCE_FAILED');
  }
  const multipart = source.status === 200;
  const headers: Record<string, string> = {
    'x-telegram-init-data': initData,
    'x-mezfit-client-avatar-compression': '1',
    // An unavailable Telegram source is not a 204 "unchanged" result. Allow
    // verified name metadata to sync even if the avatar cannot be fetched.
    ...(sourceFailure ? { 'x-mezfit-avatar-source-unavailable': '1' } : {}),
  };
  let body: FormData | undefined;
  if (multipart) {
    const photoVersion = source.headers.get('x-mezfit-photo-version');
    const length = Number(source.headers.get('content-length') ?? '0');
    if (!photoVersion || !/^[a-f0-9]{64}$/.test(photoVersion)
      || (length > 20_000_000) || source.headers.get('content-type') !== 'image/jpeg') {
      throw new ApiError(502, 'Некорректная фотография Telegram', 'INVALID_TELEGRAM_AVATAR_SOURCE');
    }
    const original = await source.blob();
    const variants = await compressTelegramAvatar(original);
    body = new FormData();
    body.set('photoVersion', photoVersion);
    body.set('small', variants.small, 'avatar-small.jpg');
    body.set('large', variants.large, 'avatar-large.jpg');
  }
  const result = await fetch('/api/cloud/profile/sync' + (diagnostic ? '?diagnostic=1' : ''), {
    method: 'POST', headers, body,
  });
  if (!result.ok) throw new ApiError(result.status, 'Не удалось записать аватар в Dexie Cloud', 'CLOUD_AVATAR_WRITE_FAILED');
  const payload: unknown = await result.json();
  if (!isRecord(payload) || typeof payload.changed !== 'boolean') {
    throw new ApiError(502, 'Некорректный ответ обновления профиля', 'INVALID_API_RESPONSE');
  }
  // The first verified source error is the truthful diagnostic stage, even if
  // the subsequent metadata-only sync successfully checks the photo version.
  if (diagnostic && sourceFailure
    && (payload.avatarStatus === 'unchanged' || payload.avatarStatus === 'telegram-unavailable')) {
    return { ...payload, avatarStatus: sourceFailure };
  }
  return payload;
}

/** Retry once if Telegram's photo changed while Canvas was compressing its predecessor. */
async function refreshProfileWithSourceRetry(initData: string, diagnostic: boolean): Promise<unknown> {
  try {
    return await clientCompressedProfileSync(initData, diagnostic);
  } catch (reason) {
    if (!(reason instanceof ApiError) || reason.status !== 409) throw reason;
    return clientCompressedProfileSync(initData, diagnostic);
  }
}

/** The source is downloaded from Telegram, but both JPEG variants are encoded in the WebView. */
export async function syncCloudContactProfile(initData: string): Promise<boolean> {
  const payload = await refreshProfileWithSourceRetry(initData, false);
  if (!isRecord(payload) || typeof payload.changed !== 'boolean') {
    throw new ApiError(502, 'Некорректный ответ обновления профиля', 'INVALID_API_RESPONSE');
  }
  return payload.changed;
}

/** Explicit self-check: only safe server-side stages, no photo metadata or identifiers. */
export const CLOUD_AVATAR_SYNC_STATUSES = [
  'no-relationship', 'stale-session', 'telegram-unavailable', 'no-photo',
  'unchanged', 'download-failed', 'transform-failed', 'upload-failed',
  'partial', 'updated',
] as const;
export type CloudAvatarSyncStatus = typeof CLOUD_AVATAR_SYNC_STATUSES[number];

function isCloudAvatarSyncStatus(value: unknown): value is CloudAvatarSyncStatus {
  return typeof value === 'string'
    && CLOUD_AVATAR_SYNC_STATUSES.some((status) => status === value);
}

export async function diagnoseCloudContactProfileSync(initData: string): Promise<{
  changed: boolean;
  avatarStatus: CloudAvatarSyncStatus;
}> {
  const payload = await refreshProfileWithSourceRetry(initData, true);
  if (!isRecord(payload) || typeof payload.changed !== 'boolean'
    || !isCloudAvatarSyncStatus(payload.avatarStatus)) {
    throw new ApiError(502, 'Некорректный ответ проверки аватара', 'INVALID_API_RESPONSE');
  }
  return { changed: payload.changed, avatarStatus: payload.avatarStatus };
}

/** Authenticated binary upload; JSON API helper must not set a JSON content-type here. */
export async function uploadPersonalExerciseMedia(initData: string, image: Blob, signal?: AbortSignal): Promise<string> {
  if (!initData) throw new ApiError(401, 'Не удалось подтвердить Telegram авторизацию', 'TELEGRAM_AUTH_REQUIRED');
  const response = await fetch('/api/exercise-media/personal', {
    method: 'POST',
    headers: { 'x-telegram-init-data': initData, 'content-type': image.type },
    body: image,
    signal,
  });
  if (!response.ok) throw new ApiError(response.status, 'Не удалось загрузить изображение', 'IMAGE_UPLOAD_FAILED');
  const value: unknown = await response.json();
  if (!isRecord(value) || typeof value.url !== 'string'
    || !/^\/api\/exercise-media\/personal\/[a-f0-9-]{36}\?v=[a-f0-9]{64}$/.test(value.url)) {
    throw new ApiError(502, 'Некорректная ссылка изображения', 'INVALID_API_RESPONSE');
  }
  return value.url;
}

export async function dismissOpenedTelegramNotification(initData: string): Promise<void> {
  await apiRequest<unknown>(initData, '/api/telegram/notification-opened', { method: 'POST' });
}

export function getMe(initData: string): Promise<MeResponse> {
  return apiRequest(initData, '/api/me');
}

export function addRole(initData: string, role: Role): Promise<MeResponse> {
  return apiRequest(initData, '/api/me/roles', {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
}

export function getCoachPrograms(
  initData: string,
): Promise<{ programs: ProgramListItem[]; clients: ProgramOwnerGroup[] }> {
  return apiRequest(initData, '/api/coach/programs');
}

export function getCoachProgramDetails(
  initData: string,
  programId: number,
): Promise<{ details: CoachProgramDetails }> {
  return apiRequest(initData, `/api/coach/programs/${programId}`);
}

export function createCoachProgramPhase(
  initData: string,
  programId: number,
  name: string,
): Promise<{ phase: ProgramPhaseDetails }> {
  return apiRequest(initData, `/api/coach/programs/${programId}/phases`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export function createCoachProgramSet(
  initData: string,
  programExerciseId: number,
  input: PlannedSetInput,
): Promise<{ set: PlannedSet }> {
  return apiRequest(initData, `/api/coach/program-exercises/${programExerciseId}/sets`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteCoachProgramPhase(
  initData: string,
  programId: number,
  phaseId: number,
): Promise<{ details: CoachProgramDetails }> {
  return apiRequest(initData, `/api/coach/programs/${programId}/phases/${phaseId}`, { method: 'DELETE' });
}

export function createCoachProgram(
  initData: string,
  name: string,
  owner: CreateCoachProgramOwner,
): Promise<{ program: ProgramListItem }> {
  return apiRequest(initData, '/api/coach/programs', {
    method: 'POST',
    body: JSON.stringify({ name, owner }),
  });
}

export function duplicateCoachProgram(initData: string, programId: number): Promise<{ program: ProgramListItem }> {
  return apiRequest(initData, `/api/coach/programs/${programId}/duplicate`, { method: 'POST' });
}

export function reorderCoachPrograms(initData: string, programIds: number[]): Promise<{ ok: true }> {
  return apiRequest(initData, '/api/coach/programs/reorder', {
    method: 'PUT',
    body: JSON.stringify({ programIds }),
  });
}

/** Privileged, irreversible test reset; only an allowlisted signed Coach may call it. */
export async function resetTestClientRelationship(initData: string, clientInternalId: string): Promise<void> {
  if (!/^[1-9]\d*$/.test(clientInternalId)
    || !Number.isSafeInteger(Number(clientInternalId))
    || String(Number(clientInternalId)) !== clientInternalId) {
    throw new ApiError(400, 'Некорректный клиент', 'INVALID_CLIENT');
  }
  const result = await apiRequest<unknown>(
    initData, `/api/coach/clients/${clientInternalId}/test-relationship`, { method: 'DELETE' },
  );
  if (!isRecord(result) || result.ok !== true) {
    throw new ApiError(502, 'Не удалось подтвердить удаление связи', 'INVALID_API_RESPONSE');
  }
}

export function createClientInvite(
  initData: string,
  label?: string,
): Promise<{ startParam: string; telegramUrl: string; expiresInDays: number }> {
  return apiRequest(initData, '/api/coach/client-invites', {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
}

function decodeClientInvitePreview(value: unknown): ClientInvitePreview | null {
  if (value === null) return null;
  if (!isRecord(value) || !isRecord(value.coach)
    || (value.label !== null && typeof value.label !== 'string')
    || typeof value.expiresAt !== 'string'
    || typeof value.coach.firstName !== 'string'
    || (value.coach.lastName !== null && typeof value.coach.lastName !== 'string')
    || (value.coach.username !== null && typeof value.coach.username !== 'string')) {
    throw new ApiError(502, 'Некорректный ответ приглашения', 'INVALID_API_RESPONSE');
  }
  return {
    label: value.label,
    expiresAt: value.expiresAt,
    coach: {
      firstName: value.coach.firstName,
      lastName: value.coach.lastName,
      username: value.coach.username,
    },
  };
}

/** Server checks the signed Telegram actor's private chat, not a caller-supplied user ID. */
export async function getMezfitChatActivation(initData: string): Promise<boolean> {
  const result = await apiRequest<unknown>(initData, '/api/telegram/chat-activation');
  if (!isRecord(result) || typeof result.activated !== 'boolean') {
    throw new ApiError(502, 'Некорректный ответ проверки активации', 'INVALID_API_RESPONSE');
  }
  return result.activated;
}

export async function getCurrentInvite(
  initData: string,
  startParam?: string | null,
): Promise<{ invite: ClientInvitePreview | null }> {
  const headers = new Headers();
  if (startParam) headers.set(INVITE_START_PARAM_HEADER, startParam);
  const response = await apiRequest<unknown>(initData, '/api/invite/current', { headers });
  if (!isRecord(response) || !Object.hasOwn(response, 'invite')) {
    throw new ApiError(502, 'Некорректный ответ приглашения', 'INVALID_API_RESPONSE');
  }
  return { invite: decodeClientInvitePreview(response.invite) };
}

export async function acceptCurrentInvite(
  initData: string,
  startParam?: string | null,
): Promise<{ ok: true; roles: Role[] }> {
  const headers = new Headers();
  if (startParam) headers.set(INVITE_START_PARAM_HEADER, startParam);
  const response = await apiRequest<unknown>(initData, '/api/invite/current/accept', { method: 'POST', headers });
  if (!isRecord(response) || response.ok !== true || !Array.isArray(response.roles)
    || !response.roles.includes('client')
    || !response.roles.every((role: unknown) => role === 'coach' || role === 'client')) {
    throw new ApiError(502, 'Некорректный ответ подключения', 'INVALID_API_RESPONSE');
  }
  return { ok: true, roles: response.roles };
}

export async function getClientExercises(
  initData: string,
  clientUserId: number,
  search = '',
): Promise<{ exercises: ExerciseDefinition[] }> {
  const result = await apiRequest<{ exercises: ExerciseDefinition[] }>(initData, `/api/coach/clients/${clientUserId}/exercises`);
  const needle = search.trim().toLocaleLowerCase('ru-RU');
  const exercises = result.exercises.map(localizeExercise).filter((exercise, index) => {
    if (!needle) return true;
    const sourceName = result.exercises[index]?.name.toLocaleLowerCase('en-US') ?? '';
    return exercise.name.toLocaleLowerCase('ru-RU').includes(needle) || sourceName.includes(needle);
  });
  return { exercises };
}

export function createClientExercise(
  initData: string,
  clientUserId: number,
  input: ExerciseDefinitionInput & { scope: 'coach' | 'client' },
): Promise<{ exercise: ExerciseDefinition }> {
  return apiRequest(initData, `/api/coach/clients/${clientUserId}/exercises`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getCoachExercises(
  initData: string,
  filters: CoachExerciseFilters = {},
): Promise<{ exercises: ExerciseDefinition[] }> {
  const query = new URLSearchParams();
  if (filters.search?.trim()) query.set('search', filters.search.trim());
  if (filters.categoryCode) query.set('category', filters.categoryCode);
  if (filters.trackingType) query.set('trackingType', filters.trackingType);
  if (filters.favouritesOnly) query.set('favourites', '1');
  if (filters.sort && filters.sort !== 'alphabetical') query.set('sort', filters.sort);
  const suffix = query.size ? `?${query.toString()}` : '';
  const result = await apiRequest<{ exercises: ExerciseDefinition[] }>(initData, `/api/coach/exercises${suffix}`);
  return { exercises: result.exercises.map(localizeExercise) };
}

export async function getCoachExercise(initData: string, exerciseId: number): Promise<{ exercise: ExerciseDefinition }> {
  const result = await apiRequest<{ exercise: ExerciseDefinition }>(initData, `/api/coach/exercises/${exerciseId}`);
  return { exercise: localizeExercise(result.exercise) };
}

export async function createCoachExercise(
  initData: string,
  input: ExerciseDefinitionInput,
): Promise<{ exercise: ExerciseDefinition }> {
  const result = await apiRequest<{ exercise: ExerciseDefinition }>(initData, '/api/coach/exercises', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { exercise: localizeExercise(result.exercise) };
}

export async function updateCoachExercise(
  initData: string,
  exerciseId: number,
  input: ExerciseDefinitionInput,
): Promise<{ exercise: ExerciseDefinition }> {
  const result = await apiRequest<{ exercise: ExerciseDefinition }>(initData, `/api/coach/exercises/${exerciseId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return { exercise: localizeExercise(result.exercise) };
}

export function archiveCoachExercise(initData: string, exerciseId: number): Promise<{ ok: true }> {
  return apiRequest(initData, `/api/coach/exercises/${exerciseId}`, { method: 'DELETE' });
}

export function setCoachExerciseFavourite(
  initData: string,
  exerciseId: number,
  favourite: boolean,
): Promise<{ ok: true }> {
  return apiRequest(initData, `/api/coach/exercises/${exerciseId}/favourite`, {
    method: 'PUT',
    body: JSON.stringify({ favourite }),
  });
}

export async function getScheduleOccurrences(
  initData: string,
  role: Role,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<{ occurrences: ScheduleOccurrence[] }> {
  const query = new URLSearchParams({ role, from, to });
  const response = await apiRequest<unknown>(
    initData,
    `/api/schedule?${query.toString()}`,
    signal ? { signal } : undefined,
  );
  return decodeScheduleOccurrencesResponse(response);
}

export async function createScheduleOccurrence(
  initData: string,
  input: ScheduleOccurrenceTimingInput & { clientUserId: number; programDayId: number },
): Promise<{ occurrence: ScheduleOccurrence }> {
  const response = await apiRequest<unknown>(initData, '/api/schedule/occurrences', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return decodeScheduleOccurrenceResponse(response);
}

export async function rescheduleScheduleOccurrence(
  initData: string,
  occurrenceId: number,
  input: ScheduleOccurrenceTimingInput,
): Promise<{ occurrence: ScheduleOccurrence }> {
  const response = await apiRequest<unknown>(initData, `/api/schedule/occurrences/${occurrenceId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return decodeScheduleOccurrenceResponse(response);
}

export async function cancelScheduleOccurrence(
  initData: string,
  occurrenceId: number,
): Promise<{ ok: true }> {
  const response = await apiRequest<unknown>(
    initData,
    `/api/schedule/occurrences/${occurrenceId}`,
    { method: 'DELETE' },
  );
  if (!isRecord(response) || response.ok !== true) {
    throw new ApiError(502, 'Некорректный ответ расписания', 'INVALID_API_RESPONSE');
  }
  return { ok: true };
}

export async function getWorkoutExerciseOptions(
  initData: string,
  categoryCode: ExerciseCategoryCode,
): Promise<{ exercises: ExerciseDefinition[] }> {
  const query = new URLSearchParams({ category: categoryCode });
  const result = await apiRequest<{ exercises: ExerciseDefinition[] }>(initData, `/api/workout-sessions/exercises?${query.toString()}`);
  return { exercises: result.exercises.map(localizeExercise) };
}

export async function addWorkoutSessionExercises(
  initData: string,
  workoutSessionId: number,
  exerciseDefinitionIds: number[],
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<{ session: ActiveWorkoutSession }>(initData, `/api/workout-sessions/${workoutSessionId}/exercises`, {
    method: 'POST',
    body: JSON.stringify({ exerciseDefinitionIds }),
  });
  return { session: localizeWorkoutSession(result.session) };
}

/** Privileged legacy workout write; canonical IDs originate in synced Dexie rows. */
export async function addWorkoutSessionPublicExercises(
  initData: string,
  workoutSessionId: number,
  publicExerciseIds: string[],
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<unknown>(initData, `/api/workout-sessions/${workoutSessionId}/exercises`, {
    method: 'POST',
    body: JSON.stringify({ publicExerciseIds }),
  });
  if (!isRecord(result) || !isRecord(result.session)
    || result.session.status !== 'active' || result.session.sessionId !== workoutSessionId
    || !Array.isArray(result.session.exercises)
    || result.session.exercises.some((entry: unknown) =>
      !isRecord(entry) || !isRecord(entry.exercise)
      || typeof entry.exercise.id !== 'number'
      || typeof entry.exercise.name !== 'string'
      || !Array.isArray(entry.sets))) {
    throw new ApiError(502, 'Некорректный ответ тренировки', 'INVALID_API_RESPONSE');
  }
  return { session: localizeWorkoutSession(result.session as unknown as ActiveWorkoutSession) };
}

export async function getCurrentWorkoutSession(
  initData: string,
): Promise<{ session: OpenWorkoutSessionSummary | null }> {
  const response = await apiRequest<unknown>(initData, '/api/workout-sessions/current');
  if (!isRecord(response)) {
    throw new ApiError(502, 'Некорректный ответ тренировки', 'INVALID_API_RESPONSE');
  }
  if (response.session === null) return { session: null };
  if (
    !isRecord(response.session)
    || typeof response.session.sessionId !== 'number'
    || !Number.isInteger(response.session.sessionId)
    || response.session.sessionId <= 0
    || (response.session.status !== 'draft' && response.session.status !== 'active')
  ) {
    throw new ApiError(502, 'Некорректный ответ тренировки', 'INVALID_API_RESPONSE');
  }
  return {
    session: {
      sessionId: response.session.sessionId,
      status: response.session.status,
    },
  };
}

export async function initializeWorkoutSession(
  initData: string,
  trainingPlanId: number | null = null,
  localDate: string | null = null,
): Promise<{ session: WorkoutSessionState }> {
  const result = await apiRequest<{ session: WorkoutSessionState }>(initData, '/api/workout-sessions/initialize', {
    method: 'POST',
    body: JSON.stringify({
      ...(trainingPlanId === null ? {} : { trainingPlanId }),
      ...(localDate === null ? {} : { localDate }),
    }),
  });
  validateWorkoutOccurrenceIdentity(result.session);
  return {
    session: result.session.status === 'draft' ? result.session : localizeWorkoutSession(result.session),
  };
}

export async function startWorkoutSession(
  initData: string,
  workoutSessionId: number,
  input: WorkoutStartInput,
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<{ session: ActiveWorkoutSession }>(initData, `/api/workout-sessions/${workoutSessionId}/start`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { session: localizeWorkoutSession(result.session) };
}

export async function saveWorkoutSessionSet(
  initData: string,
  workoutSessionId: number,
  sessionSetId: number,
  fact: SetEntryFactDraft,
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<{ session: ActiveWorkoutSession }>(initData, `/api/workout-sessions/${workoutSessionId}/sets/${sessionSetId}`, {
    method: 'PUT',
    body: JSON.stringify({ fact }),
  });
  return { session: localizeWorkoutSession(result.session) };
}

export async function reorderWorkoutSessionExercises(
  initData: string,
  workoutSessionId: number,
  sessionExerciseIds: number[],
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<{ session: ActiveWorkoutSession }>(initData, `/api/workout-sessions/${workoutSessionId}/exercises/reorder`, {
    method: 'PUT',
    body: JSON.stringify({ sessionExerciseIds }),
  });
  return { session: localizeWorkoutSession(result.session) };
}

export async function completeWorkoutSession(
  initData: string,
  workoutSessionId: number,
): Promise<{ session: ActiveWorkoutSession }> {
  const result = await apiRequest<{ session: ActiveWorkoutSession }>(initData, `/api/workout-sessions/${workoutSessionId}/complete`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return { session: localizeWorkoutSession(result.session) };
}
