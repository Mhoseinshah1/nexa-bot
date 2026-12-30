import type { ServiceLifecyclePage, ServiceLifecycleQuery } from '@nexa/contracts';
import type { AutoDeleteCause, AutoDeleteRunState, TenantContext, UserId } from '@nexa/contracts';
import type { OperationRecord, ServiceRecord } from './ports.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

/**
 * NEXA-OWNER-BATCH-1 PR-3 — what the automatic deletion reads and writes. See
 * `service-auto-delete.service.ts` for the rules and `auto-delete.ts` in the contracts for the
 * vocabulary.
 */

/** The day count per cause; `0` is off. */
export interface AutoDeleteDays {
  readonly traffic: number;
  readonly time: number;
  readonly suspended: number;
}

/** A service whose current cycle is due by `horizon` and has no run yet. */
export interface AutoDeleteCandidate {
  readonly serviceId: string;
  readonly customerId: UserId;
  readonly panelId: string;
  readonly cycleState: 'EXPIRED' | 'SUSPENDED';
  /** PostgreSQL's timestamp text retains the precision used by the cycle identity. */
  readonly cycleSince: string;
  readonly cause: AutoDeleteCause;
  readonly days: number;
  readonly serviceLabel: string;
  /** `state_since + days`: when the cycle becomes due. */
  readonly dueAt: Date;
}

export interface AutoDeleteRun {
  readonly id: string;
  readonly serviceId: string;
  readonly customerId: UserId;
  readonly panelId: string;
  readonly cycleState: 'EXPIRED' | 'SUSPENDED';
  readonly cycleSince: Date;
  readonly cause: AutoDeleteCause;
  readonly days: number;
  readonly serviceLabel: string;
  readonly deleteAfter: Date;
  readonly warnedAt: Date | null;
  readonly state: AutoDeleteRunState;
}

export interface AutoDeletePreviewCounts {
  readonly traffic: number;
  readonly time: number;
  readonly suspended: number;
  readonly held: number;
}

/**
 * P0 (2026-12 Telegram delivery audit): what a deletion must be judged against so that nobody is
 * deleted on the strength of a warning that never reached them.
 *
 * `warned_at` is stamped when the warning is QUEUED, not when Telegram accepts it, so it proves
 * nothing about the customer. A warned run is deletable only when its own
 * `SERVICE_AUTO_DELETE_WARNING` row (same tenant, same customer, subject = the run) is
 * `DELIVERED` and `resolved_at` — the moment Telegram accepted it — lies at least the grace period
 * in the past. The grace period is the LONGER of the lead the run was scheduled with
 * (`delete_after - warned_at`) and `warnHours` as configured now, so lowering the setting never
 * shortens a warning already given, and raising it applies at once.
 *
 * A run scheduled with no warning at all (`warned_at` NULL: `warn_hours` was 0, the owner's
 * documented choice) is unchanged by this gate.
 */
export interface AutoDeleteWarningGate {
  readonly now: Date;
  /** `service.auto_delete.warn_hours` as read in the deleting transaction. */
  readonly warnHours: number;
}

/**
 * P0b — what the provisioner's last check before a destructive TERMINATE reads about an
 * automatic deletion, under the service's row and lifecycle locks (`AutoDeleteExecutionGuard`).
 * One row per run that names the operation; absent for every TERMINATE an operator, a customer's
 * refund or anything else planned, which the guard leaves exactly as it was.
 */
export interface AutoDeleteExecutionFacts {
  readonly runId: string;
  readonly runState: AutoDeleteRunState;
  readonly runCustomerId: string;
  readonly serviceId: string;
  readonly serviceCustomerId: string;
  /** Whether the service is still in the run's cycle: the same state since the same moment. */
  readonly sameCycle: boolean;
  readonly due: boolean;
  /** No open order, undecided payment, other open operation or open refund request. */
  readonly unblocked: boolean;
  readonly warnedAt: Date | null;
  readonly noWarningExplicit: boolean;
  readonly deleteAfter: Date;
  /** The run's own warning row, if there is one. */
  readonly warning: {
    readonly state: string;
    readonly customerId: string;
    readonly resolvedAt: Date | null;
  } | null;
}

/** Why an automatic TERMINATE was not carried out. Each one abandons it, visibly. */
export const AUTO_DELETE_HOLD_REASONS = [
  'FEATURE_OFF',
  'SCOPE_STOPPED',
  'INVALID_PROVENANCE',
  'PROVIDER_MISMATCH',
  'RETENTION_NOT_ELAPSED',
  'RUN_NOT_PLANNED',
  'OWNER_CHANGED',
  'CYCLE_ENDED',
  'BLOCKED',
  'WARNING_NOT_DELIVERED',
  'GRACE_NOT_ELAPSED',
] as const;
export type AutoDeleteHoldReason = (typeof AUTO_DELETE_HOLD_REASONS)[number];

export type AutoDeleteExecutionVerdict =
  /** Not an automatic deletion: an operator's or a refund's TERMINATE. Untouched. */
  | { readonly kind: 'NOT_AUTO_DELETE' }
  | { readonly kind: 'PROCEED'; readonly runId: string }
  | {
      readonly kind: 'HOLD';
      readonly runId: string | null;
      readonly serviceId: string;
      readonly reason: AutoDeleteHoldReason;
      readonly warningState: string | null;
    };

/** The provisioner's port: judged inside the caller's transaction, under the service's locks. */
export interface AutoDeleteExecutionGuard {
  judgeExecution(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
    preparedService?: ServiceRecord,
    verifiedUsedBytes?: bigint,
  ): Promise<AutoDeleteExecutionVerdict>;
  /** The stamped DELETE used this exact provider target. */
  hasRemovalReceipt?(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean>;
  hasDispatchTarget(
    scope: TenantContext,
    operation: OperationRecord,
    fingerprint: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  /** The original run still identifies the locked service cycle after a provider read. */
  identifiesCycle(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean>;
}

export interface AutoDeleteDispatchLock {
  tryAcquire(
    scope: TenantContext,
    operationId: string,
  ): Promise<{
    isLost(): boolean;
    release(): Promise<void>;
  } | null>;
}

export interface AutoDeleteRepository {
  lifecycle(
    scope: TenantContext,
    query: ServiceLifecycleQuery,
    options: { now: Date; days: AutoDeleteDays; enabled: boolean },
    tx: TransactionScope,
  ): Promise<ServiceLifecyclePage>;

  retryWarning(
    scope: TenantContext,
    runId: string,
    expected: 'FAILED' | 'UNCONFIRMED',
    input: { readonly now: Date; readonly days: AutoDeleteDays; readonly warnHours: number },
    tx: TransactionScope,
  ): Promise<string | null>;

  /**
   * Gives an EXPIRED or SUSPENDED service with no known clock (`state_since` NULL: a row from
   * before the column, or one an import wrote) the moment it is first seen, `now`. Never a
   * guessed earlier moment. Bounded; returns how many were stamped.
   */
  stampUnknownClocks(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number>;

  /** Services due by `horizon` with no run for their current cycle and nothing blocking them. */
  listToSchedule(
    scope: TenantContext,
    input: { readonly horizon: Date; readonly days: AutoDeleteDays; readonly warn: boolean },
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly AutoDeleteCandidate[]>;

  /**
   * One cycle scheduled, by its unique insert; null when another pass got there first or the
   * service has since left the cycle (both re-read in the INSERT's own SELECT).
   */
  schedule(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly candidate: AutoDeleteCandidate;
      readonly deleteAfter: Date;
      readonly warnedAt: Date | null;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<AutoDeleteRun | null>;

  /**
   * SCHEDULED runs whose `delete_after` has passed and whose service is STILL in the run's
   * cycle — the same state since the same moment. A renewed or resumed service is never listed.
   *
   * A WARNED run is listed only once its warning is VERIFIED (`AutoDeleteWarningGate`): Telegram
   * accepted it (`DELIVERED`) and the full grace period has run from that acceptance. A warning
   * that is still queued, refused (`FAILED`) or of unknown outcome (`UNCONFIRMED`) holds the
   * deletion; the run stays SCHEDULED for the owner to review.
   */
  listDeletable(
    scope: TenantContext,
    input: AutoDeleteWarningGate & {
      readonly days: AutoDeleteDays;
      readonly panelId: string;
    },
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly AutoDeleteRun[]>;

  /** The panels that have at least one cycle `listDeletable` would return. */
  deletablePanels(
    scope: TenantContext,
    input: AutoDeleteWarningGate & { readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<readonly string[]>;

  /** Serialises the rate limit's count-then-plan for one panel, for this transaction. */
  lockPanelRate(scope: TenantContext, panelId: string, tx: TransactionScope): Promise<void>;

  /**
   * The run, re-read under the service's row lock: still SCHEDULED, still its cycle, and — for a
   * warned run — its warning still VERIFIED under the settings read in this transaction.
   */
  stillDeletable(
    scope: TenantContext,
    runId: string,
    gate: AutoDeleteWarningGate & { readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<boolean>;

  /** How many deletions were planned on this panel since `since` (the rate limit's count). */
  plannedOnPanelSince(
    scope: TenantContext,
    panelId: string,
    since: Date,
    tx: TransactionScope,
  ): Promise<number>;

  /** Evidence of automatic origin survives a missing or inconsistent run link. */
  hasAutomaticOrigin(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean>;

  /** Check durable, tenant-bound evidence for the stamped DELETE target. */
  hasRemovalReceipt?(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean>;
  hasDispatchTarget(
    scope: TenantContext,
    operation: OperationRecord,
    fingerprint: string,
    tx: TransactionScope,
  ): Promise<boolean>;

  /** Reads the linked run and checks its identity and current retention under the service locks. */
  executionFacts(
    scope: TenantContext,
    operation: OperationRecord,
    input: { readonly now: Date; readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<AutoDeleteExecutionFacts | null>;

  /** An open order, an undecided payment, an open operation or refund request for it. */
  isBlocked(scope: TenantContext, serviceId: string, tx: TransactionScope): Promise<boolean>;

  /** SCHEDULED → PLANNED with the operation, conditionally; false when it was not SCHEDULED. */
  markPlanned(
    scope: TenantContext,
    input: { readonly runId: string; readonly operationId: string; readonly now: Date },
    tx: TransactionScope,
  ): Promise<boolean>;

  /** What the warning renders, from the run's own snapshot. */
  noticeFacts(
    scope: TenantContext,
    runId: string,
  ): Promise<{
    readonly serviceId: string;
    readonly serviceLabel: string;
    readonly deleteAfter: Date;
  } | null>;

  /** The preview: services that become deletable before `windowEnd`, per cause. */
  preview(
    scope: TenantContext,
    input: {
      readonly now: Date;
      readonly windowEnd: Date;
      readonly days: AutoDeleteDays;
      readonly warnHours: number;
    },
  ): Promise<AutoDeletePreviewCounts>;
}
