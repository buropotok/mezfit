import { record } from '../worker/processor/contracts';
import { jsonBytes } from './inspect';
import { MODEL_OUTPUT_LIMIT } from './proposal';
import type { DiscoveryProvider, ModelRequest, ProviderReply } from './provider';

const API = 'https://api.openai.com/v1/responses';
const RESPONSE_LIMIT = 64 * 1024;
const OUTPUT_MINIMUM = 16;
export const OPENAI_IDENTITY = Object.freeze({
  provider: 'openai', model: 'gpt-5.4-mini-2026-03-17', region: 'project-default', configurationVersion: 'responses-v1',
});
type Phase = 'input_tokens' | 'response';
type Diagnostic = Readonly<{
  phase: Phase;
  code: 'HTTP_SUCCESS' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'INVALID_RESPONSE' | 'INVALID_OUTPUT' | 'LIMIT_EXCEEDED';
  httpStatus?: number;
}>;
type Failure = Exclude<ProviderReply, { status: 'completed' }>;
type ApiResult = { value: unknown } | Failure;

const permanent = { status: 'permanent_failure' } as const;
const budget = { status: 'budget_exceeded' } as const;
const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;

// Upper bound at listed standard USD rates, before any cache discount.
const costCeiling = (input: number, output: number) => Math.ceil((3 * input + 18 * output) / 4);

function requestShape(request: ModelRequest) {
  return {
    model: OPENAI_IDENTITY.model,
    instructions: request.instruction,
    input: JSON.stringify(request.sample),
    tools: [],
    text: { format: { type: 'json_schema', name: 'mezfit_adapter_proposal', strict: true, schema: {
      type: 'object', additionalProperties: false,
      required: ['kind', 'schemaVersion', 'targetContract', 'versionPath', 'mappings'],
      properties: {
        kind: { type: 'string', enum: ['mezfit.ai-adapter-proposal'] },
        schemaVersion: { type: 'integer', enum: [1] },
        targetContract: { type: 'string', enum: [request.targetContract] },
        versionPath: { type: ['string', 'null'], enum: ['/format', '/version', null] },
        mappings: { type: 'array', minItems: 1, maxItems: request.allowedRoles.length, items: {
          type: 'object', additionalProperties: false, required: ['role', 'path'],
          properties: { role: { type: 'string', enum: request.allowedRoles }, path: { type: 'string' } },
        } },
      },
    } } },
  };
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('EMPTY_RESPONSE');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(RESPONSE_LIMIT);
  let size = 0;
  try {
    for (let read = 0; read < 128; read++) {
      const chunk = await reader.read();
      if (chunk.done) {
        const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
        return parsed;
      }
      if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength > RESPONSE_LIMIT - size) break;
      bytes.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
    throw new Error('RESPONSE_LIMIT');
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function proposalText(value: unknown): string | undefined {
  if (!record(value) || value.type !== 'message' || value.role !== 'assistant' || value.status !== 'completed'
    || !Array.isArray(value.content) || value.content.length !== 1) return undefined;
  const content: unknown = value.content[0];
  return record(content) && content.type === 'output_text' && typeof content.text === 'string' ? content.text : undefined;
}

export function createOpenAiDiscoveryProvider(options: {
  apiKey: string | undefined;
  fetchImpl?: typeof fetch;
  observe?: (event: Diagnostic) => void;
}): DiscoveryProvider | undefined {
  const apiKey = options.apiKey?.trim();
  if (!apiKey || /\s/.test(apiKey)) return undefined;
  const transport = options.fetchImpl ?? fetch;
  const observe = options.observe ?? (() => {});

  async function post(phase: Phase, body: object, signal: AbortSignal, requestId: string): Promise<ApiResult> {
    let response: Response;
    try {
      response = await transport(phase === 'input_tokens' ? API + '/input_tokens' : API, {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
          'X-Client-Request-Id': requestId + '-' + phase },
      });
    } catch {
      observe({ phase, code: 'NETWORK_ERROR' });
      return { status: 'transient_failure' };
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      observe({ phase, code: 'HTTP_ERROR', httpStatus: response.status });
      if (response.status === 429) return { status: 'rate_limited' };
      return response.status >= 500 ? { status: 'transient_failure' } : permanent;
    }
    try {
      const value = await readJson(response);
      observe({ phase, code: 'HTTP_SUCCESS', httpStatus: response.status });
      return { value };
    } catch {
      observe({ phase, code: 'INVALID_RESPONSE', httpStatus: response.status });
      return permanent;
    }
  }

  return Object.freeze<DiscoveryProvider>({
    identity: OPENAI_IDENTITY,
    async invoke(request, controls) {
      const { signal, idempotencyKey, inputTokenLimit, outputTokenLimit, costCeilingMicros } = controls;
      if (outputTokenLimit < OUTPUT_MINIMUM) return budget;
      const payload = requestShape(request);
      const count = await post('input_tokens', payload, signal, idempotencyKey);
      if ('status' in count) return count;
      const estimate = count.value;
      if (!record(estimate) || estimate.object !== 'response.input_tokens' || !tokenCount(estimate.input_tokens)) {
        observe({ phase: 'input_tokens', code: 'INVALID_RESPONSE' });
        return permanent;
      }
      if (estimate.input_tokens > inputTokenLimit || costCeiling(estimate.input_tokens, outputTokenLimit) > costCeilingMicros) {
        observe({ phase: 'input_tokens', code: 'LIMIT_EXCEEDED' });
        return budget;
      }
      if (signal.aborted) return { status: 'transient_failure' };

      // One generation per invocation. The request ID is for tracing only.
      const result = await post('response', { ...payload, store: false, service_tier: 'default',
        reasoning: { effort: 'none' }, max_output_tokens: outputTokenLimit }, signal, idempotencyKey);
      if ('status' in result) return result;
      const value = result.value;
      if (!record(value) || value.status !== 'completed' || value.model !== OPENAI_IDENTITY.model
        || !Array.isArray(value.output) || value.output.length < 1 || value.output.length > 2 || !record(value.usage)
        || !tokenCount(value.usage.input_tokens) || !tokenCount(value.usage.output_tokens)) {
        observe({ phase: 'response', code: 'INVALID_RESPONSE' });
        return permanent;
      }
      const inputTokens = value.usage.input_tokens;
      const outputTokens = value.usage.output_tokens;
      const costMicros = costCeiling(inputTokens, outputTokens);
      if (inputTokens > inputTokenLimit || outputTokens > outputTokenLimit || costMicros > costCeilingMicros) {
        observe({ phase: 'response', code: 'LIMIT_EXCEEDED' });
        return budget;
      }
      // The endpoint can include a reasoning item ahead of the final answer.
      const [first, second] = value.output;
      const message = value.output.length === 1 ? first
        : record(first) && first.type === 'reasoning' ? second : undefined;
      const text = proposalText(message);
      const bytes = text === undefined ? undefined : new TextEncoder().encode(text);
      if (!bytes?.byteLength || bytes.byteLength > MODEL_OUTPUT_LIMIT) {
        observe({ phase: 'response', code: 'INVALID_OUTPUT' });
        return permanent;
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
      return { status: 'completed', body, usage: { inputTokens, outputTokens, costMicros } };
    },
  });
}
