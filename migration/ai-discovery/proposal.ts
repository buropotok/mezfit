import { exactKeys, record } from '../worker/processor/contracts';
import { boundedJson, JsonFailure } from './bounded-json';
import type { SanitizedSample, SchemaField } from './inspect';

export const TARGET_CONTRACT = 'SourceImportPackageV1';
export const VALIDATOR_VERSION = 'mig-06.v1';
export const MODEL_OUTPUT_LIMIT = 4096;

const roles = {
  subjects: ['array'], exercises: ['array'], programs: ['array'], phases: ['array'], days: ['array'],
  programExercises: ['array'], programSets: ['array'], sourcePrescriptions: ['number'],
  occurrences: ['array'], occurrencePlan: ['array'], sessions: ['array'], frozenPlan: ['array'],
  fact: ['array'], exerciseIdentity: ['string', 'number'], exerciseReference: ['string', 'number'],
  subjectIdentity: ['string', 'number'], subjectReference: ['string', 'number'],
  occurrenceIdentity: ['string', 'number'], occurrenceReference: ['string', 'number'],
  sessionDate: ['string', 'number'], completionState: ['string', 'number', 'boolean'],
  factQuantity: ['number'], factUnit: ['string'], planQuantity: ['number'], planUnit: ['string'],
} satisfies Record<string, readonly SchemaField['types'][number][]>;

export type Role = keyof typeof roles;
export const ROLES: readonly Role[] = Object.freeze(Object.keys(roles).filter(isRole).sort());
export type Mapping = Readonly<{ role: Role; path: string }>;
export type Proposal = Readonly<{
  kind: 'mezfit.ai-adapter-proposal';
  schemaVersion: 1;
  targetContract: typeof TARGET_CONTRACT;
  versionPath: '/format' | '/version' | null;
  mappings: readonly Mapping[];
}>;
export type ProposalError = 'AI_SCHEMA_REJECTED' | 'MORE_SAMPLE_EVIDENCE_REQUIRED' | 'UNSUPPORTED_MAPPING';
type Decoded = { proposal: Proposal } | { code: ProposalError };

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(roles, value);
}
const parentRoles: Readonly<Partial<Record<Role, Role>>> = {
  phases: 'programs', days: 'programs', programExercises: 'days', programSets: 'programExercises',
  sourcePrescriptions: 'programSets', occurrencePlan: 'occurrences', frozenPlan: 'sessions', fact: 'sessions',
  subjectIdentity: 'subjects', subjectReference: 'sessions', exerciseIdentity: 'exercises', exerciseReference: 'fact',
  occurrenceIdentity: 'occurrences', occurrenceReference: 'sessions', sessionDate: 'sessions', completionState: 'sessions',
  factQuantity: 'fact', factUnit: 'fact', planQuantity: 'occurrencePlan', planUnit: 'occurrencePlan',
};

export function decodeProposal(bytes: Uint8Array, sample: SanitizedSample): Decoded {
  if (bytes.byteLength === 0 || bytes.byteLength > MODEL_OUTPUT_LIMIT) return { code: 'AI_SCHEMA_REJECTED' };
  let value: unknown;
  try {
    value = boundedJson(bytes);
  } catch (error) {
    if (error instanceof JsonFailure) return { code: 'AI_SCHEMA_REJECTED' };
    throw error;
  }
  if (!record(value) || !exactKeys(value, ['kind', 'schemaVersion', 'targetContract', 'versionPath', 'mappings'])
    || value.kind !== 'mezfit.ai-adapter-proposal' || value.schemaVersion !== 1 || value.targetContract !== TARGET_CONTRACT
    || (value.versionPath !== null && value.versionPath !== '/version' && value.versionPath !== '/format')
    || !Array.isArray(value.mappings) || !value.mappings.length || value.mappings.length > ROLES.length) {
    return { code: 'AI_SCHEMA_REJECTED' };
  }

  const fields = new Map(sample.fields.map(field => [field.path, field]));
  if (value.versionPath !== null && !fields.get(value.versionPath)?.types.some(type => type === 'string' || type === 'number')) {
    return { code: 'MORE_SAMPLE_EVIDENCE_REQUIRED' };
  }
  const mappings = new Map<Role, Mapping>();
  const usedPaths = new Set<string>();
  for (const item of value.mappings) {
    if (!record(item) || !exactKeys(item, ['role', 'path']) || !isRole(item.role)
      || typeof item.path !== 'string' || !/^(?:\/(?:[a-zA-Z]+|\*)){1,14}$/.test(item.path)
      || mappings.has(item.role) || usedPaths.has(item.path)) return { code: 'AI_SCHEMA_REJECTED' };
    const field = fields.get(item.path);
    const accepted: readonly SchemaField['types'][number][] = roles[item.role];
    if (!field?.types.some(type => accepted.includes(type)) || field.types.some(type => type !== 'null' && !accepted.includes(type))) {
      return { code: 'MORE_SAMPLE_EVIDENCE_REQUIRED' };
    }
    mappings.set(item.role, Object.freeze({ role: item.role, path: item.path }));
    usedPaths.add(item.path);
  }

  for (const { role, path } of mappings.values()) {
    const parent = parentRoles[role];
    if (!parent) continue;
    const parentPath = mappings.get(parent)?.path;
    if (!parentPath || !path.startsWith(parentPath + '/*/')) return { code: 'UNSUPPORTED_MAPPING' };
  }
  for (const [left, right] of [
    ['factQuantity', 'factUnit'], ['planQuantity', 'planUnit'], ['occurrenceReference', 'occurrenceIdentity'],
    ['subjectReference', 'subjectIdentity'], ['exerciseReference', 'exerciseIdentity'],
  ] as const) {
    if (mappings.has(left) && !mappings.has(right)) return { code: 'UNSUPPORTED_MAPPING' };
  }
  return { proposal: Object.freeze({ kind: 'mezfit.ai-adapter-proposal', schemaVersion: 1,
    targetContract: TARGET_CONTRACT, versionPath: value.versionPath,
    mappings: Object.freeze(ROLES.flatMap(role => mappings.get(role) ?? [])),
  }) };
}
