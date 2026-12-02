# Standalone legacy service repair

The maintenance branch builds a separate image. Its release base must be the
installed Nexa release, with migration 0355 present. Keep the installation's
normal image configured for its serving processes. The CLI starts no serving
process and adds no schema.

## Operator workflow

Use a private report directory owned by the CLI user with mode 0700. Plan and
approval inputs and all reports must have mode 0600. Keep them out of source
control. Archive the JSON, CSV and SHA-256 files together. Reports identify
customers and accounts. A subscription link is represented by its SHA-256.

1. Run `audit --tenant <id>`. Resolve incomplete evidence before continuing.
2. Run `plan --tenant <id> --invoice <key>` for the pilot. Review the rows and
   panel capacity. Preserve the plan file exactly, including its final newline.
3. The tenant owner writes `approvals.json` with `planSha256`, `ownerAdminId`,
   `reason` and an `invoiceKeys` array. Use the SHA-256 of the plan file.
4. Apply the approved plan:

   ```sh
   apply --tenant <id> --plan /repair/plan.json --approvals /repair/approvals.json \
     --owner-admin-id <id> --reason <reason> --running-release <installed release>
   ```

   Start a new plan for skipped or refused items. The existing run can be inspected with its plan and approvals after a
   process crash. Run audit rows and adoption audit rows survive a missing report.

5. Verify the run:

   ```sh
   verify --tenant <id> --plan /repair/plan.json --approvals /repair/approvals.json
   ```

   Verify compares runtime usage to the facts committed
   by the apply transaction and requires the subscription fingerprint to match.

6. Run `deferred --tenant <id> --deferred-register /repair/audit.json` against
   the previous audit or register. Give customers time to start Nexa on their own.
   Archive the final deferred register. A customer who starts later can go through
   the same review from an image rebuilt on the release then installed.

The panel read is TARGETED. The tool never sends `GET api/users` (in any mode):
the deployed RickPanel documents that listing repairs any listed user that has
no proxies and pushes the change to the nodes. Its only panel request is
`GET api/user/{name}`, one per known spelling of each name a decision needs:
the archive's username, any `services.provider_username` of the tenant that
folds to it, and the lowercase name. Names whose outcome does not depend on the
panel (trials, converter verdicts, other owners, ...) are not read. `apply`
re-reads only the approved names still to adopt. Reads use the encrypted
bearer cache only (no login) and the installation-wide paced read gate, 250
names per gate lease. A wire allowlist stops any other request before the
network, counts it, and fails that panel closed (INVENTORY_INCOMPLETE); so does
any failed lookup. A name the read did not ask about is never treated as absent.
Every run writes `<mode>-panel-requests.json` with `singleUser`, `list`,
`other`, `blocked` and `blockedList` counts; all but `singleUser` must be 0.

Remaining API-side assumptions (operator-confirmed, not provable from the
OpenAPI): `GET api/user/{name}` changes no account (documented with no side
effect, and observed so in production use); usernames are unique without
regard to case (a case-sensitive panel answers two spellings as two accounts,
which is CASE_COLLISION); `created_at` keeps its UTC offset. Rate limits for
this route are not documented, so keep the release's paced interval.
The CLI accepts unambiguous offset timestamps for account creation. A provider
that emits local wall times needs its timezone confirmed before changing this
rule. A repair does not infer a provider account's owner from a timestamp.

A trial requires `--include-trials --trial-reason <reason>` on both plan and apply.
The owner should confirm the trial policy first. The approved trial is recorded
as a legacy test service. Any allowed capacity excess is explicit per panel
and recorded with the authorization. Resolve financial differences separately.
Keep unresolved service reviews and their evidence available.

An optional `--candidates-extract /repair/candidates.json` takes an extract from
the isolated restoration of the cleanup archive. The file names its `tenantId`,
`importId` and `candidates` with `invoiceKey`, `invoiceChecksum` and
`reviewState`. Use the same extract at plan and apply. It can block an item
kept as history. It cannot prove ownership.

## Correcting an association

TERMINATE in the normal product can delete the account on the provider panel.
Use `correct --tenant <id> --service-id <id> --owner-admin-id <id>
--reason <reason> --running-release <installed release>` for a service restored
by this CLI. Acknowledge every prior writing operation by supplying
`--ack-operations <id,id,...>`. An open operation, commercial action or refund
request refuses correction. Correction ends the local association, releases the
funded username reservation and keeps its audit evidence. A corrected invoice
requires a person to handle it.

## Retirement

Keep the source and image digest, approvals, final deferred register and
operator reports in the owner's restricted archive. Finish any RUNNING
`legacy_import_runs` with `code_version LIKE 'legacy-service-repair+%'` before
retiring the image. The plus sign is accepted by the existing version CHECK.
Services, orders, reservations and audit evidence are regular Nexa rows.

Before removing the image, this read-only query must return no row (the plus sign,
not `@`, is what the existing version CHECK accepts and what the tool writes):

```sql
SELECT id, status FROM legacy_import_runs
 WHERE tenant_id = $1 AND code_version LIKE 'legacy-service-repair+%'
   AND status NOT IN ('COMPLETED', 'FAILED');
```

Then remove the image by digest and the private report directory after archiving it.
After removal, `compareMigrations` must still be `current` (the tool adds no
migration), sampled restored customers' My Services lists must be unchanged, usage
sync must update a restored service, and no `RECONCILE_LEGACY_HELD_NAME` condition
may be unexplained. `tests/unit/legacy-service-repair-boundary.test.ts` proves no
runtime module references the tool.

## Refusal reasons added after review

`NEWER_INVOICE_CLAIMS_NAME`: a newer paid invoice claims the same panel account (for
example the same owner's later purchase after a removed one). Only the newest claimant
is ever restored, so one panel account is never bound to two invoices or to an older
invoice's product and sale time.
