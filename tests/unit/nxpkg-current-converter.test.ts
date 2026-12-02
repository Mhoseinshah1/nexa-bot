import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openNxpkg, type NxpkgSecret } from '../../apps/api/src/infrastructure/nxpkg';
import {
  planHistoryFiles,
  readHistoryRecord,
} from '../../apps/api/src/modules/platform/legacy-history/application/record-map';
import { newRawKey } from '../support/nxpkg/writer';

const fixtures =
  process.env['MIRZA_COMPAT_FIXTURE_DIR'] ?? join(__dirname, '../fixtures/nxpkg/v1.5');
const options = (workDir: string) => ({
  workDir,
  maxPayloadBytes: 64 * 1024 * 1024,
  maxFiles: 1000,
  maxFileBytes: 32 * 1024 * 1024,
});

describe('the package from the current Mirza converter', () => {
  let work: string;
  let keyFileText: string;
  let facts: { contract: string; passphrase: string; source: { users: number; invoices: number } };

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'nxpkg-current-reader-'));
    keyFileText = await readFile(join(fixtures, 'synthetic-keyfile.nxkey'), 'utf8');
    facts = JSON.parse(await readFile(join(fixtures, 'expected.json'), 'utf8')) as typeof facts;
  });

  afterAll(async () => {
    if (work) await rm(work, { recursive: true, force: true });
  });

  it.each(['keyfile', 'passphrase'] as const)(
    'authenticates and classifies actual converter records in the %s package',
    async (kind) => {
      const secret: NxpkgSecret =
        kind === 'keyfile' ? { keyFileText } : { passphrase: facts.passphrase.normalize('NFD') };
      const pkg = await openNxpkg(join(fixtures, `synthetic-${kind}.nxpkg`), secret, options(work));
      try {
        expect(pkg.header.created_by.name).toBe('mirza2nexa');
        expect(pkg.manifest.package_schema_version).toBe(facts.contract);
        if (facts.contract === '1.6.0') {
          expect(pkg.manifest.ownership_rules_version).toBe(2);
          expect(pkg.manifest.held_for_ownership).toBeGreaterThanOrEqual(0);
        }
        expect(pkg.manifest['readiness']).toBe('ready');
        const plan = planHistoryFiles(pkg.files().map((file) => file.path));
        expect(plan.operational).toContain('records/invoices.jsonl');
        const files = new Map(plan.files.map((file) => [file.path, file]));
        const keys = new Set<string>();
        for (const file of plan.files) {
          let line = 0;
          for await (const raw of pkg.iterJsonl(file.path)) {
            const record = readHistoryRecord(file, ++line, raw);
            expect(keys.has(record.idempotencyKey), file.path).toBe(false);
            keys.add(record.idempotencyKey);
          }
        }
        for (const [path, type] of [
          ['records/archive/invoice_carried.jsonl', 'archive_row'],
          ['records/archive/service_other_carried.jsonl', 'archive_row'],
          ['records/archive/reagent_report_carried.jsonl', 'archive_row'],
          ['records/configuration/setting_carried.jsonl', 'configuration_row'],
        ] as const) {
          expect(files.get(path)?.historyType).toBe(type);
        }
        expect(
          pkg.files().find((file) => file.path === 'records/archive/invoice_carried.jsonl')
            ?.records,
        ).toBe(facts.source.invoices);
        expect(pkg.files().find((file) => file.path === 'records/customers.jsonl')?.records).toBe(
          facts.source.users,
        );
      } finally {
        await pkg.close();
      }
    },
  );

  it('rejects the wrong key and a corrupted encrypted package', async () => {
    const original = join(fixtures, 'synthetic-keyfile.nxpkg');
    await expect(
      openNxpkg(original, { keyFileText: newRawKey().keyFileText }, options(work)),
    ).rejects.toMatchObject({ code: 'NXPKG_WRONG_KEY' });
    const damaged = join(work, 'corrupted.nxpkg');
    const bytes = await readFile(original);
    const offset = bytes.length - 1;
    bytes.writeUInt8(bytes.readUInt8(offset) ^ 1, offset);
    await writeFile(damaged, bytes);
    await expect(openNxpkg(damaged, { keyFileText }, options(work))).rejects.toMatchObject({
      code: 'NXPKG_TAMPERED',
    });
  });
});
