import { SUPPORT_AI_IMAGE_MEDIA_TYPES, type SupportAiOutcome } from '@nexa/contracts';
import { z } from 'zod';
import type {
  SupportAiAdapter,
  SupportAiCredential,
  SupportAiRequest,
} from '../../modules/control/support-ai/application/ports.js';
import {
  providerTokenCount,
  aiHttpRequest,
  failureDetail,
  nonJsonSuccess,
  outputTokenBudget,
  parseJson,
  retryAfterMsOf,
  type AiFetch,
  type AiHttpResult,
} from './ai-http.js';
import { networkOutcome } from './openai-adapter.js';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const tokenCount = z.number().int().nonnegative().optional();
const responseSchema = z.object({
  modelVersion: z.string().optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z
    .object({
      promptTokenCount: tokenCount,
      cachedContentTokenCount: tokenCount,
      candidatesTokenCount: tokenCount,
      thoughtsTokenCount: tokenCount,
    })
    .optional(),
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional(),
        content: z
          .object({
            parts: z.array(
              z.object({ text: z.string().optional(), thought: z.boolean().optional() }),
            ),
          })
          .optional(),
      }),
    )
    .optional(),
});
const errorSchema = z.object({
  error: z.object({
    status: z.string().optional(),
    details: z
      .array(
        z.object({
          reason: z.string().optional(),
          retryDelay: z
            .string()
            .regex(/^\d+(?:\.\d+)?s$/u)
            .optional(),
          fieldViolations: z.array(z.object({ field: z.string().optional() })).optional(),
          violations: z.array(z.object({ quotaId: z.string().optional() })).optional(),
        }),
      )
      .optional(),
  }),
});

export class GeminiAdapter implements SupportAiAdapter {
  readonly provider = 'GOOGLE' as const;
  readonly connectionTestKind = 'MODEL_LOOKUP' as const;
  readonly capabilities = {
    structuredOutput: true,
    vision: true,
    // Four inline images plus their base64 overhead fit the 20 MB request limit.
    maxImageBytes: 3_000_000,
    imageMediaTypes: SUPPORT_AI_IMAGE_MEDIA_TYPES,
  };

  constructor(
    private readonly options: { readonly fetch?: AiFetch; readonly now?: () => number } = {},
  ) {}

  async generate(
    credential: SupportAiCredential,
    request: SupportAiRequest,
    signal?: AbortSignal,
  ): Promise<SupportAiOutcome> {
    const model = encodeURIComponent(request.model);
    const result = await aiHttpRequest(
      {
        method: 'POST',
        url: `${BASE_URL}/models/${model}:generateContent`,
        headers: { 'x-goog-api-key': credential.apiKey },
        timeoutMs: request.timeoutMs,
        ...(signal === undefined ? {} : { signal }),
        body: {
          systemInstruction: { parts: [{ text: request.system }] },
          contents: request.messages.map((message) => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [
              ...(message.images ?? []).map((image) => ({
                inlineData: { mimeType: image.mediaType, data: image.base64 },
              })),
              { text: message.text },
            ],
          })),
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: request.jsonSchema,
            maxOutputTokens: outputTokenBudget(request.maxOutputTokens),
            ...economicalThinking(request.model),
          },
        },
      },
      this.options.fetch,
    );
    return readResponse(result, request.model, this.options.now?.() ?? Date.now());
  }

  async testConnection(
    credential: SupportAiCredential,
    model: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<SupportAiOutcome> {
    const result = await aiHttpRequest(
      {
        method: 'GET',
        url: `${BASE_URL}/models/${encodeURIComponent(model)}`,
        headers: { 'x-goog-api-key': credential.apiKey },
        timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      },
      this.options.fetch,
    );
    if (result.kind === 'RESPONSE' && result.status >= 200 && result.status < 300) {
      const body = parseJson(result.body);
      const parsed = z.object({ supportedGenerationMethods: z.array(z.string()) }).safeParse(body);
      if (parsed.success && parsed.data.supportedGenerationMethods.includes('generateContent')) {
        return {
          outcome: 'OK',
          output: {},
          usage: { inputTokens: null, outputTokens: null },
          model,
        };
      }
      const notJson = nonJsonSuccess(result, body, 'google');
      return (
        notJson ?? {
          outcome: 'INVALID_OUTPUT',
          code: 'google.unsupported_model',
          detail: failureDetail('unsupported_capability', { httpStatus: result.status }),
        }
      );
    }
    return readResponse(result, model, this.options.now?.() ?? Date.now());
  }
}

function economicalThinking(model: string) {
  switch (model) {
    case 'gemini-2.5-flash-lite':
      return { thinkingConfig: { thinkingBudget: 0 } };
    case 'gemini-3.8-flash':
      return { thinkingConfig: { thinkingLevel: 'LOW' } };
    case 'gemini-3.6-flash':
    case 'gemini-3.5-flash-lite':
    case 'gemini-3.1-flash-lite':
      return { thinkingConfig: { thinkingLevel: 'MINIMAL' } };
    default:
      return {};
  }
}

function readResponse(result: AiHttpResult, model: string, now: number): SupportAiOutcome {
  if (result.kind === 'TIMEOUT') return { outcome: 'TIMEOUT', detail: failureDetail('timeout') };
  if (result.kind === 'NETWORK') return networkOutcome(result.code, 'google');
  const body = parseJson(result.body);
  const notJson = nonJsonSuccess(result, body, 'google');
  if (notJson !== null) return notJson;
  if (result.status < 200 || result.status >= 300) return readError(result, body, now);

  const status = { httpStatus: result.status };
  const parsed = responseSchema.safeParse(body);
  const data = parsed.success ? parsed.data : undefined;
  const counts = data?.usageMetadata;
  const inputTokens = providerTokenCount(counts?.promptTokenCount);
  const cached = providerTokenCount(counts?.cachedContentTokenCount);
  const reasoning = providerTokenCount(counts?.thoughtsTokenCount);
  const outputTokens =
    counts?.candidatesTokenCount === undefined && counts?.thoughtsTokenCount === undefined
      ? null
      : providerTokenCount((counts.candidatesTokenCount ?? 0) + (counts.thoughtsTokenCount ?? 0));
  const usage = {
    inputTokens,
    outputTokens,
    ...(cached === null || inputTokens === null || cached > inputTokens
      ? {}
      : {
          cachedInputTokens: cached,
          cacheAccounting: 'INPUT_SUBSET' as const,
        }),
    ...(reasoning === null || outputTokens === null ? {} : { reasoningOutputTokens: reasoning }),
  };
  const candidate = data?.candidates?.[0];
  const finish = candidate?.finishReason;
  if (
    (data?.promptFeedback?.blockReason !== undefined &&
      data.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') ||
    (finish !== undefined &&
      [
        'SAFETY',
        'RECITATION',
        'BLOCKLIST',
        'PROHIBITED_CONTENT',
        'SPII',
        'MODEL_ARMOR',
        'IMAGE_SAFETY',
      ].includes(finish))
  ) {
    return {
      outcome: 'REFUSED_BY_PROVIDER',
      code: 'google.refusal',
      usage,
      detail: failureDetail('refused', status),
    };
  }
  if (finish === 'MAX_TOKENS') {
    return {
      outcome: 'INVALID_OUTPUT',
      code: 'google.truncated',
      usage,
      detail: failureDetail('truncated', status),
    };
  }
  const answer =
    candidate?.content?.parts
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('') ?? '';
  if (finish !== 'STOP' || answer.trim() === '') {
    return {
      outcome: 'INVALID_OUTPUT',
      code: 'google.no_content',
      usage,
      detail: failureDetail('no_content', status),
    };
  }
  const output = parseJson(answer);
  if (output === null || typeof output !== 'object' || Array.isArray(output)) {
    return {
      outcome: 'INVALID_OUTPUT',
      code: 'google.not_json',
      usage,
      detail: failureDetail('not_json', status),
    };
  }
  return {
    outcome: 'OK',
    output,
    usage,
    model: data?.modelVersion ?? model,
    ...(data?.modelVersion === undefined ? { billingModelUnverified: true as const } : {}),
  };
}

function readError(
  result: Extract<AiHttpResult, { kind: 'RESPONSE' }>,
  body: unknown,
  now: number,
): SupportAiOutcome {
  const { status, headers } = result;
  const parsed = errorSchema.safeParse(body);
  const error = parsed.success ? parsed.data.error : undefined;
  const from = { httpStatus: status, error: { type: error?.status } };
  const invalidKey = error?.details?.some((detail) => detail.reason === 'API_KEY_INVALID');
  const quota =
    status === 402 ||
    (status === 429 &&
      error?.details?.some((detail) =>
        detail.violations?.some((violation) => /PerDay|per_day/u.test(violation.quotaId ?? '')),
      ) === true);
  if (quota)
    return {
      outcome: 'AUTH_FAILED',
      quota: true,
      code: 'google.quota',
      detail: failureDetail('quota', from),
    };
  if (invalidKey || status === 401 || status === 403) {
    return {
      outcome: 'AUTH_FAILED',
      quota: false,
      code: 'google.auth',
      detail: failureDetail('auth', from),
    };
  }
  if (status === 429) {
    const delay = error?.details?.find((detail) => detail.retryDelay !== undefined)?.retryDelay;
    return {
      outcome: 'RATE_LIMITED',
      code: 'google.rate_limit',
      retryAfterMs:
        retryAfterMsOf(headers, now) ??
        (delay === undefined ? null : Math.round(Number(delay.slice(0, -1)) * 1000)),
      detail: failureDetail('rate_limited', from),
    };
  }
  if (status === 408 || status === 504)
    return { outcome: 'TIMEOUT', detail: failureDetail('timeout', from) };
  if (status === 501)
    return {
      outcome: 'INVALID_OUTPUT',
      code: 'google.unsupported_capability',
      detail: failureDetail('unsupported_capability', from),
    };
  if (status >= 500)
    return {
      outcome: 'TEMPORARY',
      code: 'google.provider_error',
      detail: failureDetail('provider_error', from),
    };
  const capability =
    status === 404 ||
    (status === 400 &&
      error?.details?.some((detail) =>
        detail.fieldViolations?.some((violation) =>
          /response_?json_?schema|response_?mime_?type|inline_?data/iu.test(violation.field ?? ''),
        ),
      ) === true);
  return {
    outcome: 'INVALID_OUTPUT',
    code: `google.http_${status}`,
    detail: failureDetail(capability ? 'unsupported_capability' : 'request_rejected', from),
  };
}
