import {
  SUPPORT_AI_DECISION_JSON_SCHEMA,
  SUPPORT_AI_LIMITS,
  SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA,
  type SupportAiOutcome,
} from '@nexa/contracts';
import { minimiseProviderText } from '../domain/provider-egress.js';
import type { SupportAiAdapter, SupportAiCredential, SupportAiRequest } from './ports.js';

const blocked: SupportAiOutcome = { outcome: 'TEMPORARY', code: 'support_ai.egress_blocked' };

export function providerModelIsSafe(model: string): boolean {
  if (model.length > SUPPORT_AI_LIMITS.modelIdChars || !/^[A-Za-z0-9._:/-]+$/u.test(model)) {
    return false;
  }
  // Published IDs may end with a dated revision. Keep the date on the request but check
  // the rest of the routing value for secret-like shapes.
  const family = model.replace(/-(?:20\d{2}-[01]\d-[0-3]\d|20\d{2}[01]\d[0-3]\d)$/u, '');
  return family !== '' && minimiseProviderText({ system: family, messages: [] })?.system === family;
}

/** Final boundary for callers that send text only. Refuses an unrecognised schema or media. */
export async function generateProviderText(
  adapter: SupportAiAdapter,
  credential: SupportAiCredential,
  request: SupportAiRequest,
): Promise<SupportAiOutcome> {
  const knownSchema =
    (request.schemaName === 'support_decision' &&
      request.jsonSchema === SUPPORT_AI_DECISION_JSON_SCHEMA) ||
    (request.schemaName === 'support_learning_candidate' &&
      request.jsonSchema === SUPPORT_LEARNING_EXTRACTION_JSON_SCHEMA);
  if (
    !knownSchema ||
    !providerModelIsSafe(request.model) ||
    request.messages.some((message) => (message.images?.length ?? 0) > 0)
  ) {
    return blocked;
  }
  const text = minimiseProviderText(request);
  if (text === null) return blocked;
  return adapter.generate(credential, {
    ...text,
    model: request.model,
    timeoutMs: request.timeoutMs,
    maxOutputTokens: request.maxOutputTokens,
    schemaName: request.schemaName,
    jsonSchema: request.jsonSchema,
  });
}
