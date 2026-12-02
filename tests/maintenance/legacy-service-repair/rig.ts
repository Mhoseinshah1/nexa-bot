import { sql } from 'drizzle-orm';
import { systemJobActor, type CorrelationId, type TenantContext } from '@nexa/contracts';
import type { Container } from '../../../apps/api/src/container';
import { repairArgs } from '../../../apps/api/src/maintenance/legacy-service-repair/args';
import { applyRepair } from '../../../apps/api/src/maintenance/legacy-service-repair/apply';
import {
  generatePlan,
  type Plan,
} from '../../../apps/api/src/maintenance/legacy-service-repair/plan';
import type { PanelRequestCounts } from '../../../apps/api/src/maintenance/legacy-service-repair/panel';
import { sha256 } from '../../../apps/api/src/maintenance/legacy-service-repair/report';
import { AudienceFixtures } from '../../integration/audience-fixtures';
import { adminActorFor, createAdmin, tenantA, type TestContext } from '../../integration/harness';
import { startFakeRickpanel, type FakeRickpanel } from '../../support/fake-rickpanel';

/**
 * Shared synthetic installation for the standalone repair tests (plan v3 §10.3): one tenant,
 * one fake RickPanel bound to Mirza code `rp1`, a finished `.nxpkg` import, and helpers that
 * seed the archive and history exactly as an import leaves them. Nothing here is production.
 */
export const RELEASE = '1.2.0';
const SUM = 'a'.repeat(64);
const LIVE = new Set(['active', 'disabled', 'disabledn', 'disablebyadmin', 'end_of_volume']);

export interface RigInvoice {
  readonly key: string;
  readonly owner: string;
  readonly username: string;
  readonly status?: string;
  readonly soldAt?: string;
  readonly code?: string | null;
  readonly test?: boolean;
  readonly verdict?: { decision: string; owner: string | null; reasons?: string[] } | null;
}
export interface RigAccount {
  readonly username: string;
  readonly status?: string;
  readonly createdAt?: string | null;
  readonly dataLimit?: number | null;
  readonly usedTraffic?: number;
  /** A subscription path the single-user read answers with (`subscription_url`). */
  readonly subscriptionPath?: string;
}

export interface RigServeOptions {
  /**
   * How `GET /api/user/{name}` matches a spelling. `insensitive` (the default, as the operator
   * confirmed for production) answers the one account whose name folds to the asked spelling;
   * `sensitive` answers exact spellings only, so two spellings can be two accounts.
   */
  readonly lookup?: 'insensitive' | 'sensitive';
}

/** Every request after `serve` that would walk `GET /api/users` (any page, any query). */
export function listRequests(requests: readonly { method: string; path: string }[]): number {
  return requests.filter((one) => /^\/api\/users(?:[/?#]|$)/u.test(one.path)).length;
}

export interface Rig {
  readonly c: Container;
  readonly db: Container['database']['db'];
  readonly t: string;
  readonly scope: TenantContext;
  readonly panel: FakeRickpanel;
  readonly panelId: string;
  readonly ownerId: string;
  readonly ownerActor: ReturnType<typeof adminActorFor>;
  readonly importId: string;
  readonly actor: ReturnType<typeof systemJobActor>;
  invoice(row: RigInvoice): Promise<void>;
  operation(row: { owner: string; username: string; type: string; at: string }): Promise<void>;
  customer(telegramUserId: string): Promise<string>;
  /** Writes the import's completeness counts for everything seeded so far (plan §9.3). */
  seal(): Promise<void>;
  /** Warms the encrypted bearer cache through normal product traffic, then serves `accounts`. */
  serve(accounts: readonly RigAccount[], options?: RigServeOptions): Promise<void>;
  /** `panel.requests.length` when `serve` finished warming: the first request the repair made. */
  servedFrom(): number;
  plan(extra?: readonly string[], counts?: PanelRequestCounts): ReturnType<typeof generatePlan>;
  apply(
    plan: Plan,
    keys: readonly string[],
    options?: {
      readonly ownerId?: string;
      readonly reason?: string;
      readonly digest?: string;
      /** The plan digest the owner's approvals name; defaults to `digest`. */
      readonly approvedDigest?: string;
      readonly approvalsDigest?: string;
      readonly container?: Container;
      readonly extra?: readonly string[];
      readonly leaseLost?: () => boolean;
      readonly panelRequests?: PanelRequestCounts;
    },
  ): ReturnType<typeof applyRepair>;
  close(): Promise<void>;
}

export async function repairRig(ctx: TestContext, name = 'rig'): Promise<Rig> {
  await ctx.reset();
  ctx.container.setInstallationTenant(tenantA.tenantId);
  const c = { ...ctx.container, database: ctx.applicationDatabase } as Container;
  const db = ctx.container.database.db;
  const t = tenantA.tenantId as unknown as string;
  const panel = await startFakeRickpanel({ host: '127.0.0.2' });
  const owner = await createAdmin(c, tenantA, {
    username: `repair-owner-${name}`,
    roleKeys: ['owner'],
  });
  const created = await c.panels.create(tenantA, adminActorFor(owner), {
    name: `Repair ${name}`,
    baseUrl: panel.baseUrl,
    providerType: 'rickpanel',
    credentials: { username: panel.username, password: panel.password },
    activation: {},
    idempotencyKey: `fixture:repair-panel-${name}`,
  });
  const panelId = created.view.panel.id;
  await c.legacyProducts.ensureShape(tenantA, adminActorFor(owner), {
    idempotencyKey: `fixture:repair-shape-${name}`,
    legacy: { codePanel: 'rp1', volume: '50', serviceTime: '30', timeUnit: null, isCustom: 0 },
  });
  const importId = c.ids.uuid();
  const runId = c.ids.uuid();
  await db.execute(sql`
    INSERT INTO legacy_nxpkg_imports (id, tenant_id, status, file_name, file_path, file_sha256, file_bytes,
      package_import_id, requested_by_admin_id, approved_dry_run_sha256, approved_at, approved_by_admin_id,
      apply_report, verify_report, dry_run_report, panel_bindings, finished_at, created_at, updated_at)
    VALUES (${importId}, ${t}, 'COMPLETED', 'synthetic.nxpkg', '/unavailable/synthetic.nxpkg', ${SUM}, 1,
      ${`pkg-${name}`}, ${owner.id}, ${SUM}, now(), ${owner.id}, '{"history":[]}'::jsonb,
      '{"synthetic":true,"recordCounts":[{"code":"invoice","count":0}]}'::jsonb,
      ${JSON.stringify({ cutover: { invoiceArchiveFingerprint: SUM } })}::jsonb,
      ${JSON.stringify([{ codePanel: 'rp1', panelId }])}::jsonb, now(), now(), now())`);
  await db.execute(sql`
    INSERT INTO legacy_invoice_archive_runs (id, tenant_id, state, read_set_version,
      read_set_fingerprint, source_fingerprint, source_schema_hash, source_engine, synthetic,
      source_invoice_rows, source_user_rows, source_product_rows, promoted_rows, inserted_new,
      missing_in_snapshot, archive_invoices_after, started_at, verified_at, finished_at, updated_at)
    VALUES (${runId}, ${t}, 'COMPLETED', 1, ${SUM}, ${SUM}, ${SUM}, 'SYNTHETIC_FIXTURE',
      true, 1, 1, 1, 1, 1, 0, 1, now(), now(), now(), now())`);
  const actor = systemJobActor('legacy-service-repair', c.ids.uuid() as CorrelationId);
  let historyId = 0;

  const history = async (type: string, payload: unknown) => {
    historyId += 1;
    await db.execute(sql`
      INSERT INTO legacy_history_records (id, tenant_id, nxpkg_import_id, package_import_id, record_type,
        idempotency_key, payload, created_at)
      VALUES (${c.ids.uuid()}, ${t}, ${importId}, ${`pkg-${name}`}, ${type},
        ${`legacy:fixture:${name}:${historyId}`}, ${JSON.stringify(payload)}::jsonb, now())`);
  };

  let served = 0;
  const rig: Rig = {
    c,
    db,
    t,
    scope: tenantA,
    panel,
    panelId,
    ownerId: owner.id,
    ownerActor: adminActorFor(owner),
    importId,
    actor,
    async invoice(row) {
      const status = row.status ?? 'active';
      const code = row.code === undefined ? 'rp1' : row.code;
      const live = LIVE.has(status);
      const test = row.test === true;
      const classification = test
        ? 'TEST'
        : !live
          ? 'NOT_LIVE'
          : code === null
            ? 'NO_PANEL'
            : 'LIVE_CANDIDATE';
      await db.execute(sql`
        INSERT INTO legacy_invoice_archive (id, tenant_id, run_id, invoice_key, revision, revision_reason,
          key_shape_evidenced, raw_row, row_checksum, archive_checksum, classification, live, status,
          is_test, legacy_user_id, owner_present, username, panel_code, product_ref, price_note,
          sold_at, read_set_fingerprint, source_fingerprint, normalization_version, archived_at)
        VALUES (${c.ids.uuid()}, ${t}, ${runId}, ${row.key}, 1, 'FIRST_SEEN', true,
          '{"Volume":"50","Service_time":"30","is_custom":"0"}'::jsonb, ${sha256(row.key)}, ${SUM},
          ${classification}, ${live}, ${status}, ${test}, ${row.owner}, true, ${row.username}, ${code},
          'NONE', 'ABSENT', ${row.soldAt ?? '2026-01-01T00:00:00Z'}::timestamptz,
          ${SUM}, ${SUM}, 'legacy-invoice-archive:v1', now())`);
      if (row.verdict !== null) {
        const verdict = row.verdict ?? { decision: 'NO_CONFLICT', owner: row.owner };
        await history('service_ownership', {
          invoice_key: row.key,
          ownership_decision: verdict.decision,
          final_owner_telegram_user_id: verdict.owner,
          reason_codes: verdict.reasons ?? [],
        });
      }
    },
    async operation(row) {
      await history('service_operation', {
        panel_account_username: row.username,
        owner: { raw: row.owner },
        operation_type: { raw: row.type },
        time: { local: row.at, time_zone: 'Asia/Tehran', parse_note: 'OK' },
      });
    },
    async customer(telegramUserId) {
      return new AudienceFixtures(ctx, tenantA.tenantId).customer({ telegramUserId });
    },
    async seal() {
      const counts = await db.execute<{ record_type: string; n: number }>(sql`
        SELECT record_type, count(*)::int AS n FROM legacy_history_records
         WHERE tenant_id = ${t} AND nxpkg_import_id = ${importId} GROUP BY record_type`);
      const invoices = await db.execute<{ n: number }>(sql`
        SELECT count(DISTINCT invoice_key)::int AS n FROM legacy_invoice_archive WHERE tenant_id = ${t}`);
      await db.execute(sql`
        UPDATE legacy_nxpkg_imports
           SET apply_report = ${JSON.stringify({
             history: counts.rows.map((row) => ({ code: row.record_type, count: row.n })),
           })}::jsonb,
               verify_report = ${JSON.stringify({
                 synthetic: true,
                 recordCounts: [{ code: 'invoice', count: invoices.rows[0]?.n ?? 0 }],
               })}::jsonb
         WHERE id = ${importId}`);
    },
    async serve(accounts, options = {}) {
      panel.intercept = null;
      for (const account of accounts)
        panel.seedUser(account.username, { dataLimit: 50_000, usedTraffic: 1 });
      // Warms the cached bearer the repair needs (it never logs in). This is product traffic,
      // the way the running release leaves a bearer; it is before `servedFrom()`.
      await c.legacyPanelInventory({ inventoryRequestIntervalMs: 0 }).read(tenantA, panelId);
      served = panel.requests.length;
      const record = (account: RigAccount) => ({
        username: account.username,
        status: account.status ?? 'active',
        created_at: account.createdAt === undefined ? '2026-01-01T00:00:01Z' : account.createdAt,
        data_limit: account.dataLimit ?? 50_000,
        used_traffic: account.usedTraffic ?? 7,
        expire: 0,
        ...(account.subscriptionPath === undefined
          ? {}
          : { subscription_url: account.subscriptionPath }),
      });
      const sensitive = options.lookup === 'sensitive';
      panel.intercept = (request) => {
        if (request.method !== 'GET') return null;
        // Still answered, so a list walk would succeed and be COUNTED rather than fail quietly.
        if (/^\/api\/users(?:[/?#]|$)/u.test(request.path)) {
          return {
            status: 200,
            body: { users: accounts.map(record), total: accounts.length },
          };
        }
        const single = /^\/api\/user\/([^/?#]+)$/u.exec(request.path);
        if (single === null) return null;
        const asked = decodeURIComponent(single[1] ?? '');
        const exact = accounts.find((account) => account.username === asked);
        const folded = sensitive
          ? []
          : accounts.filter((account) => account.username.toLowerCase() === asked.toLowerCase());
        const hit = exact ?? (folded.length === 1 ? folded[0] : undefined);
        return hit === undefined
          ? { status: 404, body: { detail: 'User not found' } }
          : { status: 200, body: record(hit) };
      };
    },
    servedFrom() {
      return served;
    },
    plan(extra = [], counts) {
      return generatePlan(
        c,
        tenantA,
        repairArgs(['plan', '--tenant', t, ...extra]),
        RELEASE,
        null,
        undefined,
        counts,
      );
    },
    apply(plan, keys, options = {}) {
      const ownerId = options.ownerId ?? owner.id;
      const reason = options.reason ?? 'synthetic approval';
      const digest = options.digest ?? sha256(JSON.stringify(plan));
      return applyRepair({
        container: options.container ?? c,
        scope: tenantA,
        actor,
        args: repairArgs([
          'apply',
          '--tenant',
          t,
          '--owner-admin-id',
          ownerId,
          '--reason',
          reason,
          '--running-release',
          RELEASE,
          '--plan',
          '/repair/plan.json',
          '--approvals',
          '/repair/approvals.json',
          ...(options.extra ?? []),
        ]),
        plan,
        planSha256: digest,
        approvals: {
          planSha256: options.approvedDigest ?? digest,
          ownerAdminId: ownerId,
          reason,
          invoiceKeys: [...keys],
        },
        approvalsSha256: options.approvalsDigest ?? SUM,
        extractSha256: null,
        leaseLost: options.leaseLost ?? (() => false),
        ...(options.panelRequests === undefined ? {} : { panelRequests: options.panelRequests }),
      });
    },
    async close() {
      await panel.close();
    },
  };
  return rig;
}

/** Row counts of every application table, for "nothing was written" assertions. */
export async function tableCounts(
  db: Container['database']['db'],
): Promise<Record<string, number>> {
  const tables = await db.execute<{ name: string }>(sql`
    SELECT quote_ident(table_name) AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
  const out: Record<string, number> = {};
  for (const { name } of tables.rows) {
    const rows = await db.execute<{ n: number }>(
      sql.raw(`SELECT count(*)::int AS n FROM public.${name}`),
    );
    out[name] = rows.rows[0]?.n ?? 0;
  }
  return out;
}

/** Sums of every money table, for "no wallet, ledger, payment or debt delta" assertions. */
export async function moneySnapshot(
  db: Container['database']['db'],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [table, column] of [
    ['wallet_entries', 'amount'],
    ['payments', 'amount_minor'],
    ['legacy_wallet_debts', 'amount_minor'],
  ] as const) {
    const exists = await db.execute<{ ok: boolean }>(
      sql`SELECT to_regclass(${`public.${table}`}) IS NOT NULL AS ok`,
    );
    if (exists.rows[0]?.ok !== true) continue;
    const column_ok = await db.execute<{ ok: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_name = ${table} AND column_name = ${column}) AS ok`);
    const expr =
      column_ok.rows[0]?.ok === true ? `coalesce(sum(${column}),0)::text` : `count(*)::text`;
    const rows = await db.execute<{ v: string }>(
      sql.raw(`SELECT ${expr} || '/' || count(*)::text AS v FROM public.${table}`),
    );
    out[table] = rows.rows[0]?.v ?? '';
  }
  return out;
}
