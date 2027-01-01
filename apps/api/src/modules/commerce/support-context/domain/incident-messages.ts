import type { TemplateKey, Translator } from '@nexa/contracts';

// The preview, simulation and transcript matching all use the same canonical text.
// Delivery independently resolves the matching key in the authenticated tenant.
export function createIncidentMessages(fa: Pick<Translator, 'translate'>) {
  const keys = new Map<string, TemplateKey>();
  function message(key: TemplateKey) {
    const text = fa.translate(key);
    keys.set(text, key);
    return text;
  }

  const INCIDENT_QUESTIONS = {
    gateway: message('bot.support.ai_incident_gateway'),
    service: message('bot.support.ai_incident_service'),
    network: message('bot.support.ai_incident_network'),
    app: message('bot.support.ai_incident_app'),
    os: message('bot.support.ai_incident_os'),
  } as const;
  const RECOVERY_MESSAGES = {
    error: message('bot.support.ai_incident_resolved_error'),
    os: message('bot.support.ai_incident_resolved_os'),
    app: message('bot.support.ai_incident_resolved_app'),
    network: message('bot.support.ai_incident_resolved_network'),
    retry: message('bot.support.ai_incident_resolved_retry'),
  } as const;
  const GATEWAY_PUBLIC_NOTICE = message('bot.support.ai_incident_gateway_active');
  const GATEWAY_RECOVERY = message('bot.support.ai_incident_gateway_resolved');
  const DEFAULT_INCIDENT_MESSAGE = message('bot.support.ai_incident_active');

  function incidentMessageKey(text: string) {
    return keys.get(text);
  }

  return {
    INCIDENT_QUESTIONS,
    RECOVERY_MESSAGES,
    GATEWAY_PUBLIC_NOTICE,
    GATEWAY_RECOVERY,
    DEFAULT_INCIDENT_MESSAGE,
    incidentMessageKey,
  } as const;
}

export type IncidentMessages = ReturnType<typeof createIncidentMessages>;
