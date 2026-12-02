import type { MediaPipelineDiagnosticCode, VideoRecordingDiagnostic } from '../../shared/video-recording-diagnostic';

export type MediaPipelineFields = VideoRecordingDiagnostic['device'];
type Timing = 'analysisMs' | 'capabilityMs' | 'conversionInitMs' | 'conversionMs' | 'outputCheckMs'
  | 'previewMs' | 'remuxMs' | 'localSaveMs' | 'draftMs' | 'uploadMs' | 'publishMs';
type ProfileTiming = `${'mp4' | 'webm'}Conversion${'' | 'Init'}Ms`;

export function metric(value: number): string | undefined {
  return Number.isFinite(value) && value >= 0 ? String(Math.round(value * 1000) / 1000) : undefined;
}

/** Operation-local observations only. Does not change media selection, validation or retries. */
export class MediaPipelineTrace {
  readonly fields: MediaPipelineFields;
  expectedFailure = false;
  private running?: { field: Timing; start: number; profileField?: ProfileTiming };
  constructor(fields: MediaPipelineFields = {}) { this.fields = { ...fields }; }
  start(stage: string, field: Timing, profileField?: ProfileTiming) {
    this.finish();
    this.fields.pipelineStage = stage;
    this.running = { field, start: performance.now(), profileField };
  }
  finish() {
    if (!this.running) return;
    const { field, start, profileField } = this.running;
    this.running = undefined;
    const elapsed = performance.now() - start;
    this.fields[field] = metric(Number(this.fields[field] ?? 0) + elapsed);
    if (profileField) this.fields[profileField] = metric(elapsed);
  }
  fail(code: MediaPipelineDiagnosticCode) { this.fields.failureReason = code; }
  snapshot(): MediaPipelineFields { this.finish(); return { ...this.fields }; }
}

/** Preserve the established error message while carrying a safe diagnostic reason. */
export class LocalMediaValidationError extends Error {
  constructor(readonly diagnosticCode: MediaPipelineDiagnosticCode) { super('INVALID_LOCAL_MEDIA'); }
}

const localErrorCodes = {
  QuotaExceededError: 'MEDIA_LOCAL_QUOTA_EXCEEDED',
  DataCloneError: 'MEDIA_LOCAL_DATA_CLONE',
  TransactionInactiveError: 'MEDIA_LOCAL_TRANSACTION_INACTIVE',
  AbortError: 'MEDIA_LOCAL_ABORT',
  InvalidStateError: 'MEDIA_LOCAL_INVALID_STATE',
  OpenFailedError: 'MEDIA_LOCAL_DB_OPEN_FAILED',
  DatabaseClosedError: 'MEDIA_LOCAL_DB_OPEN_FAILED',
  VersionError: 'MEDIA_LOCAL_DB_OPEN_FAILED',
  MissingAPIError: 'MEDIA_LOCAL_DB_UNAVAILABLE',
  SecurityError: 'MEDIA_LOCAL_DB_UNAVAILABLE',
  NotSupportedError: 'MEDIA_LOCAL_DB_UNAVAILABLE',
} as const;

/** Dexie can wrap an IndexedDB exception inside BulkError or an inner exception. Never return raw text. */
export function localMediaFailure(reason: unknown): { code: MediaPipelineDiagnosticCode; errorName?: string } {
  const queue: unknown[] = [reason];
  const visited = new Set<unknown>();
  let genericName: string | undefined;
  while (queue.length && visited.size < 12) {
    const value = queue.shift();
    if (!value || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    if (value instanceof LocalMediaValidationError) return { code: value.diagnosticCode };
    const error = value as { name?: unknown; message?: unknown; inner?: unknown; cause?: unknown; failures?: unknown };
    if (error.message === 'MEDIA_REPLICA_MISMATCH') return { code: 'MEDIA_LOCAL_REPLICA_MISMATCH' };
    if (error.message === 'DISCUSSION_PHOTO_PREVIEW_MISSING') return { code: 'MEDIA_LOCAL_PREVIEW_MISSING' };
    if (error.message === 'INVALID_LOCAL_MEDIA') return { code: 'MEDIA_LOCAL_METADATA_INVALID' };
    if (typeof error.name === 'string') {
      if (Object.prototype.hasOwnProperty.call(localErrorCodes, error.name)) {
        return { code: localErrorCodes[error.name as keyof typeof localErrorCodes], errorName: error.name };
      }
      if (['Error', 'TypeError', 'BulkError', 'UnknownError', 'ReadOnlyError', 'ConstraintError', 'DataError', 'InvalidTableError', 'InvalidAccessError'].includes(error.name)) genericName ??= error.name;
    }
    queue.push(error.inner, error.cause);
    if (Array.isArray(error.failures)) queue.push(...error.failures.slice(0, 8));
  }
  return { code: 'MEDIA_LOCAL_STORAGE_FAILED', errorName: genericName };
}
