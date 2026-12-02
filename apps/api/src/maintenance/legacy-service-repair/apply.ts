import { sql } from 'drizzle-orm';
import type { ActorContext, TenantContext } from '@nexa/contracts';
import { OWNER_ROLE_KEY } from '@nexa/contracts';
import type { Container } from '../../container.js';
import { lockLegacyImportExclusion } from '../../infrastructure/persistence/legacy-import-exclusion.js';
import { takeRestoreExclusionLock } from '../../infrastructure/persistence/restore-exclusion.js';
import type { TransactionScope } from '../../infrastructure/persistence/unit-of-work.js';
import { DrizzleLegacyAdoptionStore } from '../../modules/commerce/legacy-adoption/infrastructure/drizzle-legacy-adoption.store.js';
import { DrizzleLegacyImportRepository } from '../../modules/platform/legacy-import/infrastructure/drizzle-legacy-import.repository.js';
import type { LegacyAdoptionOutcome } from '../../modules/commerce/legacy-adoption/application/legacy-adoption-ports.js';
import type { approvalSchema, RepairArgs } from './args.js';
import { interlocks, loadEvidence, panelRows, type ExtractDecisions } from './evidence.js';
import { digestProof, namesOf, readNeeded, readonly, takenNames, type Plan } from './plan.js';
import { emptyPanelRequestCounts, type PanelRequestCounts } from './panel.js';
import { prove } from './proof.js';
import { sha256 } from './report.js';
import type { z } from 'zod';

export const ADOPT_AUDIT = 'legacy.service_repair.adopt';
const AUTH_AUDIT = 'legacy.service_repair.authorize';

export async function lockRepairTransaction(
  container: Container,
  scope: TenantContext,
  tx: TransactionScope,
): Promise<void> {
  await takeRestoreExclusionLock(tx);
  await lockLegacyImportExclusion(tx.tx, scope.tenantId);
  if ((await container.recoveryRequests.installationLock(tx)) !== null)
    throw new Error('REPAIR_INTERLOCK');
}

export async function assertOwner(
  container: Container,
  scope: TenantContext,
  args: RepairArgs,
  tx: TransactionScope,
) {
  const { rows } = await tx.tx.execute(sql`
    SELECT 1 FROM admins a
    JOIN admin_roles ar ON ar.tenant_id = a.tenant_id AND ar.admin_id = a.id
    JOIN roles r ON r.tenant_id = ar.tenant_id AND r.id = ar.role_id
    WHERE a.tenant_id = ${scope.tenantId} AND a.id = ${args.ownerAdminId} AND a.status = 'ACTIVE'
      AND r.key = ${OWNER_ROLE_KEY} AND r.is_system
    FOR SHARE OF a, ar, r
  `);
  if (rows.length !== 1 || !(await container.tenants.scopeIsActive(scope, tx)))
    throw new Error('OWNER_REQUIRED');
}

async function audit(
  container: Container,
  scope: TenantContext,
  actor: ActorContext,
  action: string,
  entityId: string,
  after: Record<string, unknown>,
  tx: TransactionScope,
) {
  await container.audit.record(
    scope,
    actor,
    {
      action,
      entityType: action === ADOPT_AUDIT ? 'Service' : 'LegacyImportRun',
      entityId,
      before: null,
      after,
      result: 'SUCCESS',
    },
    tx,
  );
}

class ItemSkipped extends Error {}

export async function applyRepair(input: {
  container: Container;
  scope: TenantContext;
  actor: ActorContext;
  args: RepairArgs;
  plan: Plan;
  planSha256: string;
  approvals: z.infer<typeof approvalSchema>;
  approvalsSha256: string;
  extractSha256: string | null;
  extracted?: ExtractDecisions;
  leaseLost: () => boolean;
  panelRequests?: PanelRequestCounts;
}) {
  const { container, scope, actor, args, plan, planSha256, approvals, approvalsSha256, extracted } =
    input;
  if (
    plan.tenantId !== scope.tenantId ||
    plan.BUILD_VERSION.replace(/^v/u, '') !== args.runningRelease?.replace(/^v/u, '') ||
    approvals.planSha256 !== planSha256 ||
    approvals.ownerAdminId !== args.ownerAdminId ||
    approvals.reason !== args.ownerReason ||
    args.includeTrials !== plan.includeTrials ||
    args.trialReason !== plan.trialReason ||
    input.extractSha256 !== plan.extractSha256
  ) {
    throw new Error('APPROVAL_MISMATCH');
  }
  const byKey = new Map(plan.items.map((row) => [row.key, row]));
  if (approvals.invoiceKeys.some((key) => !byKey.has(key))) throw new Error('APPROVAL_MISMATCH');
  const selected = approvals.invoiceKeys.map((key) => byKey.get(key)!);
  const runs = new DrizzleLegacyImportRepository(container.database.db);
  const store = new DrizzleLegacyAdoptionStore(container.database.db);
  const evidence = await readonly(container, scope, (tx) =>
    loadEvidence(tx, scope, container.clock.now(), extracted),
  );
  if (evidence.importId !== plan.importId) throw new Error('INCOMPLETE_EVIDENCE');
  const authorization = {
    planSha256,
    approvalsSha256,
    ownerAdminId: args.ownerAdminId,
    reason: args.ownerReason,
    includeTrials: args.includeTrials,
    trialReason: args.trialReason,
    overCapacity: Object.fromEntries([...args.overCapacity].sort()),
  };
  const approvalBindingSha256 = sha256(JSON.stringify(authorization));
  const fingerprint = sha256(`legacy-service-repair:${planSha256}`);
  const run = await container.uow.run(scope, async (tx) => {
    await lockRepairTransaction(container, scope, tx);
    await assertOwner(container, scope, args, tx);
    if (input.leaseLost()) throw new Error('REPAIR_INTERLOCK');
    const prior = (
      await tx.tx.execute<{ id: string; status: string }>(sql`
      SELECT id, status FROM legacy_import_runs WHERE tenant_id = ${scope.tenantId}
        AND source_fingerprint = ${fingerprint} AND code_version LIKE 'legacy-service-repair+%'
      ORDER BY started_at DESC LIMIT 1
    `)
    ).rows[0];
    await interlocks(tx.tx, scope, prior?.id);
    if (prior !== undefined) {
      const match = await tx.tx.execute(sql`
        SELECT 1 FROM audit_logs WHERE tenant_id = ${scope.tenantId} AND entity_id = ${prior.id}
          AND action = ${AUTH_AUDIT} AND result = 'SUCCESS'
          AND after->>'approvalBindingSha256' = ${approvalBindingSha256}
      `);
      if (match.rows.length !== 1) throw new Error('APPROVAL_MISMATCH');
      return prior;
    }
    const started = (
      await runs.startOrResume(
        scope,
        {
          id: container.ids.uuid(),
          mode: 'ADOPT_APPROVED',
          sourceFingerprint: fingerprint,
          codeVersion: `legacy-service-repair+${args.runningRelease}`,
          now: container.clock.now(),
        },
        tx,
      )
    ).run;
    await audit(
      container,
      scope,
      actor,
      AUTH_AUDIT,
      started.id,
      {
        ...authorization,
        approvalBindingSha256,
        approvedCount: selected.length,
      },
      tx,
    );
    if (args.includeTrials)
      await audit(
        container,
        scope,
        actor,
        'legacy.service_repair.authorize_trials',
        started.id,
        { ...authorization, approvalBindingSha256 },
        tx,
      );
    return started;
  });

  const previous = await readonly(
    container,
    scope,
    async (tx) =>
      (
        await tx.execute<{
          key: string;
          service_id: string;
          live: boolean;
          corrected: boolean;
        }>(sql`
    SELECT a.after->>'invoiceKey' AS key, a.entity_id AS service_id,
           (s.source_ref = 'invoice:' || (a.after->>'invoiceKey') AND s.state <> 'TERMINATED') AS live,
           (s.source_ref LIKE 'invoice-corrected:%') AS corrected
      FROM audit_logs a LEFT JOIN services s ON s.tenant_id = a.tenant_id AND s.id::text = a.entity_id
    WHERE a.tenant_id = ${scope.tenantId} AND a.action = ${ADOPT_AUDIT}
      AND a.after->>'runId' = ${run.id} AND a.after->>'approvalBindingSha256' = ${approvalBindingSha256}
    `)
      ).rows,
  );
  const proved = new Map(previous.map((row) => [row.key, row]));
  const refusals = await readonly(
    container,
    scope,
    async (tx) =>
      new Map(
        (
          await tx.execute<{ invoice_key: string; outcome: string }>(sql`
      SELECT after->>'invoiceKey' AS invoice_key, after->>'outcome' AS outcome FROM audit_logs
      WHERE tenant_id = ${scope.tenantId} AND action = 'legacy.service_repair.refuse'
        AND entity_id = ${run.id} AND after->>'approvalBindingSha256' = ${approvalBindingSha256}
    `)
        ).rows.map((row) => [row.invoice_key, row.outcome]),
      ),
  );
  const recordRefusal = async (key: string, outcome: string) => {
    await container.uow.run(scope, async (tx) => {
      await lockRepairTransaction(container, scope, tx);
      await assertOwner(container, scope, args, tx);
      if (input.leaseLost()) throw new Error('REPAIR_INTERLOCK');
      await interlocks(tx.tx, scope, run.id);
      await audit(
        container,
        scope,
        actor,
        'legacy.service_repair.refuse',
        run.id,
        {
          approvalBindingSha256,
          invoiceKey: key,
          outcome,
        },
        tx,
      );
    });
    outcomes.push({ key, outcome });
  };
  const replayOutcome = (key: string) => {
    const row = proved.get(key);
    if (row === undefined) return { key, outcome: refusals.get(key) ?? 'NOT_APPLIED' };
    return {
      key,
      serviceId: row.service_id,
      outcome: row.corrected
        ? 'PREVIOUSLY_CORRECTED'
        : row.live
          ? 'ALREADY_ADOPTED'
          : 'ADOPTED_SERVICE_CHANGED',
    };
  };
  const outcomes: { key: string; outcome: string; serviceId?: string }[] = [];
  if (run.status !== 'RUNNING') {
    return {
      runId: run.id,
      outcomes: selected.map(({ key }) => replayOutcome(key)),
    };
  }

  try {
    const global = await readonly(container, scope, (tx) => takenNames(tx, namesOf(evidence)));
    // Only the approved invoices this run has not settled yet: their names, nothing else.
    const pending = selected.flatMap(({ key }) => {
      const invoice = evidence.invoices.get(key);
      return invoice === undefined || proved.has(key) || refusals.has(key) ? [] : [invoice];
    });
    const inventories = await readNeeded(
      container,
      scope,
      evidence,
      pending,
      args.includeTrials,
      global,
      input.panelRequests ?? emptyPanelRequestCounts(),
    );
    for (let offset = 0; offset < selected.length; offset += args.batchSize) {
      const batch = selected.slice(offset, offset + args.batchSize);
      const required = new Map<string, number>();
      for (const entry of batch) {
        if (!proved.has(entry.key) && !refusals.has(entry.key))
          required.set(entry.panelId, (required.get(entry.panelId) ?? 0) + 1);
      }
      const panels = await readonly(container, scope, (tx) =>
        panelRows(tx, scope, container.clock.now()),
      );
      if (
        panels.some(
          (panel) =>
            panel.max !== null &&
            required.has(panel.id) &&
            panel.used + required.get(panel.id)! >
              panel.max + (args.overCapacity.get(panel.id) ?? 0),
        )
      ) {
        throw new Error('CAPACITY_EXCEEDED');
      }
      for (const entry of batch) {
        const { key } = entry;
        if (proved.has(key) || refusals.has(key)) {
          outcomes.push(replayOutcome(key));
          continue;
        }
        const invoice = evidence.invoices.get(key);
        if (invoice === undefined) {
          await recordRefusal(key, 'SKIPPED_CHANGED');
          continue;
        }
        const proofInput = evidence.inputs(invoice, inventories, args.includeTrials, global);
        const proof = prove(proofInput);
        if (proof.kind !== 'PROVEN' || digestProof(proofInput, proof) !== entry.digest) {
          await recordRefusal(
            key,
            proof.reason === 'ALREADY_RESTORED' ? proof.reason : 'SKIPPED_CHANGED',
          );
          continue;
        }
        try {
          const outcome = await container.legacyAdoption.adopt(
            scope,
            actor,
            {
              runId: run.id,
              legacyInvoiceKey: key,
              sourceChecksum: invoice.checksum,
              telegramUserId: proof.owner,
              expectedCustomerId: proof.customerId,
              productId: proof.productId,
              match: {
                kind: 'ELIGIBLE',
                panelId: proof.panel.id,
                username: proof.canonical,
                providerUsername: proof.account.exact,
              },
              runtime: proof.account,
              legacyPurchasedAt: invoice.soldAt,
              customerNote: null,
              supersedeEnded: proof.supersedeEnded,
              idempotencyKey: `repair:${planSha256}:${key}`,
            },
            {
              before: async (tx) => {
                await lockRepairTransaction(container, scope, tx);
                await assertOwner(container, scope, args, tx);
                if (input.leaseLost()) throw new Error('REPAIR_INTERLOCK');
                await interlocks(tx.tx, scope, run.id);
                await store.lockInvoice(scope, key, tx);
                // Hold every relevant panel steady through P6; lock the panel table for a
                // code-less invoice because the validity of that proof depends on no new panel.
                if (invoice.code === null)
                  await tx.tx.execute(sql`LOCK TABLE panels IN SHARE MODE NOWAIT`);
                await tx.tx.execute(sql`
                SELECT id FROM panels WHERE tenant_id = ${scope.tenantId}
                  AND provider_type = 'rickpanel'
                  ${invoice.code === null ? sql`` : sql`AND id = ${proof.panel.id}`}
                ORDER BY id FOR UPDATE
              `);
                const fresh = await loadEvidence(tx.tx, scope, container.clock.now(), extracted, {
                  key,
                  canonical: proof.canonical,
                });
                const current = fresh.invoices.get(key);
                if (
                  current === undefined ||
                  fresh.importId !== plan.importId ||
                  JSON.stringify(
                    fresh.panels
                      .filter((panel) => panel.active)
                      .map((panel) => [panel.id, panel.updatedAt]),
                  ) !==
                    JSON.stringify(
                      evidence.panels
                        .filter((panel) => panel.active)
                        .map((panel) => [panel.id, panel.updatedAt]),
                    )
                ) {
                  throw new ItemSkipped('SKIPPED_CHANGED');
                }
                const currentInput = fresh.inputs(
                  current,
                  inventories,
                  args.includeTrials,
                  await takenNames(tx.tx, [proof.canonical]),
                );
                const currentProof = prove(currentInput);
                if (
                  currentProof.kind !== 'PROVEN' ||
                  digestProof(currentInput, currentProof) !== entry.digest
                ) {
                  throw new ItemSkipped('SKIPPED_CHANGED');
                }
                if (
                  currentProof.panel.max !== null &&
                  currentProof.panel.used + 1 >
                    currentProof.panel.max + (args.overCapacity.get(entry.panelId) ?? 0)
                ) {
                  throw new Error('CAPACITY_EXCEEDED');
                }
                // Cross-tenant namespace reservation and panel service check is repeated by P6.
                if (input.leaseLost()) throw new Error('REPAIR_INTERLOCK');
              },
              after: async (tx, outcome: LegacyAdoptionOutcome) => {
                if (outcome.kind !== 'ADOPTED')
                  throw new ItemSkipped(
                    outcome.kind === 'MANUAL_REVIEW' ? outcome.reason : outcome.kind,
                  );
                if (invoice.test === true) {
                  const marked = await tx.tx.execute(sql`
                  UPDATE services SET is_test = true WHERE tenant_id = ${scope.tenantId}
                    AND id = ${outcome.serviceId} AND source = 'MIRZA' AND NOT is_test
                `);
                  if (marked.rowCount !== 1) throw new Error('TRIAL_MARK_FAILED');
                }
                await audit(
                  container,
                  scope,
                  actor,
                  ADOPT_AUDIT,
                  outcome.serviceId,
                  {
                    ...authorization,
                    approvalBindingSha256,
                    runId: run.id,
                    invoiceKey: key,
                    invoiceChecksum: invoice.checksum,
                    proofDigest: entry.digest,
                    serviceId: outcome.serviceId,
                    customerId: outcome.customerId,
                    orderId: outcome.orderId,
                    usage: {
                      expiresAt: proof.account.usage?.expiresAt?.toISOString() ?? null,
                      usedBytes: proof.account.usage?.usedBytes.toString() ?? null,
                      limitBytes: (proof.account.usage?.totalBytes ?? 0n).toString(),
                    },
                  },
                  tx,
                );
              },
            },
          );
          if (outcome.kind === 'ADOPTED' || outcome.kind === 'ALREADY_ADOPTED') {
            outcomes.push({ key, outcome: outcome.kind, serviceId: outcome.serviceId });
            global.add(proof.canonical);
          } else {
            await recordRefusal(key, outcome.kind);
          }
        } catch (error) {
          if (!(error instanceof ItemSkipped)) throw error;
          await recordRefusal(key, error.message);
        }
      }
      if (
        outcomes.slice(offset).filter((entry) => entry.outcome === 'SKIPPED_CHANGED').length * 20 >
        batch.length
      ) {
        throw new Error('DRIFT_THRESHOLD_EXCEEDED');
      }
    }
    await container.uow.run(scope, async (tx) => {
      await lockRepairTransaction(container, scope, tx);
      await assertOwner(container, scope, args, tx);
      if (input.leaseLost()) throw new Error('REPAIR_INTERLOCK');
      await interlocks(tx.tx, scope, run.id);
      await runs.finish(scope, run.id, { status: 'COMPLETED' }, container.clock.now(), tx);
      await audit(
        container,
        scope,
        actor,
        'legacy.service_repair.finish',
        run.id,
        {
          ...authorization,
          approvalBindingSha256,
          outcomesSha256: sha256(JSON.stringify(outcomes)),
          adopted: outcomes.filter(
            (entry) => entry.outcome === 'ADOPTED' || entry.outcome === 'ALREADY_ADOPTED',
          ).length,
          total: outcomes.length,
        },
        tx,
      );
    });
    return { runId: run.id, outcomes };
  } catch (error) {
    // When the lease or permission is lost, the original RUNNING row and successful audit
    // records stay as the recovery checkpoint. A later authorized invocation can inspect them.
    if (!input.leaseLost()) {
      await container.uow
        .run(scope, async (tx) => {
          await lockRepairTransaction(container, scope, tx);
          await assertOwner(container, scope, args, tx);
          await runs.finish(
            scope,
            run.id,
            { status: 'FAILED', failureCode: 'INTERNAL_ERROR' },
            container.clock.now(),
            tx,
          );
        })
        .catch(() => undefined);
    }
    throw error;
  }
}
