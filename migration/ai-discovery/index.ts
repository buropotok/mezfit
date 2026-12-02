import { exactKeys, record } from '../worker/processor/contracts';
import type { Success } from '../worker/processor/contracts';
import { inspectSource, jsonDigest, type DiscoveryRequestV1, type InspectionCode } from './inspect';
import { decodeProposal, type ProposalError } from './proposal';
import { invokeProvider, matchesIdentity, PROMPT_VERSION, validConfig,
  type ApprovedProvider, type Attempt, type DiscoveryProvider, type ProviderIdentity } from './provider';
import { candidateFor, type DiscoveryCandidateV1, type GoldenFixture } from './review';

export type { DiscoveryRequestV1 } from './inspect';
export type { ApprovedProvider, DiscoveryProvider, ModelRequest, ProviderReply } from './provider';
export type { DiscoveryCandidateV1, GoldenFixture } from './review';

export interface ApprovalBinding {
  readonly purpose: 'adapter-discovery';
  readonly scope: 'schema-only';
  readonly jobId: string;
  readonly sourceFingerprint: string;
  readonly sampleDigest: string;
  readonly policy: DiscoveryRequestV1['sample']['policy'];
  readonly provider: ProviderIdentity;
  readonly promptVersion: typeof PROMPT_VERSION;
  readonly configDigest: string;
}

type FailureCode = Exclude<Attempt['status'], 'completed'> | InspectionCode | ProposalError
  | 'NOT_CONFIGURED' | 'CONSENT_REQUIRED' | 'JOB_SOURCE_CONFLICT';

export type DiscoveryResult =
  | { status: 'known'; result: Success }
  | { status: 'rejected'; code: FailureCode; request?: DiscoveryRequestV1; attempts: readonly Attempt[] }
  | { status: 'candidate'; candidate: DiscoveryCandidateV1; attempts: readonly Attempt[] };

export type DiscoveryEvent = Readonly<{
  jobId: string;
  code: 'DISCOVERY_STARTED' | 'KNOWN_ADAPTER_SELECTED' | 'SAMPLE_REDACTED'
    | 'AI_REQUEST_STARTED' | 'AI_REQUEST_COMPLETED' | 'CANDIDATE_VALIDATED' | 'CANDIDATE_REVIEW_READY'
    | 'EVALUATION_FAILED' | FailureCode;
  sizeBytes?: number;
  count?: number;
  attempt?: number;
}>;

export interface DiscoveryJobOptions {
  configuration?: ApprovedProvider;
  provider?: DiscoveryProvider;
  // Implemented by the trusted caller against its operator approval store.
  // A consent identifier or a client-supplied object is insufficient.
  readVerifiedApproval?: (binding: ApprovalBinding) => Promise<unknown>;
  fixtures?: readonly GoldenFixture[];
  observe?: (event: DiscoveryEvent) => void;
}

function approved(value: unknown, binding: ApprovalBinding, now: number): boolean {
  return record(value) && exactKeys(value, ['purpose', 'scope', 'jobId', 'sourceFingerprint', 'sampleDigest',
    'policy', 'provider', 'promptVersion', 'configDigest', 'issuedAtMs', 'expiresAtMs'])
    && value.purpose === binding.purpose && value.scope === binding.scope && value.jobId === binding.jobId
    && value.sourceFingerprint === binding.sourceFingerprint && value.sampleDigest === binding.sampleDigest
    && value.policy === binding.policy && value.promptVersion === binding.promptVersion && value.configDigest === binding.configDigest
    && matchesIdentity(value.provider, binding.provider)
    && typeof value.issuedAtMs === 'number' && Number.isSafeInteger(value.issuedAtMs) && value.issuedAtMs <= now
    && typeof value.expiresAtMs === 'number' && Number.isSafeInteger(value.expiresAtMs) && value.expiresAtMs > now;
}

// One instance is owned by one server job. There is no route, queue consumer,
// runtime registry or durable processing state in this module.
export function createDiscoveryJob(options: DiscoveryJobOptions = {}) {
  const jobId = crypto.randomUUID();
  const { provider, observe, readVerifiedApproval } = options;
  const inputConfig = options.configuration;
  const config = inputConfig && Object.freeze({
    identity: Object.freeze({ provider: inputConfig.identity?.provider, model: inputConfig.identity?.model,
      region: inputConfig.identity?.region, configurationVersion: inputConfig.identity?.configurationVersion }),
    inputTokenLimit: inputConfig.inputTokenLimit, outputTokenLimit: inputConfig.outputTokenLimit,
    costCeilingMicros: inputConfig.costCeilingMicros, maxAttempts: inputConfig.maxAttempts, timeoutMs: inputConfig.timeoutMs,
  });
  const fixtures = options.fixtures ?? [];
  let invocation: { key: string; result: Promise<DiscoveryResult> } | undefined;
  const noAttempts: readonly Attempt[] = Object.freeze([]);
  function emit(code: DiscoveryEvent['code'], fields: Omit<DiscoveryEvent, 'code' | 'jobId'> = {}): void {
    try {
      observe?.(Object.freeze({ jobId, code, ...fields }));
    } catch {
      // A diagnostic sink cannot affect an invocation or its outcome.
    }
  }
  function reject(code: FailureCode, request?: DiscoveryRequestV1, attempts = noAttempts): DiscoveryResult {
    emit(code);
    return Object.freeze({ status: 'rejected', code, request, attempts });
  }

  async function discover(bytes: unknown): Promise<DiscoveryResult> {
    emit('DISCOVERY_STARTED', { sizeBytes: bytes instanceof ArrayBuffer ? bytes.byteLength : undefined });
    const inspected = await inspectSource(bytes);
    if (inspected.status === 'rejected') return reject(inspected.code);
    if (inspected.status === 'known') {
      emit('KNOWN_ADAPTER_SELECTED');
      return { status: 'known', result: inspected.result };
    }

    const { request } = inspected;
    emit('SAMPLE_REDACTED', { count: request.sample.fields.length });
    if (!config || !provider || !validConfig(config) || !matchesIdentity(provider.identity, config.identity)) {
      return reject('NOT_CONFIGURED', request);
    }
    const binding: ApprovalBinding = Object.freeze({
      purpose: 'adapter-discovery', scope: 'schema-only', jobId, sourceFingerprint: request.sourceFingerprint,
      sampleDigest: request.sampleDigest, policy: request.sample.policy, provider: config.identity, promptVersion: PROMPT_VERSION,
      configDigest: await jsonDigest(config),
    });

    async function stillApproved(): Promise<boolean> {
      try {
        return approved(await readVerifiedApproval?.(binding), binding, Date.now());
      } catch {
        return false;
      }
    }
    const key = await jsonDigest(binding);
    if (invocation && invocation.key !== key) return reject('JOB_SOURCE_CONFLICT', request);
    if (!await stillApproved()) return reject('CONSENT_REQUIRED', request);
    if (invocation) return invocation.key === key ? invocation.result : reject('JOB_SOURCE_CONFLICT', request);

    const result = invokeProvider(provider, config, request.sample, key, stillApproved,
      attempt => emit('AI_REQUEST_STARTED', { attempt })).then(async reply => {
      if (reply.status !== 'completed' || !reply.bytes) {
        return reject(reply.status === 'completed' ? 'AI_SCHEMA_REJECTED' : reply.status, request, reply.attempts);
      }
      if (!await stillApproved()) return reject('CONSENT_REQUIRED', request, reply.attempts);
      emit('AI_REQUEST_COMPLETED', { sizeBytes: reply.bytes.byteLength });
      const decoded = decodeProposal(reply.bytes, request.sample);
      if ('code' in decoded) return reject(decoded.code, request, reply.attempts);
      const candidate = await candidateFor(request, inspected.markerDigests, decoded.proposal, config.identity, fixtures);
      const reviewStatus = candidate.review.status;
      emit(reviewStatus === 'ready_for_human_review' ? 'CANDIDATE_REVIEW_READY'
        : reviewStatus === 'evaluation_failed' ? 'EVALUATION_FAILED' : 'CANDIDATE_VALIDATED');
      return Object.freeze({ status: 'candidate', candidate, attempts: reply.attempts } as const);
    });
    invocation = { key, result };
    return result;
  }

  return Object.freeze({ jobId, discover });
}
