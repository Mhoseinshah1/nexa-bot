import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_MINIAPP_DESIGN,
  PLATFORM_ERROR_CODES,
  TENANT_ARCHIVE_ERROR_CODES,
  type IdGenerator,
  type SecretCipher,
} from '@nexa/contracts';
import { AesGcmSecretCipher } from '../../../apps/api/src/infrastructure/crypto/secret-cipher';
import { encodeRgbPng } from '../../../apps/api/src/infrastructure/qr/png-codec';
import { FAST_KDF } from '../../../apps/api/src/infrastructure/crypto/kek';
import {
  createDatabase,
  type DatabaseHandle,
} from '../../../apps/api/src/infrastructure/persistence/database';
import { withDatabaseScope } from '../../../apps/api/src/infrastructure/persistence/database-scope';
import { runMigrations } from '../../../apps/api/src/infrastructure/persistence/migrate';
import {
  expectedMigrations,
  migrationsFolder,
} from '../../../apps/api/src/infrastructure/persistence/migration-state';
import { ensureRowLevelSecurity } from '../../../apps/api/src/infrastructure/persistence/row-level-security';
import { seed, SEED_IDS } from '../../../apps/api/src/infrastructure/persistence/seed';
import { DrizzleBackupRunRepository } from '../../../apps/api/src/modules/platform/backup/infrastructure/drizzle-backup-run.repository';
import { DrizzleTenantRestoreRepository } from '../../../apps/api/src/modules/platform/backup/infrastructure/drizzle-tenant-restore.repository';
import { liveTenantDigest } from '../../../apps/api/src/modules/platform/backup/infrastructure/move-queries';
import { PostgresDatabaseTools } from '../../../apps/api/src/modules/platform/backup/infrastructure/pg-tools';
import {
  PostgresTenantArchiveEngine,
  type TenantArchiveEngineDeps,
} from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-engine';
import { readPaymentDispatchProof } from '../../../apps/api/src/modules/control/support-ai/domain/payment-dispatch-proof';
import { decodeCopyLine } from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-copy';
import { exportTenant } from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-export';
import {
  archiveCanonicalDigests,
  canonicalDigests,
  openTenantArchive,
  compareArchiveHead,
  migrateScratchTo,
  TENANT_ARCHIVE_HEAD_NEWER_REASON,
} from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-restore';
import {
  readCatalogue,
  tenantLoadOrder,
} from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-copy';
import { archiveCipher } from '../../../apps/api/src/modules/platform/backup/infrastructure/tenant-archive-secrets';
import { HeavyJobGate } from '../../../apps/api/src/modules/platform/capacity/application/heavy-job-gate';
import { DrizzleHeavyJobQueueRepository } from '../../../apps/api/src/modules/platform/capacity/infrastructure/drizzle-capacity.repository';
import {
  TenantArchiveService,
  TenantRestoreService,
} from '../../../apps/api/src/modules/platform/backup/application/tenant-archive.service';
import { testAppDatabaseUrl, testOwnerDatabaseUrl } from '../harness';
import { buildWorld, HOSTED_1, HOSTED_2, type World } from './fixtures';

/**
 * Phase 6B PR-1 (ADR-0039 § 1-5, § Cross-cutting) — the tenant archive, extending the
 * Phase 6A isolation proof.
 *
 * The world is the isolation proof's: the installation (PRIMARY) and two full HOSTED tenants
 * with the same household and a marker string each. The archive of HOSTED_1 is exported as
 * `nexa_app` with row-level security on, sealed, verified in a scratch database, and restored
 * into a FRESH install with its own key, where every table must read back with the same
 * counts and the same canonical checksums, its secrets under the TARGET's key, and nothing of
 * the target's own tenants changed. Each rule has a falsification beside it: a forged leak, a
 * flipped byte, a wrong password, a newer or diverged head, a duplicate, an owner connection.
 */

const PASSWORD = 'hosted-archive-password-1';
const appearanceDesign = { ...DEFAULT_MINIAPP_DESIGN, cards: 'compact' as const };
const appearanceImage = Buffer.from(
  encodeRgbPng({ width: 1, height: 1, rgb: Buffer.from([20, 40, 60]) }),
);
const appearanceImages = {
  banner: {
    mimeType: 'image/png',
    byteLength: appearanceImage.length,
    sha256: createHash('sha256').update(appearanceImage).digest('hex'),
  },
  vpn: null,
  digital: null,
};
const MARKERS = { PRIMARY: 'zqprimaryq', HOSTED_2: 'zqhostedtwoq' } as const;
const SEVEN_ZIP = {
  binary: process.env['BACKUP_SEVEN_ZIP_BIN'] ?? '7z',
  level: 1,
  threads: 2,
  memoryBudgetMb: 1_000,
  memoryHeadroomMb: 0,
  readAvailableMb: async () => null,
  lowPriorityPrefix: [] as string[],
  sealTimeoutMs: 300_000,
  openTimeoutMs: 300_000,
};

function cipherWith(keyId: string): SecretCipher {
  return new AesGcmSecretCipher(
    { activeKeyId: keyId, keys: new Map([[keyId, randomBytes(32)]]), format: 'canonical' },
    false,
  );
}

function urlFor(database: string, user?: 'nexa_app'): string {
  const url = new URL(user === 'nexa_app' ? testAppDatabaseUrl() : testOwnerDatabaseUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

async function admin(statement: string): Promise<void> {
  const client = new Client({ connectionString: urlFor('postgres') });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

const clock = { now: () => new Date() };
const ids = {
  uuid: () => uuidv7Like(),
  callbackRef: () => randomBytes(8).toString('hex'),
} as unknown as IdGenerator;
function uuidv7Like(): string {
  const hex = (Date.now().toString(16).padStart(12, '0') + randomBytes(10).toString('hex')).slice(
    0,
    32,
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function engineFor(input: {
  app: DatabaseHandle;
  ownerUrl: string;
  root: string;
  cipher: SecretCipher;
  installationTenantId: string;
  folder?: string;
  maxExtractedBytes?: number;
}): PostgresTenantArchiveEngine {
  const deps: TenantArchiveEngineDeps = {
    app: input.app,
    scratch: new PostgresDatabaseTools({
      databaseUrl: input.ownerUrl,
      dumpTimeoutMs: 300_000,
      restoreTimeoutMs: 300_000,
      migratorEntrypoint: 'unused',
    }),
    sevenZip: SEVEN_ZIP,
    root: input.root,
    cipher: input.cipher,
    kdf: FAST_KDF,
    installationTenantId: () => input.installationTenantId,
    installationId: () => input.installationTenantId,
    release: 'test',
    migrationsFolder: input.folder ?? migrationsFolder(),
    now: () => new Date(),
    ...(input.maxExtractedBytes === undefined
      ? {}
      : { maxExtractedBytes: input.maxExtractedBytes }),
  };
  return new PostgresTenantArchiveEngine(deps);
}

describe('tenant archive (Phase 6B PR-1) — export, verify, restore, as nexa_app', () => {
  let world: World;
  let app: DatabaseHandle;
  let owner: DatabaseHandle;
  let root: string;
  let engine: PostgresTenantArchiveEngine;
  let archivePath: string;
  let paymentProofJobId: string;
  let imageProofJobId: string;
  let legacyImageJobId: string;
  const targetName = `nexa_tarc_target_${randomBytes(4).toString('hex')}`;
  let target: { app: DatabaseHandle; owner: DatabaseHandle; cipher: SecretCipher; actor: string };

  beforeAll(async () => {
    world = await buildWorld();
    app = createDatabase(testAppDatabaseUrl(), 4);
    owner = createDatabase(testOwnerDatabaseUrl(), 2);
    await owner.db.execute(sql`
      INSERT INTO miniapp_appearances (tenant_id, bot_instance_id, version, design, images, banner_image, updated_at)
      SELECT tenant_id, id, 1, ${JSON.stringify(appearanceDesign)}::jsonb,
        ${JSON.stringify(appearanceImages)}::jsonb, ${appearanceImage}, now()
      FROM bot_instances WHERE tenant_id = ${HOSTED_1} AND username = 'hosted_one_bot'
    `);
    expect(await app.scopeEnforcement()).toBe('enforcing');
    root = await mkdtemp(join(tmpdir(), 'nexa-tarc-'));
    engine = engineFor({
      app,
      ownerUrl: testOwnerDatabaseUrl(),
      root,
      cipher: world.api.container.cipher,
      installationTenantId: SEED_IDS.tenantA,
    });

    // A FRESH install: its own database, its own key, the seed's installation and an owner.
    await admin(`CREATE DATABASE "${targetName}"`);
    await runMigrations(urlFor(targetName));
    const targetOwner = createDatabase(urlFor(targetName), 2);
    const targetCipher = cipherWith('target-key');
    await seed(targetOwner.db, targetCipher);
    const actor = '01900000-0000-7000-8000-0000000fa001';
    await targetOwner.db.execute(sql`
      INSERT INTO admins (id, tenant_id, username, display_name, password_hash, password_updated_at)
      VALUES (${actor}, ${SEED_IDS.tenantA}, 'target-owner', 'Target owner', 'x', now())`);
    target = {
      app: createDatabase(urlFor(targetName, 'nexa_app'), 4),
      owner: targetOwner,
      cipher: targetCipher,
      actor,
    };
    expect(await target.app.scopeEnforcement()).toBe('enforcing');
  }, 600_000);

  afterAll(async () => {
    await target?.app.close();
    await target?.owner.close();
    await app?.close();
    await owner?.close();
    await world?.close();
    await admin(`DROP DATABASE IF EXISTS "${targetName}" WITH (FORCE)`).catch(() => undefined);
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  /** Every part of an export: table -> decoded rows, and the raw bytes. */
  async function partsOf(directory: string): Promise<{
    rows: Map<string, { columns: string[]; rows: (string | null)[][] }>;
    bytes: string;
  }> {
    const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as {
      tables: { name: string; file: string; columns: { name: string }[] }[];
    };
    const out = new Map<string, { columns: string[]; rows: (string | null)[][] }>();
    let bytes = '';
    for (const table of manifest.tables) {
      const text = await readFile(join(directory, table.file), 'utf8');
      bytes += text;
      out.set(table.name, {
        columns: table.columns.map((column) => column.name),
        rows: text
          .split('\n')
          .filter((line) => line !== '')
          .map(decodeCopyLine),
      });
    }
    return { rows: out, bytes };
  }

  /** The rows of `parts` that are not `tenantId`'s. Empty passes. */
  async function foreignRows(
    parts: Map<string, { columns: string[]; rows: (string | null)[][] }>,
    tenantId: string,
  ): Promise<string[]> {
    const outbox = new Set(
      (
        (
          await owner.db.execute(
            sql`SELECT id::text AS id, aggregate_type || '|' || aggregate_id AS agg FROM outbox_messages WHERE tenant_id = ${tenantId}`,
          )
        ).rows as { id: string; agg: string }[]
      ).flatMap((row) => [row.id, row.agg]),
    );
    const out: string[] = [];
    for (const [table, part] of parts) {
      const at = (name: string) => part.columns.indexOf(name);
      for (const row of part.rows) {
        const own =
          table === 'tenants'
            ? row[at('id')] === tenantId
            : table === 'processed_messages'
              ? outbox.has(row[at('message_id')] ?? '')
              : table === 'aggregate_sequences'
                ? outbox.has(`${row[at('aggregate_type')] ?? ''}|${row[at('aggregate_id')] ?? ''}`)
                : row[at('tenant_id')] === tenantId;
        if (!own) out.push(table);
      }
    }
    return out;
  }

  it('an export of HOSTED_1 holds every one of its tables and no row of another tenant', async () => {
    const directory = join(root, 'export-1');
    await mkdir(directory, { recursive: true });
    const archiveKey = randomBytes(32);
    const manifest = await exportTenant({
      app,
      tenantId: HOSTED_1,
      installationTenantId: SEED_IDS.tenantA,
      directory,
      archiveId: 'export-1',
      archiveKeyId: 'archive-export-1',
      createdAt: new Date(),
      source: { installationId: 'test', release: 'test' },
      sourceCipher: world.api.container.cipher,
      archiveCipher: archiveCipher('archive-export-1', archiveKey),
      migrationsFolder: migrationsFolder(),
    });
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
    const parts = await partsOf(directory);
    // Non-vacuous: the household is there.
    for (const table of [
      'tenants',
      'customers',
      'orders',
      'wallet_entries',
      'bot_instances',
      'miniapp_appearances',
      'tickets',
    ]) {
      expect(parts.rows.get(table)?.rows.length ?? 0, table).toBeGreaterThan(0);
    }
    expect(manifest.secrets.perPurpose['bot_instance.token']).toBe(1);
    expect(manifest.notExported.map((entry) => entry.name)).toContain('admin_sessions');
    expect(manifest.host.botUsername).toBe('hosted_one_bot');
    // The proof: not one row of another tenant, by tenant_id and by the three joins…
    expect(await foreignRows(parts.rows, HOSTED_1)).toEqual([]);
    // …and not one marker of another tenant anywhere in the bytes.
    expect(parts.bytes).toContain('zqhostedoneq');
    expect(parts.bytes).not.toContain(MARKERS.PRIMARY);
    expect(parts.bytes).not.toContain(MARKERS.HOSTED_2);
    // No secret of this server travels: the stored token is under the archive key only.
    const token = parts.rows.get('bot_instances');
    const keyIdAt = token?.columns.indexOf('token_key_id') ?? -1;
    expect(token?.rows.map((row) => row[keyIdAt])).toEqual(['archive-export-1']);

    // Falsified: the same detector flags a part that carries another tenant's row.
    const forged = new Map(parts.rows);
    const customers = parts.rows.get('customers');
    if (customers === undefined) throw new Error('no customers part');
    const tenantAt = customers.columns.indexOf('tenant_id');
    forged.set('customers', {
      columns: customers.columns,
      rows: [...customers.rows, customers.rows[0]!.map((v, i) => (i === tenantAt ? HOSTED_2 : v))],
    });
    expect(await foreignRows(forged, HOSTED_1)).toEqual(['customers']);
  });

  it('retains tenant job rows without exporting live support payment, dispatch or image proofs', async () => {
    const id = uuidv7Like();
    paymentProofJobId = id;
    const marker = JSON.stringify({ synthetic: 'archive-live-payment-claim' });
    const dispatchToken = uuidv7Like();
    const seed = await owner.db.execute(sql`
      INSERT INTO support_ai_ticket_jobs (
        id, tenant_id, ticket_id, trigger_message_id, idempotency_key, due_at,
        payment_choice, payment_dispatch_proof, dispatch_claim_token
      )
      SELECT ${id}, t.tenant_id, t.id, m.id, ${id}, now(), ${marker}::jsonb, ${marker}::jsonb, ${dispatchToken}
      FROM tickets t
      JOIN ticket_messages m ON m.tenant_id = t.tenant_id AND m.ticket_id = t.id
      WHERE t.tenant_id = ${HOSTED_1}
      LIMIT 1
      RETURNING id
    `);
    expect(seed.rows).toEqual([{ id }]);
    imageProofJobId = uuidv7Like();
    legacyImageJobId = uuidv7Like();
    const businessId = uuidv7Like();
    const connectionId = uuidv7Like();
    const photoId = uuidv7Like();
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO telegram_business_connections (id, tenant_id, bot_instance_id, connection_id,
          owner_telegram_user_id, owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
        VALUES (${connectionId}, ${HOSTED_1}, ${world.tenants.HOSTED_1.botId}, ${connectionId},
          '501001', '501001', true, ARRAY['can_reply'], now(), now())
      `);
      await tx.execute(sql`
        INSERT INTO business_conversations (id, tenant_id, bot_instance_id, owner_telegram_user_id,
          chat_id, connection_row_id, peer_telegram_user_id, control_epoch, customer_id)
        SELECT ${businessId}, ${HOSTED_1}, ${world.tenants.HOSTED_1.botId}, '501001',
          c.telegram_user_id, ${connectionId}, c.telegram_user_id, 1, c.id
        FROM customers c WHERE c.tenant_id = ${HOSTED_1} ORDER BY id LIMIT 1
      `);
      await tx.execute(sql`
        INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id,
          origin, kind, sent_at, photo_file_id, photo_file_unique_id)
        VALUES (${photoId}, ${HOSTED_1}, ${businessId}, 1, 'INBOUND', 'PHOTO', now(),
          'synthetic-photo', 'synthetic-photo-unique')
      `);
      await tx.execute(sql`
        INSERT INTO support_ai_image_attempts (tenant_id, message_id, control_epoch, attempts)
        VALUES (${HOSTED_1}, ${photoId}, 1, 2)
      `);
      await tx.execute(sql`
        INSERT INTO support_ai_jobs (id, tenant_id, kind, conversation_id, idempotency_key, due_at, state,
          trigger_telegram_message_id, trigger_content_version, control_epoch, image_source_versions)
        SELECT variants.id, b.tenant_id, 'AUTO_DECISION', b.id, variants.id::text, now(), variants.state,
          variants.telegram_id, 1, 1, CASE WHEN variants.telegram_id = 1 THEN
            jsonb_build_object('customerId', b.customer_id, 'controlEpoch', 1, 'configVersion', 1,
              'sources', jsonb_build_array(jsonb_build_object('messageId', ${photoId}::uuid, 'contentVersion', 1))) END
        FROM business_conversations b
        CROSS JOIN (VALUES (${imageProofJobId}::uuid, 1, 'QUEUED'), (${legacyImageJobId}::uuid, 2, 'DISCARDED')) AS variants(id, telegram_id, state)
        WHERE b.id = ${businessId}
      `);
    });
    await owner.db.execute(sql`
      INSERT INTO support_ai_runs (id, tenant_id, ticket_job_id, operation, provider, model,
        attempt_index, latency_ms, channel, est_cost_micros, price_id, outcome)
      VALUES (${uuidv7Like()}, ${HOSTED_1}, ${paymentProofJobId}, 'AUTO_DECISION', 'OPENAI',
        'synthetic-ticket-estimate', 0, 10, 'TICKET', 17, ${uuidv7Like()}, 'OK')
    `);
    const directory = join(root, 'export-volatile');
    await mkdir(directory, { recursive: true });
    const manifest = await exportTenant({
      app,
      tenantId: HOSTED_1,
      installationTenantId: SEED_IDS.tenantA,
      directory,
      archiveId: 'export-volatile',
      archiveKeyId: 'archive-volatile',
      createdAt: new Date(),
      source: { installationId: 'test', release: 'test' },
      sourceCipher: world.api.container.cipher,
      archiveCipher: archiveCipher('archive-volatile', randomBytes(32)),
      migrationsFolder: migrationsFolder(),
    });
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
    const parts = await partsOf(directory);
    const table = parts.rows.get('support_ai_ticket_jobs');
    const row = table?.rows.find((one) => one[table.columns.indexOf('id')] === id);
    if (table === undefined || row === undefined)
      throw new Error('Synthetic job was missing from the export.');
    expect(row[table.columns.indexOf('payment_choice')]).toBeNull();
    expect(row[table.columns.indexOf('dispatch_claim_token')]).toBeNull();
    const projectedProof = row[table.columns.indexOf('payment_dispatch_proof')];
    expect(projectedProof).toBe('null');
    expect(readPaymentDispatchProof(JSON.parse(projectedProof!), false)).toEqual({
      kind: 'INVALID',
    });
    expect(parts.bytes).not.toContain('archive-live-payment-claim');
    expect(parts.bytes).not.toContain(dispatchToken);
    const unchanged = await owner.db.execute(sql`
      SELECT payment_choice::text AS proof, dispatch_claim_token
      FROM support_ai_ticket_jobs WHERE id = ${id}
    `);
    expect(unchanged.rows[0]?.['proof']).toContain('archive-live-payment-claim');
    expect(unchanged.rows[0]?.['dispatch_claim_token']).toBe(dispatchToken);
    const businessJobs = parts.rows.get('support_ai_jobs');
    expect(businessJobs?.rows).toHaveLength(2);
    const columns = businessJobs!.columns;
    const exportedProof = (jobId: string) =>
      businessJobs!.rows.find((job) => job[columns.indexOf('id')] === jobId)?.[
        columns.indexOf('image_source_versions')
      ];
    expect(exportedProof(imageProofJobId)).toBe('null');
    expect(exportedProof(legacyImageJobId)).toBeNull();
    expect(parts.rows.has('support_ai_image_attempts')).toBe(false);
    expect(manifest.notExported).toContainEqual({
      name: 'support_ai_image_attempts',
      rows: 1,
      reason: expect.any(String),
    });
    expect(
      (
        await owner.db.execute(sql`
        SELECT attempts FROM support_ai_image_attempts WHERE tenant_id = ${HOSTED_1} AND message_id = ${photoId}
      `)
      ).rows,
    ).toEqual([{ attempts: 2 }]);
  });

  it('refuses an export on a connection that bypasses row-level security', async () => {
    const directory = join(root, 'export-owner');
    await expect(
      exportTenant({
        app: owner,
        tenantId: HOSTED_1,
        installationTenantId: SEED_IDS.tenantA,
        directory,
        archiveId: 'export-owner',
        archiveKeyId: 'archive-export-owner',
        createdAt: new Date(),
        source: { installationId: 'test', release: 'test' },
        sourceCipher: world.api.container.cipher,
        archiveCipher: archiveCipher('archive-export-owner', randomBytes(32)),
        migrationsFolder: migrationsFolder(),
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.RLS_BYPASSED });
    // And a tenant that is not hosted here (the installation itself) is refused.
    await expect(
      exportTenant({
        app,
        tenantId: SEED_IDS.tenantA,
        installationTenantId: SEED_IDS.tenantA,
        directory,
        archiveId: 'export-primary',
        archiveKeyId: 'archive-export-primary',
        createdAt: new Date(),
        source: { installationId: 'test', release: 'test' },
        sourceCipher: world.api.container.cipher,
        archiveCipher: archiveCipher('archive-export-primary', randomBytes(32)),
        migrationsFolder: migrationsFolder(),
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.NOT_HOSTED });
  });

  it('lets the older archiver omit only the reviewed future Support AI catalog tables', async () => {
    const directory = join(root, 'archive-read-before-write');
    const marker = 'synthetic-private-screen-description';
    const archiveKey = randomBytes(32);
    const exportAt = (path: string) =>
      exportTenant({
        app,
        tenantId: HOSTED_1,
        installationTenantId: SEED_IDS.tenantA,
        directory: path,
        archiveId: 'archive-read-before-write',
        archiveKeyId: 'archive-read-before-write',
        createdAt: new Date(),
        source: { installationId: 'test', release: 'test' },
        sourceCipher: world.api.container.cipher,
        archiveCipher: archiveCipher('archive-read-before-write', archiveKey),
        migrationsFolder: migrationsFolder(),
      });
    await mkdir(directory, { recursive: true });
    const alreadyMigrated = (await readCatalogue(owner.db)).has('support_ai_image_notes');
    const fixtures: { connectionId: string; conversationId: string; messageId: string }[] = [];
    if (!alreadyMigrated) {
      await owner.db.execute(sql`
        CREATE TABLE support_ai_image_notes (tenant_id uuid NOT NULL, note text NOT NULL);
        ALTER TABLE support_ai_image_notes ENABLE ROW LEVEL SECURITY;
        CREATE POLICY test_image_note_tenant ON support_ai_image_notes
          USING (tenant_id = (SELECT nexa_current_tenant_id()));
      `);
    }
    try {
      if (alreadyMigrated) {
        for (const [slot, label] of (['HOSTED_1', 'HOSTED_2'] as const).entries()) {
          const { botId, tenantId } = world.tenants[label];
          const { connectionId, conversationId, messageId } = {
            connectionId: uuidv7Like(),
            conversationId: uuidv7Like(),
            messageId: uuidv7Like(),
          };
          fixtures.push({ connectionId, conversationId, messageId });
          const peer = String(77330001 + slot);
          await owner.db.transaction(async (tx) => {
            await tx.execute(sql`
              INSERT INTO telegram_business_connections (id, tenant_id, bot_instance_id, connection_id,
                owner_telegram_user_id, owner_user_chat_id, is_enabled, rights, connected_at, last_confirmed_at)
              VALUES (${connectionId}, ${tenantId}, ${botId}, ${connectionId}, '501001', '501001',
                true, ARRAY['can_reply'], now(), now())
            `);
            await tx.execute(sql`
              INSERT INTO business_conversations (id, tenant_id, bot_instance_id, owner_telegram_user_id,
                chat_id, connection_row_id, peer_telegram_user_id, control_epoch)
              VALUES (${conversationId}, ${tenantId}, ${botId}, '501001', ${peer}, ${connectionId}, ${peer}, 1)
            `);
            await tx.execute(sql`
              INSERT INTO business_messages (id, tenant_id, conversation_id, telegram_message_id,
                origin, kind, sent_at, photo_file_id, photo_file_unique_id)
              VALUES (${messageId}, ${tenantId}, ${conversationId}, 1, 'INBOUND', 'PHOTO', now(),
                'synthetic-photo', 'synthetic-photo-unique')
            `);
            await tx.execute(sql`
              INSERT INTO support_ai_image_notes (tenant_id, message_id, content_version, note, provider, model, created_at)
              VALUES (${tenantId}, ${messageId}, 1, ${slot === 0 ? marker : 'synthetic-other-tenant'},
                'OPENAI', 'synthetic-model', now())
            `);
          });
        }
      } else {
        await owner.db.execute(sql`
          INSERT INTO support_ai_image_notes (tenant_id, note)
          VALUES (${HOSTED_1}, ${marker}), (${HOSTED_2}, 'synthetic-other-tenant')
        `);
      }
      const manifest = await exportAt(directory);
      expect(manifest.tables.some((table) => table.name === 'support_ai_image_notes')).toBe(false);
      expect(manifest.notExported).toContainEqual({
        name: 'support_ai_image_notes',
        rows: 1,
        reason: expect.any(String),
      });
      await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
      expect((await readdir(join(directory, 'data'))).map((name) => `data/${name}`).sort()).toEqual(
        manifest.tables.map((table) => table.file).sort(),
      );
      expect((await partsOf(directory)).bytes).not.toContain(marker);

      const unknownDirectory = join(root, 'archive-unknown-table');
      await mkdir(unknownDirectory, { recursive: true });
      await owner.db.execute(
        sql`CREATE TABLE support_ai_unclassified_fixture (tenant_id uuid NOT NULL)`,
      );
      try {
        await expect(exportAt(unknownDirectory)).rejects.toMatchObject({
          code: TENANT_ARCHIVE_ERROR_CODES.UNCLASSIFIED_TABLE,
        });
      } finally {
        await owner.db.execute(sql`DROP TABLE support_ai_unclassified_fixture`);
      }
    } finally {
      if (alreadyMigrated) {
        for (const { connectionId, conversationId, messageId } of fixtures) {
          await owner.db.execute(sql`DELETE FROM business_messages WHERE id = ${messageId}`);
          await owner.db.execute(
            sql`DELETE FROM business_conversations WHERE id = ${conversationId}`,
          );
          await owner.db.execute(
            sql`DELETE FROM telegram_business_connections WHERE id = ${connectionId}`,
          );
        }
      } else {
        await owner.db.execute(sql`DROP TABLE support_ai_image_notes`);
      }
    }
  });

  it('runs the six stages through the queue: DELIVER only after a VERIFY_RESTORE that passed', async () => {
    const runs = new DrizzleBackupRunRepository(world.api.container.database.db);
    const gate = new HeavyJobGate({
      repository: new DrizzleHeavyJobQueueRepository(world.api.container.database.db),
      limits: { numberOf: async () => 1 },
      probe: { memory: async () => ({ hostAvailableBytes: null, containerHeadroomBytes: null }) },
      ownerOpsLog: { record: async () => undefined },
      clock,
      ids,
      installationTenantId: () => SEED_IDS.tenantA,
    } as never);
    const logger = { info: () => undefined, error: () => undefined };
    const service = (over: Partial<PostgresTenantArchiveEngine> = {}) =>
      new TenantArchiveService({
        runs,
        engine: Object.assign(Object.create(engine) as PostgresTenantArchiveEngine, over),
        heavyJobs: gate,
        clock,
        ids,
        leaseOwner: 'test',
        queue: {
          pollMs: 10,
          maxWaitMs: 5_000,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        },
        logger,
      });
    const done = await service().run({ tenantId: HOSTED_1, trigger: 'MANUAL', password: PASSWORD });
    expect(done.kind).toBe('COMPLETED');
    if (done.kind !== 'COMPLETED') return;
    expect(done.run.state).toBe('SUCCEEDED');
    expect(done.run.verifiedAt).not.toBeNull();
    expect(done.run.subjectTenantId).toBe(HOSTED_1);
    expect(done.run.archiveFormat).toBe('SEVEN_ZIP');
    // Not the owner's backup: his "last good backup" does not see it.
    expect(await runs.latestVerified()).toBeNull();
    // The archive stays, verified, under hosted/<tenant>/<run>/; the plaintext is gone.
    const directory = join(root, 'hosted', HOSTED_1, done.run.id);
    expect((await readdir(directory)).sort()).toEqual(['archive.7z']);
    archivePath = join(root, 'kept.7z');
    await copyFile(join(directory, 'archive.7z'), archivePath);
    // Through the queue: the ticket is DONE.
    const tickets = (
      await owner.db.execute(
        sql`SELECT kind, state FROM heavy_job_tickets WHERE tenant_id = ${HOSTED_1}`,
      )
    ).rows as { kind: string; state: string }[];
    expect(tickets).toContainEqual({ kind: 'BACKUP', state: 'DONE' });

    // Falsified: a verification that fails leaves the run FAILED at VERIFY_RESTORE, never
    // DELIVER, and takes the unproven archive with it.
    const failed = await service({
      verify: async () => {
        throw Object.assign(new Error('scratch mismatch'), {
          code: 'tenant_archive.verification_failed',
        });
      },
    }).run({ tenantId: HOSTED_1, trigger: 'MANUAL', password: PASSWORD });
    if (failed.kind !== 'COMPLETED') throw new Error('not completed');
    expect(failed.run.state).toBe('FAILED');
    expect(failed.run.stage).toBe('VERIFY_RESTORE');
    expect(failed.run.verifiedAt).toBeNull();
    await expect(readdir(join(root, 'hosted', HOSTED_1, failed.run.id))).rejects.toThrow();
  }, 300_000);

  it('the verification catches a flipped byte and a wrong password', async () => {
    const directory = await mkdtemp(join(root, 'verify-'));
    await expect(
      engine.verify({
        archivePath,
        password: 'not-the-password',
        directory,
        expectedManifestSha256: '0'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.BACKUP_ARCHIVE_AUTH_FAILED });
    // A part changed after the manifest was written: re-seal the changed plaintext, verify.
    const ws = await engine.workspace(HOSTED_2, uuidv7Like());
    const dumped = await engine.dump({
      tenantId: HOSTED_2,
      directory: ws.plainDirectory,
      archiveId: 'flip',
      createdAt: new Date(),
      password: PASSWORD,
    });
    const part = dumped.manifest.tables.find((table) => table.name === 'customers');
    if (part === undefined) throw new Error('no customers part');
    const path = join(ws.plainDirectory, part.file);
    const text = await readFile(path, 'utf8');
    await writeFile(path, text.replace('zqhostedtwoq', 'zqhostedtwoX'));
    await engine.seal({
      directory: ws.plainDirectory,
      archivePath: ws.archivePath,
      password: PASSWORD,
    });
    await expect(
      engine.verify({
        archivePath: ws.archivePath,
        password: PASSWORD,
        directory: ws.verifyDirectory,
        expectedManifestSha256: dumped.manifestSha256,
      }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.BACKUP_CHECKSUM_MISMATCH });
    await ws.discardAll();
  }, 300_000);

  function targetEngine(folder?: string): PostgresTenantArchiveEngine {
    return engineFor({
      app: target.app,
      ownerUrl: urlFor(targetName),
      root,
      cipher: target.cipher,
      installationTenantId: SEED_IDS.tenantA,
      ...(folder === undefined ? {} : { folder }),
    });
  }

  function restoreService(
    on: PostgresTenantArchiveEngine,
    handle: DatabaseHandle,
  ): TenantRestoreService {
    return new TenantRestoreService({
      engine: on,
      requests: new DrizzleTenantRestoreRepository(handle.db),
      heavyJobs: {
        runWhenAdmitted: async (_kind, _tenant, job) => ({ ran: true, result: await job() }),
      },
      clock,
      ids,
      leaseOwner: 'test',
      queue: { pollMs: 10, maxWaitMs: 1_000, sleep: async () => undefined },
    });
  }

  async function digestsOf(
    handle: DatabaseHandle,
    tenantId: string,
    cipher: SecretCipher,
  ): Promise<Record<string, string>> {
    return handle.db.transaction(async (tx) => {
      const catalogue = await readCatalogue(tx);
      const order = (await tenantLoadOrder(tx, catalogue)).filter((table) => table !== 'tenants');
      return canonicalDigests(tx, catalogue, order, tenantId, cipher);
    });
  }

  it('export → fresh install → restore: identical counts and checksums, secrets under the target key, no other tenant touched', async () => {
    const before = await digestsOf(target.owner, SEED_IDS.tenantA, target.cipher);
    const service = restoreService(targetEngine(), target.app);
    const dry = await service.restore({
      installationTenantId: SEED_IDS.tenantA,
      actorAdminId: target.actor,
      archivePath,
      password: PASSWORD,
      directory: join(root, 'restore-dry'),
      mode: 'NEW',
    });
    if (dry === null) throw new Error('not admitted');
    expect(dry.summary.head).toBe('EQUAL');
    // The dry run wrote nothing to the live database.
    expect(
      (
        (
          await target.owner.db.execute(
            sql`SELECT count(*)::int AS n FROM tenants WHERE id = ${HOSTED_1}`,
          )
        ).rows[0] as { n: number }
      ).n,
    ).toBe(0);
    const applied = await service.restore({
      installationTenantId: SEED_IDS.tenantA,
      actorAdminId: target.actor,
      archivePath,
      password: PASSWORD,
      directory: join(root, 'restore-apply'),
      mode: 'NEW',
      confirmRequestId: dry.requestId,
    });
    expect(applied?.summary.counts).toEqual(dry.summary.counts);

    // Identical row counts and canonical checksums, table by table.
    const source = await digestsOf(owner, HOSTED_1, world.api.container.cipher);
    const restored = await digestsOf(target.owner, HOSTED_1, target.cipher);
    // The exported support job deliberately discards live choice authority. Verify its
    // portable digest independently of the unredacted source, and keep the original
    // source digests as the stronger oracle for every other table.
    const opened = await openTenantArchive({
      archivePath,
      password: PASSWORD,
      directory: join(root, 'restore-verify-proofs'),
      sevenZip: SEVEN_ZIP,
      limits: {
        maxExtractedBytes: 64 * 1024 * 1024,
        headroomBytes: 0,
        freeBytes: async () => null,
      },
    });
    const archiveDigests = await archiveCanonicalDigests(
      opened,
      expectedMigrations(migrationsFolder()),
    );
    expect(archiveDigests.support_ai_ticket_jobs).toMatch(/^1:[a-f0-9]{64}$/u);
    expect(restored).toEqual({
      ...source,
      support_ai_ticket_jobs: archiveDigests.support_ai_ticket_jobs,
      support_ai_jobs: archiveDigests.support_ai_jobs,
    });
    const appearance = await target.owner.db.execute(sql`
      SELECT a.design, a.images, a.banner_image AS "bannerImage"
      FROM miniapp_appearances a JOIN bot_instances b
        ON b.tenant_id = a.tenant_id AND b.id = a.bot_instance_id
      WHERE a.tenant_id = ${HOSTED_1} AND b.username = 'hosted_one_bot'
    `);
    expect(appearance.rows).toEqual([
      { design: appearanceDesign, images: appearanceImages, bannerImage: appearanceImage },
    ]);
    const proof = await target.owner.db.execute(sql`
      SELECT payment_choice IS NULL AS "choiceCleared", dispatch_claim_token IS NULL AS "dispatchCleared",
        payment_dispatch_proof IS NULL AS "sqlNull", payment_dispatch_proof::text AS "storedProof"
      FROM support_ai_ticket_jobs WHERE tenant_id = ${HOSTED_1} AND id = ${paymentProofJobId}
    `);
    expect(proof.rows).toEqual([
      { choiceCleared: true, dispatchCleared: true, sqlNull: false, storedProof: 'null' },
    ]);
    expect(
      readPaymentDispatchProof(JSON.parse(String(proof.rows[0]?.['storedProof'])), false),
    ).toEqual({ kind: 'INVALID' });
    expect(
      (
        await target.owner.db.execute(sql`
        SELECT r.est_cost_micros::text AS cost
        FROM support_ai_runs r JOIN support_ai_ticket_jobs j
          ON j.tenant_id = r.tenant_id AND j.id = r.ticket_job_id
        WHERE j.tenant_id = ${HOSTED_1} AND j.id = ${paymentProofJobId}
      `)
      ).rows,
    ).toEqual([{ cost: '17' }]);
    const imageProofs = await target.owner.db.execute(sql`
      SELECT id, image_source_versions IS NULL AS "sqlNull", image_source_versions::text AS proof
      FROM support_ai_jobs WHERE tenant_id = ${HOSTED_1} AND id IN (${imageProofJobId}, ${legacyImageJobId})
    `);
    expect(imageProofs.rows).toEqual(
      expect.arrayContaining([
        { id: imageProofJobId, sqlNull: false, proof: 'null' },
        { id: legacyImageJobId, sqlNull: true, proof: null },
      ]),
    );
    // The photo row may travel with its transcript while the native ingress
    // evidence stays installation-local. Restored media cannot be attached.
    const restoredMedia = await target.owner.db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM business_messages WHERE tenant_id = ${HOSTED_1} AND kind = 'PHOTO') AS photos,
        (SELECT count(*)::int FROM support_ai_image_attempts WHERE tenant_id = ${HOSTED_1}) AS provenance
    `);
    expect(restoredMedia.rows).toEqual([{ photos: 1, provenance: 0 }]);
    expect(
      (
        await target.owner.db.execute(sql`
        SELECT t.updated_at = h.created_at AS watermarked
        FROM tenants t JOIN hosted_bots h ON h.hosted_tenant_id = t.id
        WHERE t.id = ${HOSTED_1} AND h.tenant_id = ${SEED_IDS.tenantA}
      `)
      ).rows,
    ).toEqual([{ watermarked: true }]);
    // The source's unpublished messages (the suite runs no relay, so there are some) land
    // EXHAUSTED here, with the restore's reason: the target's relay never sends them.
    const pending = (
      (
        await owner.db.execute(
          sql`SELECT count(*)::int AS n FROM outbox_messages WHERE tenant_id = ${HOSTED_1} AND published_at IS NULL`,
        )
      ).rows[0] as { n: number }
    ).n;
    expect(pending).toBeGreaterThan(0);
    const relayable = (
      await target.owner.db.execute(sql`
      SELECT count(*) FILTER (WHERE exhausted_at IS NULL)::int AS live,
             count(*) FILTER (WHERE last_error = 'tenant_archive.restored_not_relayed')::int AS held
        FROM outbox_messages WHERE tenant_id = ${HOSTED_1} AND published_at IS NULL`)
    ).rows[0];
    expect(relayable).toEqual({ live: 0, held: pending });
    expect(Object.keys(source).length).toBeGreaterThan(20);
    // The secret reads under the TARGET's key, and names it.
    const bot = (
      await target.owner.db.execute(
        sql`SELECT id, token_ciphertext, token_key_id FROM bot_instances WHERE tenant_id = ${HOSTED_1}`,
      )
    ).rows[0] as { id: string; token_ciphertext: string; token_key_id: string };
    expect(bot.token_key_id).toBe('target-key');
    const original = (
      await owner.db.execute(
        sql`SELECT token_ciphertext, token_key_id FROM bot_instances WHERE id = ${bot.id}`,
      )
    ).rows[0] as { token_ciphertext: string; token_key_id: string };
    const context = {
      purpose: 'bot_instance.token' as const,
      tenantId: HOSTED_1,
      entityId: bot.id,
    };
    expect(
      target.cipher.decrypt({ ciphertext: bot.token_ciphertext, keyId: bot.token_key_id }, context),
    ).toBe(
      world.api.container.cipher.decrypt(
        { ciphertext: original.token_ciphertext, keyId: original.token_key_id },
        context,
      ),
    );
    // A new HOSTED child of the target, stopped, with the register SUSPENDED and no marks.
    const tenant = (
      await target.owner.db.execute(
        sql`SELECT kind, parent_tenant_id, status FROM tenants WHERE id = ${HOSTED_1}`,
      )
    ).rows[0];
    expect(tenant).toEqual({
      kind: 'HOSTED',
      parent_tenant_id: SEED_IDS.tenantA,
      status: 'STOPPED',
    });
    const register = (
      await target.owner.db.execute(
        sql`SELECT b.state, a.dns_verified_at, a.webhook_registered_at FROM hosted_bots b
            JOIN hosted_bot_activations a USING (tenant_id, hosted_tenant_id)
           WHERE b.hosted_tenant_id = ${HOSTED_1}`,
      )
    ).rows[0];
    expect(register).toEqual({
      state: 'SUSPENDED',
      dns_verified_at: null,
      webhook_registered_at: null,
    });
    // The target's own tenant is unchanged, table by table.
    expect(await digestsOf(target.owner, SEED_IDS.tenantA, target.cipher)).toEqual(before);
    const request = (
      await target.owner.db.execute(
        sql`SELECT state, stage, confirmed_at IS NOT NULL AS confirmed FROM tenant_restores WHERE id = ${dry.requestId}`,
      )
    ).rows[0];
    expect(request).toEqual({ state: 'SUCCEEDED', stage: 'DONE', confirmed: true });
  }, 600_000);

  it('refuses the same tenant twice, never merging; a replace needs the PRE_REPLACE archive', async () => {
    const service = restoreService(targetEngine(), target.app);
    await expect(
      service.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath,
        password: PASSWORD,
        directory: join(root, 'restore-dup'),
        mode: 'NEW',
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.TENANT_EXISTS });
    // On the source install, where it still lives, likewise.
    const sourceService = restoreService(engine, app);
    const actor = world.tenants.PRIMARY.owner.id;
    await expect(
      sourceService.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: actor,
        archivePath,
        password: PASSWORD,
        directory: join(root, 'restore-dup-source'),
        mode: 'NEW',
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.TENANT_EXISTS });
    await expect(
      service.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath,
        password: PASSWORD,
        directory: join(root, 'restore-replace'),
        mode: 'REPLACE',
      }),
      // This service is not wired to take the PRE_REPLACE archive: replace refuses outright
      // (the replace itself is proven in tenant-replace.test.ts).
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.PRE_REPLACE_FAILED });
  }, 600_000);

  /**
   * Security review of PR-1: an archive is only as trustworthy as whoever holds its password.
   * HOSTED_2's archive, opened and re-sealed with chosen edits (the manifest's own SHA-256 per
   * part recomputed, as a forger would): the edits must not reach the register, the tenant's
   * kind, a shared sequence, or the disk.
   */
  async function crafted(
    edit: (directory: string, manifest: Record<string, any>) => Promise<void>,
  ): Promise<string> {
    const ws = await engine.workspace(HOSTED_2, uuidv7Like());
    await engine.dump({
      tenantId: HOSTED_2,
      directory: ws.plainDirectory,
      archiveId: `crafted-${randomBytes(3).toString('hex')}`,
      createdAt: new Date(),
      password: PASSWORD,
    });
    const manifestPath = join(ws.plainDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, any>;
    await edit(ws.plainDirectory, manifest);
    for (const table of manifest.tables as { file: string; bytes: number; sha256: string }[]) {
      const bytes = await readFile(join(ws.plainDirectory, table.file));
      table.bytes = bytes.length;
      table.sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    await writeFile(manifestPath, JSON.stringify(manifest));
    await engine.seal({
      directory: ws.plainDirectory,
      archivePath: ws.archivePath,
      password: PASSWORD,
    });
    const out = join(root, `crafted-${randomBytes(3).toString('hex')}.7z`);
    await copyFile(ws.archivePath, out);
    await ws.discardAll();
    return out;
  }

  /** Rewrites one column of one table's part. */
  async function rewrite(
    directory: string,
    manifest: Record<string, any>,
    table: string,
    column: string,
    value: string,
  ): Promise<void> {
    const part = (
      manifest.tables as { name: string; file: string; columns: { name: string }[] }[]
    ).find((t) => t.name === table);
    if (part === undefined) throw new Error(`no ${table} part`);
    const at = part.columns.findIndex((c) => c.name === column);
    const path = join(directory, part.file);
    const lines = (await readFile(path, 'utf8')).split('\n').filter((line) => line !== '');
    await writeFile(
      path,
      lines
        .map((line) =>
          line
            .split('\t')
            .map((v, i) => (i === at ? value : v))
            .join('\t'),
        )
        .join('\n') + '\n',
    );
  }

  async function dryThenApply(path: string, on = targetEngine()) {
    const service = restoreService(on, target.app);
    const dry = await service.restore({
      installationTenantId: SEED_IDS.tenantA,
      actorAdminId: target.actor,
      archivePath: path,
      password: PASSWORD,
      directory: join(root, `dry-${randomBytes(3).toString('hex')}`),
      mode: 'NEW',
    });
    if (dry === null) throw new Error('not admitted');
    return service.restore({
      installationTenantId: SEED_IDS.tenantA,
      actorAdminId: target.actor,
      archivePath: path,
      password: PASSWORD,
      directory: join(root, `apply-${randomBytes(3).toString('hex')}`),
      mode: 'NEW',
      confirmRequestId: dry.requestId,
    });
  }

  it('a crafted archive cannot exhaust a shared sequence, name a foreign owner, or overrun the disk', async () => {
    const tenantRows = async () =>
      (
        (
          await target.owner.db.execute(
            sql`SELECT count(*)::int AS n FROM tenants WHERE id = ${HOSTED_2}`,
          )
        ).rows[0] as { n: number }
      ).n;
    // A ticket numbered near the end of the shared integer sequence: refused, rolled back.
    const huge = await crafted((dir, m) => rewrite(dir, m, 'tickets', 'number', '2147483000'));
    await expect(dryThenApply(huge)).rejects.toMatchObject({
      code: TENANT_ARCHIVE_ERROR_CODES.VERIFICATION_FAILED,
    });
    expect(await tenantRows()).toBe(0);
    // An owner who is not an admin of the archived tenant: refused in the dry run.
    const foreign = await crafted(async (_dir, m) => {
      m.host.ownerAdminId = target.actor;
    });
    await expect(dryThenApply(foreign)).rejects.toMatchObject({
      code: TENANT_ARCHIVE_ERROR_CODES.VERIFICATION_FAILED,
    });
    // More data than this installation opens: refused before anything is extracted.
    const small = engineFor({
      app: target.app,
      ownerUrl: urlFor(targetName),
      root,
      cipher: target.cipher,
      installationTenantId: SEED_IDS.tenantA,
      maxExtractedBytes: 16,
    });
    await expect(dryThenApply(archivePath, small)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.BACKUP_ARCHIVE_MALFORMED,
    });
    expect(await tenantRows()).toBe(0);
    // The refusal came AFTER the manifest and key bundle were extracted: the open itself is
    // inside the plaintext cleanup boundary, so nothing of the archive stays on disk.
    const leftover = join(root, 'open-refused');
    await expect(
      restoreService(small, target.app).restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath,
        password: PASSWORD,
        directory: leftover,
        mode: 'NEW',
      }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.BACKUP_ARCHIVE_MALFORMED });
    await expect(readdir(leftover)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 600_000);

  // ---- Security review of PR #447 -------------------------------------------------------

  /** The target's restore request rows, newest first. */
  async function requestRows(): Promise<
    {
      id: string;
      state: string;
      failure_code: string | null;
      failure_message: string | null;
      finished: boolean;
    }[]
  > {
    return (
      await target.owner.db.execute(sql`
        SELECT id, state, failure_code, failure_message, finished_at IS NOT NULL AS finished
          FROM tenant_restores WHERE tenant_id = ${SEED_IDS.tenantA}
         ORDER BY created_at DESC, id DESC`)
    ).rows as never;
  }

  async function hosted2Rows(): Promise<number> {
    return (
      (
        await target.owner.db.execute(
          sql`SELECT count(*)::int AS n FROM tenants WHERE id = ${HOSTED_2}`,
        )
      ).rows[0] as { n: number }
    ).n;
  }

  it('finding 4: a restore on a connection that bypasses row-level security is refused before anything is opened', async () => {
    const asOwner = engineFor({
      app: target.owner,
      ownerUrl: urlFor(targetName),
      root,
      cipher: target.cipher,
      installationTenantId: SEED_IDS.tenantA,
    });
    const before = (await requestRows()).length;
    const directory = join(root, 'restore-as-owner');
    await expect(
      restoreService(asOwner, target.app).restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath,
        password: PASSWORD,
        directory,
        mode: 'NEW',
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.RLS_BYPASSED });
    expect((await requestRows()).length).toBe(before);
    await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 300_000);

  it('finding 1: a failed restore stores neither a row value nor the query parameters on its request', async () => {
    const stray = uuidv7Like();
    const broken = await crafted((dir, m) => rewrite(dir, m, 'tickets', 'bot_instance_id', stray));
    let raw = '';
    await dryThenApply(broken).catch((error: unknown) => {
      raw = error instanceof Error ? error.message : String(error);
    });
    // The thrown error carries the value (it is the caller's to log through redaction)...
    expect(raw).toContain(stray);
    // ...the durable row does not.
    const [row] = await requestRows();
    expect(row?.state).toBe('FAILED');
    expect(row?.failure_message ?? '').not.toContain(stray);
    expect(row?.failure_message ?? '').not.toContain('params:');
    expect(row?.failure_message ?? '').toContain('23503');
    expect(await hosted2Rows()).toBe(0);
  }, 600_000);

  it('finding 5: the confirmation is bound to the bytes the restore reads — a file swapped after it is refused', async () => {
    const verified = await crafted(async () => undefined);
    const other = await crafted(async () => undefined);
    const path = join(root, 'swapped.7z');
    await copyFile(verified, path);
    const repository = new DrizzleTenantRestoreRepository(target.app.db);
    const swapping = Object.assign(Object.create(repository) as DrizzleTenantRestoreRepository, {
      confirm: async (...args: Parameters<DrizzleTenantRestoreRepository['confirm']>) => {
        const confirmed = await repository.confirm(...args);
        // Another archive of the SAME tenant, under the confirmed file's name.
        await copyFile(other, path);
        return confirmed;
      },
    });
    const service = new TenantRestoreService({
      engine: targetEngine(),
      requests: swapping,
      heavyJobs: {
        runWhenAdmitted: async (_kind, _tenant, job) => ({ ran: true, result: await job() }),
      },
      clock,
      ids,
      leaseOwner: 'test',
      queue: { pollMs: 10, maxWaitMs: 1_000, sleep: async () => undefined },
    });
    const dry = await service.restore({
      installationTenantId: SEED_IDS.tenantA,
      actorAdminId: target.actor,
      archivePath: path,
      password: PASSWORD,
      directory: join(root, 'swap-dry'),
      mode: 'NEW',
    });
    if (dry === null) throw new Error('not admitted');
    const applyDirectory = join(root, 'swap-apply');
    await expect(
      service.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath: path,
        password: PASSWORD,
        directory: applyDirectory,
        mode: 'NEW',
        confirmRequestId: dry.requestId,
      }),
    ).rejects.toMatchObject({ code: TENANT_ARCHIVE_ERROR_CODES.VERIFICATION_FAILED });
    expect(await hosted2Rows()).toBe(0);
    expect((await requestRows()).find((row) => row.id === dry.requestId)?.state).toBe('FAILED');
    // The private copy went with the refusal.
    await expect(readdir(applyDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 600_000);

  it('finding 3: a restore whose process died does not hold the slot — the next one fails it, a live one is never taken over', async () => {
    const insertActive = async (id: string, heartbeat: Date) =>
      target.owner.db.execute(sql`
        INSERT INTO tenant_restores (id, tenant_id, hosted_tenant_id, mode, state, stage,
                                     artifact_sha256, requested_by_admin_id, lease_owner,
                                     lease_heartbeat_at, created_at, updated_at)
        VALUES (${id}, ${SEED_IDS.tenantA}, ${HOSTED_2}, 'NEW', 'APPLYING', 'APPLY',
                ${'0'.repeat(64)}, ${target.actor}, 'a-killed-process', ${heartbeat},
                ${heartbeat}, ${heartbeat})`);
    const archive = await crafted(async () => undefined);
    const dryRun = (directory: string) =>
      restoreService(targetEngine(), target.app).restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath: archive,
        password: PASSWORD,
        directory: join(root, directory),
        mode: 'NEW',
      });
    // A live lease (refreshed a minute ago) keeps the slot: the next restore is refused.
    const live = uuidv7Like();
    await insertActive(live, new Date(Date.now() - 60_000));
    // (the single-active index refuses its request row: a unique violation)
    await expect(dryRun('lease-live')).rejects.toMatchObject({ cause: { code: '23505' } });
    expect((await requestRows()).find((row) => row.id === live)?.state).toBe('APPLYING');
    // An hour without a heartbeat: the process is presumed gone, and the row is FAILED.
    await target.owner.db.execute(
      sql`UPDATE tenant_restores SET lease_heartbeat_at = ${new Date(Date.now() - 3_600_000)} WHERE id = ${live}`,
    );
    const dry = await dryRun('lease-stale');
    expect(dry?.summary.hostedTenantId).toBe(HOSTED_2);
    expect((await requestRows()).find((row) => row.id === live)).toMatchObject({
      state: 'FAILED',
      failure_code: TENANT_ARCHIVE_ERROR_CODES.LEASE_EXPIRED,
      finished: true,
    });
    // The VERIFIED dry run holds the slot until the owner confirms it; its expiry is PR-2's
    // (ADR-0039 § As built). Closed here so the next test can restore HOSTED_2.
    await target.owner.db.execute(sql`
      UPDATE tenant_restores SET state = 'FAILED', failure_code = 'test.closed', finished_at = now()
       WHERE id = ${dry?.requestId ?? ''}`);
  }, 600_000);

  it('finding 2: idle tenant scratch databases a killed run left are dropped; a used one, or any other, is not', async () => {
    const tools = new PostgresDatabaseTools({
      databaseUrl: urlFor(targetName),
      dumpTimeoutMs: 60_000,
      restoreTimeoutMs: 60_000,
      migratorEntrypoint: 'unused',
    });
    const abandoned = `nexa_tarc_${randomBytes(8).toString('hex')}`;
    const inUse = `nexa_tarc_${randomBytes(8).toString('hex')}`;
    const lookalike = `nexa_tarc_keep_${randomBytes(4).toString('hex')}`;
    for (const name of [abandoned, inUse, lookalike]) await admin(`CREATE DATABASE "${name}"`);
    const session = new Client({ connectionString: urlFor(inUse) });
    await session.connect();
    const exists = async (name: string) =>
      (
        (
          await owner.db.execute(
            sql`SELECT count(*)::int AS n FROM pg_database WHERE datname = ${name}`,
          )
        ).rows[0] as { n: number }
      ).n === 1;
    try {
      const swept = await tools.dropAbandonedScratchDatabases();
      expect(swept.dropped).toContain(abandoned);
      expect(swept.survived).toContain(inUse);
      expect(await exists(abandoned)).toBe(false);
      expect(await exists(inUse)).toBe(true);
      expect(await exists(lookalike)).toBe(true);
      // The live database and the target are never candidates.
      expect([...swept.dropped, ...swept.survived]).not.toContain(targetName);
    } finally {
      await session.end();
      for (const name of [inUse, lookalike]) {
        await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      }
    }
  }, 120_000);

  it('a crafted archive lands HOSTED, with no expiry and no capacity limits of its own choosing', async () => {
    const forged = await crafted(async (dir, m) => {
      m.host.expiresAt = '2000-01-01T00:00:00.000Z';
      m.host.capacityLimits = [{ resource: 'UPDATE_CONCURRENCY', mode: 'UNLIMITED', value: null }];
      await rewrite(dir, m, 'tenants', 'kind', 'RESELLER_BOT');
    });
    // The target's own installation already wrote messages under the SAME shared aggregates and
    // numbers HOSTED_2's archive carries (a setting key every tenant has): the archive's must be
    // renumbered after the target's counter, never collide with it.
    const shared = (
      await owner.db.execute(sql`
      SELECT aggregate_type, aggregate_id, sequence FROM outbox_messages
       WHERE tenant_id = ${HOSTED_2} AND aggregate_type IN ('Setting', 'FeatureFlag', 'Template', 'System', 'Tenant')`)
    ).rows as { aggregate_type: string; aggregate_id: string; sequence: number }[];
    expect(shared.length).toBeGreaterThan(0);
    for (const message of shared) {
      await target.owner.db.execute(sql`
        INSERT INTO outbox_messages (id, tenant_id, aggregate_type, aggregate_id, sequence, event_type,
                                     payload, actor, correlation_id, occurred_at)
        VALUES (${uuidv7Like()}, ${SEED_IDS.tenantA}, ${message.aggregate_type}, ${message.aggregate_id},
                ${message.sequence}, 'SettingChanged', '{}'::jsonb, '{}'::jsonb, 'collide', now())
        ON CONFLICT DO NOTHING`);
      await target.owner.db.execute(sql`
        INSERT INTO aggregate_sequences (aggregate_type, aggregate_id, last_sequence)
        VALUES (${message.aggregate_type}, ${message.aggregate_id}, ${message.sequence})
        ON CONFLICT (aggregate_type, aggregate_id)
        DO UPDATE SET last_sequence = GREATEST(aggregate_sequences.last_sequence, excluded.last_sequence)`);
    }
    await dryThenApply(forged);
    const renumbered = (
      await target.owner.db.execute(sql`
      SELECT o.sequence, s.last_sequence::text AS last_sequence FROM outbox_messages o
        JOIN aggregate_sequences s USING (aggregate_type, aggregate_id)
       WHERE o.tenant_id = ${HOSTED_2} AND o.aggregate_type IN ('Setting', 'FeatureFlag', 'Template', 'System', 'Tenant')`)
    ).rows as { sequence: number; last_sequence: string }[];
    expect(renumbered.length).toBe(shared.length);
    for (const row of renumbered)
      expect(BigInt(row.sequence) <= BigInt(row.last_sequence)).toBe(true);
    const tenant = (
      await target.owner.db.execute(
        sql`SELECT kind, parent_tenant_id, status FROM tenants WHERE id = ${HOSTED_2}`,
      )
    ).rows[0];
    expect(tenant).toEqual({
      kind: 'HOSTED',
      parent_tenant_id: SEED_IDS.tenantA,
      status: 'STOPPED',
    });
    const register = (
      await target.owner.db.execute(
        sql`SELECT state, expires_at FROM hosted_bots WHERE hosted_tenant_id = ${HOSTED_2}`,
      )
    ).rows[0];
    expect(register).toEqual({ state: 'SUSPENDED', expires_at: null });
    const limits = (
      await target.owner.db.execute(
        sql`SELECT count(*)::int AS n FROM tenant_capacity_limits WHERE tenant_id = ${HOSTED_2}`,
      )
    ).rows[0] as { n: number };
    expect(limits.n).toBe(0);
  }, 600_000);

  it('the schema-version policy: equal, older, newer and diverged heads', () => {
    const expected = expectedMigrations(migrationsFolder());
    const last = expected.at(-1)!;
    const head = (n: number) => {
      const m = expected[n - 1]!;
      return { count: n, lastTag: m.tag, lastHash: m.hash, lastWhen: m.when };
    };
    expect(compareArchiveHead(head(expected.length), expected)).toBe('EQUAL');
    expect(compareArchiveHead(head(expected.length - 2), expected)).toBe('OLDER');
    expect(
      compareArchiveHead({ ...head(expected.length), count: expected.length + 1 }, expected),
    ).toBe('NEWER');
    expect(
      compareArchiveHead({ ...head(expected.length), lastHash: 'f'.repeat(64) }, expected),
    ).toBe('DIVERGED');
    // This head writes the format (0329); a later migration (0330 the restore lease) must not
    // pin the test to being the last one.
    expect(last.tag).toMatch(/^\d{4}_/);
    expect(expected.some((m) => /_tenant_archive$/.test(m.tag))).toBe(true);
  });

  describe('across releases', () => {
    const olderName = `nexa_tarc_older_${randomBytes(4).toString('hex')}`;
    const releasedName = `nexa_tarc_v170_${randomBytes(4).toString('hex')}`;
    const newerName = `nexa_tarc_newer_${randomBytes(4).toString('hex')}`;
    const olderTenant = '01900000-0000-7000-8000-0000000e0001';
    const newerTenant = '01900000-0000-7000-8000-0000000e0002';
    const releasedTenant = '01900000-0000-7000-8000-0000000e0003';
    let newerFolder: string;

    afterAll(async () => {
      for (const name of [olderName, releasedName, newerName]) {
        await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      }
    });

    /** A source install at `folder`'s first `count` migrations, holding one hosted tenant. */
    async function sourceAt(name: string, tenantId: string, count: number, folder: string) {
      await admin(`CREATE DATABASE "${name}"`);
      await migrateScratchTo({
        databaseUrl: urlFor(name),
        liveDatabase: 'never-this',
        folder,
        expected: expectedMigrations(folder),
        count,
        workDirectory: await mkdtemp(join(root, 'mig-')),
      });
      const ownerHandle = createDatabase(urlFor(name), 2);
      await ensureRowLevelSecurity(ownerHandle);
      const cipher = cipherWith('source-key');
      // Separate source installs restore into the same target without remapping IDs.
      const hostedAdmin = uuidv7Like();
      const installationAdmin = uuidv7Like();
      const botId = uuidv7Like();
      const token = cipher.encrypt('123:hosted-token', {
        purpose: 'bot_instance.token',
        tenantId,
        entityId: botId,
      });
      // List only columns that existed on the older schema under test. The current
      // seed references every column in the current Drizzle model, even for defaults.
      await ownerHandle.db.execute(sql`
        INSERT INTO tenants (id, kind, parent_tenant_id, slug, display_name, status)
        VALUES (${SEED_IDS.tenantA}, 'PRIMARY', NULL, 'archive-primary', 'Archive primary', 'ACTIVE'),
               (${tenantId}, 'HOSTED', ${SEED_IDS.tenantA}, ${`older-${name}`}, 'Older hosted', 'ACTIVE')`);
      await ownerHandle.db.execute(sql`
        INSERT INTO admins (id, tenant_id, username, display_name, password_hash, password_updated_at)
        VALUES (${hostedAdmin}, ${tenantId}, ${`h-${name}`}, 'Hosted owner', 'x', now()),
               (${installationAdmin}, ${SEED_IDS.tenantA}, ${`i-${name}`}, 'Installation owner', 'x', now())`);
      await ownerHandle.db.execute(sql`
        INSERT INTO bot_instances (id, tenant_id, username, status, token_ciphertext, token_key_id, telegram_bot_id)
        VALUES (${botId}, ${tenantId}, ${`bot_${name}`.slice(0, 30)}, 'ACTIVE', ${token.ciphertext}, ${token.keyId},
                ${String(7200000000 + count)})`);
      await ownerHandle.db.execute(sql`
        INSERT INTO hosted_bots (tenant_id, hosted_tenant_id, state, owner_admin_id, created_by_admin_id,
                                 created_at, state_changed_at, updated_at)
        VALUES (${SEED_IDS.tenantA}, ${tenantId}, 'ACTIVE', ${hostedAdmin}, ${installationAdmin}, now(), now(), now())`);
      await ownerHandle.db.execute(sql`
        INSERT INTO payment_gateways (tenant_id, provider, status)
        VALUES (${tenantId}, 'TETRAPAY', 'DISABLED')`);
      const credentialId = uuidv7Like();
      const apiKey = cipher.encrypt('synthetic-legacy-gateway-key', {
        purpose: 'payment_gateway.api_key',
        tenantId,
        entityId: credentialId,
      });
      await ownerHandle.db.execute(sql`
        INSERT INTO payment_gateway_credentials (id, tenant_id, provider, api_key_ciphertext,
                                                 api_key_key_id, api_key_set_at)
        VALUES (${credentialId}, ${tenantId}, 'TETRAPAY', ${apiKey.ciphertext}, ${apiKey.keyId}, now())`);
      const appHandle = createDatabase(urlFor(name, 'nexa_app'), 2);
      const sourceEngine = engineFor({
        app: appHandle,
        ownerUrl: urlFor(name),
        root,
        cipher,
        installationTenantId: SEED_IDS.tenantA,
        folder,
      });
      const ws = await sourceEngine.workspace(tenantId, uuidv7Like());
      const dumped = await sourceEngine.dump({
        tenantId,
        directory: ws.plainDirectory,
        archiveId: `arch-${name}`,
        createdAt: new Date(),
        password: PASSWORD,
      });
      await sourceEngine.seal({
        directory: ws.plainDirectory,
        archivePath: ws.archivePath,
        password: PASSWORD,
      });
      await appHandle.close();
      await ownerHandle.close();
      return { archive: ws.archivePath, manifest: dumped.manifest, botId, credentialId };
    }

    it('an archive from an OLDER head restores onto this head, migrated up in scratch', async () => {
      const expected = expectedMigrations(migrationsFolder());
      const tonPaysV2 = expected.findIndex(({ tag }) => tag === '0432_tonpays_v2');
      expect(tonPaysV2).toBeGreaterThan(0);
      const older = await sourceAt(olderName, olderTenant, tonPaysV2, migrationsFolder());
      expect(older.manifest.migrations.count).toBe(tonPaysV2);
      const service = restoreService(targetEngine(), target.app);
      const dry = await service.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath: older.archive,
        password: PASSWORD,
        directory: join(root, 'older-dry'),
        mode: 'NEW',
      });
      expect(dry?.summary.head).toBe('OLDER');
      const applied = await service.restore({
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath: older.archive,
        password: PASSWORD,
        directory: join(root, 'older-apply'),
        mode: 'NEW',
        confirmRequestId: dry!.requestId,
      });
      expect(applied?.summary.counts['bot_instances']).toBe(1);
      expect(applied?.summary.counts['payment_gateways']).toBe(2);
      expect(applied?.summary.counts['payment_gateway_credentials']).toBe(1);
      const gateway = await target.owner.db.execute(sql`
        SELECT tetrapay_environment, tetrapay_webhook_override
        FROM payment_gateways WHERE tenant_id = ${olderTenant} AND provider = 'TETRAPAY'`);
      expect(gateway.rows).toEqual([
        { tetrapay_environment: 'PRODUCTION', tetrapay_webhook_override: false },
      ]);
      const bot = (
        await target.owner.db.execute(
          sql`SELECT id, token_ciphertext, token_key_id FROM bot_instances WHERE tenant_id = ${olderTenant}`,
        )
      ).rows[0] as { id: string; token_ciphertext: string; token_key_id: string };
      expect(
        target.cipher.decrypt(
          { ciphertext: bot.token_ciphertext, keyId: bot.token_key_id },
          { purpose: 'bot_instance.token', tenantId: olderTenant, entityId: bot.id },
        ),
      ).toBe('123:hosted-token');
    }, 600_000);

    it('restores a sealed archive from the v1.7.0 schema without crossing tenant boundaries', async () => {
      const expected = expectedMigrations(migrationsFolder());
      // The tagged migration upgrade suite verifies this prefix against the published journal.
      const released = expected.findIndex(
        ({ tag }) => tag === '0377_support_ai_payment_dispatch_proof',
      );
      expect(released).toBeGreaterThanOrEqual(0);
      const source = await sourceAt(releasedName, releasedTenant, released + 1, migrationsFolder());
      expect(source.manifest.migrations).toMatchObject({
        count: 378,
        lastTag: '0377_support_ai_payment_dispatch_proof',
      });
      const service = restoreService(targetEngine(), target.app);
      const restore = {
        installationTenantId: SEED_IDS.tenantA,
        actorAdminId: target.actor,
        archivePath: source.archive,
        password: PASSWORD,
        mode: 'NEW' as const,
      };
      const dry = await service.restore({ ...restore, directory: join(root, 'v170-dry') });
      expect(dry?.summary.head).toBe('OLDER');
      expect(dry?.summary.counts['bot_instances']).toBe(1);
      const applied = await service.restore({
        ...restore,
        directory: join(root, 'v170-apply'),
        confirmRequestId: dry!.requestId,
      });
      expect(applied?.summary.counts['bot_instances']).toBe(1);
      expect(applied?.summary.counts['payment_gateways']).toBe(2);
      expect(applied?.summary.counts['payment_gateway_credentials']).toBe(1);
      const routes = await target.owner.db.execute(sql`
        SELECT provider, status, rollout_audience
        FROM payment_gateways WHERE tenant_id = ${releasedTenant} ORDER BY provider`);
      expect(routes.rows).toEqual([
        { provider: 'TETRAPAY', status: 'DISABLED', rollout_audience: 'ALL' },
        { provider: 'TONPAYS_V2', status: 'DISABLED', rollout_audience: 'ALL' },
      ]);
      const readBot = (tenantId: string) =>
        withDatabaseScope({ tenantId: tenantId as never, botInstanceId: null }, () =>
          target.app.db.execute(sql`
            SELECT tenant_id FROM bot_instances WHERE id = ${source.botId}
          `),
        );
      expect((await readBot(releasedTenant)).rows).toEqual([{ tenant_id: releasedTenant }]);
      expect((await readBot(olderTenant)).rows).toEqual([]);
      expect((await readBot(SEED_IDS.tenantA)).rows).toEqual([]);
      const [gateway] = (
        await target.owner.db.execute<{
          ciphertext: string;
          key_id: string;
          previous: string | null;
        }>(sql`
          SELECT api_key_ciphertext AS ciphertext, api_key_key_id AS key_id,
                 tonpays_v2_previous_webhook_secret_ciphertext AS previous
          FROM payment_gateway_credentials
          WHERE tenant_id = ${releasedTenant} AND id = ${source.credentialId}`)
      ).rows;
      expect(gateway?.key_id).toBe('target-key');
      expect(gateway?.previous).toBeNull();
      expect(
        target.cipher.decrypt(
          { ciphertext: gateway!.ciphertext, keyId: gateway!.key_id },
          {
            purpose: 'payment_gateway.api_key',
            tenantId: releasedTenant,
            entityId: source.credentialId,
          },
        ),
      ).toBe('synthetic-legacy-gateway-key');

      const opened = await openTenantArchive({
        archivePath: source.archive,
        password: PASSWORD,
        directory: join(root, 'v170-move-verify'),
        sevenZip: SEVEN_ZIP,
        limits: {
          maxExtractedBytes: 64 * 1024 * 1024,
          headroomBytes: 0,
          freeBytes: async () => null,
        },
      });
      try {
        const archived = await archiveCanonicalDigests(opened, expected);
        const live = () => liveTenantDigest(target.app, opened.manifest, target.cipher, expected);
        const before = await live();
        expect(before.digests.payment_gateways).toBe(archived.payment_gateways);
        expect(before.digests.payment_gateway_credentials).toBe(
          archived.payment_gateway_credentials,
        );

        const setStatus = (status: 'ACTIVE' | 'DISABLED') =>
          withDatabaseScope({ tenantId: releasedTenant as never, botInstanceId: null }, () =>
            target.app.db.execute(sql`
              UPDATE payment_gateways SET status = ${status}
              WHERE tenant_id = ${releasedTenant} AND provider = 'TONPAYS_V2' RETURNING status`),
          );
        try {
          expect((await setStatus('ACTIVE')).rows).toEqual([{ status: 'ACTIVE' }]);
          expect((await live()).digests.payment_gateways).toMatch(/^2:[a-f0-9]{64}$/u);
        } finally {
          await setStatus('DISABLED');
        }
      } finally {
        opened.keyMaterial.fill(0);
      }
    }, 600_000);

    it('an archive from a NEWER head is refused: «اول نکسای مقصد را به‌روز کنید»', async () => {
      // A release one migration ahead of this one.
      newerFolder = await mkdtemp(join(root, 'newer-'));
      const real = migrationsFolder();
      await mkdir(join(newerFolder, 'meta'));
      const journal = JSON.parse(await readFile(join(real, 'meta', '_journal.json'), 'utf8')) as {
        entries: {
          idx: number;
          version: string;
          when: number;
          tag: string;
          breakpoints: boolean;
        }[];
      };
      for (const entry of journal.entries) {
        await copyFile(join(real, `${entry.tag}.sql`), join(newerFolder, `${entry.tag}.sql`));
      }
      const last = journal.entries.at(-1)!;
      journal.entries.push({
        ...last,
        idx: last.idx + 1,
        when: last.when + 1,
        tag: '9999_from_the_future',
      });
      await writeFile(join(newerFolder, '9999_from_the_future.sql'), 'SELECT 1;');
      await writeFile(join(newerFolder, 'meta', '_journal.json'), JSON.stringify(journal));
      const newer = await sourceAt(newerName, newerTenant, journal.entries.length, newerFolder);
      const service = restoreService(targetEngine(), target.app);
      await expect(
        service.restore({
          installationTenantId: SEED_IDS.tenantA,
          actorAdminId: target.actor,
          archivePath: newer.archive,
          password: PASSWORD,
          directory: join(root, 'newer-dry'),
          mode: 'NEW',
        }),
      ).rejects.toMatchObject({
        code: TENANT_ARCHIVE_ERROR_CODES.HEAD_NEWER,
        message: TENANT_ARCHIVE_HEAD_NEWER_REASON,
      });
      // Nothing of it reached the target.
      expect(
        (
          (
            await target.owner.db.execute(
              sql`SELECT count(*)::int AS n FROM tenants WHERE id = ${newerTenant}`,
            )
          ).rows[0] as { n: number }
        ).n,
      ).toBe(0);
    }, 600_000);
  });
});
