# Legacy service candidates — outcomes and the operator's review (Mirza PR5)

Area D of the Mirza migration; owner decision 8 (2026-10-07). Code:
`apps/api/src/modules/platform/legacy-service-review/` (the review),
`apps/api/src/modules/platform/legacy-importer/application/service-outcomes.ts` (outcomes,
evidence, the approval gate, the report section), the importer's adoption phase, and the Web
Admin page `/legacy-services`. Tables: `legacy_service_candidates` (migrations 0230–0232).

Everything here was exercised against SYNTHETIC data only (`tests/integration/legacy-service-review.test.ts`,
fake RickPanels on real sockets, the real P6). Nothing was run against the real Mirza dump,
RickPanel or a production database: those steps are **NOT RUN** (§7).

## 1. Owner decision 8 — an empty `code_panel` is never adopted automatically

Before PR5 an invoice whose `code_panel` was empty or NULL was searched by its lowercase
username across every configured production RickPanel and adopted on a unique hit — a panel
guessed from a name. That search is gone (`matchLegacyService`, `legacy-service-matching.ts`):

- `code_panel` empty or NULL → the matcher answers `NO_PANEL`, whatever the inventories hold
  (one holder, several, none, or an incomplete walk). The candidate's outcome is `NO_PANEL`; its
  map row is `MANUAL_REVIEW / PANEL_UNMAPPED` (the map keeps its closed review vocabulary — no
  map CHECK changed).
- A code the operator **declared** missing (`missingPanels` in the panel map) is still searched:
  that is an explicit, fingerprinted operator statement, not a guess from an empty cell. Whether
  it should also become review-only is `OQ-LSR-02`.
- Only an explicit operator **ADOPT approval** may adopt a `NO_PANEL` invoice (§4), and only onto
  a panel the map maps explicitly whose complete inventory holds exactly that account.

**Panel 8255** (or any code nobody has decided) stays unmapped unless the operator maps it
explicitly: never listed in `missingPanels` to "see what the search finds", never guessed from
the holders the evidence shows. Recommended entry until the owner decides:
`"unresolvedPanels": [{ "codePanel": "8255", "reason": "OWNER_DECIDES_LATER" }]` — its invoices
then stay `PANEL_UNMAPPED`, counted and reviewable, and the audit does not block on a forgotten
code. If the owner ever maps it, add `{ "codePanel": "8255", "panelId": "<NEXA RickPanel uuid>" }`
to `panels` (the panel must be an ACTIVE, non-archived RickPanel of the tenant and in
`productionPanels`), remove it from `unresolvedPanels`, and re-approve the new map fingerprint:
a changed map is a changed `--expected-panel-map-fingerprint`, and a resume under a different
map is refused.

What changed deliberately in tests that pinned the search: `tests/unit/legacy-service-matching.test.ts`
(the "panel missing" cases now use a declared-missing code; a NULL code is `NO_PANEL`),
`tests/unit/legacy-importer-decisions.test.ts`, `SYNTHETIC_EXPECTED.services.categories`
(`NO_PANEL: 3`, `ADOPTION_ELIGIBLE: 4 → 3`, `PROVIDER_MISSING: 2 → 1`, `AMBIGUOUS_PANEL: 1 → 0`
— the dataset itself, and so every fingerprint, is unchanged) and the importer's integration
counts. The synthetic rehearsal compares adopted with the dry-run's eligible count, so it moves
with the plan.

## 2. One deterministic outcome per live invoice

Every live invoice of the snapshot gets exactly ONE outcome per APPLY run, recorded on its
`legacy_service_candidates` row (unique per `(tenant, invoice_key)`; a rerun updates the same
row, never a second one). The closed set is `LEGACY_SERVICE_OUTCOMES`
(`packages/contracts/src/legacy-service-review.ts`):

| Outcome                                                                                                       | Meaning                                                                                                 |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `ADOPTED`                                                                                                     | adopted by this run (automatically, or an approval it executed); the map says IMPORTED/SERVICE          |
| `ALREADY_ADOPTED`                                                                                             | adopted by an earlier run; **never unadopted** (a later blocker is reported as `blocker`, for a person) |
| `ADOPTION_ELIGIBLE`                                                                                           | every check holds and nothing adopted it (adoption not wired, or kept as history)                       |
| `NO_PANEL`                                                                                                    | owner decision 8                                                                                        |
| `PANEL_UNMAPPED`, `PROVIDER_MISSING`, `AMBIGUOUS_PANEL`, `USERNAME_CASE_COLLISION`, `INVENTORY_INCOMPLETE`    | the matcher's outcomes (an incomplete walk — `TOTAL_CHANGED` included — decides nothing)                |
| `AMBIGUOUS_OWNERSHIP`                                                                                         | live invoices of different owners claim one account, or P6 found the name or customer taken             |
| `CUSTOMER_NOT_IMPORTED`, `ORPHAN`                                                                             | the owner was not imported / no legacy user owns it                                                     |
| `PRODUCT_UNRESOLVED`, `UNSUPPORTED_SHAPE`, `SUBSCRIPTION_REF_BLOCKED`, `PROVIDER_READ_FAILED`                 | the product/shape/account cannot be held; an unreadable account is read again by the next run           |
| `INVOICE_KEY_INVALID`, `TEST_INVOICE_SKIPPED`, `TEST_PANEL_SKIPPED`, `INVALID_SOURCE_ROW`, `INVALID_USERNAME` | history by rule                                                                                         |
| `REVIEW_CLOSED`                                                                                               | a person closed the map row in the terminal review queue; no run acts on it                             |

Order of precedence (`candidateOutcome`): an invoice the map already holds as a SERVICE is
`ALREADY_ADOPTED`; a map row closed in the terminal queue is `REVIEW_CLOSED`; an eligible
invoice is what P6 answered — and "adopted" is what the **map** says after P6, never P6's word
alone (`ADOPTION_UNCONFIRMED` otherwise); everything else is its category, the map's reason as
`blocker`. Ambiguous ownership (`withOwnershipRule`, `plan.ts`): two or more eligible invoices of
DIFFERENT legacy owners resolving to the same panel and lowercase name are all
`AMBIGUOUS_OWNERSHIP` (map `CONFLICTING_EXISTING_ENTITY`); an invoice kept as history is no
claim, so keeping the wrong claims as history lets the next run adopt the right one. Invoices of
ONE owner naming one account keep P6's rule (the first adopts; the rest find the name taken) —
`OQ-LSR-03`.

**Nothing is discarded.** A candidate that is not a service is archived history: its row names
the latest VISIBLE invoice-archive revision (`archive_id`, PR3) when the archive holds one. Run
`invoices-read` BEFORE `import` so the link exists; the report counts `notLinkedToArchive`.

**Evidence** (`legacy_service_candidates.evidence`, `LegacyServiceEvidence`): the class of the
panel code and the panel the map gives it; whether the owner was imported; every production
panel whose COMPLETE inventory holds the lowercase name (spellings, the state when unique, and
whether the panel is mapped); the incomplete panels; the product path and whether it resolved;
how many live invoices carry the same name. Codes, NEXA ids and counts only — never a legacy
username, a Telegram id, a provider spelling or a subscription link. A change of evidence is a
new version (`evidence_hash`).

## 3. The review states and who writes what

| State             | Set by                    | Meaning                                                                                               |
| ----------------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `OPEN`            | the importer, or a reopen | nobody decided                                                                                        |
| `ACKNOWLEDGED`    | operator                  | seen; a later run may still adopt it; a run with a different outcome puts it back OPEN                |
| `KEPT_AS_HISTORY` | operator                  | never adopted (auto or otherwise) and no claim on its account, until reopened                         |
| `ADOPT_APPROVED`  | operator                  | an explicit ADOPT approval, bound to the invoice checksum, the outcome seen and (when needed) a panel |
| `ADOPTING`        | the importer (a claim)    | a run claimed the approval; a crash leaves it here and the resume executes it                         |
| `ADOPTED`         | the importer              | a NEXA service; terminal (0231 refuses any change of state or service, and any DELETE)                |

The importer is the ONE writer of outcomes and evidence (`maintenance.run`). The operator writes
only the review columns (`legacy.services.decide`), each decision ONE conditional UPDATE naming
its from-states AND the version the operator saw, inside a transaction that re-checks the
session and permission, reads `ScopeActivityReader`, takes the invoice's advisory lock (the one
P6 takes first), refuses an invoice the map already holds as a service, is idempotent by key and
audited (codes and ids only; DENIED too). The audit row names its invoice by a tenant-scoped
SHA-256 of the invoice key (`invoiceKeySha256`) and the `invoiceChecksum`, never the key itself, so
a decision can be matched to the cleanup's archive extract after the candidates are dropped. `version` advances on every decision and whenever a
run changes something a decision rests on (outcome, blocker, checksum, evidence, archive link,
service, state) — never for the run id alone. A KEEP and an adoption of the same invoice are
serialised by that lock: P6 re-reads `KEPT_AS_HISTORY` under it and adopts nothing.

**Not the terminal Manual Review Queue.** The queue (`legacy-review-queue.service.ts`) stays
terminal-only and charged to the CRITICAL `maintenance.run`; its boundary test is unchanged. This
is its own service, like PR2–PR4's: it neither reads nor writes the queue's review columns. The
two interact only through the map: an invoice whose map row a person closed in the queue is
`REVIEW_CLOSED` here, and an approval executed onto it is refused `REVIEW_CLOSED`.

## 4. The explicit ADOPT

1. **Request** (`POST /legacy-services/:id/adopt`, `legacy.services.decide`, HIGH): from OPEN or
   ACKNOWLEDGED, at the version shown, for an outcome a person can clear
   (`LEGACY_SERVICE_ADOPTABLE_OUTCOMES`: `ADOPTION_ELIGIBLE`, `NO_PANEL`, `PANEL_UNMAPPED`,
   `PROVIDER_MISSING`, `AMBIGUOUS_PANEL`, `PRODUCT_UNRESOLVED`, `INVENTORY_INCOMPLETE`,
   `PROVIDER_READ_FAILED`, `CUSTOMER_NOT_IMPORTED`). When the invoice's `code_panel` is EMPTY the
   operator MUST name a panel, and it must be a mapped panel whose complete inventory held exactly
   one spelling of the account in the latest run (`adoptPanelsOf`); when the map gives the code a
   panel, naming a different one is refused — an explicit mapping is never overridden by a click.
   **A non-empty code the map does not map** (unmapped, `unresolvedPanels`, `missingPanels`, a test
   code) **is never approved onto any panel** and is offered none (aud5 F2, `OQ-LSR-01`): the code
   names a real panel, and an account of the same name on another server is another account. Its
   remedy is the panel map. The request check (`decideAdoptRequest`), the offer
   (`adoptPanelsOf`) and the run's gate (`approvalGate`, refusal `PANEL_UNMAPPED`) all hold it. **Nothing is
   adopted by the request**: no service, order or map row, no provider call.
2. **Execution** — by the next `import` or `resume` (the CLI, SYSTEM_JOB, `maintenance.run`),
   which walks every production panel's inventory twice as it always does:
   - the gate (`approvalGate`): a SYNTHETIC approval against a production-like target is left
     untouched and audited (`approval_synthetic_refused`, attention); an approval of the other
     source class likewise; the invoice must still be live (`NOT_LIVE`) and its checksum the one
     approved (`SOURCE_CHANGED`); the panel must be one the run's panel map maps explicitly
     (`PANEL_NOT_MAPPED`) and not one the invoice's own code maps elsewhere
     (`PANEL_CONFLICTS_WITH_MAP`), and a named panel is accepted only for an invoice whose code
     is EMPTY — a non-empty code the run's map does not map is `PANEL_UNMAPPED` (an approval
     recorded before aud5 F2 is refused here, never executed);
   - the claim: ADOPT_APPROVED → ADOPTING, conditional on the version (a person's reopen in between
     wins; counted `claimLost`);
   - EVERY adoption check again, through the one plan and the one adopter: `decideServiceCandidate`
     on the operator's panel (`matchOnPanel`: test code, comparable username, the panel's
     COMPLETE inventory holds exactly one spelling — an incomplete walk or `TOTAL_CHANGED` is
     `INVENTORY_INCOMPLETE`), the owner imported, the ownership rule, the product and shape, then
     P6 (`adoptCandidate`): runtime state, customer, product compatibility, the panel's lock and
     type, the username not already a NEXA service or reservation, all under the invoice lock;
   - settle: ADOPTED with the service the map names, or back to OPEN with
     `last_approval_refusal` = the refusing code. Audited (`approval_executed` /
     `approval_refused`), codes and ids only.
3. **No provider write, ever.** The inventory reader is read-only by construction and P6 holds no
   provider client (`legacy-adoption-boundary`, `legacy-service-review-boundary`); the integration
   suite asserts every request to the fake panels is a GET (or the token exchange) and that no
   account was created or modified.

**Inventory freshness — why the run, not the request, executes.** P6 adopts only from the runtime
facts of a complete double walk inside a RUNNING `APPLY` run, and the map refuses any write
outside one. So the approval binds to what the operator saw (checksum, outcome, version, panel)
and the adoption uses the run's own fresh walk; a panel that changes during the walk fails the
approval closed (`INVENTORY_INCOMPLETE`), and the evidence then shows no holder on it, so a new
approval waits for a run with a complete inventory.

### 4a. The inventory hold (Mirza `.nxpkg`, unresolved names are quarantined)

A live RickPanel that keeps selling while it is read is decided one needed name at a time
(`inventory-resolution.ts`). A name no gap-free walk decided is UNRESOLVED and its invoice
`INVENTORY_INCOMPLETE`. That is an uncertain SERVICE, not an uncertain import, so it no longer
blocks the import (owner requirement): the invoice is **quarantined** — kept as history and an
OPEN review candidate (outcome `INVENTORY_INCOMPLETE`), never adopted, no service created — and
every customer, wallet opening, legacy debt and decided service still imports.

- **Only a read that held quarantines.** The plan holds an invoice only when no production
  panel's read FAILED (transport, auth, `COUNT_MISMATCH`, `NOT_INDEXABLE`, …) — a per-name read
  with `resolution.unresolved > 0` is reported `complete: false, reason: UNRESOLVED` and is NOT a
  failure (`inventoryReadFailed`) **only when it found a gap-free decision walk**
  (`resolution.gapFree === true`). A per-name read that never found one decided nothing on that
  panel (for example, rows with no usable `created_at`): it is a whole-panel read failure, not a
  quarantine of every invoice on it (review H P1). A failed read still blocks exactly as before:
  the approval (`PROVIDER_INVENTORY_INCOMPLETE`), the TARGET precheck and the importer's own gate.
  The dry run's `providerDiagnostics` and `pnpm rickpanel-probe` say which case a real panel is.
- **The dry run records the hold** (`InventoryHold` in `plan.ts`): the sorted held invoice keys
  in its run inputs (`legacy_import_run_inputs.inventory_hold_keys`, migration `0248`) and their
  SHA-256 (`inventory_hold_digest`). Its report carries `inventoryHold` (`version: 1`, the count,
  the digest — never a key) and the warning `PROVIDER_INVENTORY_QUARANTINED`. The digest is bound
  into `planTalliesDigest` (only when non-empty, so every plan without a hold keeps its digest).
- **The contract rule** (`legacyMigrationDryRunInventoryIncomplete(warnings, inventoryHold)`)
  subtracts the held count from the `INVENTORY_INCOMPLETE` services. A report without the hold
  (every report written before it) fails closed exactly as before; a hold claiming more than the
  report counts is inconsistent and blocks.
- **The apply is given the approved hold back** (the adapter passes the report's `inventoryHold`;
  the importer reads the keys by that digest for THIS source and accepts them only when they hash
  to it). The hold only DEMOTES: a held invoice whose category the inventory decides is
  `INVENTORY_INCOMPLETE` whatever the apply's read says, so a name that resolves now is still
  not adopted and the digest stays the approved one. An invoice the apply's read leaves
  unresolved that the approval did NOT hold is a DEMOTION when the approval ADOPTED it (NEXA v096
  PR-1, `nxpkg-importer.md` §4a "Demotions at apply"): it is held as `INVENTORY_INCOMPLETE` like a
  held invoice (an OPEN review candidate, never adopted) and listed in the import result, up to the
  demotion cap. One that was missing, or anything else, at approval still refuses
  `DRY_RUN_MISMATCH` before any write, as does more demotions than the cap. The hold is recorded on the APPLY
  run's inputs; resume, reconcile and report under another hold are refused
  (`INVENTORY_HOLD_MISMATCH`).

### 4b. Adopting a quarantined service after the import — the "adopt approved" lane

An ADOPT approval executes inside a RUNNING `APPLY` run (§4.2), and once a `.nxpkg` import has
COMPLETED no new import can start (`FRESH_TARGET_NOT_EMPTY`). So a quarantined service could be
reviewed and approved, but its approval waited with nothing to execute it. The bounded **"adopt
approved" lane** closes that. It is built as designed, with the deviations listed at the end of
this section, each made because the design could not be built without weakening a guard.

**How the operator runs it (Web Admin).** Approve the candidates on `/legacy-services` (unchanged:
`legacy.services.decide`; the page now says when approvals wait and links to the restore page).
Then upload the SAME `.nxpkg` again on «بکاپ و بازیابی ← عملیات بازیابی», give its key (and the
ownership decisions file, if the import had one) and bind the panels exactly as for the import.
The page recognises a package whose source a finished restore came from: it never requests a dry
run for it (the tenant is not fresh) and offers «اجرای انتقال‌های تأییدشده» instead
(`POST /legacy-migration/imports/:id/adopt`, CRITICAL `legacy.migration.apply`, audited
`legacy.migration.adopt_request`, listed in `AUDIT_CRITICAL_ACTIONS`). The `recovery` role runs
the lane (`VERIFIED → ADOPT_REQUESTED → ADOPT_RUNNING → ADOPT_DONE | FAILED`) and the page shows
its counts (`adopt_report`): approvals met, adopted, still unresolved, refused by reason (in
Persian, the code beside it), left for a person, panels read, provider reads, provider writes (0).
CLI: `legacy-import adopt-approved` (same flags as `reconcile`, `--evidence-class` required).

1. **A run mode, `ADOPT_APPROVED`** (contract `LEGACY_IMPORT_RUN_MODES`; the runs' CHECK in
   migration `0249`). `LegacyImporterService.adoptApproved` starts it only for a tenant whose
   latest APPLY run is COMPLETED from THIS `.nxpkg` source (`runMadeFrom`, as reconcile asks it,
   plus engine `NXPKG` on both the snapshot and the run's inputs), under the same panel map,
   ownership-hold digest and inventory-hold digest. On the restore page it is also bound to the
   finished import the re-upload belongs to (`expectedApplyRunId` = that import's apply run; the
   inventory hold its APPROVED dry run recorded). Anything else refuses `ADOPT_REFUSED`, before a
   panel is read or a row written. It is exempt from the fresh-target guard BY MODE (the CLI's
   courtesy check and the import's in-transaction check run for `dry-run`/`import` only); the
   guard itself is unchanged and still refuses every IMPORT (tested after a lane). It is refused
   while any other run is RUNNING — by the restore page's precheck (the request waits,
   `ADOPT_REQUESTED`, cancellable), by the importer, and by `startOrResume` — except its OWN
   interrupted run of this source, which it resumes like an APPLY run.
2. **Scope: ADOPT_APPROVED / ADOPTING candidates only.** The one implementation an APPLY run
   uses (`claimApprovals`, `settleClaims`, `outcomesOf`, `adoptEligible` — the APPLY path was
   refactored onto them, behaviour unchanged): `listApprovals`, `approvalGate` (synthetic, source
   class, live, checksum, panel mapped), claim ADOPT_APPROVED → ADOPTING by version. No other
   candidate row, customer, wallet, debt, trial, shape or user map row is written (tested: every
   other candidate row byte-identical; customers, wallet entries, debts, trials, shapes and user
   map rows unchanged). The map's write rule now admits a RUNNING `ADOPT_APPROVED` run for
   `invoice` rows only — a customer row is refused `RUN_NOT_WRITABLE` whatever the caller asks.
3. **Targeted re-read** (`laneNeededNamesByPanel`): the existing per-name read
   (`inventory.read(scope, panelId, { needed })`) of only the panels the CLAIMED approvals name,
   with exactly their canonical names. A panel no claim names is never read (tested: panel B
   receives no request; panel A only GETs and the token exchange).
4. **Decide again.** `decideAllServices` over every live invoice of the snapshot, the claimed
   approvals on the operator's panel, kept-as-history and the ownership hold applied — then the
   ownership rule over ALL live invoices: another owner's invoice resolving to the same account
   makes the approved one `AMBIGUOUS_OWNERSHIP` (tested). Then P6 for the claimed invoices still
   eligible, and nothing else, under the invoice lock (runtime state, customer, product, panel
   lock and type, name not a NEXA service or reservation). An approved name the read still cannot
   decide settles back to OPEN with `last_approval_refusal = INVENTORY_INCOMPLETE` (tested).
5. **Guards it keeps.** `legacy.services.decide` to approve; the CRITICAL `legacy.migration.apply`
   to request the lane; `maintenance.run` (SYSTEM_JOB, through the guard, never by actor type) for
   every write it makes; `ScopeActivityReader` inside every transaction (`mutate`, and P6's own);
   the installation write gate (the lane never runs as an import's writer: while any import is
   APPLYING or a restore is confirmed it WAITS with the blocker shown, and its writes would be
   refused anyway); the map's "only inside a RUNNING run" rule (the lane IS a run); idempotent
   claims and P6 keys (`p6:<run>:<invoice>:<hash>`); audit of every execution, refusal, release
   and the run's start/finish (codes and ids only); the run's inputs record the panel map, the
   ownership hold and the inventory hold it started under, compared on its resume.
6. **Tests** (`tests/integration/nxpkg-live-panel-inventory.test.ts` §4b, the Web Admin's own
   importer on fake RickPanels, production-like target; `legacy-import-metadata.test.ts`;
   `tests/unit/legacy-migration.test.ts`; `tests/web/recovery-mirza.test.tsx`,
   `tests/web/legacy-services.test.tsx`): adopted only when the targeted read now resolves exactly
   one spelling; still unresolved → OPEN with the refusal; a second owner's claim →
   AMBIGUOUS_OWNERSHIP, nothing adopted, the unapproved claim untouched; non-approved candidates
   untouched; no customer, money or debt change; GETs only; the fresh-target guard still refuses
   another import; another RUNNING run and the write freeze each make the lane wait with nothing
   read or adopted, then it runs; a source with no finished import is refused.

**Deviations from the design, and why.**

- **The Web Admin action is on the restore page, not on `/legacy-services`.** The lane must
  decide from the snapshot (the ownership rule over every live invoice, the ownership hold, the
  checksum each approval is bound to), and a finished import keeps neither its package nor its
  key (the key is erased at every terminal state; the files are swept). Rebuilding the snapshot
  from the invoice archive would be a second reading of the source and could not reproduce the
  ownership hold. So the package is uploaded again — the same verification, the key once, the
  same bindings — and `/legacy-services` says so and links there.
- **The inventory hold is not applied in the lane.** It only demotes; applied, it would keep the
  very invoice the operator approved `INVENTORY_INCOMPLETE` for ever, and would make another
  held owner's invoice no claim on the account. The lane applies the ownership hold (it only
  removes adoptions) and treats every invoice the read now resolves as a claim.
- **Production-like gates.** The lane is no import: it takes no protective backup, holds no write
  freeze and is not asked the cutover approval or stop-sales (sales are open again after an
  import; P6's own checks under the invoice and panel locks are what keep a concurrent sale
  out). A synthetic package is still refused on a production-like target (`precheck('ADOPT')`).
- **CLI.** `legacy-import adopt-approved` exists (it is `runMode`'s, which the restore page's
  adapter calls), but the CLI cannot pass an inventory hold (it never could for `reconcile` or
  `report` either): after an import made under a hold it refuses `INVENTORY_HOLD_MISMATCH` —
  fail closed. Use the restore page.
- **No typed target acknowledgement.** On a production-like target the lane skips the owner's
  typed target acknowledgement (`precheck` returns for `ADOPT` before it), as a dry run does.
  It writes services, zero-price `LEGACY_ADOPTION` orders and their reservations under the
  CRITICAL `legacy.migration.apply` permission alone; it is bound to an import that already
  acknowledged this very target, and moves no money.
- **The request does not pin its approvals.** Like an APPLY run, the lane executes the approvals
  waiting when it RUNS, not those waiting when the owner requested it: an approval made in
  between by someone holding only `legacy.services.decide` is executed too (each one still
  passes its own gate, checksum and the ownership rule). Request the lane after the decisions.
- **The targeted re-read relies on a `.nxpkg` map declaring no missing panel.** It reads only the
  claimed names on their own panels. Another owner's invoice whose panel code were declared
  MISSING would be matched across every production panel and so be undecidable here — not a
  claim — beside an approved one. A `.nxpkg` map never declares a missing panel; the lane also
  refuses any map that does (`ADOPT_REFUSED`), and refuses every non-`.nxpkg` source.
- **Crash and resume.** A lane run left RUNNING (a crash after its approvals settled, before it
  finished) is resumed and finished by the next lane request of the same source, even with
  nothing waiting — never reported `NOTHING_TO_ADOPT` over adoptions it made. An approval the
  targeted read still cannot decide makes the verdict `COMPLETED_WITH_FAILURES`. A lane import
  row that FAILED after its bounded attempts leaves its claims to its RUNNING run: upload the
  package again and request the lane, which resumes that run.

**What remains.** NOT RUN against the real dump, RickPanel or a staging copy (§7 applies). A
refused approval keeps the evidence and the map row the import recorded (the lane rewrites
neither; the refusal code is on the candidate). A re-upload of a DIFFERENT package of the same
source is accepted only when it reproduces the import's panel map, ownership hold and inventory
hold digests; otherwise it is refused `ADOPT_REFUSED`.

## 5. Concurrency, crash and resume (all tested)

- Two operators deciding one candidate at one version: one wins, the other is refused
  (`VERSION_CONFLICT` / `NOT_IN_STATE`), never applied over the newer state.
- An operator alongside a running import: a KEEP landing mid-run is honoured by P6 under the
  invoice lock (no service); an approval landing after the run read the approvals waits for the
  next run; a KEEP racing P6 on one invoice never yields both a keep and a service.
- Crash after P6 committed and before the approval settled: the candidate stays ADOPTING (a
  person cannot reopen it); the resume finds the map IMPORTED (`ALREADY_ADOPTED`) and settles it —
  exactly one service.
- A rerun writes no second row; an adopted candidate stays adopted when the account later
  disappears (blocker `PROVIDER_MISSING`, and the map's refusal makes the verdict
  `COMPLETED_WITH_FAILURES`).

## 6. The report section (`serviceOutcomes`, for PR6)

`reconcile` (in `sections`) and `report` (beside the closed v1 document, like `usersWallets`)
print `nexa-legacy-service-outcomes/v1` (`buildServiceOutcomesSection`). PII-free: counts and
codes only, never an invoice key, username or Telegram id. It reads the candidate rows of this
snapshot's live invoices and reports only what it read:

```json
{
  "version": "nexa-legacy-service-outcomes/v1",
  "sourceFingerprint": "<v1>",
  "synthetic": false,
  "runId": "<the latest APPLY run>",
  "candidates": 0,
  "recorded": 0,
  "outcomes": { "<every LEGACY_SERVICE_OUTCOMES member>": 0 },
  "invariant": {
    "statement": "every service candidate assigned exactly one deterministic outcome",
    "holds": true,
    "missing": 0,
    "unrecordable": 0,
    "decidedByAnotherRun": 0,
    "fromAnotherSource": 0,
    "checksumDiffers": 0
  },
  "adopted": 0,
  "archivedHistory": { "notAdopted": 0, "linkedToArchive": 0, "notLinkedToArchive": 0 },
  "review": { "<every LEGACY_SERVICE_REVIEW_STATES member>": 0 }
}
```

`reconcile` adds the check `services.outcomes.closure` (the invariant) to its equations, so a
missing or stale outcome makes the verdict `DISCREPANCY`. The apply report carries the run's own
tallies: `applied.services.outcomes` (Σ = live invoices), `candidates`
(INSERTED/UPDATED/UNCHANGED, `sourceClassMismatch`, `unrecordable`) and `approvals`
(`executed`, `refused` by code, `left` by reason, `claimLost`); `attention` counts
`candidateSourceClassMismatch`, `candidateUnrecordable` and `approvalLeft`.

## 7. NOT RUN (needs the real dump, RickPanel and a staging copy)

- [ ] Re-run `audit`/`dry-run` on the real staging snapshot: record how many live invoices are
      `NO_PANEL` now (they were searched before PR5), as a dated baseline — never an oracle.
- [ ] Owner decision on panel 8255 (§1); until then `unresolvedPanels` with `OWNER_DECIDES_LATER`.
- [ ] An `import` on staging; reconcile `services.outcomes.closure` holds; `/legacy-services` lists
      every candidate; the archive link holds (`notLinkedToArchive = 0`) when `invoices-read` ran first.
- [ ] One explicit ADOPT of a real `NO_PANEL` invoice on staging, executed by a `resume`; the
      service's panel and username checked in the RickPanel UI (read only); no provider write in the
      panel's own logs.

## 8. Mutation check

`scripts/mutate-mirza-pr5.py` reverts one rule at a time (decision 8's search restored
exactly; ownership; both KEPT layers; every gate branch; adopted precedence and map
confirmation; the request's panel and outcome rules; review-state and version rules; the
service's version, scope, view permission, invoice lock, map refusal, tenancy and stored
replay; the claim; the closure, its reconcile check and the report verdict; both 0231
triggers). Run on 2026-10-07 against a private database: 33 of 33 killed, and the Codex #234 fixes' I-20..I-22 3 of 3 (the first run's
one survivor, the report verdict, became the pure `reportHolds` and its unit test).

### Codex #234: no claim outlives its run

Every exit of a claimed approval settles it: adopted → ADOPTED; any other answer → OPEN with
its code (`ADOPTION_UNCONFIRMED` when P6 said "adopted" and the map does not confirm it —
attention, `COMPLETED_WITH_FAILURES`); an invoice no longer decided → OPEN / `NOT_LIVE`; a run
without the adoption step, or a gate that leaves the approval, releases an existing claim to
ADOPT_APPROVED (`approval_released`). A crash between claim and settle leaves ADOPTING until the
next `resume` or `import`, which executes or settles it. A settle that loses to a person's
reopen is counted `approvals.withdrawnDuringRun`, never as a refusal. Mutations I-20..I-22: 3 of 3
killed.

### Correcting an adoption

TERMINATE on an active service can delete the account on the provider panel.
For a wrong association, use the local-only correction procedure in the
standalone repair tool for services that tool restored. This keeps the panel
account and its credentials intact. Escalate other wrong associations to the
operator for review.

When an approved provider-missing invoice replaces its ended history pair, the
ended rows keep their state and amounts. The invoice links to the restored
service, and the earlier ended row uses the generic title in operator lists.
