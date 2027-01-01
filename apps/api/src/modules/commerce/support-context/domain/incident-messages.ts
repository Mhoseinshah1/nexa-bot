import type { TemplateKey } from '@nexa/contracts';
import { createTranslator } from '@nexa/i18n';

// The preview, simulation and transcript matching all use the same canonical text.
// Delivery independently resolves the matching key in the authenticated tenant.
const fa = createTranslator('fa');
const keys = new Map<string, TemplateKey>();
function message(key: TemplateKey) {
  const text = fa.translate(key);
  keys.set(text, key);
  return text;
}

export const INCIDENT_QUESTIONS = {
  gateway: message('bot.support.ai_incident_gateway'),
  service: message('bot.support.ai_incident_service'),
  network: message('bot.support.ai_incident_network'),
  app: message('bot.support.ai_incident_app'),
  os: message('bot.support.ai_incident_os'),
} as const;
export const RECOVERY_MESSAGES = {
  error: message('bot.support.ai_incident_resolved_error'),
  os: message('bot.support.ai_incident_resolved_os'),
  app: message('bot.support.ai_incident_resolved_app'),
  network: message('bot.support.ai_incident_resolved_network'),
  retry: message('bot.support.ai_incident_resolved_retry'),
} as const;
export const GATEWAY_PUBLIC_NOTICE = message('bot.support.ai_incident_gateway_active');
export const GATEWAY_RECOVERY = message('bot.support.ai_incident_gateway_resolved');
export const DEFAULT_INCIDENT_MESSAGE = message('bot.support.ai_incident_active');

export function incidentMessageKey(text: string) {
  return keys.get(text);
}
