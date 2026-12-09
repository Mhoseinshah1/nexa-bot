import {
  SUPPORT_AI_DECISION_JSON_SCHEMA,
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
  kind: 'text' | 'runtime' | 'synthetic-capability' = 'text',
  formatMoney?: ProviderMoneyFormatter,
): (() => Promise<SupportAiOutcome>) | null {
  const knownSchema =
    (request.schemaName === 'support_decision' &&
      request.jsonSchema === SUPPORT_AI_DECISION_JSON_SCHEMA) ||
    (request.schemaName === 'support_learning_candidate' &&
      request.jsonSchema === SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA);
  const known = [credential.apiKey];
  if (
    !knownSchema ||
    !providerModelIsSafe(request.model) ||
    providerTextContainsKnownValue(request.model, known)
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
  if (media.length !== 0 && !synthetic) return null;
  const text = minimiseProviderText(request, known, formatMoney, kind !== 'text');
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
      : text.messages,
    model: request.model,
    timeoutMs: request.timeoutMs,
    maxOutputTokens: request.maxOutputTokens,
    schemaName: request.schemaName,
    jsonSchema: request.jsonSchema,
  };
  return async () =>
    safeProviderOutcome(await adapter.generate(credential, outbound), request.model, known);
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

export function prepareProviderConnectionTest(
  adapter: SupportAiAdapter,
  credential: SupportAiCredential,
  model: string,
  timeoutMs: number,
): (() => Promise<SupportAiOutcome>) | null {
  const known = [credential.apiKey];
  if (!providerModelIsSafe(model) || providerTextContainsKnownValue(model, known)) return null;
  return async () =>
    safeProviderOutcome(await adapter.testConnection(credential, model, timeoutMs), model, known);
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
      : { ...outcome, model: requestedModel };
  }
  if (outcome.detail === undefined) return outcome;
  const safeToken = (token: string | null) =>
    token !== null && screenProviderText(token, known).detected ? null : token;
  return {
    ...outcome,
    detail: {
      ...outcome.detail,
      providerErrorCode: safeToken(outcome.detail.providerErrorCode),
      providerErrorType: safeToken(outcome.detail.providerErrorType),
      providerErrorParam: safeToken(outcome.detail.providerErrorParam),
    },
  };
}
