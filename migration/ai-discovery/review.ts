import { PROCESSOR_INPUT_LIMIT, SOURCE_PACKAGE_RESULT_LIMIT } from '../processor-protocol.mjs';
import { isSourceImportPackage } from '../worker/processor/source-package/validate';
import { INSPECTION_LIMIT, inspectSource, jsonBytes, jsonDigest, type DiscoveryRequestV1, type MarkerDigests } from './inspect';
import { decodeProposal, ROLES, VALIDATOR_VERSION, type Proposal, type Role } from './proposal';
import { PROMPT_VERSION, type ProviderIdentity } from './provider';

export interface GoldenFixture {
  readonly bytes: ArrayBuffer;
  readonly versionPath: Proposal['versionPath'];
  readonly expectedPaths: Readonly<Partial<Record<Role, string>>>;
  readonly expectedPackage: unknown;
  // A trusted, independently reviewed reference decoder exercised on this
  // fixture only. It never sees a model response or a private source upload.
  decodeFixture(bytes: ArrayBuffer, fingerprint: string): unknown;
}

type FixtureEvidence = Readonly<{ sourceDigest: string; packageDigest: string; evidenceDigest: string }>;
type ReviewCode = 'NEEDS_REVIEWED_DECODER' | 'FIXTURE_REJECTED' | 'FIXTURE_MISMATCH' | 'COVERAGE_MISMATCH';

export interface CandidateReviewReport {
  readonly status: 'structurally_valid' | 'evaluation_failed' | 'ready_for_human_review';
  readonly codes: readonly ReviewCode[];
  readonly fixtures: readonly FixtureEvidence[];
  readonly coveredRoles: readonly Role[];
  readonly omittedRoles: readonly Role[];
}

export interface DiscoveryCandidateV1 {
  readonly kind: 'mezfit.discovery-candidate';
  readonly schemaVersion: 1;
  readonly registration: 'unverified';
  readonly candidateDigest: string;
  readonly sourceFingerprint: string;
  readonly sampleDigest: string;
  readonly proposalDigest: string;
  readonly promptVersion: typeof PROMPT_VERSION;
  readonly validatorVersion: typeof VALIDATOR_VERSION;
  readonly provider: ProviderIdentity;
  readonly proposal: Proposal;
  readonly review: CandidateReviewReport;
}

async function evaluate(request: DiscoveryRequestV1, markers: MarkerDigests, proposal: Proposal,
  fixtures: readonly GoldenFixture[]): Promise<CandidateReviewReport> {
  const evidence: FixtureEvidence[] = [];
  const verified = new Set<Role>();
  const report = (status: CandidateReviewReport['status'], ...codes: ReviewCode[]): CandidateReviewReport =>
    Object.freeze({ status, codes: Object.freeze(codes), fixtures: Object.freeze(evidence),
      coveredRoles: Object.freeze(ROLES.filter(role => verified.has(role))),
      omittedRoles: Object.freeze(ROLES.filter(role => !verified.has(role))) });

  if (!fixtures.length || !proposal.versionPath || !markers[proposal.versionPath]) {
    return report('structurally_valid', 'NEEDS_REVIEWED_DECODER');
  }
  if (fixtures.length > 4) return report('evaluation_failed', 'FIXTURE_REJECTED');
  const proposed = new Map(proposal.mappings.map(mapping => [mapping.role, mapping.path]));
  const seen = new Set([request.sourceFingerprint]);
  for (const fixture of fixtures) {
    if (!(fixture.bytes instanceof ArrayBuffer) || fixture.bytes.byteLength > INSPECTION_LIMIT
      || fixture.bytes.byteLength > PROCESSOR_INPUT_LIMIT) return report('evaluation_failed', 'FIXTURE_REJECTED');
    const bytes = fixture.bytes.slice(0);
    const inspected = await inspectSource(bytes);
    if (inspected.status !== 'unknown' || inspected.request.reason !== request.reason
      || inspected.markerDigests['/format'] !== markers['/format']
      || inspected.markerDigests['/version'] !== markers['/version']
      || seen.has(inspected.request.sourceFingerprint)) return report('evaluation_failed', 'FIXTURE_REJECTED');

    const fingerprint = inspected.request.sourceFingerprint;
    seen.add(fingerprint);
    const expectedRoles = ROLES.filter(role => Object.hasOwn(fixture.expectedPaths, role));
    const fields = new Set(inspected.request.sample.fields.map(field => field.path));
    if (expectedRoles.length !== Object.keys(fixture.expectedPaths).length || !expectedRoles.length
      || proposal.versionPath !== fixture.versionPath || (fixture.versionPath && !fields.has(fixture.versionPath))) {
      return report('evaluation_failed', 'FIXTURE_REJECTED');
    }
    for (const role of expectedRoles) {
      const path = fixture.expectedPaths[role];
      if (!path || !fields.has(path)) return report('evaluation_failed', 'FIXTURE_REJECTED');
      if (proposed.get(role) !== path) return report('evaluation_failed', 'COVERAGE_MISMATCH');
    }

    if ('code' in decodeProposal(jsonBytes(proposal), inspected.request.sample)) {
      return report('evaluation_failed', 'COVERAGE_MISMATCH');
    }
    try {
      const actual = fixture.decodeFixture(bytes, fingerprint);
      const expected = fixture.expectedPackage;
      if (!isSourceImportPackage(expected) || expected.provenance.inputSha256 !== fingerprint ||
          !isSourceImportPackage(actual, expected.provenance)) return report('evaluation_failed', 'FIXTURE_MISMATCH');
      const actualBytes = jsonBytes(actual);
      const expectedBytes = jsonBytes(expected);
      if (actualBytes.byteLength > SOURCE_PACKAGE_RESULT_LIMIT || expectedBytes.byteLength > SOURCE_PACKAGE_RESULT_LIMIT
        || actualBytes.byteLength !== expectedBytes.byteLength
        || !actualBytes.every((byte, offset) => byte === expectedBytes[offset])) {
        return report('evaluation_failed', 'FIXTURE_MISMATCH');
      }
      const evidenceDigest = await jsonDigest([fixture.versionPath, expectedRoles.map(role => [role, fixture.expectedPaths[role]])]);
      evidence.push(Object.freeze({ sourceDigest: fingerprint, packageDigest: await jsonDigest(expected), evidenceDigest }));
      for (const role of expectedRoles) {
        verified.add(role);
      }
    } catch {
      return report('evaluation_failed', 'FIXTURE_REJECTED');
    }
  }
  if ([...proposed.keys()].some(role => !verified.has(role))) return report('evaluation_failed', 'COVERAGE_MISMATCH');
  return report('ready_for_human_review');
}

export async function candidateFor(request: DiscoveryRequestV1, markers: MarkerDigests, proposal: Proposal, provider: ProviderIdentity,
  fixtures: readonly GoldenFixture[]): Promise<DiscoveryCandidateV1> {
  const review = await evaluate(request, markers, proposal, fixtures);
  const candidate = {
    kind: 'mezfit.discovery-candidate', schemaVersion: 1, registration: 'unverified',
    sourceFingerprint: request.sourceFingerprint, sampleDigest: request.sampleDigest, proposalDigest: await jsonDigest(proposal),
    promptVersion: PROMPT_VERSION, validatorVersion: VALIDATOR_VERSION, provider, proposal, review,
  } as const;
  return Object.freeze({ ...candidate, candidateDigest: await jsonDigest(candidate) });
}
