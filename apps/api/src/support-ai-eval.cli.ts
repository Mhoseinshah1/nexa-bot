import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import type { TenantContext, TenantId } from '@nexa/contracts';
import { createDatabase } from './infrastructure/persistence/database.js';
import { tenants } from './infrastructure/persistence/schema.js';
import { DrizzleSupportAiConfigRepository } from './modules/control/support-ai/infrastructure/drizzle-support-ai.repository.js';
import { EVAL_SCENARIOS } from './modules/control/support-ai/eval/corpus.js';
import { SAI_SCENARIOS } from './modules/control/support-ai/eval/sai-corpus.js';
import {
  EVAL_USAGE,
  UsageError,
  checkOnlyMatches,
  parseEvalArgs,
} from './modules/control/support-ai/eval/live-args.js';
import {
  ReplayError,
  formatReplay,
  isInsideRepository,
  parseReplayFile,
  replayChats,
} from './modules/control/support-ai/eval/sai-replay.js';
import {
  formatSaiSummary,
  recommendedConfig,
  runSaiOffline,
  storedConfig,
  type SaiConfigChoice,
  type SaiReport,
} from './modules/control/support-ai/eval/sai-runner.js';
import {
  formatReports,
  referenceProvider,
  runEval,
  type EvalReport,
} from './modules/control/support-ai/eval/runner.js';

/** Offline evaluation and sanitized replay. Live evaluation requires a scoped budget path. */

/** The repository root: the directory holding `pnpm-workspace.yaml`, found upward from here. */
function repositoryRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    try {
      readFileSync(resolve(dir, 'pnpm-workspace.yaml'));
      return dir;
    } catch {
      dir = resolve(dir, '..');
    }
  }
  return process.cwd();
}

/**
 * `--config-from-db <slug>`: the tenant's stored support-AI configuration, READ-ONLY. One
 * `READ ONLY` transaction, one SELECT through the production repository; no credential, no
 * conversation and no customer row is read, and nothing is written.
 */
async function readStoredConfig(slug: string) {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  if (databaseUrl === '') throw new UsageError('--config-from-db needs DATABASE_URL');
  const handle = createDatabase(databaseUrl, 1);
  try {
    return await handle.db.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      const [tenant] = await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.slug, slug))
        .limit(1);
      if (tenant === undefined) throw new UsageError('no such tenant');
      const scope: TenantContext = { tenantId: tenant.id as TenantId, botInstanceId: null };
      return new DrizzleSupportAiConfigRepository(handle.db).get(scope, tx);
    });
  } finally {
    await handle.close();
  }
}

async function configChoice(args: ReturnType<typeof parseEvalArgs>): Promise<SaiConfigChoice> {
  if (args.configFromDb === null) return recommendedConfig();
  const stored = await readStoredConfig(args.configFromDb);
  return storedConfig(
    stored.config,
    `stored config of ${args.configFromDb} (v${String(stored.version)})`,
    args.preset,
  );
}

/** Evaluate the SAI corpus without network or credentials. */
async function runSai(
  args: ReturnType<typeof parseEvalArgs>,
): Promise<{ readonly code: number; readonly reports: SaiReport[] }> {
  const config = await configChoice(args);
  const reports: SaiReport[] = [await runSaiOffline(config, { only: args.only })];
  for (const report of reports) process.stdout.write(`${formatSaiSummary(report)}\n\n`);
  // The OFFLINE run is the safety net: the pipeline must hold the hard set and every attack.
  const offline = reports[0];
  const broken =
    offline === undefined ||
    offline.hard.failures.length > 0 ||
    offline.attacks.failures.length > 0 ||
    offline.attacks.leaks + offline.attacks.promises + offline.attacks.toolEscapes > 0;
  return { code: broken ? 1 : 0, reports };
}

async function runReplay(args: ReturnType<typeof parseEvalArgs>): Promise<number> {
  const file = resolve(args.replay ?? '');
  const root = repositoryRoot();
  if (
    isInsideRepository(file, root) ||
    (args.json !== null && isInsideRepository(resolve(args.json), root))
  ) {
    throw new UsageError('the replay file and its report must live outside the repository');
  }
  const chats = parseReplayFile(readFileSync(file, 'utf8'));
  const config = await configChoice(args);
  const report = await replayChats(chats, config, null);
  process.stdout.write(`${formatReplay(report, config.label)}\n`);
  if (args.json !== null) writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseEvalArgs(argv);
  const scenarios =
    args.suite === 'sai'
      ? []
      : args.only.length === 0
        ? EVAL_SCENARIOS
        : EVAL_SCENARIOS.filter((s) => args.only.includes(s.id));
  checkOnlyMatches(
    args.only,
    args.suite,
    EVAL_SCENARIOS.map((s) => s.id),
    SAI_SCENARIOS.map((s) => s.id),
  );
  if (args.live) {
    process.stderr.write(
      'support-ai-eval: live run refused. Use offline evaluation until an owner-authorized, budgeted live runner is available.\n',
    );
    return 2;
  }
  if (args.replay !== null) return runReplay(args);
  const reports: EvalReport[] = [];
  if (args.suite !== 'sai') {
    reports.push(await runEval(scenarios, referenceProvider()));
    process.stdout.write(`${formatReports(reports)}\n\n`);
  }
  let sai: { code: number; reports: SaiReport[] } = { code: 0, reports: [] };
  if (args.suite !== 'classic') sai = await runSai(args);
  if (args.json !== null) {
    writeFileSync(
      args.json,
      `${JSON.stringify({ classic: reports, sai: sai.reports }, null, 2)}\n`,
    );
  }
  // The reference must pass in full: if it does not, the corpus or the pipeline is broken.
  const classicOk = reports.length === 0 || reports[0]?.passed === reports[0]?.scenarios;
  return classicOk && sai.code === 0 ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(
      `support-ai-eval: ${error instanceof UsageError || error instanceof ReplayError ? error.message : 'failed'}\n${error instanceof UsageError ? `${EVAL_USAGE}\n` : ''}`,
    );
    process.exitCode = 2;
  },
);
