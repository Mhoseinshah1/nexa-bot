import type {
  AutoDeleteExecutionFacts,
  AutoDeleteExecutionVerdict,
} from './service-auto-delete.ports.js';

const HOUR_MS = 3_600_000;

/**
 * P0b (2026-12 Telegram delivery audit) — the last word before an automatic deletion becomes a
 * DELETE on a panel.
 *
 * The sweep's own gate (`warningVerified` in the repository) decides what is PLANNED. This decides
 * whether a TERMINATE that is already queued may still run, because a queued operation outlives
 * everything the sweep saw: it may have been planned by a release without the gate, the owner
 * may have switched the feature off since, the warning setting may have been raised, or the
 * customer may have started paying for a renewal. It is asked by the provisioner on EVERY claim
 * of such an operation — the first, a retry after a panel failure, and a re-claim after a worker
 * died and its lease was released — inside one transaction holding the service's row lock and
 * lifecycle lock, the same locks a renewal's settlement takes.
 *
 * Pure, so the rule is testable without a database. Every answer other than PROCEED abandons the
 * operation (`OPERATION_MACHINE`'s IN_FLIGHT → ABANDONED) before any panel is contacted and
 * records `service.auto_delete_held` for the operators. Nothing WAITS: a held deletion that
 * blocked the customer's renewal (`terminationUndecided`) for an open-ended time would be worse
 * than one that needs an operator to decide it again.
 *
 * Documented edges:
 * - `warn_hours` = 0 at scheduling and at dispatch permits the owner's explicit no-warning
 *   choice. If the owner subsequently requires a warning, this run must be held.
 * - A customer who blocked the bot: their warning ends FAILED (Telegram's 403), and the deletion
 *   is held for the owner. It is never inferred that a blocked customer "had their chance".
 * - DELIVERED means Telegram ACCEPTED the warning, not that the customer read it. The full grace
 *   period, counted from that acceptance, is the strongest guarantee this installation can give.
 */
export function judgeAutoDeleteExecution(
  facts: AutoDeleteExecutionFacts | null,
  input: {
    readonly scopeActive: boolean;
    readonly featureOn: boolean;
    readonly warnHours: number;
    readonly now: Date;
  },
): AutoDeleteExecutionVerdict {
  if (facts === null) return { kind: 'NOT_AUTO_DELETE' };
  const hold = (reason: Extract<AutoDeleteExecutionVerdict, { kind: 'HOLD' }>['reason']) =>
    ({
      kind: 'HOLD',
      runId: facts.runId,
      serviceId: facts.serviceId,
      reason,
      warningState: facts.warning?.state ?? null,
    }) as const;

  if (!input.scopeActive) return hold('SCOPE_STOPPED');
  if (!input.featureOn) return hold('FEATURE_OFF');
  if (facts.runState !== 'PLANNED') return hold('RUN_NOT_PLANNED');
  if (facts.serviceCustomerId !== facts.runCustomerId) return hold('OWNER_CHANGED');
  if (!facts.sameCycle) return hold('CYCLE_ENDED');
  if (!facts.due) return hold('RETENTION_NOT_ELAPSED');
  if (!facts.unblocked) return hold('BLOCKED');
  if (facts.warnedAt === null) {
    if (!facts.noWarningExplicit) return hold('INVALID_PROVENANCE');
    return input.warnHours === 0
      ? { kind: 'PROCEED', runId: facts.runId }
      : hold('WARNING_NOT_DELIVERED');
  }

  const warning = facts.warning;
  if (
    warning === null ||
    warning.state !== 'DELIVERED' ||
    warning.resolvedAt === null ||
    warning.resolvedAt.getTime() < facts.warnedAt.getTime() ||
    warning.customerId !== facts.runCustomerId
  ) {
    return hold('WARNING_NOT_DELIVERED');
  }
  const graceMs = Math.max(
    facts.deleteAfter.getTime() - facts.warnedAt.getTime(),
    Math.max(0, input.warnHours) * HOUR_MS,
  );
  if (warning.resolvedAt.getTime() + graceMs > input.now.getTime()) {
    return hold('GRACE_NOT_ELAPSED');
  }
  return { kind: 'PROCEED', runId: facts.runId };
}
