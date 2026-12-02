import { createHash } from 'node:crypto';
import {
  COMMERCE_ERROR_CODES,
  LEGACY_SHA256_PATTERN,
  SUBSCRIPTION_REF_BYTES,
  errors,
  isLegacyImportKey,
  isNexaError,
  isLegacyReviewReasonCode,
  type LegacyReviewReasonCode,
  telegramUserIdSchema,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type PermissionKey,
  type ProductId,
  type SalesCurrencyCode,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import {
  isReviewClosedToRerun,
  type LegacyImportDecision,
  type LegacyImportRepository,
} from '../../../platform/legacy-import/application/legacy-import-ports.js';
import type { PanelCapacityRepository } from '../../../platform/panels/application/capacity-ports.js';
import type { ProductRepository } from '../../catalog/application/ports.js';
import type { LegacyProductShapeRepository } from '../../catalog/application/legacy-product-ports.js';
import type { ServiceSecretSource } from '../../provisioning/application/ports.js';
import type {
  ReminderSeedMemo,
  ServiceReminderService,
} from '../../provisioning/application/service-reminder.service.js';
import { namespaceKeyFor } from '../../provisioning/application/username-allocator.js';
import type {
  LegacyAdoptionCandidate,
  AdoptionCapacity,
  AdoptionPanel,
  AdoptionRuntimeFacts,
  LegacyAdoptionCommand,
  LegacyAdoptionOutcome,
  LegacyAdoptionReviewReason,
  LegacyAdoptionStore,
} from './legacy-adoption-ports.js';

/**
 * What the adoption charges. `SYSTEM_JOB_PERMISSIONS` is `maintenance.run` alone and the
 * importer is system work, so this is the key it holds — the one the opening-balance
 * service charges too. No narrower existing key is held by a job. The check is MADE, never
 * skipped by actor type; an administrator holding `maintenance.run` passes it as well, which
 * is why no surface may reach this service (`tests/unit/legacy-adoption-boundary.test.ts`).
 */
export const LEGACY_ADOPTION_PERMISSION: PermissionKey = 'maintenance.run';

const AUDIT_ADOPT = 'legacy.service.adopt';
const AUDIT_DECIDE = 'legacy.invoice.decide';
const LEGACY_TABLE = 'invoice';
const SUBSCRIPTION_URL_MAX = 2048;
const READ_FAILED = { kind: 'READ_FAILED' } as const;

export interface LegacyAdoptionDeps {
  readonly store: LegacyAdoptionStore;
  readonly map: Pick<LegacyImportRepository, 'findByLegacyKeys' | 'recordDecision'>;
  readonly products: Pick<ProductRepository, 'findById'>;
  readonly shapes: Pick<LegacyProductShapeRepository, 'findById'>;
  readonly capacity: Pick<PanelCapacityRepository, 'read'>;
  readonly reminders: Pick<ServiceReminderService, 'seedPassedThresholds'>;
  readonly settings: {
    valueOf<T>(scope: TenantContext, key: 'sales.currency', tx?: unknown): Promise<T>;
  };
  readonly secrets: ServiceSecretSource;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/**
 * The NEXA state a RickPanel account state becomes (`docs/migration/mirza-import-plan-fa.md`
 * §6). Every state is representable: an account on the panel is never dropped for what it
 * says about itself.
 *
 * - `active` and `limited` are ACTIVE (a limited account still works until it is topped up);
 * - `disabled` is SUSPENDED, `expired` is EXPIRED;
 * - `on_hold` and an unrecognised state are ACTIVE and FLAGGED (`adoptionReviewFlag`): an
 *   on-hold account has not started its clock, and a state the inventory could not fold is
 *   not knowledge. Losing the service would be worse than a flag a person looks at.
 */
export function adoptedServiceState(
  state: AdoptionRuntimeFacts['state'],
): 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' {
  switch (state) {
    case 'active':
    case 'limited':
    case 'on_hold':
    case 'UNKNOWN':
      return 'ACTIVE';
    case 'disabled':
      return 'SUSPENDED';
    case 'expired':
      return 'EXPIRED';
  }
}

/**
 * Why an adopted service should be looked at by a person, or null. Recorded on the adoption's
 * audit row and counted by the importer — never a state of its own.
 */
export function adoptionReviewFlag(
  state: AdoptionRuntimeFacts['state'],
): 'PANEL_STATE_ON_HOLD' | 'PANEL_STATE_UNKNOWN' | null {
  switch (state) {
    case 'on_hold':
      return 'PANEL_STATE_ON_HOLD';
    case 'UNKNOWN':
      return 'PANEL_STATE_UNKNOWN';
    default:
      return null;
  }
}

function reviewReasonOf(code: string | null): LegacyReviewReasonCode | null {
  return code !== null && isLegacyReviewReasonCode(code) ? code : null;
}

/** A link a provider served: absolute http(s), bounded. Anything else is not stored. */
function acceptableLink(url: string): boolean {
  if (url.length === 0 || url.length > SUBSCRIPTION_URL_MAX) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/** The command's shape, checked before anything is read or written. */
function assertAdoptionCommand(command: LegacyAdoptionCommand): void {
  if (command.idempotencyKey.trim().length === 0) {
    throw errors.validation(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'An adoption needs an idempotency key.',
    );
  }
  if (!LEGACY_SHA256_PATTERN.test(command.sourceChecksum)) {
    throw errors.validation(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'The source checksum is not a lowercase SHA-256 hex.',
    );
  }
}

/** The request's identity for the idempotency store: every field but the key, canonical. */
export function adoptionRequestHash(command: LegacyAdoptionCommand): string {
  const runtime = command.runtime;
  const canonical = JSON.stringify([
    command.runId,
    command.legacyInvoiceKey,
    command.sourceChecksum,
    command.telegramUserId,
    command.match,
    runtime === null
      ? null
      : [
          runtime.state,
          runtime.usage === null
            ? null
            : [
                runtime.usage.usedBytes.toString(),
                runtime.usage.totalBytes?.toString() ?? null,
                runtime.usage.expiresAt?.toISOString() ?? null,
              ],
          runtime.observedAt.toISOString(),
          runtime.subscriptionUrl,
        ],
    command.productId,
    command.legacyPurchasedAt?.toISOString() ?? null,
    command.expectedCustomerId ?? null,
    // Only when it differs from the order's product, so every request whose line IS that
    // product hashes exactly as before (a resumed run replays its own key).
    ...(command.lineProductId === undefined ||
    command.lineProductId === null ||
    command.lineProductId === command.productId
      ? []
      : [command.lineProductId]),
    // Older commands had no note. Keep their hashes and distinguish a present note
    // from an optional line product even when they occupy the same array position.
    ...(command.customerNote == null ? [] : [['customerNote', command.customerNote]]),
    ...(command.supersedeEnded === true ? [['supersedeEnded']] : []),
    ...(command.approval === undefined ? [] : [['approval', command.approval]]),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

type Decision =
  | { readonly kind: 'REVIEW'; readonly reason: LegacyAdoptionReviewReason }
  | { readonly kind: 'READ_FAILED' }
  | { readonly kind: 'SKIP' };

/**
 * Migration P6 — adopts one live legacy invoice's existing RickPanel account as a NEXA
 * service (`docs/migration-p6-service-adoption.md`).
 *
 * ADOPTION IS NOT PROVISIONING. This service holds no provider client, adapter or
 * transport; the account's runtime facts are inputs. It writes, in ONE transaction: a
 * `NEW_SERVICE` + `LEGACY_ADOPTION` order at zero, the live service, the funded username
 * hold, the burst-protection reminder seed, the `legacy_import_map` provenance row, an audit
 * row and a `ServiceAdopted` event — or, when it would have to guess, only a MANUAL_REVIEW
 * map row with a closed reason.
 *
 * Migration-only: the P7 importer is its one caller.
 */
export class LegacyAdoptionService {
  constructor(private readonly deps: LegacyAdoptionDeps) {}

  /**
   * The P7 importer's seam (`LegacyAdoptionPort.adopt`): its candidate becomes a command.
   *
   * Nothing is guessed in the translation. The match is the importer's ELIGIBLE decision
   * restated (its exact spelling, its lowercase fold); a hidden shape names its product
   * through the shape row; a NAMED legacy product names the product the owner mapped it to,
   * or — that product gone — its shape's hidden product (owner rule 2026-10-18: a product
   * never holds an attachment back). The idempotency key is derived from the run and the
   * invoice, so a resumed run replays and a later run decides again.
   */
  async adoptCandidate(
    scope: TenantContext,
    actor: ActorContext,
    candidate: LegacyAdoptionCandidate,
  ): Promise<LegacyAdoptionOutcome> {
    return this.adopt(scope, actor, await this.commandOf(scope, candidate));
  }

  /**
   * NEXA v096 PR-2 — several candidates of ONE panel adopted in ONE transaction
   * (`adoptMany`). Each candidate becomes exactly the command `adoptCandidate` would make, with
   * the same idempotency key, so a run that adopted some one at a time and resumes in batches
   * (or the reverse) replays or re-decides each invoice exactly as before.
   */
  async adoptCandidates(
    scope: TenantContext,
    actor: ActorContext,
    candidates: readonly LegacyAdoptionCandidate[],
    options: AdoptManyOptions = {},
  ): Promise<LegacyAdoptionOutcome[]> {
    const commands: LegacyAdoptionCommand[] = [];
    const lookups: CommandLookups = { shapeProducts: new Map(), productExists: new Map() };
    for (const candidate of candidates) {
      commands.push(await this.commandOf(scope, candidate, lookups));
    }
    return this.adoptMany(scope, actor, commands, options);
  }

  /** The candidate as a command: the translation `adoptCandidate` documents. */
  private async commandOf(
    scope: TenantContext,
    candidate: LegacyAdoptionCandidate,
    /**
     * `adoptCandidates`'s, for one call: a shape's product and whether a product exists, read
     * once per call instead of once per candidate (navigation lookups, outside any transaction,
     * exactly as the one-candidate path reads them).
     */
    lookups?: CommandLookups,
  ): Promise<LegacyAdoptionCommand> {
    const shapeProduct = async (shapeId: string | undefined): Promise<string | null> => {
      if (shapeId === undefined || shapeId === '') return null;
      const known = lookups?.shapeProducts.get(shapeId);
      if (known !== undefined) return known;
      const found = (await this.deps.shapes.findById(scope, shapeId))?.productId ?? null;
      lookups?.shapeProducts.set(shapeId, found);
      return found;
    };
    const productExists = async (id: string): Promise<boolean> => {
      const known = lookups?.productExists.get(id);
      if (known !== undefined) return known;
      const found = (await this.deps.products.findById(scope, id as ProductId)) !== null;
      lookups?.productExists.set(id, found);
      return found;
    };
    let productId: string | null;
    // The order LINE is always the invoice's own shape (its hidden product), whatever product
    // the order names for navigation (Codex on #292).
    let lineProductId: string | null;
    if (candidate.product.kind === 'HIDDEN_SHAPE') {
      productId = await shapeProduct(candidate.product.shapeId);
      lineProductId = productId;
    } else {
      const mapped = candidate.product.productId ?? null;
      lineProductId = await shapeProduct(candidate.product.fallbackShapeId);
      productId = mapped !== null && (await productExists(mapped)) ? mapped : lineProductId;
    }
    const command: Omit<LegacyAdoptionCommand, 'idempotencyKey'> = {
      runId: candidate.runId,
      legacyInvoiceKey: candidate.legacyInvoiceId,
      sourceChecksum: candidate.checksum,
      telegramUserId: candidate.telegramUserId,
      match: {
        kind: 'ELIGIBLE',
        panelId: candidate.panelId,
        username: candidate.providerUsername.toLowerCase(),
        providerUsername: candidate.providerUsername,
      },
      runtime: candidate.runtime,
      productId,
      lineProductId,
      legacyPurchasedAt: candidate.legacyPurchasedAt ?? null,
      expectedCustomerId: candidate.customerId,
      customerNote: candidate.customerNote ?? null,
      ...(candidate.supersedeEnded === true ? { supersedeEnded: true } : {}),
      ...(candidate.approval === undefined ? {} : { approval: candidate.approval }),
    };
    /*
     * The key carries the request's own hash. A resumed run re-reads the inventory, so its
     * runtime facts (and their read time) differ from the first attempt's; a key derived from
     * the invoice alone would then be "reused with a different payload" and refused. With the
     * hash in it, an identical retry replays and a fresh read is a new request — which the
     * per-invoice lock and the map answer ALREADY_ADOPTED, or decide again after a review.
     */
    const draft = { ...command, idempotencyKey: '' };
    return {
      ...command,
      idempotencyKey: `p6:${candidate.runId}:${candidate.legacyInvoiceId}:${adoptionRequestHash(draft).slice(0, 32)}`,
    };
  }

  /**
   * NEXA v096 PR-2 — the commands of ONE batch in ONE transaction: the guard, the scope's
   * activity and the commit once per batch instead of once per invoice, which is what the
   * apply's `apply.services.adopt` section spent most of its time on.
   *
   * Every command is decided and written exactly as `adopt` decides and writes it, in order, and
   * each remembers its own idempotency key inside the same transaction. Before anything else the
   * transaction takes every command's invoice lock, in sorted order, so the per-invoice lock is
   * still taken before the panel's row lock and two batches can never wait on each other.
   *
   * All or nothing: a crash or an error leaves NONE of the batch written (a resume re-decides
   * them all under their locks). An error is not absorbed: the batch is rolled back and its
   * commands are then run one at a time through `adopt`, in order, so what is written — every
   * invoice before the one that cannot be, and then that invoice's own error — is exactly what
   * the one-at-a-time loop produced before batching.
   */
  async adoptMany(
    scope: TenantContext,
    actor: ActorContext,
    commands: readonly LegacyAdoptionCommand[],
    options: AdoptManyOptions = {},
  ): Promise<LegacyAdoptionOutcome[]> {
    for (const command of commands) assertAdoptionCommand(command);
    if (commands.length === 0) return [];
    if (commands.some((command) => command.approval !== undefined)) {
      // Wait for the previous panel batch before taking the tenant review lock.
      await options.beforePanelLock?.();
      const results: LegacyAdoptionOutcome[] = [];
      for (const command of commands) results.push(await this.adopt(scope, actor, command));
      return results;
    }
    const denial = { action: AUDIT_ADOPT, entityType: 'Service', entityId: null };
    try {
      await this.deps.guard.check(scope, actor, LEGACY_ADOPTION_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        LEGACY_ADOPTION_PERMISSION,
        denial,
        error,
      );
      throw error;
    }

    const results = new Array<LegacyAdoptionOutcome | undefined>(commands.length);
    const hashes = new Array<string>(commands.length);
    const pending: number[] = [];
    for (const [index, command] of commands.entries()) {
      if (!isLegacyImportKey(LEGACY_TABLE, command.legacyInvoiceKey)) {
        results[index] = { kind: 'MANUAL_REVIEW', reason: 'INVALID_SOURCE_ROW', recorded: false };
        continue;
      }
      const hash = adoptionRequestHash(command);
      hashes[index] = hash;
      const replay = await this.deps.idempotency.find<LegacyAdoptionOutcome>(
        scope,
        actor.surface,
        command.idempotencyKey,
        hash,
      );
      if (replay !== null) results[index] = replay.result;
      else pending.push(index);
    }
    if (pending.length === 0) return results as LegacyAdoptionOutcome[];

    let written: Map<number, LegacyAdoptionOutcome>;
    try {
      written = await runAuthorizedMutation(
        this.mutationDeps(),
        scope,
        actor,
        LEGACY_ADOPTION_PERMISSION,
        denial,
        async (tx) => {
          if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
              'This installation has stopped accepting work.',
            );
          }
          // Every invoice lock first, in one order, before any panel row lock (§3).
          const keys = [
            ...new Set(pending.map((i) => (commands[i] as LegacyAdoptionCommand).legacyInvoiceKey)),
          ].sort();
          for (const key of keys) await this.deps.store.lockInvoice(scope, key, tx);
          const out = new Map<number, LegacyAdoptionOutcome>();
          // Read once for THIS transaction, from it: the sales currency and the thresholds.
          const memo: AdoptionBatchMemo = {
            reminders: {},
            invoicesLocked: new Set(keys),
            ...(options.beforePanelLock === undefined
              ? {}
              : { beforePanelLock: options.beforePanelLock }),
            panels: new Map(),
          };
          for (const index of pending) {
            const command = commands[index] as LegacyAdoptionCommand;
            const outcome = await this.decideAndWrite(scope, actor, command, tx, memo);
            await rememberOnce(
              this.deps.idempotency,
              scope,
              actor.surface,
              command.idempotencyKey,
              hashes[index] as string,
              outcome,
              tx,
            );
            out.set(index, outcome);
          }
          return out;
        },
      );
    } catch (error) {
      // A refusal of the permission is the caller's answer, whichever invoice it is asked for.
      if (isNexaError(error) && error.kind === 'PERMISSION_DENIED') throw error;
      // Nothing of the batch was written: each command alone, as before batching.
      written = new Map();
      for (const index of pending) {
        written.set(
          index,
          await this.adopt(scope, actor, commands[index] as LegacyAdoptionCommand),
        );
      }
    }
    for (const [index, outcome] of written) results[index] = outcome;
    return results as LegacyAdoptionOutcome[];
  }

  async adopt(
    scope: TenantContext,
    actor: ActorContext,
    command: LegacyAdoptionCommand,
    /** Standalone repair image only. Evidence and its audit commit with adoption. */
    repair?: {
      before(tx: TransactionScope): Promise<void>;
      after(tx: TransactionScope, outcome: LegacyAdoptionOutcome): Promise<void>;
    },
  ): Promise<LegacyAdoptionOutcome> {
    assertAdoptionCommand(command);
    const denial = { action: AUDIT_ADOPT, entityType: 'Service', entityId: null };
    try {
      await this.deps.guard.check(scope, actor, LEGACY_ADOPTION_PERMISSION);
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        LEGACY_ADOPTION_PERMISSION,
        denial,
        error,
      );
      throw error;
    }

    /*
     * A key outside the map's evidenced invoice shape cannot be recorded at all (the map
     * refuses it, by design), so it is answered as manual review with NOTHING written — the
     * importer reports it from its own run. Never guessed into shape.
     */
    if (!isLegacyImportKey(LEGACY_TABLE, command.legacyInvoiceKey)) {
      return { kind: 'MANUAL_REVIEW', reason: 'INVALID_SOURCE_ROW', recorded: false };
    }

    const hash = adoptionRequestHash(command);
    const replay = await this.deps.idempotency.find<LegacyAdoptionOutcome>(
      scope,
      actor.surface,
      command.idempotencyKey,
      hash,
    );
    if (replay !== null && repair === undefined) return replay.result;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      LEGACY_ADOPTION_PERMISSION,
      denial,
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        if (repair !== undefined) await repair.before(tx);
        if (replay !== null) return replay.result;
        if (command.approval !== undefined) await this.deps.store.lockReview(scope, tx);
        const outcome = await this.decideAndWrite(scope, actor, command, tx);
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          command.idempotencyKey,
          hash,
          outcome,
          tx,
        );
        if (repair !== undefined) await repair.after(tx, outcome);
        return outcome;
      },
    );
  }

  private async decideAndWrite(
    scope: TenantContext,
    actor: ActorContext,
    command: LegacyAdoptionCommand,
    tx: TransactionScope,
    /** `adoptMany`'s: what one transaction reads once for all its adoptions. */
    memo?: AdoptionBatchMemo,
  ): Promise<LegacyAdoptionOutcome> {
    // 1. Every adoption of this invoice, serialised. First lock taken; see §3.
    // (A batch took every invoice lock of its transaction first, in sorted order.)
    if (memo?.invoicesLocked.has(command.legacyInvoiceKey) !== true) {
      await this.deps.store.lockInvoice(scope, command.legacyInvoiceKey, tx);
    }

    // 2. Already decided as a service: the same mapping, whatever the new key.
    const [existing] = await this.deps.map.findByLegacyKeys(
      scope,
      LEGACY_TABLE,
      [command.legacyInvoiceKey],
      tx,
    );
    const conflict = {
      kind: 'MANUAL_REVIEW',
      reason: 'CONFLICTING_EXISTING_ENTITY',
      recorded: false,
    } as const;
    const sourceRef = `invoice:${command.legacyInvoiceKey}`;
    const carried = await this.deps.store.invoiceCarried(scope, sourceRef, tx);
    if (carried || existing?.status === 'IMPORTED') {
      const service = await this.deps.store.activeAdoptionForInvoice(
        scope,
        sourceRef,
        command.telegramUserId,
        tx,
      );
      if (
        service !== null &&
        (command.expectedCustomerId === undefined ||
          command.expectedCustomerId === service.customerId) &&
        (existing?.status !== 'IMPORTED' || existing.entityId === service.serviceId)
      ) {
        return {
          kind: 'ALREADY_ADOPTED',
          ...service,
          sourceChanged: existing !== undefined && existing.checksum !== command.sourceChecksum,
        };
      }
      if (existing?.status === 'IMPORTED') return conflict;
    }
    if (
      command.approval !== undefined &&
      !(await this.deps.store.approvalStillValid(scope, command, tx))
    )
      return conflict;

    /*
     * Item 9: a person closed this invoice's review to reruns. Nothing is decided or written
     * — not an adoption, not a new review — until they reopen it. (The map would refuse the
     * write too; answering here keeps the adoption from being built and rolled back.)
     */
    if (existing !== undefined && isReviewClosedToRerun(existing)) {
      return { kind: 'REVIEW_CLOSED', reason: reviewReasonOf(existing.reasonCode) };
    }

    /*
     * Mirza PR5: a person kept this invoice as history (its service candidate's review).
     * Read under the invoice lock the operator's decision also takes first, so a keep and an
     * adoption of the same invoice cannot both win. Nothing is written.
     */
    if (await this.deps.store.keptAsHistory(scope, command.legacyInvoiceKey, tx)) {
      return { kind: 'KEPT_AS_HISTORY' };
    }

    const decided = await this.decide(scope, command, tx, carried, memo);
    if ('kind' in decided) {
      if (decided.kind === 'READ_FAILED') {
        const ref = await this.record(
          scope,
          command,
          { status: 'FAILED', reasonCode: 'PROVIDER_READ_FAILED' },
          tx,
        );
        await this.auditDecision(scope, actor, command, ref, 'FAILED', 'PROVIDER_READ_FAILED', tx);
        return { kind: 'FAILED', reason: 'PROVIDER_READ_FAILED' };
      }
      if (decided.kind === 'SKIP') {
        const ref = await this.record(
          scope,
          command,
          { status: 'SKIPPED', reasonCode: 'TEST_PANEL' },
          tx,
        );
        await this.auditDecision(scope, actor, command, ref, 'SKIPPED', 'TEST_PANEL', tx);
        return { kind: 'SKIPPED', reason: 'TEST_PANEL' };
      }
      const ref = await this.record(
        scope,
        command,
        { status: 'MANUAL_REVIEW', reasonCode: decided.reason },
        tx,
      );
      await this.auditDecision(scope, actor, command, ref, 'MANUAL_REVIEW', decided.reason, tx);
      return { kind: 'MANUAL_REVIEW', reason: decided.reason, recorded: true };
    }
    if (
      carried &&
      !(await this.deps.store.supersedeEndedInvoice(scope, command.legacyInvoiceKey, tx))
    ) {
      return conflict;
    }
    return this.write(scope, actor, command, decided, tx, memo);
  }

  /**
   * Everything that can send the invoice to review, in a fixed order, before anything is
   * written. Reads under the invoice lock and, for the panel, under the panel's row lock.
   */
  private async decide(
    scope: TenantContext,
    command: LegacyAdoptionCommand,
    tx: TransactionScope,
    carried: boolean,
    memo?: AdoptionBatchMemo,
  ): Promise<Decision | Plan> {
    const match = command.match;
    switch (match.kind) {
      case 'SKIPPED':
        return { kind: 'SKIP' };
      case 'INVALID':
        return { kind: 'REVIEW', reason: 'INVALID_SOURCE_ROW' };
      case 'UNDECIDABLE':
        return { kind: 'REVIEW', reason: 'INVENTORY_INCOMPLETE' };
      case 'MANUAL_REVIEW':
        return { kind: 'REVIEW', reason: match.reason };
      case 'ELIGIBLE':
        break;
    }
    const review = (reason: LegacyAdoptionReviewReason): Decision => ({ kind: 'REVIEW', reason });

    // The exact spelling must be the one the match folded: C3 constraint 3.
    const exact = match.providerUsername;
    if (
      exact.length === 0 ||
      exact.length > 128 ||
      !/^[\x21-\x7e]+$/.test(exact) ||
      exact.toLowerCase() !== match.username
    ) {
      return review('INVALID_SOURCE_ROW');
    }
    if (!telegramUserIdSchema.safeParse(command.telegramUserId).success) {
      return review('INVALID_SOURCE_ROW');
    }

    const runtime = command.runtime;
    if (runtime === null) return READ_FAILED;
    const state = adoptedServiceState(runtime.state);
    const reviewFlag = adoptionReviewFlag(runtime.state);
    const usage = runtime.usage;
    if (
      usage === null ||
      usage.usedBytes < 0n ||
      (usage.totalBytes !== null && usage.totalBytes <= 0n)
    ) {
      return READ_FAILED;
    }
    if (runtime.subscriptionUrl !== null && !acceptableLink(runtime.subscriptionUrl)) {
      return READ_FAILED;
    }

    const customerId = await this.deps.store.findCustomerByTelegramId(
      scope,
      command.telegramUserId,
      tx,
    );
    if (customerId === null) return review('CUSTOMER_MISSING');
    if (command.expectedCustomerId !== undefined && command.expectedCustomerId !== customerId) {
      return review('CONFLICTING_EXISTING_ENTITY');
    }

    if (carried && command.supersedeEnded !== true) return review('CONFLICTING_EXISTING_ENTITY');

    /*
     * Owner rule 2026-10-18: a product NEVER holds an account on the panel back. The order
     * names a product row because every NEW_SERVICE order must (`orders_product_purpose_check`)
     * — navigation only, free (`orders_legacy_adoption_shape_check`), its line the shape the
     * customer bought. Whether that product is live, priced, resolved or shape-compatible is no
     * longer asked: the service's facts are the panel's, and its renewal offers the CURRENT
     * sellable plans of its panel (`CommercialActionService`), never this product. Only an id
     * that names no row at all is review — the import never invents a product.
     */
    if (command.productId === null) return review('PRODUCT_MAPPING_UNRESOLVED');
    const product = await this.deps.products.findById(scope, command.productId as ProductId, tx);
    if (product === null) return review('PRODUCT_MAPPING_UNRESOLVED');
    // The line's own product: the invoice's shape. A mapped product of another traffic or
    // length is navigation only and never what the history says was bought (Codex on #292).
    const lineProduct =
      command.lineProductId === undefined ||
      command.lineProductId === null ||
      command.lineProductId === product.id
        ? product
        : ((await this.deps.products.findById(scope, command.lineProductId as ProductId, tx)) ??
          product);
    let currency = memo?.currency;
    if (currency === undefined) {
      currency = await this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx);
      if (memo !== undefined) memo.currency = currency;
    }

    // The panel's row lock, the one capacity `reserve` takes first (§3).
    // A batch's transaction holds a panel's row lock from its first lock to its commit, so the
    // row it read then is the row (`AdoptionBatchMemo.panels`).
    let panel = memo?.panels.get(match.panelId);
    if (panel === undefined) {
      // A batch waits for its turn on the panel first (`AdoptManyOptions.beforePanelLock`).
      const turn = memo?.beforePanelLock;
      if (memo !== undefined) delete memo.beforePanelLock;
      if (turn !== undefined) await turn();
      panel = await this.deps.store.lockPanel(scope, match.panelId, tx);
      memo?.panels.set(match.panelId, panel);
    }
    if (panel === null) return review('PANEL_UNMAPPED');
    if (panel.providerType !== 'rickpanel') return review('SUBSCRIPTION_REF_BLOCKED');
    const namespaceKey = namespaceKeyFor(panel.providerType, panel.baseUrl);
    if (
      await this.deps.store.usernameTaken(
        scope,
        { panelId: panel.id, namespaceKey, canonical: match.username },
        tx,
      )
    ) {
      return review('CONFLICTING_EXISTING_ENTITY');
    }

    return {
      customerId,
      panelId: panel.id,
      productId: product.id,
      currency,
      line: {
        title: lineProduct.title,
        durationDays: lineProduct.specification.durationDays,
        trafficBytes: lineProduct.specification.trafficBytes,
        deviceLimit: lineProduct.specification.deviceLimit,
      },
      state,
      reviewFlag,
      providerUsername: exact,
      canonical: match.username,
      namespaceKey,
      expiresAt: usage.expiresAt,
      trafficLimitBytes: usage.totalBytes ?? 0n,
      trafficUsedBytes: usage.usedBytes,
      observedAt: runtime.observedAt,
      subscriptionUrl: runtime.subscriptionUrl,
    };
  }

  private async write(
    scope: TenantContext,
    actor: ActorContext,
    command: LegacyAdoptionCommand,
    plan: Plan,
    tx: TransactionScope,
    memo?: AdoptionBatchMemo,
  ): Promise<LegacyAdoptionOutcome> {
    const now = this.deps.clock.now();
    const orderId = this.deps.ids.uuid();
    const serviceId = this.deps.ids.uuid();
    const settledAt =
      command.legacyPurchasedAt !== null && command.legacyPurchasedAt.getTime() <= now.getTime()
        ? command.legacyPurchasedAt
        : now;
    // A figure read "in the future" is a skewed importer clock; it is never stored as such.
    const usageSyncedAt = plan.observedAt.getTime() <= now.getTime() ? plan.observedAt : now;

    await this.deps.store.insertAdoption(
      scope,
      {
        orderId,
        serviceId,
        reservationId: this.deps.ids.uuid(),
        customerId: plan.customerId,
        panelId: plan.panelId,
        productId: plan.productId,
        line: plan.line,
        currency: plan.currency,
        settledAt,
        service: {
          state: plan.state,
          providerUsername: plan.providerUsername,
          // Minted the normal way (C3 constraint 2), never derived from the legacy row.
          subscriptionRef: this.deps.secrets.hex(SUBSCRIPTION_REF_BYTES),
          providerClientId: this.deps.secrets.clientId(),
          subscriptionUrl: plan.subscriptionUrl,
          expiresAt: plan.expiresAt,
          trafficLimitBytes: plan.trafficLimitBytes,
          trafficUsedBytes: plan.trafficUsedBytes,
          usageSyncedAt,
          customerNote: command.customerNote ?? null,
        },
        reservation: { namespaceKey: plan.namespaceKey, username: plan.canonical },
        sourceRef: `invoice:${command.legacyInvoiceKey}`,
        now,
      },
      tx,
    );

    const mapRef = await this.record(
      scope,
      command,
      { status: 'IMPORTED', entityType: 'SERVICE', entityId: serviceId, reasonCode: null },
      tx,
    );

    // Item 8: nothing already behind the service is ever announced.
    const seed = await this.deps.reminders.seedPassedThresholds(
      scope,
      serviceId,
      tx,
      memo?.reminders,
    );

    const counted = await this.deps.capacity.read(scope, plan.panelId, now, tx);
    const capacity: AdoptionCapacity = {
      maxServices: counted?.maxServices ?? null,
      usedAfter: counted?.used ?? 0,
      overCap:
        counted !== null && counted.maxServices !== null && counted.used > counted.maxServices,
    };

    await this.deps.audit.record(
      scope,
      actor,
      {
        action: AUDIT_ADOPT,
        entityType: 'Service',
        entityId: serviceId,
        before: null,
        after: {
          orderId,
          customerId: plan.customerId,
          panelId: plan.panelId,
          productId: plan.productId,
          state: plan.state,
          origin: 'LEGACY_ADOPTION',
          runId: command.runId,
          legacyTable: LEGACY_TABLE,
          mapRef,
          // Whether a link was stored, never the link: it is a bearer capability.
          hasLink: plan.subscriptionUrl !== null,
          reviewFlag: plan.reviewFlag,
          remindersSeeded: seed.passed.length,
          capacity,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await this.deps.outbox.write(tx, actor, {
      eventType: 'ServiceAdopted',
      aggregateType: 'Service',
      aggregateId: serviceId,
      payload: {
        customerId: plan.customerId,
        orderId,
        panelId: plan.panelId,
        state: plan.state,
      },
    });

    return {
      kind: 'ADOPTED',
      serviceId,
      orderId,
      customerId: plan.customerId,
      panelId: plan.panelId,
      state: plan.state,
      reviewFlag: plan.reviewFlag,
      capacity,
      remindersSeeded: seed.passed,
    };
  }

  /** The map row; a refusal here is a broken invariant, never an outcome to absorb. */
  private async record(
    scope: TenantContext,
    command: LegacyAdoptionCommand,
    decision: LegacyImportDecision,
    tx: TransactionScope,
  ): Promise<string> {
    const written = await this.deps.map.recordDecision(
      scope,
      {
        runId: command.runId,
        legacyTable: LEGACY_TABLE,
        legacyId: command.legacyInvoiceKey,
        checksum: command.sourceChecksum,
        decision,
        now: this.deps.clock.now(),
      },
      tx,
    );
    if (written.kind === 'REFUSED') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        `The legacy import map refused this decision (${written.reason}).`,
      );
    }
    // The row's own uuid: what an audit row or event names it by — never the legacy key.
    return written.record.ref;
  }

  private async auditDecision(
    scope: TenantContext,
    actor: ActorContext,
    command: LegacyAdoptionCommand,
    mapRef: string,
    status: 'SKIPPED' | 'MANUAL_REVIEW' | 'FAILED',
    reason: string,
    tx: TransactionScope,
  ): Promise<void> {
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: AUDIT_DECIDE,
        // The review queue's entity name, so one row's audit history is one filter.
        entityType: 'LegacyImportMapRow',
        // The map row's uuid (Item 9's rule): never the invoice key or a Telegram id.
        entityId: mapRef,
        before: null,
        after: { legacyTable: LEGACY_TABLE, runId: command.runId, status, reason },
        result: 'SUCCESS',
      },
      tx,
    );
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }
}

/** One `adoptCandidates` call's navigation lookups (`commandOf`). */
interface CommandLookups {
  readonly shapeProducts: Map<string, string | null>;
  readonly productExists: Map<string, boolean>;
}

/** One batch transaction's reads, made once (`adoptMany`); never outlives that transaction. */
/**
 * NEXA v096 PR-2: what the caller of `adoptMany` may ask of one batch.
 *
 * `beforePanelLock` is awaited inside the batch's transaction just before its first panel row
 * lock (never when no command reaches the panel). The importer uses it to let the next batch
 * of a panel do its read half (replays, invoice locks, first lookups) while the previous batch
 * holds the panel, yet take the panel only after that batch settled — so one panel's writes,
 * and the capacity each records, happen in input order whatever the concurrency.
 */
export interface AdoptManyOptions {
  readonly beforePanelLock?: () => Promise<void>;
}

interface AdoptionBatchMemo {
  /** Awaited once, before this transaction's first panel row lock (`AdoptManyOptions`). */
  beforePanelLock?: () => Promise<void>;
  currency?: SalesCurrencyCode;
  readonly reminders: ReminderSeedMemo;
  /** The invoice locks this transaction already holds. */
  readonly invoicesLocked: ReadonlySet<string>;
  /** The panel rows this transaction locked (FOR UPDATE), as `lockPanel` read them. */
  readonly panels: Map<string, AdoptionPanel | null>;
}

/** What `decide` hands `write` when nothing needs review. */
interface Plan {
  readonly customerId: string;
  readonly panelId: string;
  readonly productId: string;
  readonly currency: SalesCurrencyCode;
  readonly line: {
    readonly title: string;
    readonly durationDays: number;
    readonly trafficBytes: bigint;
    readonly deviceLimit: number | null;
  };
  readonly state: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED';
  readonly reviewFlag: 'PANEL_STATE_ON_HOLD' | 'PANEL_STATE_UNKNOWN' | null;
  readonly providerUsername: string;
  readonly canonical: string;
  readonly namespaceKey: string;
  readonly expiresAt: Date | null;
  readonly trafficLimitBytes: bigint;
  readonly trafficUsedBytes: bigint;
  readonly observedAt: Date;
  readonly subscriptionUrl: string | null;
}
