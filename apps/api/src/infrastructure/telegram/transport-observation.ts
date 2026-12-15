import { isIP } from 'node:net';

const NETWORK_CODES = [
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
] as const;

type NetworkCode = (typeof NETWORK_CODES)[number];
const codes: ReadonlySet<string> = new Set(NETWORK_CODES);
const MAX_NODES = 12;

export interface TelegramTransportObservation {
  /** The caller's observable stage. This does not prove whether bytes were sent. */
  readonly stage: 'PREPARE' | 'BEFORE_RESPONSE_HEADERS' | 'RESPONSE_BODY';
  readonly durationMs: number;
  readonly aborted: boolean;
  readonly networkCodes: readonly NetworkCode[];
  readonly addressFamilies: readonly (4 | 6)[];
}

/** Select only known codes and IP families. Discard addresses, messages, URLs and request data. */
export function observeTelegramTransportFailure(
  error: unknown,
  stage: TelegramTransportObservation['stage'],
  durationMs: number,
  aborted: boolean,
): TelegramTransportObservation {
  const networkCodes = new Set<NetworkCode>();
  const addressFamilies = new Set<4 | 6>();
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  for (let index = 0; index < pending.length && index < MAX_NODES; index += 1) {
    const current = pending[index];
    if (current === null || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    const value = current as Record<string, unknown>;
    if (typeof value.code === 'string' && codes.has(value.code)) {
      networkCodes.add(value.code as NetworkCode);
    }
    const family = typeof value.address === 'string' ? isIP(value.address) : value.family;
    if (family === 4 || family === 6) addressFamilies.add(family);
    if (value.cause !== undefined) pending.push(value.cause);
    if (current instanceof AggregateError && Array.isArray(current.errors)) {
      pending.push(...current.errors.slice(0, MAX_NODES));
    }
  }
  return {
    stage,
    durationMs: Math.max(0, Math.round(durationMs)),
    aborted,
    networkCodes: [...networkCodes].sort(),
    addressFamilies: [...addressFamilies].sort(),
  };
}
