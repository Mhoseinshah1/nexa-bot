import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConfig } from './harness';

/**
 * The rollback window, proved rather than asserted.
 *
 * `botctl rollback` returns the APPLICATION to the previous release and
 * deliberately does not restore the database — restoring a backup taken before
 * the migration would discard every write made since. That is only sound if
 * release N's schema still works for release N-1's code for as long as the
 * rollback window lasts:
 *
 *     EXPAND -> DEPLOY COMPATIBLE CODE -> CONTRACT LATER
 *
 * Documenting the rule is not evidence. This applies the migrations up to the
 * PREVIOUS release into a scratch database, exercises the operations the
 * previous release performs, applies THIS release's migrations underneath it,
 * and then performs those same operations again. If a migration in this release
 * narrowed anything the previous release still writes, the second pass fails.
 *
 * A scratch database, created and dropped here, so this cannot disturb the
 * suite running beside it.
 */
describe('migration compatibility across the rollback window', () => {
  const journal = JSON.parse(
    readFileSync(join(__dirname, '../../apps/api/drizzle/meta/_journal.json'), 'utf8'),
  ) as { entries: { idx: number; tag: string }[] };

  // The last migration of the PREVIOUS release. Everything up to and including
  // it is what an installation being updated already has; everything AFTER it
  // is what this release will apply underneath the previous release's code.
  //
  // Split by journal ORDER, not by membership of a list. An earlier version
  // named the incoming migrations explicitly, which meant a NEW migration fell
  // into `previous` — it was applied in beforeAll, before the previous
  // release's operations ever ran, so the gate did not apply to the one
  // migration it most needed to. A `DROP COLUMN` in a hypothetical 0017 passed
  // all three tests. This is the ordering the update actually performs.
  const PREVIOUS_RELEASE_LAST = '0014_claim_exclusivity';
  const boundary = journal.entries.findIndex((e) => e.tag === PREVIOUS_RELEASE_LAST);
  if (boundary < 0) throw new Error(`${PREVIOUS_RELEASE_LAST} is not in the journal`);
  const previous = journal.entries.slice(0, boundary + 1);
  const incoming = journal.entries.slice(boundary + 1);

  const scratch = `nexa_rollback_${Date.now()}`;
  const adminUrl = () => testConfig().DATABASE_URL;
  const scratchUrl = () => {
    const u = new URL(adminUrl());
    u.pathname = `/${scratch}`;
    return u.toString();
  };

  const apply = async (client: Client, tag: string) => {
    const sql = readFileSync(join(__dirname, `../../apps/api/drizzle/${tag}.sql`), 'utf8');
    // The same split the drizzle migrator uses.
    for (const statement of sql.split('--> statement-breakpoint')) {
      const trimmed = statement.trim();
      if (trimmed) await client.query(trimmed);
    }
  };

  let client: Client;

  beforeAll(async () => {
    const admin = new Client(adminUrl());
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`);
    await admin.query(`CREATE DATABASE ${scratch}`);
    await admin.end();

    client = new Client(scratchUrl());
    await client.connect();
    for (const entry of previous) await apply(client, entry.tag);

    // The installation the previous release provisioned. It is already there
    // when an update runs, so the incoming index must tolerate it rather than
    // only an empty table.
    await client.query(
      `INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name, status,
                            locale, display_timezone, calendar, currency)
       VALUES (gen_random_uuid(), 'PRIMARY', NULL, 'installation', 'Installation', 'ACTIVE',
               'fa', 'Asia/Tehran', 'jalali', 'IRT')`,
    );
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    const admin = new Client(adminUrl());
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`);
    await admin.end();
  });

  /**
   * What the PREVIOUS release does to this database.
   *
   * Issued as the SQL that release's code issues, because running its compiled
   * output would need a second checkout of it. These are the writes and reads
   * that must keep working while an operator is rolled back onto it: provision
   * an installation, record a notification, spend an attempt number, hand a
   * different one back, and read the state the dispatcher reads.
   */
  const previousReleaseOperations = async (suffix: string) => {
    const tenant = await client.query(
      `INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name, status,
                            locale, display_timezone, calendar, currency)
       VALUES (gen_random_uuid(), 'RESELLER_BOT',
               (SELECT id FROM tenants WHERE kind = 'PRIMARY' LIMIT 1),
               $1, 'Compat', 'ACTIVE', 'fa', 'Asia/Tehran', 'jalali', 'IRT')
       RETURNING id`,
      [`compat-${suffix}`],
    );
    const tenantId = String(tenant.rows[0].id);

    const notification = await client.query(
      `INSERT INTO notifications (id, tenant_id, kind, dedupe_key, destination, payload,
                                  template_key, max_attempts)
       VALUES (gen_random_uuid(), $1, 'OPERATIONS_TEST', $2, '{}'::jsonb, '{}'::jsonb,
               'ops.test', 5)
       RETURNING id`,
      [tenantId, `compat-${suffix}`],
    );
    const notificationId = String(notification.rows[0].id);

    // A spent attempt number.
    await client.query(
      `INSERT INTO notification_delivery_attempts
         (id, tenant_id, notification_id, attempt_number, transport, outcome,
          started_at, finished_at)
       VALUES (gen_random_uuid(), $1, $2, 1, 'TELEGRAM', 'SUCCEEDED', now(), now())`,
      [tenantId, notificationId],
    );
    // A returned one, on a DIFFERENT number.
    await client.query(
      `INSERT INTO notification_released_claims
         (tenant_id, notification_id, attempt_number, released_at, reason)
       VALUES ($1, $2, 2, now(), 'worker.handback')`,
      [tenantId, notificationId],
    );

    // The dispatcher's own arithmetic: spend is attempt_count minus the
    // numbers handed back. Recorded here as the previous release records it.
    await client.query(`UPDATE notifications SET attempt_count = 2 WHERE id = $1`, [
      notificationId,
    ]);
    const spend = await client.query(
      `SELECT n.attempt_count
            - (SELECT count(*) FROM notification_released_claims r
                WHERE r.tenant_id = n.tenant_id AND r.notification_id = n.id)::int AS owed
         FROM notifications n WHERE n.id = $1`,
      [notificationId],
    );
    // A panel and its health, with a failure kind the PREVIOUS release writes.
    //
    // Only once `panels` exists. The boundary this file replays from predates
    // the panel tables entirely, so there is nothing to write in the BEFORE
    // run — and nothing to prove there either. The AFTER run is the one that
    // matters: it is the schema an operator is rolled back onto.
    //
    // Here because a CHECK built from a contract enum is redefined whenever
    // that enum grows, and a redefinition is the one shape that can silently
    // NARROW: the constraint is dropped and re-added, and nothing structural
    // says the new list is a superset. This write is what makes the widening
    // behavioural rather than assumed — if a future migration re-adds this
    // constraint without a value the previous release still writes, this row
    // stops inserting and the rollback window is proven broken here rather
    // than on somebody's installation.
    const present = await client.query(`SELECT to_regclass('public.panels') AS t`);
    let failure: string | null = null;
    if (present.rows[0].t !== null) {
      const panel = await client.query(
        `INSERT INTO panels (id, tenant_id, name, provider_type, base_url, status)
         VALUES (gen_random_uuid(), $1, $2, 'marzban', 'https://panel.example.test', 'ACTIVE')
         RETURNING id`,
        [tenantId, `compat-panel-${suffix}`],
      );
      const panelId = String(panel.rows[0].id);
      await client.query(
        `INSERT INTO panel_health
           (panel_id, tenant_id, state, checked_at, latency_ms, failure, status_code)
         VALUES ($1, $2, 'AUTH_FAILED', now(), 12, 'AUTHENTICATION_FAILED', 401)`,
        [panelId, tenantId],
      );
      const health = await client.query(`SELECT failure FROM panel_health WHERE panel_id = $1`, [
        panelId,
      ]);
      failure = String(health.rows[0].failure);
    }

    return { tenantId, notificationId, owed: Number(spend.rows[0].owed), failure };
  };

  it('the previous release works against its own schema', async () => {
    const before = await previousReleaseOperations('before');
    expect(before.notificationId).toBeTruthy();
    // One spent number and one returned: the spend the dispatcher computes.
    expect(before.owed).toBe(1);
  });

  it('this release migrates on top of it without stopping the previous release working', async () => {
    for (const entry of incoming) {
      if (entry.tag === '0419_digital_inventory_owner_permissions') {
        await client.query(`
          INSERT INTO roles (id, tenant_id, key, name, is_system)
          SELECT gen_random_uuid(), tenants.id, role.key, role.key, true
          FROM tenants CROSS JOIN (VALUES ('owner'), ('observer')) AS role(key)
          WHERE tenants.kind = 'PRIMARY'
          ON CONFLICT (tenant_id, key) DO NOTHING
        `);
        const before = await client.query(`
          SELECT permission_key FROM role_permissions WHERE permission_key LIKE 'digital.inventory.%'
        `);
        expect(before.rows).toEqual([]);
      }
      await apply(client, entry.tag);
    }

    // The rollback window: release N's schema, release N-1's operations.
    const after = await previousReleaseOperations('after');
    expect(after.notificationId).toBeTruthy();
    // The same answer as before the migration. A schema that changed what the
    // previous release computes is a schema it cannot be rolled back onto.
    expect(after.owed).toBe(1);
    // And the widened CHECK still accepts what the previous release writes.
    expect(after.failure).toBe('AUTHENTICATION_FAILED');
  });

  it('makes inventory permissions reach an existing owner without widening an observer', async () => {
    const permissions = await client.query(`
      SELECT r.key, array_agg(p.permission_key ORDER BY p.permission_key) FILTER
        (WHERE p.permission_key LIKE 'digital.inventory.%') AS permissions
      FROM roles r
      LEFT JOIN role_permissions p ON p.tenant_id = r.tenant_id AND p.role_id = r.id
      JOIN tenants t ON t.id = r.tenant_id AND t.kind = 'PRIMARY'
      WHERE r.key IN ('owner', 'observer') AND is_system
      GROUP BY r.key
      ORDER BY r.key
    `);
    expect(permissions.rows).toEqual([
      { key: 'observer', permissions: null },
      { key: 'owner', permissions: ['digital.inventory.ingest', 'digital.inventory.view'] },
    ]);
  });

  it('keeps new inventory custody privileges closed before startup grant reconciliation', async () => {
    const access = await client.query(`
      SELECT
        has_column_privilege('nexa_app', 'dp_inventory_items', 'code_ciphertext', 'INSERT') AS intake,
        has_column_privilege('nexa_app', 'dp_inventory_items', 'state', 'INSERT') AS state,
        has_table_privilege('nexa_app', 'dp_allocations', 'INSERT') AS allocation,
        has_table_privilege('nexa_app', 'dp_inventory_deliveries', 'INSERT') AS delivery,
        has_table_privilege('nexa_app', 'dp_reveal_audits', 'INSERT') AS audit,
        has_table_privilege('nexa_app', 'dp_reveal_audits', 'UPDATE,DELETE') AS rewrite
    `);
    expect(access.rows).toEqual([
      {
        intake: true,
        state: false,
        allocation: false,
        delivery: false,
        audit: true,
        rewrite: false,
      },
    ]);
  });

  it('the incoming migrations only ADD; they narrow nothing the previous release writes', async () => {
    // Read the incoming SQL and refuse the statements that make a rollback
    // unsound. This is the mechanical half of expand/deploy/contract: the
    // test above proves THIS transition, and this one states the rule the next
    // migration has to obey.
    const sqlOf = (tag: string): string =>
      readFileSync(join(__dirname, `../../apps/api/drizzle/${tag}.sql`), 'utf8')
        /*
         * Comments explain the rule and would otherwise trip it.
         *
         * BLOCK comments too, and that is not a nicety: 0094's header says in terms
         * why it does not `RENAME COLUMN`, and a scanner that reads its own rule out
         * of a paragraph explaining the rule fails the file that obeys it. The `--`
         * strip below is anchored to the line start so it leaves the trailing
         * `--> statement-breakpoint` markers this file splits on.
         */
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*--(?!>).*$/gm, '')
        .toUpperCase();

    /*
     * Every `TABLE.COLUMN` this release ADDS, across the whole incoming batch.
     *
     * `DROP COLUMN` is the one shape whose soundness cannot be decided from a
     * single file, and the reason is the same one the `DROP CONSTRAINT` rule
     * below gives for its own exception. The rule this test enforces is about
     * the PREVIOUS release: release N-1's code must keep working against
     * release N's schema. A column that release N-1 never had cannot be a
     * column release N-1 still needs — so a drop of a column ADDED by this
     * same unreleased batch narrows nothing, while a drop of anything the
     * boundary already carried is exactly the defect this file exists for.
     *
     * Scoped to the batch and not to one file, because the add and the removal
     * are ordinarily two migrations: 0081 added `orders.unfulfilled_at` and
     * `orders.unfulfilled_reason` for a state the owner then removed, and 0084
     * drops them forward rather than editing 0081, which is the forward-only
     * rule `0002_drop_callback_refs` states. Both are after
     * `PREVIOUS_RELEASE_LAST`, so no released installation has ever had the
     * columns, and the behavioural replay above is what proves the transition
     * itself.
     */
    const added = new Set<string>();
    for (const entry of incoming) {
      for (const match of sqlOf(entry.tag).matchAll(
        /ALTER TABLE\s+"?([A-Z0-9_]+)"?\s+ADD COLUMN\s+(?:IF NOT EXISTS\s+)?"?([A-Z0-9_]+)"?/g,
      )) {
        added.add(`${String(match[1])}.${String(match[2])}`);
      }
    }

    /*
     * Every TABLE this unreleased batch creates.
     *
     * Same batch-scoped reasoning as `added` above, one level up: release N-1 cannot
     * still need a column of a table it has never had. Collected separately because a
     * column of a table created here never appears in an `ADD COLUMN` — it is inside
     * the `CREATE TABLE` — so `added` alone would not see it.
     */
    const createdTables = new Set<string>();
    for (const entry of incoming) {
      for (const match of sqlOf(entry.tag).matchAll(
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?([A-Z0-9_]+)"?/g,
      )) {
        createdTables.add(String(match[1]));
      }
    }

    /*
     * Every constraint name the PREVIOUS release's schema carries.
     *
     * Collected by NAME from the migrations up to and including the boundary,
     * which catches both `ADD CONSTRAINT "x"` and the inline `CONSTRAINT "x"`
     * of a `CREATE TABLE`. It also catches a `DROP CONSTRAINT "x"` there, and
     * that over-inclusion is deliberate: it can only make the rule below
     * stricter — demand a re-add for a constraint the boundary might not have
     * — which is the direction a check about rollback safety should fail in.
     */
    const atBoundary = new Set<string>();
    for (const entry of previous) {
      for (const match of sqlOf(entry.tag).matchAll(/CONSTRAINT\s+"?([A-Z0-9_]+)"?/g)) {
        atBoundary.add(String(match[1]));
      }
    }

    for (const entry of incoming) {
      const sql = sqlOf(entry.tag);
      // The forbidden shapes are statements, so they are looked for OUTSIDE string literals:
      // a CHECK listing the value 'truncated' (0214's failure classes) is not a TRUNCATE.
      // A real statement is never quoted, so this narrows nothing the rule exists to refuse.
      const unquoted = sql.replace(/'(?:[^']|'')*'/g, "''");
      // A unique index and a CHECK are additions that NARROW: rows the
      // previous release could write may stop being writable. They are allowed
      // — 0015 adds one — but only because the behavioural replay above proves
      // the previous release still works. Listing them here would forbid the
      // release this file ships with, so the rule is: the shapes below are
      // never acceptable, and a narrowing addition has to survive the replay.
      for (const forbidden of [
        'DROP TABLE',
        'DROP DEFAULT',
        'RENAME COLUMN',
        'RENAME TO',
        'TRUNCATE',
      ]) {
        expect(
          unquoted,
          `${entry.tag} contains ${forbidden}, which the previous release may still need`,
        ).not.toContain(forbidden);
      }

      /*
       * `SET NOT NULL` is handled separately, for the reason `DROP COLUMN` is.
       *
       * Narrowing a column release N-1 writes is exactly the defect this file exists
       * for: N-1 inserts a NULL and the insert now fails. But a column release N-1 has
       * never had cannot be one it writes — whether the column was ADDed by this batch
       * or arrived inside a table this batch CREATEs. 0091 is the second case:
       * `service_reminders` is created by 0090, both after `PREVIOUS_RELEASE_LAST`.
       *
       * Fail-closed in two directions, and both matter. The exemption is granted per
       * STATEMENT, not per file, so one legal `SET NOT NULL` does not license another
       * on a boundary table in the same migration. And an occurrence this pattern
       * cannot parse — a form the generator has not produced before — is counted as
       * unexempted and fails, rather than slipping through a regex that did not match.
       */
      const statements = sql.split('--> STATEMENT-BREAKPOINT');
      for (const statement of statements) {
        if (!statement.includes('SET NOT NULL')) continue;
        const parsed =
          /ALTER TABLE\s+"?([A-Z0-9_]+)"?\s+ALTER COLUMN\s+"?([A-Z0-9_]+)"?\s+SET NOT NULL/.exec(
            statement,
          );
        const table = parsed === null ? null : String(parsed[1]);
        const column = parsed === null ? null : String(parsed[2]);
        const introducedHere =
          table !== null && (createdTables.has(table) || added.has(`${table}.${String(column)}`));
        expect(
          introducedHere,
          `${entry.tag} sets NOT NULL on ${table ?? 'an unparseable target'}.${column ?? '?'}, ` +
            'which the previous release may still write. Only a column this unreleased ' +
            'batch introduced may be narrowed.',
        ).toBe(true);
      }

      // `DROP CONSTRAINT` is handled separately, because two different things
      // wear it. REMOVING a constraint the previous release relies on is
      // exactly what this test forbids. REDEFINING one — dropping it and
      // re-adding it under the same name in the same migration — is the only
      // way PostgreSQL can widen a CHECK, and a CHECK generated from a
      // contract enum has to widen whenever that enum grows. 0021 does this
      // for `panel_health_failure_check`.
      //
      // So the structural rule is: every dropped constraint must be re-added
      // by the same file. That still catches a bare removal, and it does not
      // by itself prove the redefinition is a WIDENING — which is why the
      // replay above now writes a `panel_health` row carrying a failure kind
      // the previous release produces. A re-add that narrowed would fail there.
      const dropped = [...sql.matchAll(/DROP CONSTRAINT\s+"?([A-Z0-9_]+)"?/g)].map((m) => m[1]);
      for (const name of dropped) {
        /*
         * A constraint the boundary never carried is nothing the previous
         * release can lose. `orders_unfulfilled_at_check` is the case: 0081
         * added it with the two columns for a state the owner then removed,
         * and 0084 takes constraint and columns away together. Requiring a
         * re-add there would require re-adding a CHECK on a column that no
         * longer exists.
         *
         * Decided against the BOUNDARY rather than against the incoming batch,
         * and that difference is the whole of the rule. A redefinition re-adds
         * its own name, so "some incoming migration adds it" is true of every
         * constraint 0084 rewrites — and would quietly excuse a later
         * migration from dropping `orders_state_check`, which the previous
         * release does carry and does need.
         */
        if (!atBoundary.has(String(name))) continue;
        expect(
          sql,
          `${entry.tag} drops constraint ${name} without re-adding it, so the previous release loses it`,
        ).toMatch(new RegExp(`ADD CONSTRAINT\\s+"?${name}"?`));
      }

      // `DROP COLUMN` is handled the same way and for the same reason: a
      // column this unreleased batch also created is not a column the previous
      // release can miss. Anything else is the contract half of
      // expand/deploy/contract and belongs in the NEXT release.
      for (const match of sql.matchAll(
        /ALTER TABLE\s+"?([A-Z0-9_]+)"?\s+DROP COLUMN\s+(?:IF EXISTS\s+)?"?([A-Z0-9_]+)"?/g,
      )) {
        const column = `${String(match[1])}.${String(match[2])}`;
        expect(
          added,
          `${entry.tag} drops ${column}, which the previous release may still need: no incoming migration adds it`,
        ).toContain(column);
      }
    }
  });
});
