import { PROCESSOR_INPUT_LIMIT } from '../processor-protocol.mjs';
import { adapterDescriptors, processFile, sha256 } from '../worker/processor';
import { ProcessingFailure, record, type Success, type Unsupported } from '../worker/processor/contracts';
import { boundedJson, JsonFailure } from './bounded-json';

export const SAMPLE_POLICY = 'schema-only.v1';
export const INSPECTION_LIMIT = 8192;
const SAMPLE_LIMIT = 12288;
const FIELD_LIMIT = 96;
const encoder = new TextEncoder();

const vocabulary = new Set([
  'format', 'version', 'records', 'people', 'subjects', 'clients', 'athletes', 'exercises',
  'programs', 'templates', 'phases', 'days', 'sets', 'appointments', 'occurrences',
  'scheduledWorkouts', 'sessions', 'history', 'plan', 'frozenPlan', 'fact', 'metrics',
  'id', 'subjectId', 'programId', 'phaseId', 'dayId', 'exerciseId', 'occurrenceId', 'planSetId',
  'date', 'status', 'position', 'type', 'reps', 'weight', 'duration', 'distance', 'unit', 'measures',
]);

type FieldType = 'object' | 'array' | 'null' | 'boolean' | 'number' | 'string';
export type SchemaField = Readonly<{
  path: string;
  types: readonly FieldType[];
  occurrences: number;
  minItems: number | null;
  maxItems: number | null;
}>;
export type SanitizedSample = Readonly<{
  policy: typeof SAMPLE_POLICY;
  kind: 'json-object';
  fields: readonly SchemaField[];
  omittedFieldCount: number;
}>;
export type DiscoveryRequestV1 = Readonly<{
  kind: 'mezfit.adapter-discovery-request';
  schemaVersion: 1;
  reason: Unsupported['errorCode'];
  sourceFingerprint: string;
  inputSizeBytes: number;
  sampleDigest: string;
  sample: SanitizedSample;
  registered: typeof adapterDescriptors;
}>;
export type InspectionCode = 'INVALID_INPUT_TYPE' | 'EMPTY_INPUT' | 'INPUT_LIMIT' | 'INSPECTION_UNSUPPORTED'
  | 'INVALID_ENCODING' | 'INVALID_JSON' | 'JSON_LIMIT' | 'SAMPLE_LIMIT' | 'REVIEWED_PROCESSOR_REJECTED';
export type MarkerDigests = Readonly<Record<'/format' | '/version', string | null>>;
export type Inspection =
  | { status: 'known'; result: Success }
  | { status: 'unknown'; request: DiscoveryRequestV1; markerDigests: MarkerDigests }
  | { status: 'rejected'; code: InspectionCode };

export function jsonBytes(value: unknown): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify(value));
}
export function jsonDigest(value: unknown): Promise<string> {
  return sha256(jsonBytes(value).buffer);
}

function summarize(root: Record<string, unknown>): SanitizedSample | null {
  const fields = new Map<string, { types: Set<FieldType>; occurrences: number; minItems: number | null; maxItems: number | null }>();
  let omittedFieldCount = 0;
  function visit(path: string, value: unknown): boolean {
    let field = fields.get(path);
    if (!field) {
      if (fields.size === FIELD_LIMIT) return false;
      field = { types: new Set(), occurrences: 0, minItems: null, maxItems: null };
      fields.set(path, field);
    }
    field.occurrences++;
    if (Array.isArray(value)) {
      field.types.add('array');
      field.minItems = Math.min(field.minItems ?? value.length, value.length);
      field.maxItems = Math.max(field.maxItems ?? value.length, value.length);
      return value.every(item => visit(path + '/*', item));
    }
    if (record(value)) {
      field.types.add('object');
      for (const key of Object.keys(value).sort()) {
        if (!vocabulary.has(key)) omittedFieldCount++;
        else if (!visit(path + '/' + key, value[key])) return false;
      }
      return true;
    }
    const scalar = value === null ? 'null' : typeof value;
    if (scalar === 'null' || scalar === 'string' || scalar === 'boolean' || scalar === 'number') field.types.add(scalar);
    return true;
  }
  if (!visit('', root)) return null;
  const sample: SanitizedSample = Object.freeze({ policy: SAMPLE_POLICY, kind: 'json-object',
    fields: Object.freeze([...fields.keys()].sort().map(path => {
      const field = fields.get(path)!;
      return Object.freeze({ ...field, path, types: Object.freeze([...field.types].sort()) });
    })),
    omittedFieldCount,
  });
  return jsonBytes(sample).byteLength <= SAMPLE_LIMIT ? sample : null;
}

export async function inspectSource(bytes: unknown): Promise<Inspection> {
  if (!(bytes instanceof ArrayBuffer)) return { status: 'rejected', code: 'INVALID_INPUT_TYPE' };
  if (bytes.byteLength === 0) return { status: 'rejected', code: 'EMPTY_INPUT' };
  if (bytes.byteLength > PROCESSOR_INPUT_LIMIT || bytes.byteLength > INSPECTION_LIMIT) {
    return { status: 'rejected', code: 'INPUT_LIMIT' };
  }
  const snapshot = bytes.slice(0);
  const input = new Uint8Array(snapshot);
  const first = input.find(byte => byte !== 9 && byte !== 10 && byte !== 13 && byte !== 32);
  if (first === undefined) return { status: 'rejected', code: 'EMPTY_INPUT' };
  if (first !== 0x7b && first !== 0x5b) return { status: 'rejected', code: 'INSPECTION_UNSUPPORTED' };

  let parsed: unknown;
  try {
    parsed = boundedJson(input);
  } catch (error) {
    if (error instanceof JsonFailure) return { status: 'rejected', code: error.code };
    throw error;
  }

  let result;
  try {
    result = await processFile(snapshot, () => {});
  } catch (error) {
    if (error instanceof ProcessingFailure) return { status: 'rejected', code: 'REVIEWED_PROCESSOR_REJECTED' };
    throw error;
  }
  if (result.status === 'succeeded') return { status: 'known', result };
  if (!record(parsed)) return { status: 'rejected', code: 'INSPECTION_UNSUPPORTED' };
  const sample = summarize(parsed);
  if (!sample) return { status: 'rejected', code: 'SAMPLE_LIMIT' };
  // Compare marker evidence privately with independent fixtures. Even a
  // marker that looks like a version can carry personal data or instructions.
  const markerDigest = (value: unknown) =>
    (typeof value === 'string' && value.length > 0) || typeof value === 'number' ? jsonDigest(value) : null;
  const [sourceFingerprint, sampleDigest, format, version] = await Promise.all([
    sha256(snapshot), jsonDigest(sample), markerDigest(parsed.format), markerDigest(parsed.version),
  ]);
  return { status: 'unknown', markerDigests: Object.freeze({ '/format': format, '/version': version }),
    request: Object.freeze({ kind: 'mezfit.adapter-discovery-request', schemaVersion: 1,
    reason: result.errorCode, sourceFingerprint, inputSizeBytes: snapshot.byteLength, sampleDigest, sample,
    registered: adapterDescriptors,
  }) };
}
