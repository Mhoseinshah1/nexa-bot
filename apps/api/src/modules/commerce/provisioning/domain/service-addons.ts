import {
  MAX_TRAFFIC_BYTES,
  SERVICE_MACHINE,
  UNLIMITED_TRAFFIC_BYTES,
  nextState,
  type OperationTarget,
  type ServiceExpiryCause,
  type ServiceState,
} from '@nexa/contracts';
import type { ServiceRecord } from '../application/ports.js';

type ServiceAddon = 'ADD_TRAFFIC' | 'ADD_TIME';

export function isIndependentAddon(kind: string): kind is ServiceAddon {
  return kind === 'ADD_TRAFFIC' || kind === 'ADD_TIME';
}

export function addonDeliveryProblem(
  service: Pick<ServiceRecord, 'missingOnPanelAt' | 'trafficLimitBytes' | 'expiresAt'>,
  kind: ServiceAddon,
  purchasedTrafficBytes = 0n,
): 'SERVICE_MISSING' | 'UNLIMITED' | 'LIMIT_EXCEEDED' | null {
  if (service.missingOnPanelAt != null) return 'SERVICE_MISSING';
  if (kind === 'ADD_TIME') return service.expiresAt === null ? 'UNLIMITED' : null;
  if (service.trafficLimitBytes === UNLIMITED_TRAFFIC_BYTES) return 'UNLIMITED';
  return service.trafficLimitBytes + purchasedTrafficBytes > MAX_TRAFFIC_BYTES
    ? 'LIMIT_EXCEEDED'
    : null;
}

/** An add-on changes one entitlement. The other can still keep the account expired. */
export function completedAddon(
  service: ServiceRecord,
  target: OperationTarget,
  observed: { readonly usedBytes: bigint | undefined; readonly disabled: boolean },
  now: Date,
): {
  readonly state: ServiceState;
  readonly expiryCause: ServiceExpiryCause | null;
  readonly usedBytes: bigint;
} {
  const usedBytes =
    observed.usedBytes !== undefined && observed.usedBytes > service.trafficUsedBytes
      ? observed.usedBytes
      : service.trafficUsedBytes;
  const expiresAt = target.expiresAt ?? service.expiresAt;
  const limit = target.trafficLimitBytes ?? service.trafficLimitBytes;
  const expiredByTime = expiresAt !== null && expiresAt <= now;
  const exhausted = limit !== UNLIMITED_TRAFFIC_BYTES && usedBytes >= limit;
  if (service.state === 'SUSPENDED' || observed.disabled) {
    return {
      state:
        nextState(SERVICE_MACHINE, service.state, 'ADDON_PRESERVE_SUSPENSION') ?? service.state,
      expiryCause: null,
      usedBytes,
    };
  }
  if (expiredByTime || exhausted) {
    return {
      state: nextState(SERVICE_MACHINE, service.state, 'EXPIRE') ?? service.state,
      expiryCause: exhausted ? 'TRAFFIC' : 'TIME',
      usedBytes,
    };
  }
  return {
    state: nextState(SERVICE_MACHINE, service.state, 'ADDON_REACTIVATE') ?? service.state,
    expiryCause: null,
    usedBytes,
  };
}
