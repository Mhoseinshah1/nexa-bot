import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { uuidV7Schema, asId, type ActorContext, type TenantContext } from '@nexa/contracts';
import type { Container } from './container.js';
import { loadConfig } from './infrastructure/config/load-config.js';
import { sha256Hex } from './infrastructure/crypto/operation-id.js';
import { newCorrelationId } from './infrastructure/logging/logger.js';
import { DrizzleInvoiceReviewHints } from './modules/platform/legacy-invoice-archive/infrastructure/drizzle-invoice-review-hints.js';
import { DrizzlePanelRepository } from './modules/platform/panels/infrastructure/drizzle-panel.repository.js';
import { configurationFingerprint } from './modules/platform/panels/application/probe-core.js';
import { hashSessionToken } from './modules/platform/identity/application/session-token.js';
import {
  autoDeleteActor,
  AUTO_DELETE_RATE_WINDOW_MS,
} from './modules/commerce/provisioning/application/service-auto-delete.service.js';
import {
  historicalReport,
  historicalDecision,
  PLAN_LIFETIME_MS,
} from './modules/commerce/provisioning/application/historical-cleanup.js';
import { DrizzleServiceRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service.repository.js';
import { DrizzleServiceAutoDeleteRepository } from './modules/commerce/provisioning/infrastructure/drizzle-service-auto-delete.repository.js';
import {
  DrizzleHistoricalCleanupRepository,
  historicalKey,
} from './modules/commerce/provisioning/infrastructure/drizzle-historical-cleanup.repository.js';
import {
  INVENTORY_BUDGET_MS,
  scanHistoricalInventory,
} from './modules/commerce/provisioning/infrastructure/historical-inventory.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const plan = z.object({
  mode: z.literal('DRY_RUN'),
  tenantId: uuidV7Schema,
  panelId: uuidV7Schema,
  createdAt: z.number().int(),
  diagnostics: z.object({ complete: z.literal(true) }),
  rows: z.array(
    z.object({
      eligible: z.boolean(),
      serviceId: uuidV7Schema.nullable(),
      binding: digest.optional(),
      scannedUsedBytes: z
        .string()
        .regex(/^[0-9]+$/u)
        .nullable(),
      observedExhaustion: z.number().nullable(),
      cause: z.enum(['TRAFFIC', 'TIME']).nullable(),
      due: z.number().nullable(),
    }),
  ),
});

export function cleanupArgs(args: string[]) {
  const { values: v } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      tenant: { type: 'string' },
      panel: { type: 'string' },
      apply: { type: 'boolean' },
      'approve-sha256': { type: 'string' },
      offset: { type: 'string' },
      limit: { type: 'string' },
    },
  });
  if (!v.apply && (v['approve-sha256'] || v.offset || v.limit))
    throw new Error('Apply flags require --apply');
  return {
    tenant: uuidV7Schema.parse(v.tenant),
    panel: uuidV7Schema.parse(v.panel),
    approved: v.apply ? digest.parse(v['approve-sha256']) : null,
    offset: z.coerce
      .number()
      .int()
      .min(0)
      .parse(v.offset ?? 0),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(25)
      .parse(v.limit ?? 5),
  };
}

export function approvedCandidates(
  options: ReturnType<typeof cleanupArgs>,
  raw: string,
  now: number,
) {
  if (!options.approved || sha256Hex(raw) !== options.approved)
    throw new Error('Plan digest mismatch');
  const approved = plan.parse(JSON.parse(raw));
  if (
    approved.tenantId !== options.tenant ||
    approved.panelId !== options.panel ||
    approved.createdAt > now ||
    now - approved.createdAt >= PLAN_LIFETIME_MS
  )
    throw new Error('Plan expired or scope changed');
  const eligible = approved.rows.filter((r) => r.eligible);
  if (
    new Set(eligible.map((r) => r.serviceId)).size !== eligible.length ||
    eligible.some((r) => !r.serviceId || !r.binding || !r.cause || !r.due || !r.scannedUsedBytes)
  )
    throw new Error('Invalid candidates');
  return {
    createdAt: approved.createdAt,
    rows: eligible.slice(options.offset, options.offset + options.limit),
  };
}

export function decorateReviewHints(
  rows: ReturnType<typeof historicalReport>['rows'],
  hints: ReadonlySet<number>,
) {
  for (const row of rows) {
    if (row.eligible || row.serviceId !== null || !hints.has(row.ordinal)) continue;
    row.reasons = row.reasons.map((reason) =>
      reason === 'MANUAL_OR_RENAMED_UNVERIFIED' ? 'MIRZA_ARCHIVE_UNMAPPED' : reason,
    );
  }
}

/** Runtime image entry point. The login bearer is read only from stdin and never persisted. */
export async function runHistoricalCleanup(
  c: Container,
  options: ReturnType<typeof cleanupArgs>,
  sessionToken: string,
  rawPlan: string,
  waitForWorker: () => Promise<void> = () => sleep(1000),
) {
  const { tenant, panel: panelId, approved } = options;
  const scope: TenantContext = { tenantId: asId<'TenantId'>(tenant), botInstanceId: null };
  const repo = new DrizzleHistoricalCleanupRepository(c.database.db, c.guard);
  const session = await c.sessions.findByTokenHash(hashSessionToken(sessionToken));
  if (
    !session ||
    session.tenantId !== tenant ||
    session.impersonation ||
    !(await repo.owner(scope, session.adminId, session.id, c.clock.now()))
  )
    throw new Error('Owner required');
  const actor: ActorContext = {
    id: session.adminId,
    type: 'WEB_ADMIN',
    label: 'historical-cleanup',
    surface: 'WORKER',
    sessionId: session.id,
    correlationId: newCorrelationId(c.ids.uuid()),
  };
  if (
    !(await c.tenants.scopeIsActive(scope)) ||
    !(await c.guard.has(scope, actor, 'services.terminate')) ||
    (approved !== null && !(await c.serviceAutoDelete.featureOn(scope)))
  )
    throw new Error('Maintenance disabled');
  const batch = approved ? approvedCandidates(options, rawPlan, c.clock.now().getTime()) : null;
  const signal = AbortSignal.timeout(INVENTORY_BUDGET_MS);
  const scan = await scanHistoricalInventory(
    scope,
    panelId,
    c.rickpanelInventorySource({
      inventorySignal: signal,
      inventoryPageSize: c.config.RICKPANEL_INVENTORY_PAGE_SIZE,
    }),
    signal,
  );
  if (!scan.ok) return { mode: 'STOPPED' as const, diagnostics: scan.diagnostics };
  const now = c.clock.now();
  const configuration = await c.serviceAutoDelete.config(scope);
  const facts = await repo.facts(scope, panelId, now);
  const currentPanel = await new DrizzlePanelRepository(c.database.db).find(scope, panelId);
  if (!currentPanel || scan.revision !== configurationFingerprint(currentPanel))
    return {
      mode: 'STOPPED' as const,
      diagnostics: { ...scan.diagnostics, complete: false, reason: 'PANEL_CHANGED_DURING_SCAN' },
    };
  // A scan can wait behind another long read. Do not release its results after revocation.
  if (
    !(await repo.owner(scope, session.adminId, session.id, c.clock.now())) ||
    !(await c.tenants.scopeIsActive(scope)) ||
    !(await c.guard.has(scope, actor, 'services.terminate'))
  )
    throw new Error('Review authority expired');
  if (!(await c.serviceAutoDelete.featureOn(scope))) {
    for (const f of facts) f.blockers.push('FEATURE_OFF');
  }
  const report = historicalReport(scan.accounts, facts, configuration.days, now.getTime());
  const missing = new Set(report.missingRemotely);
  const review = (await repo.unresolved(scope, panelId)).map((row) => ({
    ...row,
    finding: missing.has(row.serviceId)
      ? 'UNSEEN_BOTH_WALKS_OWNERSHIP_UNCERTAIN'
      : 'PRESENT_OR_MAPPING_CHANGED',
    retry: false,
  }));
  if (!approved || !batch) {
    // Import hints decorate excluded rows only, after all eligibility decisions. The
    // worker and APPLY never read the invoice archive and receive no archived fields.
    const unmapped = report.rows.flatMap((row, index) => {
      const account = scan.accounts[index];
      return !row.eligible && row.reasons.includes('MANUAL_OR_RENAMED_UNVERIFIED') && account
        ? [{ ordinal: row.ordinal, name: account.providerUsername }]
        : [];
    });
    const hints = await new DrizzleInvoiceReviewHints(c.database.db, c.guard).matchingPositions(
      scope,
      actor,
      unmapped,
    );
    decorateReviewHints(report.rows, hints);
    return {
      mode: 'DRY_RUN' as const,
      tenantId: tenant,
      panelId,
      createdAt: now.getTime(),
      diagnostics: scan.diagnostics,
      ...report,
      review,
    };
  }

  if (review.length)
    return {
      mode: 'APPLY' as const,
      diagnostics: scan.diagnostics,
      results: review.map((r) => ({ ...r, state: 'UNKNOWN' })),
      stopped: true,
    };
  const services = new DrizzleServiceRepository(c.database.db);
  const rate = new DrizzleServiceAutoDeleteRepository(c.database.db);
  const results: { serviceId: string; state: string; reason?: string }[] = [];
  let stopped = false;
  for (const candidate of batch.rows) {
    const serviceId = candidate.serviceId;
    if (!serviceId) throw new Error('Missing id');
    const fresh = report.rows.find((r) => r.serviceId === serviceId && r.eligible);
    const audit = {
      planDigest: approved,
      panelId,
      silent: true,
      createdAt: batch.createdAt,
      cause: candidate.cause,
      due: candidate.due,
      binding: candidate.binding ?? null,
    };
    try {
      const queued = await c.uow.run(scope, async (tx) => {
        const skip = async (reason: string) => {
          await c.audit.record(
            scope,
            actor,
            {
              action: 'service.historical_cleanup.skipped',
              entityType: 'Service',
              entityId: serviceId,
              before: null,
              after: { ...audit, reason },
              result: 'DENIED',
            },
            tx,
          );
          return { state: 'SKIPPED', reason };
        };
        const locked = await services.lockForUpdate(scope, serviceId, tx);
        if (!locked || locked.panelId !== panelId) return skip('OWNERSHIP_CHANGED');
        await services.lockLifecycle(scope, serviceId, tx);
        await rate.lockPanelRate(scope, panelId, tx);
        const at = c.clock.now();
        if (
          !(await repo.owner(scope, session.adminId, session.id, at, tx)) ||
          !(await c.guard.has(scope, actor, 'services.terminate', tx)) ||
          !(await c.tenants.scopeIsActive(scope, tx)) ||
          !(await c.serviceAutoDelete.featureOn(scope, tx)) ||
          at.getTime() - batch.createdAt >= PLAN_LIFETIME_MS
        )
          return skip('AUTHORIZATION_EXPIRED');
        const prior = await repo.outcome(scope, panelId, serviceId, approved, tx);
        if (prior) return prior;
        if ((await repo.unresolved(scope, panelId, tx)).length) return skip('PANEL_CLEANUP_BUSY');
        if (
          !fresh ||
          candidate.scannedUsedBytes === null ||
          fresh.scannedUsedBytes === null ||
          BigInt(fresh.scannedUsedBytes) < BigInt(candidate.scannedUsedBytes) ||
          candidate.binding !== fresh.binding ||
          candidate.observedExhaustion !== fresh.observedExhaustion ||
          candidate.cause !== fresh.cause ||
          candidate.due !== fresh.due
        )
          return skip(
            report.rows.find((r) => r.serviceId === serviceId)?.reasons[0] ?? 'PLAN_CHANGED',
          );
        const [current] = await repo.facts(scope, panelId, at, tx, serviceId);
        if (
          !current ||
          current.binding !== candidate.binding ||
          current.observed !== candidate.observedExhaustion
        )
          return skip('SERVICE_CHANGED');
        const config = await c.serviceAutoDelete.config(scope, tx);
        const decision = historicalDecision(current, config.days, at.getTime());
        if (
          decision.reasons.length ||
          decision.deadline?.cause !== candidate.cause ||
          decision.deadline?.due !== candidate.due
        )
          return skip(decision.reasons[0] ?? 'POLICY_CHANGED');
        if (
          (await rate.plannedOnPanelSince(
            scope,
            panelId,
            new Date(at.getTime() - AUTO_DELETE_RATE_WINDOW_MS),
            tx,
          )) >= config.maxPerMinute
        )
          return skip('RATE_LIMITED');
        if (!(await repo.silence(scope, serviceId, at, tx))) return skip('WARNING_IN_FLIGHT');
        const op = await c.provisioning.planAutoDeleteWithin(
          scope,
          autoDeleteActor(serviceId),
          locked,
          { idempotencyKey: historicalKey(approved) },
          tx,
        );
        const saved = await repo.outcome(scope, panelId, serviceId, approved, tx);
        if (
          !saved ||
          saved.id !== op.id ||
          op.state !== 'PLANNED' ||
          op.requestedByCustomerId !== null
        )
          throw new Error('Conflicting operation');
        await c.audit.record(
          scope,
          actor,
          {
            action: 'service.historical_cleanup.authorized',
            entityType: 'Service',
            entityId: serviceId,
            before: null,
            after: {
              ...audit,
              operationId: op.id,
              approval: session.id,
              scannedUsedBytes: fresh.scannedUsedBytes,
              observedExhaustion: fresh.observedExhaustion,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        return saved;
      });
      // Only one outstanding operation per batch. A timeout is a stop, never a new write.
      let state = queued.state;
      for (let polls = 0; polls < 60 && ['PLANNED', 'IN_FLIGHT'].includes(state); polls++) {
        await waitForWorker();
        state = (await repo.outcome(scope, panelId, serviceId, approved))?.state ?? 'UNVERIFIED';
      }
      const reason = 'reason' in queued ? queued.reason : undefined;
      results.push({ serviceId, state, ...(reason ? { reason } : {}) });
      if (
        (state !== 'SUCCEEDED' && state !== 'SKIPPED') ||
        reason === 'AUTHORIZATION_EXPIRED' ||
        reason === 'PANEL_CLEANUP_BUSY' ||
        reason === 'RATE_LIMITED'
      ) {
        stopped = true;
        break;
      }
    } catch {
      await c.audit.record(scope, actor, {
        action: 'service.historical_cleanup.failed',
        entityType: 'Service',
        entityId: serviceId,
        before: null,
        after: { ...audit, reason: 'EXECUTION_INTERRUPTED' },
        result: 'FAILED',
      });
      results.push({ serviceId, state: 'INTERRUPTED' });
      stopped = true;
      break;
    }
  }
  return { mode: 'APPLY' as const, diagnostics: scan.diagnostics, results, stopped };
}

async function main() {
  const options = cleanupArgs(process.argv.slice(2));
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (input.length > 64 * 1024 * 1024) throw new Error('Input too large');
  }
  const boundary = input.indexOf('\n');
  if (boundary !== 43) throw new Error('Session required');
  const { createContainer, preparePanelCommand } = await import('./container.js');
  const c = createContainer(loadConfig(), 'worker', { logTo: 'stderr' });
  try {
    await preparePanelCommand(c);
    const report = await runHistoricalCleanup(
      c,
      options,
      input.slice(0, boundary),
      input.slice(boundary + 1),
    );
    const raw = JSON.stringify(report) + '\n';
    process.stdout.write(raw);
    if (report.mode === 'DRY_RUN') {
      console.error(
        `DRY RUN — examined ${report.examined}, eligible ${report.eligible}, excluded ${report.excluded}, estimated DELETEs ${report.estimatedDeletes}. SHA-256 ${sha256Hex(raw)}`,
      );
      for (const row of report.rows)
        console.error(
          `#${row.ordinal} ${row.serviceId ?? '-'} ${row.providerState} ${row.cause ?? '-'} due=${row.due ? new Date(row.due).toISOString() : '-'} observed=${row.observedExhaustion ? new Date(row.observedExhaustion).toISOString() : '-'} ${row.reasons.join(',') || 'ELIGIBLE'}`,
        );
    } else if (report.mode === 'STOPPED' || report.stopped) {
      console.error('Cleanup stopped. Review the JSON evidence before resuming.');
      process.exitCode = 3;
    }
  } finally {
    await c.shutdown();
  }
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch(() => {
    console.error(
      'Cleanup refused or unavailable. Check owner session, scope, flags, reviewed plan, policy, and provider health.',
    );
    process.exitCode = 2;
  });
}
