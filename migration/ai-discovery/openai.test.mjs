import { describe, expect, it, vi } from 'vitest';
import { createDiscoveryJob } from './index';
import { createOpenAiDiscoveryProvider, OPENAI_IDENTITY } from './openai';

const sample = new TextEncoder().encode(JSON.stringify({
  format: 'mezfit-discovery-smoke-v1',
  version: 1,
  people: [{ id: 'synthetic-only' }],
})).buffer;
const proposal = {
  kind: 'mezfit.ai-adapter-proposal',
  schemaVersion: 1,
  targetContract: 'SourceImportPackageV1',
  versionPath: '/version',
  mappings: [{ role: 'subjectIdentity', path: '/people/*/id' }, { role: 'subjects', path: '/people' }],
};
const configuration = {
  identity: OPENAI_IDENTITY,
  inputTokenLimit: 8192,
  outputTokenLimit: 1024,
  costCeilingMicros: 12_000,
  maxAttempts: 1,
  timeoutMs: 30_000,
};
const consent = async binding => {
  const issuedAtMs = Date.now();
  return { ...binding, issuedAtMs, expiresAtMs: issuedAtMs + 60_000 };
};
const count = tokens => Response.json({ object: 'response.input_tokens', input_tokens: tokens });
const response = (text = JSON.stringify(proposal)) => Response.json({
  status: 'completed', model: OPENAI_IDENTITY.model,
  output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: 432, output_tokens: 112 },
});
function mockJob(fetchImpl, config = configuration) {
  return createDiscoveryJob({ configuration: config, readVerifiedApproval: consent,
    provider: createOpenAiDiscoveryProvider({ apiKey: 'synthetic-key', fetchImpl }) });
}

describe('OpenAI migration transport without network', () => {
  it('uses the Responses API, bounds generation and sends only the schema sample', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(count(432)).mockResolvedValueOnce(response());
    const result = await mockJob(fetchImpl).discover(sample);
    expect(result).toMatchObject({ status: 'candidate', candidate: { registration: 'unverified', proposal },
      attempts: [{ status: 'completed', usage: { inputTokens: 432, outputTokens: 112, costMicros: 828 } }] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [[countUrl, countOpts], [responseUrl, generation]] = fetchImpl.mock.calls;
    expect(countUrl).toBe('https://api.openai.com/v1/responses/input_tokens');
    expect(responseUrl).toBe('https://api.openai.com/v1/responses');
    expect(generation).toMatchObject({ method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer synthetic-key' } });
    const body = JSON.parse(generation.body);
    expect(body).toMatchObject({ model: OPENAI_IDENTITY.model, store: false, service_tier: 'default',
      tools: [], max_output_tokens: 1024, text: { format: { type: 'json_schema', strict: true } } });
    expect(body.input).toBe(JSON.parse(countOpts.body).input);
    expect(body.input).not.toContain('synthetic-only');
    expect(body.input).not.toContain('mezfit-discovery-smoke-v1');
    expect(generation.body).not.toContain('synthetic-key');
  });

  it.each([
    [8193, configuration, 'budget_exceeded'],
    [432, { ...configuration, costCeilingMicros: 1 }, 'budget_exceeded'],
    ['432', configuration, 'permanent_failure'],
  ])('rejects unsupported token count or budget before generation', async (tokens, config, code) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(count(tokens));
    expect(await mockJob(fetchImpl, config).discover(sample)).toMatchObject({ code });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    [401, 'permanent_failure'], [403, 'permanent_failure'], [429, 'rate_limited'], [503, 'transient_failure'],
  ])('classifies HTTP %s without retrying or exposing the response body', async (status, code) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(count(432))
      .mockResolvedValueOnce(new Response('private error payload', { status }));
    const result = await mockJob(fetchImpl).discover(sample);
    expect(result).toMatchObject({ status: 'rejected', code });
    expect(JSON.stringify(result)).not.toContain('private error payload');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reuses the strict local proposal validator on OpenAI output', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(count(432))
      .mockResolvedValueOnce(response(JSON.stringify({ ...proposal, surprise: true })));
    expect(await mockJob(fetchImpl).discover(sample)).toMatchObject({ code: 'AI_SCHEMA_REJECTED' });
  });

  it('handles oversized or incomplete API responses without producing a candidate', async () => {
    for (const value of [new Response('x'.repeat(65537)), Response.json({ status: 'incomplete', output: [] })]) {
      const fetchImpl = vi.fn().mockResolvedValueOnce(count(432)).mockResolvedValueOnce(value);
      expect(await mockJob(fetchImpl).discover(sample)).toMatchObject({ code: 'permanent_failure' });
    }
  });

  it('fails closed without a key', async () => {
    const fetchImpl = vi.fn();
    const provider = createOpenAiDiscoveryProvider({ apiKey: undefined, fetchImpl });
    const job = createDiscoveryJob({ configuration, provider, readVerifiedApproval: consent });
    expect(await job.discover(sample)).toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it.skipIf(process.env.MIGRATION_OPENAI_LIVE !== '1')('live OpenAI smoke on the fixed synthetic sample', async () => {
  const provider = createOpenAiDiscoveryProvider({ apiKey: process.env.OPENAI_API_KEY,
    observe: event => console.log('OpenAI:', event.phase, event.code, event.httpStatus ?? ''),
  });
  if (!provider) throw new Error('OPENAI_API_KEY is missing or invalid');
  const result = await createDiscoveryJob({ configuration, provider, readVerifiedApproval: consent,
    observe: event => console.log('Discovery:', event.code),
  }).discover(sample);
  if (result.status !== 'candidate') {
    throw new Error('OpenAI smoke failed: ' + (result.status === 'rejected' ? result.code : result.status));
  }
  expect(result.candidate.registration).toBe('unverified');
  expect(result.attempts).toHaveLength(1);
  expect(result.attempts[0].usage?.costMicros).toBeLessThanOrEqual(configuration.costCeilingMicros);
  console.log('OpenAI:', OPENAI_IDENTITY.model, 'tokens:', result.attempts[0].usage?.inputTokens,
    result.attempts[0].usage?.outputTokens);
}, 35_000);
