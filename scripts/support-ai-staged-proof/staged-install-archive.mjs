import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContainer } from './dist/container.js';
import { loadConfig } from './dist/infrastructure/config/load-config.js';
import { PRODUCTION_KDF } from './dist/infrastructure/crypto/kek.js';
import { migrationsFolder } from './dist/infrastructure/persistence/migration-state.js';
import { PostgresTenantArchiveEngine } from './dist/modules/platform/backup/infrastructure/tenant-archive-engine.js';
import { PostgresDatabaseTools } from './dist/modules/platform/backup/infrastructure/pg-tools.js';
import { readMemAvailableMb } from './dist/modules/platform/backup/infrastructure/seven-zip-levels.js';

const [mode, installationTenantId] = process.argv.slice(2);
const tenantId = '01900000-0000-7000-8000-0000000c0001';
const config = loadConfig();
const container = createContainer(config, 'api');
const root = join(config.BACKUP_WORK_DIR, 'staged-reader-proof');
const archivePath = join(root, 'staged-writer.7z');
const shaPath = join(root, 'writer-manifest.sha256');
const password = 'Synthetic stage only: no accounts or credentials.';
const scratch = new PostgresDatabaseTools({
  databaseUrl: config.DATABASE_URL,
  binDir: config.BACKUP_PG_BIN_DIR || undefined,
  dumpTimeoutMs: 120_000,
  restoreTimeoutMs: 120_000,
  migratorEntrypoint: '/app/dist/infrastructure/persistence/migrate.js',
});
const engine = new PostgresTenantArchiveEngine({
  app: container.database,
  scratch,
  sevenZip: {
    binary: config.BACKUP_SEVEN_ZIP_BIN,
    level: 1,
    threads: 1,
    memoryBudgetMb: 128,
    memoryHeadroomMb: 128,
    readAvailableMb: readMemAvailableMb,
    sealTimeoutMs: 120_000,
    openTimeoutMs: 120_000,
  },
  root,
  cipher: container.cipher,
  kdf: PRODUCTION_KDF,
  installationTenantId: () => installationTenantId,
  installationId: () => installationTenantId,
  release: config.BUILD_VERSION,
  migrationsFolder: migrationsFolder(),
  now: () => new Date(),
});
try {
  assert.equal(await container.database.scopeEnforcement(), 'enforcing');
  assert.equal(config.SUPPORT_AI_REVIEWED_IMAGE_EGRESS_ENABLED, false);
  if (mode === 'writer-seal') {
    const directory = join(root, 'plain');
    await mkdir(directory, { mode: 0o700, recursive: true });
    try {
      const output = await engine.dump({
        tenantId,
        directory,
        archiveId: randomUUID(),
        createdAt: new Date(),
        password,
      });
      assert.equal(output.manifest.migrations.count, 414);
      assert.equal(output.manifest.migrations.lastTag, '0413_support_ai_ticket_image_notes');
      const articles = output.manifest.tables.find((table) => table.name === 'support_knowledge_articles');
      assert.equal(articles?.rows, 1);
      for (const name of ['support_ai_image_notes', 'support_ai_image_reviews', 'support_ai_ticket_image_notes']) {
        assert.equal(output.manifest.tables.some((table) => table.name === name), false);
      }
      await engine.seal({ directory, archivePath, password });
      await writeFile(shaPath, output.manifestSha256, { mode: 0o600 });
      console.log(`writer-sealed-0413-tenant-archive manifest-sha256=${output.manifestSha256}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } else {
    assert.equal(mode, 'reader-verify');
    const stats = await engine.verify({
      archivePath,
      password,
      directory: join(root, 'verify'),
      expectedManifestSha256: await readFile(shaPath, 'utf8'),
    });
    assert(stats.tables > 0);
    assert(stats.rows >= 3);
    console.log(`reader-verified-writer-sealed-archive tables=${stats.tables} rows=${stats.rows}`);
  }
} finally {
  await container.shutdown();
}
