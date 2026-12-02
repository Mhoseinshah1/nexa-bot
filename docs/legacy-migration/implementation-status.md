# Mirza → Nexa implementation status

## Changes

| Workstream | Review branch                               | Implementation head                        |
| ---------- | ------------------------------------------- | ------------------------------------------ |
| R1         | `hotfix/legacy-service-protection`          | `ac809417e8cab3b0d834be4995247a46e8a1b6de` |
| R2         | `release/legacy-permanent-fixes`            | `e70796f9f328ac0e6a687f17ee0a07e479565a46` |
| C1         | `fix/ownership-same-owner` in Mirza-to-Nexa | `0cb1b46126546f619708f11b2603982b27b3939a` |
| Repair     | `maintenance/legacy-service-repair`         | `ee4edbace12a7cabb626cbbdd8f7f095cbca6814` |

Nexa starts at `v1.1.3` (`94be82a84838ff487045243509e4618b07cd0378`) and stacks
R1, R2, then the repair branch. C1 starts at
`015ce8ab4a028bac9114770561b41d2cc2e37904` in the converter repository.
See the [standalone repair runbook](standalone-service-repair.md).
Validation used isolated synthetic infrastructure.

## Checks

- R1 160 unit tests, 28 integration tests and `pnpm db:check` passed.
- R2 34 package and fixture unit tests, 46 recovery web tests, 37 adoption integration
  tests and 13 migration package integration tests passed. The 29-case live-panel suite
  passed, including both D2 lane cases. Both D2 cases also passed on the final head.
  A redundant combined rerun was stopped during backup-heavy cases. The authored
  visibility and wallet oracle passed
  with encrypted packages from converters 0.8.1 and 0.9.0. The final fixture pins and adoption
  boundary check passed (five tests).
- C1 131 targeted tests passed, with four platform-specific skips. Ruff and the final two
  fixture hash checks passed.
- Repair 24 targeted synthetic tests passed on the final branch, including GET-only cold
  cache refusal, cross-tenant authorization, audit rollback, apply/verify/replay and local
  correction. The compiled CLI help, API build and runtime packaging check passed.
- Combined Nexa `pnpm typecheck`, API build, runtime CLI check and boundary check passed.
  Typecheck used a 4608 MiB Node heap. The initial integration run used a database name
  that triggered the production-like guard. The affected migration suite passed after
  switching to a fresh synthetic test database with the configured PostgreSQL tools.

## Remaining checks and preconditions

- Run `pnpm verify`, `pnpm test:integration`, `pnpm test:legacy-mysql`,
  `pnpm test:migration-scale` and the migration upgrade suites in CI. The migration
  lineage/unit checks passed locally. The held-name EXPLAIN, historical upgrade matrix,
  full S01–S28 oracle expansion, mutation checks and repair scale/removal rehearsal remain.
- Converter CI can run `pytest -q`, `pytest -q -m perf -s` and `pytest -q -m e2e`.
  Pass a published 0.9.0 source ref as `converter-v2-ref` for the two-version workflow.
- Migration 0355 also expands the existing failure-code CHECK needed by R1. The repair
  uses `legacy-service-repair+` for its run version because the existing CHECK refuses
  `@`. It stores link fingerprints in reports and uses a cached bearer for GET-only
  inventory. Confirm the real inventory endpoint has no account-changing behavior and
  confirm its timestamp format. Ambiguous timestamps and incomplete provenance fail closed.
- Before production use, finish independent review and the plan's operator questions,
  including the provider assumptions, deferred-register retention and trial policy.
  Keep unresolved candidates and financial evidence available.
