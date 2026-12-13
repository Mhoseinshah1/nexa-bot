import {
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_IMAGE_DECISION_JSON_SCHEMA,
  SUPPORT_AI_LIMITS,
  SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA,
  type SupportAiOutcome,
} from '@nexa/contracts';
import { CAPABILITY_TEST_PNG_BASE64 } from './capability-test.js';
import {
  minimiseProviderText,
  providerTextContainsKnownValue,
  screenProviderText,
  type ProviderMoneyFormatter,
} from '../domain/provider-egress.js';
import { SUPPORT_AI_CONFIGURATION_MARKER, supportSystemPrompt } from '../domain/prompt.js';
import type { SupportAiAdapter, SupportAiCredential, SupportAiRequest } from './ports.js';
import {
  normalizedImageDigest,
  takeReviewedImageGrant,
  type ReviewedImageGrant,
} from './reviewed-support-media.js';

export const PROVIDER_EGRESS_BLOCKED: SupportAiOutcome = {
  outcome: 'TEMPORARY',
  code: 'support_ai.egress_blocked',
};

const configurationBoundary = `\n${SUPPORT_AI_CONFIGURATION_MARKER}\n`;
const layeredPolicyPrefix = supportSystemPrompt({
  layeredPolicy: true,
  businessToneInstructions: '',
  maxReplyChars: 800,
  identityLinked: false,
  contextJson: null,
}).split(configurationBoundary)[0]!;
const screenedLayeredPolicyPrefix = minimiseProviderText({
  system: layeredPolicyPrefix,
  messages: [],
})?.system;

export function providerModelIsSafe(model: string): boolean {
  if (model.length > SUPPORT_AI_LIMITS.modelIdChars || !/^[A-Za-z0-9._:/-]+$/u.test(model)) {
    return false;
  }
  // Published IDs may end with a dated revision. Keep the date on the request but check
  // the rest of the routing value for secret-like shapes.
  const family = model.replace(/-(?:20\d{2}-[01]\d-[0-3]\d|20\d{2}[01]\d[0-3]\d)$/u, '');
  return family !== '' && minimiseProviderText({ system: family, messages: [] })?.system === family;
}

/** Customer media has no verification of pixel content or transfer consent in this release. */
export const CUSTOMER_MEDIA_EGRESS_ENABLED = false;

export function prepareProviderAttempt(
  adapter: SupportAiAdapter,
  credential: SupportAiCredential,
  request: SupportAiRequest,
  kind: 'text' | 'runtime' | 'reviewed-runtime' | 'synthetic-capability' = 'text',
  formatMoney?: ProviderMoneyFormatter,
  protectedValues: readonly string[] = [],
  additionalKnownValues: readonly string[] = [],
):
  | ((
      timeoutCeilingMs?: number,
      signal?: AbortSignal,
      reviewedImageGrant?: ReviewedImageGrant,
    ) => Promise<SupportAiOutcome>)
  | null {
  const knownSchema =
    (request.schemaName === 'support_decision' &&
      request.jsonSchema === SUPPORT_AI_DECISION_JSON_SCHEMA) ||
    ((kind === 'runtime' || kind === 'reviewed-runtime') &&
      request.schemaName === 'support_decision' &&
      request.jsonSchema === SUPPORT_AI_IMAGE_DECISION_JSON_SCHEMA &&
      request.messages.some(({ images }) => images !== undefined && images.length > 0)) ||
    (request.schemaName === 'support_learning_candidate' &&
      request.jsonSchema === SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA);
  const credentials = [...new Set([credential.apiKey, ...additionalKnownValues])];
  const known = [...credentials, ...protectedValues];
  if (
    !knownSchema ||
    !providerModelIsSafe(request.model) ||
    providerTextContainsKnownValue(request.model, credentials)
  )
    return null;

  const media = request.messages.flatMap((message) => message.images ?? []);
  const synthetic =
    kind === 'synthetic-capability' &&
    media.length === 1 &&
    request.messages.length === 1 &&
    adapter.capabilities.vision &&
    adapter.capabilities.imageMediaTypes.includes('image/png') &&
    adapter.capabilities.maxImageBytes >= 83 &&
    media[0]?.mediaType === 'image/png' &&
    media[0].base64 === CAPABILITY_TEST_PNG_BASE64;
  const reviewed = kind === 'reviewed-runtime';
  if (
    (reviewed &&
      (media.length === 0 ||
        !adapter.capabilities.vision ||
        !adapter.capabilities.imageMediaTypes.includes('image/png') ||
        media.some((image) => {
          const digest = normalizedImageDigest(image);
          return digest === null || digest.byteSize > adapter.capabilities.maxImageBytes;
        }))) ||
    (media.length !== 0 && !synthetic && !reviewed)
  )
    return null;
  const text = minimiseProviderText(
    request,
    credentials,
    formatMoney,
    kind !== 'text',
    protectedValues,
  );
  if (text === null) return null;
  // Tenant and credential screening still applies to every byte. Never send a partly
  // redacted version of the versioned policy as a cacheable request.
  if (
    request.cacheLayeredSystem === true &&
    (screenedLayeredPolicyPrefix === undefined ||
      !request.system.startsWith(layeredPolicyPrefix + configurationBoundary) ||
      !text.system.startsWith(screenedLayeredPolicyPrefix + configurationBoundary))
  )
    return null;
  const outbound: SupportAiRequest = {
    ...text,
    ...(adapter.provider === 'ANTHROPIC' && request.cacheLayeredSystem === true
      ? { cacheLayeredSystem: true }
      : {}),
    messages: synthetic
      ? text.messages.map((message) => ({
          ...message,
          images: [{ mediaType: 'image/png', base64: CAPABILITY_TEST_PNG_BASE64 }],
        }))
      : reviewed
        ? text.messages.map((message, index) => {
            const images = request.messages[index]?.images;
            return images === undefined
              ? message
              : { ...message, images: images.map((image) => ({ ...image })) };
          })
        : text.messages,
    model: request.model,
    timeoutMs: request.timeoutMs,
    maxOutputTokens: request.maxOutputTokens,
    schemaName: request.schemaName,
    jsonSchema: request.jsonSchema,
  };
  return async (timeoutCeilingMs = outbound.timeoutMs, signal, reviewedImageGrant) => {
    if (reviewed) {
      const permitted = takeReviewedImageGrant(
        reviewedImageGrant,
        { provider: adapter.provider, model: outbound.model },
        outbound.messages,
        signal?.aborted !== true && timeoutCeilingMs > 0,
      );
      if (!permitted) return PROVIDER_EGRESS_BLOCKED;
    }
    const bounded = { ...outbound, timeoutMs: Math.min(outbound.timeoutMs, timeoutCeilingMs) };
    const outcome =
      signal === undefined
        ? await adapter.generate(credential, bounded)
        : await adapter.generate(credential, bounded, signal);
    return safeProviderOutcome(outcome, outbound.model, known);
  };
}

export async function generateProviderText(
  adapter: SupportAiAdapter,
  credential: SupportAiCredential,
  request: SupportAiRequest,
  formatMoney?: ProviderMoneyFormatter,
): Promise<SupportAiOutcome> {
  const attempt = prepareProviderAttempt(adapter, credential, request, 'text', formatMoney);
  return attempt === null ? PROVIDER_EGRESS_BLOCKED : attempt();
}

export interface PreparedProviderProbe {
  readonly kind: 'MODEL_LOOKUP' | 'GENERATION';
  run(signal?: AbortSignal): Promise<SupportAiOutcome>;
}

export function prepareProviderConnectionTest(
  adapter: SupportAiAdapter,
  credential: SupportAiCredential,
  model: string,
  timeoutMs: number,
  additionalKnownValues: readonly string[] = [],
): PreparedProviderProbe | null {
  const known = [...new Set([credential.apiKey, ...additionalKnownValues])];
  if (!providerModelIsSafe(model) || providerTextContainsKnownValue(model, known)) return null;
  return {
    kind: adapter.connectionTestKind ?? 'GENERATION',
    async run(signal) {
      const outcome =
        signal === undefined
          ? await adapter.testConnection(credential, model, timeoutMs)
          : await adapter.testConnection(credential, model, timeoutMs, signal);
      return safeProviderOutcome(outcome, model, known);
    },
  };
}

function safeProviderOutcome(
  outcome: SupportAiOutcome,
  requestedModel: string,
  known: readonly string[],
): SupportAiOutcome {
  if (outcome.outcome === 'OK') {
    return providerModelIsSafe(outcome.model) &&
      !providerTextContainsKnownValue(outcome.model, known)
      ? outcome
      : { ...outcome, model: requestedModel, billingModelUnverified: true };
  }
  const safeToken = (token: string | null) =>
    token !== null &&
    (providerTextContainsKnownValue(token, known) || screenProviderText(token, known).detected)
      ? null
      : token;
  const coded =
    'code' in outcome && safeToken(outcome.code) === null
      ? { ...outcome, code: 'support_ai.provider_error' }
      : outcome;
  if (coded.detail === undefined) return coded;
  return {
    ...coded,
    detail: {
      ...coded.detail,
      providerErrorCode: safeToken(coded.detail.providerErrorCode),
      providerErrorType: safeToken(coded.detail.providerErrorType),
      providerErrorParam: safeToken(coded.detail.providerErrorParam),
    },
  };
}
