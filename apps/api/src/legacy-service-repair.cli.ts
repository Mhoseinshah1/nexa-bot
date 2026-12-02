import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type CorrelationId, systemJobActor, type TenantContext } from '@nexa/contracts';
import { createContainer } from './container.js';
import { loadConfig } from './infrastructure/config/load-config.js';
import {
  compareMigrations,
  expectedMigrations,
  migrationsFolder,
} from './infrastructure/persistence/migration-state.js';
import { approvalSchema, repairArgs } from './maintenance/legacy-service-repair/args.js';
import { applyRepair } from './maintenance/legacy-service-repair/apply.js';
import { correct } from './maintenance/legacy-service-repair/correct.js';
import { withRepairLease } from './maintenance/legacy-service-repair/lease.js';
import { extractSchema } from './maintenance/legacy-service-repair/evidence.js';
import { generatePlan, planSchema, readonly } from './maintenance/legacy-service-repair/plan.js';
import {
  assertPrivateDirectory,
  readPrivateJson,
  report,
} from './maintenance/legacy-service-repair/report.js';
import { verify } from './maintenance/legacy-service-repair/verify.js';
import { emptyPanelRequestCounts } from './maintenance/legacy-service-repair/panel.js';

const HELP =
  'legacy-service-repair <audit|plan|apply|verify|correct|deferred> --tenant <uuid> --report-dir /repair';
const APPROVED_BASE_RELEASE = '1.2.0';

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || argv.includes('--help')) {
    process.stdout.write(HELP + '\n');
    return argv.length === 0 ? 2 : 0;
  }
  const args = repairArgs(argv);
  await assertPrivateDirectory(args.reportDir);
  const scope: TenantContext = {
    tenantId: args.tenantId as TenantContext['tenantId'],
    botInstanceId: null,
  };
  // Every panel request the run sent or stopped, written as `<mode>-panel-requests` (RUNBOOK E.2).
  const panelRequests = emptyPanelRequestCounts();
  const requestReport = () =>
    report(
      args.reportDir,
      `${args.mode}-panel-requests`,
      { tenantId: scope.tenantId, ...panelRequests },
      [],
    );
  const config = loadConfig({ ...process.env, LOG_LEVEL: 'fatal' });
  if (config.DATABASE_APP_URL === undefined) throw new Error('APP_DATABASE_REQUIRED');
  if (
    args.runningRelease !== null &&
    (config.BUILD_VERSION.replace(/^v/u, '') !== APPROVED_BASE_RELEASE ||
      args.runningRelease.replace(/^v/u, '') !== APPROVED_BASE_RELEASE)
  ) {
    throw new Error('RELEASE_MISMATCH');
  }
  const container = createContainer(config, 'migration', {
    connection: 'application',
    logTo: 'stderr',
  });
  const actor = systemJobActor('legacy-service-repair', container.ids.uuid() as CorrelationId);
  try {
    const expected = expectedMigrations(migrationsFolder());
    await readonly(container, scope, async (tx) => {
      const current = await tx.execute<{ app: boolean }>(
        sql`SELECT current_user = 'nexa_app' AS app`,
      );
      if (current.rows[0]?.app !== true) throw new Error('APP_DATABASE_REQUIRED');
      const applied = await tx.execute<{ hash: string; created_at: string }>(sql`
        SELECT hash, created_at::text FROM drizzle.__drizzle_migrations
      `);
      if (
        !expected.some((migration) => migration.tag === '0355_legacy_held_name_guard') ||
        compareMigrations(
          applied.rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) })),
          expected,
        ).state !== 'current'
      )
        throw new Error('SCHEMA_MISMATCH');
    });
    if ((await container.recoveryRequests.installationLock()) !== null)
      throw new Error('REPAIR_INTERLOCK');
    const extract =
      args.candidatesExtract === undefined
        ? null
        : await readPrivateJson(args.reportDir, args.candidatesExtract);
    const extracted = extract === null ? undefined : extractSchema.parse(extract.value);
    const extractSha256 = extract?.digest ?? null;

    if (args.mode === 'audit' || args.mode === 'plan' || args.mode === 'deferred') {
      const { plan, classified } = await generatePlan(
        container,
        scope,
        args,
        config.BUILD_VERSION,
        extractSha256,
        extracted,
        panelRequests,
      );
      await requestReport();
      if (args.mode === 'plan') await report(args.reportDir, 'plan', plan, classified);
      else {
        const deferred = classified.filter((row) => row.outcome === 'WAITING_FOR_CUSTOMER');
        const previous =
          args.mode === 'deferred' && args.deferredRegister !== undefined
            ? z
                .object({
                  tenantId: z.uuid(),
                  importId: z.uuid(),
                  deferred: z.array(z.object({ key: z.string() })),
                })
                .parse((await readPrivateJson(args.reportDir, args.deferredRegister)).value)
            : null;
        if (
          previous !== null &&
          (previous.tenantId !== scope.tenantId || previous.importId !== plan.importId)
        ) {
          throw new Error('INCOMPLETE_EVIDENCE');
        }
        const previousKeys = new Set(previous?.deferred.map((row) => row.key));
        const counts: Record<string, number> = {};
        for (const row of classified) counts[row.outcome] = (counts[row.outcome] ?? 0) + 1;
        await report(
          args.reportDir,
          args.mode === 'audit' ? 'audit' : 'deferred-final',
          {
            tenantId: scope.tenantId,
            importId: plan.importId,
            counts,
            deferred,
            capacity: plan.capacity,
            readyToPlan:
              args.mode === 'deferred'
                ? plan.items
                    .filter(({ key }) => previousKeys.has(key))
                    .map(({ key, digest }) => ({ key, digest }))
                : [],
          },
          args.mode === 'audit' ? classified : deferred,
        );
      }
      process.stdout.write(`${args.mode}: ${classified.length} invoice outcomes written\n`);
      return 0;
    }

    if (args.mode === 'verify') {
      const planFile = await readPrivateJson(args.reportDir, args.planPath!);
      const approvalFile = await readPrivateJson(args.reportDir, args.approvalsPath!);
      const approvals = approvalSchema.parse(approvalFile.value);
      if (approvals.planSha256 !== planFile.digest) throw new Error('APPROVAL_MISMATCH');
      const result = await verify(
        container,
        scope,
        planSchema.parse(planFile.value),
        planFile.digest,
        approvalFile.digest,
        approvals.invoiceKeys,
      );
      await report(
        args.reportDir,
        'verify',
        { tenantId: scope.tenantId, outcomes: result },
        result,
      );
      return result.every((row) => row.outcome === 'VERIFIED') ? 0 : 1;
    }

    const failed = await withRepairLease(
      config.DATABASE_APP_URL,
      scope.tenantId,
      async (leaseLost) => {
        if (args.mode === 'correct') {
          const result = await correct(container, scope, actor, args, leaseLost);
          await report(args.reportDir, 'correct', { tenantId: scope.tenantId, ...result }, [
            result,
          ]);
          return false;
        }
        const planFile = await readPrivateJson(args.reportDir, args.planPath!);
        const approvalFile = await readPrivateJson(args.reportDir, args.approvalsPath!);
        const result = await applyRepair({
          container,
          scope,
          actor,
          args,
          plan: planSchema.parse(planFile.value),
          planSha256: planFile.digest,
          approvals: approvalSchema.parse(approvalFile.value),
          approvalsSha256: approvalFile.digest,
          extractSha256,
          ...(extracted === undefined ? {} : { extracted }),
          leaseLost,
          panelRequests,
        });
        await requestReport();
        await report(
          args.reportDir,
          'apply',
          { tenantId: scope.tenantId, ...result },
          result.outcomes,
        );
        return result.outcomes.some(
          (row) => row.outcome !== 'ADOPTED' && row.outcome !== 'ALREADY_ADOPTED',
        );
      },
    );
    if (failed) return 1;
    return 0;
  } catch (error) {
    const reason =
      error instanceof Error && /^[A-Z_]{1,60}$/u.test(error.message)
        ? error.message
        : 'REPAIR_REFUSED';
    await report(args.reportDir, `${args.mode}-failure`, { tenantId: scope.tenantId, reason }, []);
    if (args.mode !== 'verify' && args.mode !== 'correct') await requestReport();
    process.stderr.write(`${reason}\n`);
    return 1;
  } finally {
    await container.shutdown();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write('REPAIR_REFUSED\n');
      process.exitCode = 1;
    },
  );
}
