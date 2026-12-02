import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import TimedSequencer from './tests/support/timed-sequencer.mjs';

/**
 * The source is ESM and uses explicit `.js` specifiers, as Node requires. Vite
 * resolves from source, so it needs to map `./x.js` back to `./x.ts`.
 */
function tsExtensionResolver(): Plugin {
  return {
    name: 'nexa-ts-extension-resolver',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return null;
      const candidate = resolve(dirname(importer), source.replace(/\.js$/, '.ts'));
      return existsSync(candidate) ? candidate : null;
    },
  };
}

const shared = {
  globals: false,
  environment: 'node' as const,
  restoreMocks: true,
  /*
   * `.only` may not decide what runs, here or in CI.
   *
   * Vitest defaults `allowOnly` to `!isCI`, so a stray `it.only` is a hard
   * failure on GitHub Actions and a SILENT one locally: the file runs a single
   * test, `pnpm verify` reports success, and the citation checker went on
   * resolving names into the sixty siblings that no longer ran. Measured:
   * `1 passed | 60 skipped` alongside `ok 194`, exit 0.
   *
   * The gate a contributor runs before pushing should fail for the same
   * reasons the one in CI does, so this is set explicitly rather than left to
   * an environment variable.
   */
  allowOnly: false,
};

export default defineConfig({
  plugins: [tsExtensionResolver()],
  test: {
    // `--shard=i/n` balanced by measured file duration rather than file count
    // (CI's integration matrix). Every file still lands in exactly one shard.
    sequence: { sequencer: TimedSequencer },
    projects: [
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          // Unit tests are pure: no database, no Redis, no network. If one of
          // them needs a service, it belongs in the integration project.
          testTimeout: 10_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          /**
           * The Web Admin, rendered.
           *
           * Its own project because it is the one suite that needs a DOM, and
           * granting `jsdom` to the whole corpus would let a node-only test
           * name a browser global and still pass. The split mirrors the one
           * `tsconfig.tests.web.json` already makes for the same reason.
           *
           * These render REAL components against a real query client and
           * assert what an operator would see. A grep over the source would
           * pass just as happily against a file nothing imports.
           */
          name: 'web',
          environment: 'jsdom',
          include: ['tests/web/**/*.test.tsx'],
          setupFiles: ['tests/web/setup.ts'],
          testTimeout: 15_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          // The combinatorial enumeration. Deliberately NOT in `integration`:
          // 1 341 orderings, each with a full database reset. The suite runs
          // in about four minutes and took the whole CI integration job to
          // fourteen, so the cost of the search landed on every unrelated
          // change. Nightly and on demand instead — and nothing here is the
          // only cover for a known bug.
          name: 'exhaustive',
          include: ['tests/exhaustive/**/*.test.ts'],
          setupFiles: ['tests/integration/setup.ts'],
          fileParallelism: false,
          testTimeout: 1_800_000,
          hookTimeout: 60_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          /**
           * The Mirza `.nxpkg` Fresh Migration at scale: a ~200 000-customer synthetic package
           * through the whole `migration` lifecycle against PostgreSQL and fake RickPanels,
           * with timings, peak memory and every count reconciled against the package. Its own
           * project for the reason `exhaustive` is: it takes many minutes and a large database,
           * so it is run on demand (`pnpm test:migration-scale`), never on the pull-request
           * path. The size is NEXA_MIGRATION_SCALE_USERS / NEXA_MIGRATION_SCALE_INVOICES.
           */
          name: 'migration-scale',
          include: ['tests/perf/**/*.test.ts'],
          setupFiles: ['tests/integration/setup.ts'],
          fileParallelism: false,
          testTimeout: 7_200_000,
          hookTimeout: 600_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          /**
           * The real-panel acceptance.
           *
           * Its own project because it needs something no other suite does: an
           * actual MHSanaei/3x-ui panel, running. `pnpm verify` does not name
           * it and CI does not run it — a suite that needs a panel and is run
           * where there is none would either fail for the wrong reason or, far
           * worse, skip and report the same green as a suite that checked.
           *
           * `pnpm test:acceptance` is the only thing that runs it, and without
           * NEXA_ACCEPTANCE_PANEL_URL it FAILS rather than skips.
           */
          name: 'acceptance',
          include: ['tests/acceptance/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          /**
           * Item C1: the READ-ONLY RickPanel inventory against a real, production-like
           * panel (`docs/rickpanel-inventory-acceptance.md`).
           *
           * Deliberately NOT inside `acceptance`: that suite creates and deletes accounts
           * and must only see a disposable panel; this one only reads and is meant for a
           * panel carrying real customers. Separate project, separate variables, so arming
           * one never arms the other. Like `acceptance`, it FAILS without its variables and
           * nothing but `pnpm test:acceptance:inventory` runs it.
           */
          name: 'acceptance-inventory',
          include: ['tests/acceptance-readonly/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 1_800_000,
          hookTimeout: 120_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          /**
           * Migration P7: the legacy MySQL source on a real MySQL-family engine
           * (`docs/legacy-migration/importer.md` §Tests) — the read-only transaction, the
           * refused write, the consistent snapshot, fingerprint parity with the fixture
           * and the Item 1 evidence queries. Needs a disposable MariaDB/MySQL server, so
           * it is its own project: CI's `legacy-mysql` job runs it beside a MariaDB
           * service container, and without NEXA_LEGACY_MYSQL_ADMIN_DSN it FAILS rather
           * than skips.
           */
          name: 'legacy-mysql',
          include: ['tests/legacy-mysql/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
      {
        plugins: [tsExtensionResolver()],
        test: {
          ...shared,
          name: 'integration',
          include: ['tests/integration/**/*.test.ts', 'tests/maintenance/**/*.test.ts'],
          setupFiles: ['tests/integration/setup.ts'],
          // Integration tests share one database; running files in parallel
          // would have them truncating each other's tables.
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
