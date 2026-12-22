---
name: nexa-code-navigation
description: How to find the files behind a NEXA feature without reading the repository — scripts/claude/module-map.sh (a module's services, tables it writes, contracts, tests), the layer map (web page → controller → application → domain → schema → migration), a trace script, the 800-line never-read-whole rule, and where a bot handler lives. Use when you need to locate where something is implemented, follow a request path, or decide which file to open next.
---

# Finding code in NEXA

Search first, then open the one file the search names, at the lines it names.
Read `references/navigation-detail.md` for rationale, planes and docs/research
lookup tips.

**Never read a file over 800 lines whole** — `grep -n`, then `Read` with
`offset`/`limit`. Which files those are, counted now:

```bash
bash scripts/claude/module-map.sh --big [<path-part>]   # e.g. --big payments
```

- The ones met most often: `packages/contracts/src/templates.ts`,
  `packages/contracts/src/http.ts`, `apps/api/src/container.ts`,
  `apps/api/src/modules/commerce/payments/application/payment.service.ts`,
  `apps/web/src/api/client.ts`, `apps/web/src/app.tsx`,
  `apps/api/src/surfaces/telegram/bot-runtime.ts` (router) and most of
  `apps/api/src/surfaces/telegram/runtime/`.
- Never open `apps/api/drizzle/meta/<NNNN>_snapshot.json` (37k+ lines each).
- Never read `docs/project-status.md` whole to apply one rule; it is binding, so
  read every section the change touches, verbatim:

```bash
bash scripts/claude/doc-section.sh docs/project-status.md             # headings, sizes
bash scripts/claude/doc-section.sh docs/project-status.md "Backup"    # one section
```

`bot-runtime.ts` must stop growing: a new bot screen is a free function
`fn(rt: BotRuntime, …)` in `apps/api/src/surfaces/telegram/runtime/<flow>-flow.ts`,
only **wired** in `bot-runtime.ts` (one line in `act`, or `adminTurn` for an
`ADMIN_*` intent). No forwarding method on `BotRuntime`; flows import each
other's functions, `bot-runtime.ts` type-only (`docs/telegram-runtime.md`).

## Layout

```
packages/contracts   frozen spec: types, schemas, catalogs, ports. Depends on nothing.
packages/i18n        the shared Persian catalogue, used by BOTH server and web
apps/api             src/modules/<context>/{domain,application,infrastructure}
                     src/surfaces/{telegram,web}   src/infrastructure/  (adapters)
                     entrypoints: main.ts (api), main.worker.ts (worker),
                                  main.monitor.ts (panel health monitor),
                                  main.recovery.ts (the destructive restore lane),
                                  main.provisioner.ts (creates services on panels)
apps/web             React admin shell; may import @nexa/contracts and @nexa/i18n only
```

## Step 0 — the module map

```bash
bash scripts/claude/module-map.sh --all               # one line per module
bash scripts/claude/module-map.sh <module>            # services, tables written, contracts, tests
bash scripts/claude/module-map.sh --who-writes <table>    # drizzle and raw SQL
bash scripts/claude/module-map.sh --who-calls <symbol>    # text search, all production code
bash scripts/claude/module-map.sh --bot               # router and runtime/ files, sizes
bash scripts/claude/module-map.sh --bot <handler>     # where a handler is defined, who calls it
```

`<module>`: a key like `commerce/orders` or a bare unique name (`orders`).

## Step 1 — one call that lists every layer

```bash
bash .claude/skills/nexa-code-navigation/scripts/trace.sh <term> [max-per-layer]
```

Read-only; file names by layer, in request order, most mentions first. Any
spelling finds them all (`lucky wheel` = `LuckyWheel` = `lucky_wheel`). Good terms
survive renames (enum value, permission, route segment, table, template key, error
code); a generic word (`payment`) returns noise.

## Exact callers — before changing a signature or a port

```bash
node scripts/claude/refs.mjs <symbol | Class.method> [--tests] [--in <path-part>]
```

The compiler's answer (about 4–20 s, no index): it separates same-named methods and
follows ports and `Pick<…>`. Use it when `--who-calls` says "common name", or when a
missed caller would be a bug. Strings, SQL and templates still need `trace.sh`.

## Step 2 — open the right layer, not all of them

- Admin UI / permission: `apps/web/src/pages/<page>.tsx`, `apps/web/src/nav.ts`
- HTTP route, guard: `apps/api/src/surfaces/web/<area>.controller.ts`
- Bot button or command: `module-map.sh --bot <handler>`; `apps/api/src/surfaces/telegram/runtime/*-flow.ts`
- Gateway webhooks: `apps/api/src/surfaces/gateway/`
- Business rule, transaction: `apps/api/src/modules/<plane>/<context>/application/*.service.ts`
- Pure decision: `.../domain/*.ts`; SQL: `.../infrastructure/*.ts`
- A column: `grep -n "'<sql_table>'" apps/api/src/infrastructure/persistence/schema/*.ts`, then
  ~60 lines (one file per module; `schema.ts` only re-exports them)
- A Web Admin string: `grep -n "'web.<key>'" apps/web/src/i18n/web.fa/*.ts` (one slice per page
  group; `web.fa.ts` only merges them)
- Shared shapes, permissions, states, events: `packages/contracts/src/<concept>.ts`
- Persian text: `packages/i18n/src/*.fa.ts`, `apps/web/src/i18n/*.fa.ts`
- Which process runs it: `apps/api/src/main*.ts`; topology: `deploy/compose.yml`, `deploy/bin/botctl`
- Planes under `apps/api/src/modules/` (`ls` a plane, never guess); research corpus `docs/research/` → the `research-lookup` agent

"What did we decide about X": grep `docs/`, read the one audit or ADR
(`docs/adr/`) it names.
