import { UNLIMITED_TRAFFIC_BYTES, type SupportTroubleshootingEvidence } from '@nexa/contracts';
import {
  serviceDisplayStatus,
  type ServiceStatusFacts,
} from '../../../commerce/provisioning/domain/service-display-status.js';

/** Only account facts are derived here. Reachability and health require separate evidence. */
export function troubleshootingAccount(
  service: ServiceStatusFacts,
  maximumUsageAgeMs: number,
):
  'CURRENT_ACCOUNT' | 'UNKNOWN_USAGE' | Exclude<ReturnType<typeof serviceDisplayStatus>, 'ACTIVE'> {
  const age =
    service.usageSyncedAt === null ? null : service.now.getTime() - service.usageSyncedAt.getTime();
  const staleUsage =
    service.trafficLimitBytes !== UNLIMITED_TRAFFIC_BYTES &&
    (age === null ||
      !Number.isFinite(age) ||
      age < 0 ||
      !Number.isFinite(maximumUsageAgeMs) ||
      maximumUsageAgeMs <= 0 ||
      age > maximumUsageAgeMs);
  const status = serviceDisplayStatus(staleUsage ? { ...service, usageSyncedAt: null } : service);
  if (status !== 'ACTIVE') return status;
  return staleUsage ? 'UNKNOWN_USAGE' : 'CURRENT_ACCOUNT';
}

/** Ask one missing item. Current account facts never become a network-health assertion. */
export function nextTroubleshootingQuestion(input: {
  readonly linked: boolean;
  readonly needsServiceChoice: boolean;
  readonly evidence: SupportTroubleshootingEvidence;
  readonly visionEnabled: boolean;
}):
  | 'LINK_ACCOUNT'
  | 'CHOOSE_SERVICE'
  | 'PLATFORM'
  | 'APP'
  | 'SYMPTOM'
  | 'ERROR_TEXT'
  | 'SCREENSHOT'
  | null {
  if (!input.linked) return 'LINK_ACCOUNT';
  if (input.needsServiceChoice) return 'CHOOSE_SERVICE';
  const evidence = input.evidence;
  if (evidence.platform === undefined) return 'PLATFORM';
  if (evidence.clientAppId === undefined) return 'APP';
  if (evidence.symptom === undefined) return 'SYMPTOM';
  if (evidence.evidenceAsked !== undefined || (evidence.errorReferences?.length ?? 0) > 0)
    return null;
  return input.visionEnabled &&
    (evidence.symptom === 'APP_ERROR' || evidence.symptom === 'IMPORT_FAILED')
    ? 'SCREENSHOT'
    : 'ERROR_TEXT';
}
