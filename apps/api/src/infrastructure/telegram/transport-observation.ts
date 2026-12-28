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
  /**
   * True only when the failure PROVES that no connection was made (a name that did not
   * resolve, a refused or unreachable connect, a connect timeout, a rejected certificate), so
   * not one byte of the request left this host. Absent for everything else, a deadline and a
   * dropped socket included: those may have been delivered.
   */
  readonly neverConnected?: true;
}

/** Codes that only a connection attempt can produce, whatever `syscall` says. */
const CONNECT_ONLY_CODES: ReadonlySet<string> = new Set([
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

/**
 * Whether one coded error is a failure to CONNECT. `ETIMEDOUT` and the unreachable codes also
 * happen on an established socket, where the request may have been read, so they count only
 * when Node names the `connect` (or lookup) call that failed.
 */
function isConnectFailure(error: Record<string, unknown>): boolean {
  if (CONNECT_ONLY_CODES.has(error.code as string)) return true;
  return error.syscall === 'connect' || error.syscall === 'getaddrinfo';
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
  // Every coded error seen must be a connect failure; one that is not leaves it ambiguous.
  let connectFailures = 0;
  let otherFailures = 0;
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  for (let index = 0; index < pending.length && index < MAX_NODES; index += 1) {
    const current = pending[index];
    if (current === null || typeof current !== 'object' || visited.has(current)) {
      otherFailures++;
      continue;
    }
    visited.add(current);
    const value = current as Record<string, unknown>;
    if (typeof value.code === 'string' && codes.has(value.code)) {
      networkCodes.add(value.code as NetworkCode);
    }
    // A wrapper may omit its code. An unclassified leaf of a multi-address
    // failure, however, cannot be evidence that no bytes left this process.
    if (
      typeof value.code !== 'string' &&
      value.cause === undefined &&
      !(
        current instanceof AggregateError &&
        Array.isArray(current.errors) &&
        current.errors.length > 0
      )
    )
      otherFailures++;
    if (typeof value.code === 'string') {
      if (isConnectFailure(value)) connectFailures += 1;
      else otherFailures += 1;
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
    // `pending` past MAX_NODES was not read, so nothing is proven.
    ...(stage === 'BEFORE_RESPONSE_HEADERS' &&
    !aborted &&
    connectFailures > 0 &&
    otherFailures === 0 &&
    pending.length <= MAX_NODES
      ? { neverConnected: true as const }
      : {}),
  };
}
