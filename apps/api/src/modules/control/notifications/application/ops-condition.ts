import { createHash } from 'node:crypto';
import {
  CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
  JOB_LOOP_STALLED_CODE,
  SUPPORT_AI_UNAVAILABLE_CODE,
  type OperationalEventInput,
} from '@nexa/contracts';

/**
 * OPS-07: which CONDITION a queued operations message is about, so the lane can keep one
 * condition's messages in order and can take back a recovery that did not last.
 *
 * Reserved payload keys, beside the contract's own (`OPS_LOG_*_PAYLOAD_KEY`): never a template
 * token, never printed.
 */
export const OPS_CONDITION_PAYLOAD_KEY = '__condition';
/** `true` on a recovery that is waiting out `RECOVERY_CONFIRM_MS`. */
export const OPS_HELD_RECOVERY_PAYLOAD_KEY = '__held';

/**
 * `true` on a CRITICAL event's message: money or data at risk, or the installation stopped. It
 * leaves its tenant's queue first, so a backlog under the per-minute ceiling cannot hold it.
 */
export const OPS_URGENT_PAYLOAD_KEY = '__urgent';

/** How long a condition that is known to flap must stay closed before its recovery is told. */
export const RECOVERY_CONFIRM_MS = 10 * 60_000;
/** A condition that keeps flapping is announced again after this long, so it is not forgotten. */
export const FLAPPING_REMINDER_MS = 6 * 60 * 60_000;

/**
 * The conditions one lost request opens and the next good one closes. Each is a real report and
 * every occurrence is still counted on its row; what is held back is only the GROUP message
 * that says it is over, until it is.
 */
export const FLAPPING_CONDITION_CODES: ReadonlySet<string> = new Set([
  // `CUSTOMER_SEND_FAILED_CODE`, spelled out: the messenger is another module's infrastructure.
  'telegram.customer_send_failed',
  CHANNEL_MEMBERSHIP_UNAVAILABLE_CODE,
  SUPPORT_AI_UNAVAILABLE_CODE,
  JOB_LOOP_STALLED_CODE,
]);

export interface OpsConditionRef {
  /** The failing code: the event's own, or the one a recovery closes. */
  readonly code: string;
  /** Opaque and stable. A digest, because a dedupe key can name a panel, a bot or a loop. */
  readonly ref: string;
  readonly recovery: boolean;
}

/** The condition an event opens, repeats or closes; null for an event that is no condition. */
export function opsConditionOf(event: OperationalEventInput): OpsConditionRef | null {
  const recovery = event.recoversCode !== undefined;
  const code = event.recoversCode ?? event.code;
  const key = recovery ? event.recoversDedupeKey : event.dedupeKey;
  if (key === undefined) return null;
  const ref = createHash('sha256').update(`${code}\n${key}`).digest('hex').slice(0, 32);
  return { code, ref, recovery };
}
