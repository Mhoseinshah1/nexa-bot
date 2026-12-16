# Open questions

Unresolved product decisions, carried rather than guessed.

Nothing here blocks Phase 0 or Phase 1. Most of it blocks a specific later
phase, and the table says which. An entry leaves this file when someone with
product authority answers it — not when someone finds a plausible answer.

Entries that HAVE been answered move to **Resolved** at the bottom, with the ADR
that answered them. They are not deleted: a decision whose reasoning has been
thrown away gets re-litigated.

Two categories, kept apart deliberately:

- **UNKNOWN** — a fact about the legacy product that the investigation could not
  establish. It might be discoverable.
- **DECISION** — something the legacy system never had. There is nothing to
  discover; someone has to decide.

> `NOT_EXPOSED` in the research means the UI did not show it. It is never
> evidence that the underlying entity or column does not exist.

---

## Carried through Phase 1 — identity, tenancy, RBAC

Phase 1 shipped without answers to these. None of them blocked it: each has a
decision recorded in [ADR-0014](adr/0014-rbac-model.md) that is either the more
restrictive reading, or a rule that holds regardless of what the legacy system
turns out to have done. They block **reseller admin scoping** in Phase 7.

| Id                | Type    | Question                                                                                                                                                                | Fallback if unanswered                                                                                                                                                                                                  |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNK-ADM-004`     | UNKNOWN | Is an admin global, or scoped per bot? The web `Admin` entity carries a bot column; the Telegram surface shows no scope at all.                                         | **Still open.** Phase 1 adopted tenant-wide admins (ADR-0014) because that scope can be narrowed later — adding `bot_instance_id` to `admin_roles` is additive. Answering it would let reseller admin scoping be built. |
| `UNK-ADM-001/002` | UNKNOWN | Are the legacy role descriptions enforced, or is "enforcement" only menu-hiding? All four production admins hold full access, so no restricted role was ever exercised. | Assumed menu-hiding, and it no longer matters what the answer is: Phase 1 enforces server-side on every call, from every surface.                                                                                       |
| `CON-WEB-001`     | UNKNOWN | Which role vocabulary is canonical — the four Telegram roles or the seven web roles? Only one name overlaps.                                                            | Seeded the eight `ROLE_SEEDS` presets over the permission catalog. Since a role is now editable data rather than an enum, picking wrong is a rename, not a migration.                                                   |

## Blocks Phase 2 — templates, settings, features

| Id                          | Type    | Question                                                                                                             | Fallback                                                              |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `UNK-BC-002`                | UNKNOWN | Are bot, store and panel capability layers AND-ed at runtime?                                                        | AND across layers; most restrictive wins.                             |
| `UNK-BC-003`, `UNK-GTL-005` | UNKNOWN | Do "global" flags scope to the deployment or to one bot instance, and how do reseller sub-bots inherit?              | Tenant-scoped, with inheritance from the parent tenant made explicit. |
| `UNK-TXT-004/005`           | UNKNOWN | How do the 36 Telegram-editable texts map to the 608 web ones, and where do the seven non-editable cron bodies live? | Key catalogue authored fresh; no automatic mapping.                   |
| `UNK-TXT-002`               | UNKNOWN | Does the template renderer support HTML? The contract is unstated.                                                   | Explicit renderer contract per key.                                   |
| `UNK-WEB-001`               | UNKNOWN | Two independent notification destinations exist for the same concept. Which is authoritative?                        | One destination per tenant, configured once.                          |
| `UNK-GS-002`                | UNKNOWN | The log group requires forum topics but no topic id was ever captured.                                               | Topic id is explicit configuration, with a test-send.                 |

### Added during the Phase 2 survey

Found while reading the corpus for Phase 2 and recorded rather than resolved.
Each has a decision in a Phase 2 ADR that either holds regardless of the answer,
or is the more conservative reading.

| Id                          | Type         | Question                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Fallback                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNK-LGR-015`               | UNKNOWN      | Does the legacy notification report record notifications that were **sent**, or merely conditions that **matched**? There is no delivery-status field anywhere.                                                                                                                                                                                                                                                                                                                      | Not inherited: Nexa models the two separately by decision (ADR-0018). The legacy answer changes nothing here, which is why the distinction is drawn in the schema.                                                                                                                                                                                                                                                                  |
| `UNK-GS-011`                | UNKNOWN      | What is the exact notification set delivered to the reports group? Eleven topics were sampled; the set was never enumerated.                                                                                                                                                                                                                                                                                                                                                         | Any catalogue drawn from this corpus is a lower bound. Notification kinds are registered per emitter, never harvested.                                                                                                                                                                                                                                                                                                              |
| `UNK-LGR-009/010`           | UNKNOWN      | The notification cron's exact period, and whether a warning repeats when the customer ignores it. The corpus says explicitly: do not infer the period from the logs.                                                                                                                                                                                                                                                                                                                 | Phase 6/7 question. Nothing in Phase 2 depends on it.                                                                                                                                                                                                                                                                                                                                                                               |
| `UNK-XUI-016/017`           | UNKNOWN      | Where the panel-down alert is delivered, whether the loop skips already-alerted panels, and whether any back-off exists. Code-only; `NOT_EXPOSED` in every admin surface.                                                                                                                                                                                                                                                                                                            | Dedupe and occurrence counting are properties of the operational event, not of the emitter.                                                                                                                                                                                                                                                                                                                                         |
| —                           | UNKNOWN      | Does the legacy system handle Telegram rate limits at all? No phase records a 429, a send queue, batching or a back-off — and no phase had code access, so this is `NOT_EXPOSED`, not an absence.                                                                                                                                                                                                                                                                                    | Assume none exists and build it: the notification transport honours `retry_after` and retries with back-off (ADR-0018).                                                                                                                                                                                                                                                                                                             |
| `UNK-GS-004`, `UNK-GTL-006` | UNKNOWN      | What `0` means for a given legacy setting. Two settings document it (`0` = disabled); elsewhere `0` means unlimited, disabled, or "condition not applied", and the meaning is not recoverable from the screen.                                                                                                                                                                                                                                                                       | Not inherited: every Nexa setting declares what `0` and empty mean, as a required field of its registry entry (ADR-0017).                                                                                                                                                                                                                                                                                                           |
| `UNK-TXT-012`               | UNKNOWN      | Which placeholders resolve in the editing administrator's own context during the legacy echo. `{first_name}` does; `{username}`, `{config}`, `{price}`, `{volume}` do not; the rest were never established.                                                                                                                                                                                                                                                                          | Not inherited: Nexa never renders a template into an edit field. The preview is a separate, explicitly-labelled call (ADR-0016).                                                                                                                                                                                                                                                                                                    |
| `UNK-WEB-010`               | UNKNOWN      | The Persian captions for six named `shop_setting` toggles. The field names are recorded and unambiguous; the captions are not.                                                                                                                                                                                                                                                                                                                                                       | Irrelevant to key design: a caption is never an identifier here.                                                                                                                                                                                                                                                                                                                                                                    |
| `UNK-RGS-005`               | UNKNOWN      | Three similarly-named legacy controls (`💝 هدیه استارت`, `🌟 مبلغ هدیه استارت`, and the referral submenu's `🎁 هدیه استارت`). The corpus calls this "a real modelling hazard".                                                                                                                                                                                                                                                                                                       | Do not merge on caption similarity. Phase 7 question.                                                                                                                                                                                                                                                                                                                                                                               |
| —                           | **DECISION** | How a date is rendered for a Persian reader. `Tenant` carries `display_timezone` and `calendar` (Jalali) and nothing consults them: every `DATETIME` placeholder renders as an ISO-8601 UTC string, so a Persian operational message contains `2026-09-02T14:03:11.000Z`. Money has one locale-aware formatter; dates have none.                                                                                                                                                     | Phase 2 renders ISO deliberately rather than guessing a format. The legacy log group mixes Jalali and Gregorian in one stream, which is the failure to avoid; a single date formatter reading the tenant's calendar and timezone is the answer, and it belongs with the first customer-facing message rather than with an operations channel.                                                                                       |
| —                           | **DECISION** | Which bot instance sends a notification. A tenant may own several; the transport resolves the oldest ACTIVE one, and nothing records which one actually sent a given message — the destination snapshot carries the chat and topic but not the sender.                                                                                                                                                                                                                               | Deterministic today and undeclared. Either snapshot the bot instance onto the intent, or state that operational notifications always come from the tenant's primary bot. Revisit with reseller sub-bots in Phase 7, which is when a tenant reliably has more than one.                                                                                                                                                              |
| —                           | **DECISION** | Whether a notification can be delivered twice. The dispatcher sends outside every transaction and records the attempt afterwards, and nothing durable marks "the send landed" in between — so a recorder failure after a successful send leaves the intent PENDING, and the next claim delivers the same message again.                                                                                                                                                              | Accepted: the subsystem is at-least-once and says so. The alternative is to write a verdict on a guess, which is what the first version did — it marked the intent permanently failed, turning a duplicate alert into a delivered message filed as failed. Closing it properly needs a durable in-flight marker written before the send, which is a table and a reconciliation loop rather than a comment.                          |
| —                           | **DECISION** | Which timezone an admin screen renders a timestamp in. `Tenant` carries `display_timezone`, and no response puts it on the wire, so `apps/web/src/format.ts` renders the Jalali calendar in the VIEWER's browser zone. Two operators in different zones see different times for one event.                                                                                                                                                                                           | Half of the conventions rule is met — the calendar — and the half that is not is recorded here rather than in a comment claiming otherwise. The fix is to carry the tenant's zone in the session response and pass it to the formatter; it belongs with the date-format decision above, which is a Phase 3 change to the same seam.                                                                                                 |
| —                           | **DECISION** | Whether an operational event can be recorded twice when a commit's outcome is unknown. `NotifyingOperationalEventRecorder` records the event alone if the event and its notification cannot commit together — but a rejected transaction does not prove nothing landed: Postgres can commit and then lose the connection before the client hears about it. A dedupe-keyed event then reads `occurrence_count = 2` for one occurrence; an event with no dedupe key gets a second row. | Phase 2 accepts the over-count. Both costs are bounded and visible in the log; losing the event is neither, because the condition's next occurrence would be a repeat rather than a new one and nothing would announce it until it resolved and came back. Closing the window needs an identity the retry can look itself up by — a caller-supplied event id on the port, or a transaction-outcome probe. Neither is invented here. |
| —                           | **DECISION** | What happens to operational events after some number of years. The table is append-only by a database trigger and nothing removes a row, so it grows without bound. Dedupe collapses a repeating condition onto one row with a counter, which removes the growth mode that hurt the legacy log group, but not the long tail.                                                                                                                                                         | Phase 2 deliberately ships no retention rather than weakening the append-only guard to give a drafted setting something to configure (ADR-0020). The honest options are archival to cold storage, or an argued decision to permit aged deletion. Neither is invented here.                                                                                                                                                          |

## Blocks Phase 3 — engineering prerequisites

Not product questions. Two pieces of work must land, each in its own PR, before
Phase 3 introduces provider and panel credentials or anything is deployed for
real. Both are recorded here so that "Phase 2 is done" is never mistaken for
"this can be run".

### `BLOCKER-DEPLOY` — the Deployment MVP — **CLOSED**

Closed by the deployment/installer checkpoint after Phase 2. What it asked for
now exists: an immutable multi-stage image pinned by digest, a production
Compose topology where only the edge publishes a port, a Caddy TLS layer, an
idempotent Ubuntu installer, and `botctl` with status, version, backup, update
and rollback — update holding an exclusive lock, migrating from the target
release's own compiled migrator, and activating only after a real readiness
check. See [ADR-0022](adr/0022-deployment-topology.md) and
[docs/deployment.md](deployment.md).

**Closed as an engineering prerequisite, not as a production rollout.** No part
of this has been run against a real server. `docs/vps-acceptance.md` is the
checklist to run on a fresh staging VPS, and it is the thing that decides
whether this model can carry a customer — CI cannot issue a certificate, reboot
a host, or prove that DNS points anywhere.

Two things this checkpoint deliberately did NOT do, recorded so they are not
mistaken for oversights:

- **No backup rotation.** Dumps accumulate in `/var/backups/nexa`. Retention is
  an operator decision and no duration is invented here, exactly as for the
  notification and operational-event tables. (This is `botctl backup`'s update
  safety net only. The DR pipeline's archive FILES under `BACKUP_WORK_DIR` do have
  a retention policy since Program E5 — `backup.archive_keep_count` /
  `backup.archive_keep_days`, `docs/backup.md` § Archive retention.)
- **OQ-E5-OFFHOST: RESOLVED (Round 4 PR-E, E4/E5) — the off-host copy is Telegram, in
  parts.** The 50 MiB bot ceiling no longer stops it: an archive above 45 MiB is
  delivered as ≤ 45 MiB parts (`.7z.001`, `.002` …, 7-Zip's own volume layout — byte
  ranges of the one verified archive), each its own document with its own recorded
  outcome and Telegram message id, followed by one summary message with every part's
  SHA-256 and the restore instruction. Delivery of ALL parts to the BACKUPS topic IS the
  off-host copy; a partial delivery opens `backup.delivery_partial` (ERRORS topic) and
  the local copy is kept. The local copy is removed only once every part has a message
  id, outside the newest `backup.local_copies_keep` (default 1, 0 allowed). Residual,
  owner-only: the operations group's membership is who can read the parts (a 7-Zip
  archive opens with the backup password alone, so keep the password out of that
  group), and Telegram's own retention of old documents is not controlled from here.
  An object-storage destination remains possible later behind the same router; nothing
  requires it now.
- **No secret rotation tooling.** Rotating the database password or the KEK on
  a live installation has no supported procedure yet; the KEK half of that
  belongs to `BLOCKER-SECRETS-V2` below.
- **Release provenance is trust-on-first-use.** A release is pinned by digest,
  so a tag cannot be repointed under an installation once it has been resolved.
  Nothing verifies who BUILT that digest: `nexa_resolve_digest` trusts whatever
  the registry answers with the first time a version is named, so anyone able to
  publish to the package — a leaked `packages: write` token, a compromised
  runner — can publish a digest every installation will then faithfully pin.
  Closing it means signing at publish time and verifying before the pull, which
  is a key-management decision of its own. The digest-first model is arranged so
  that step can be added without changing anything else.
- **Migration compatibility now has a mechanism, but not a proof.**
  `tests/integration/migration-compatibility.test.ts` replays the previous
  release's operations against this release's schema in a scratch database, and
  refuses the obvious contracting statements in incoming migrations. That is
  evidence for each transition as it is made. It is NOT a general guarantee for
  all future migrations: the replay exercises the operations written into it,
  and a migration that breaks something it does not name would still pass.
  Widening the replay as the surface grows is the open work.

### `BLOCKER-SECRETS-V2` — the secret envelope

**Partly closed — the current truth, and the one every other document points here.**
The v2 envelope, the keyring, the bounded rewrap and `secrets retire-check` all
exist; new writes are v2 and bound to their purpose, tenant and row. An explicit
`SECRETS_ACCEPT_V1` always wins; when it is absent the default follows the
keyring's configuration format (`acceptsV1` in `config.schema.ts`): OFF on a host
configured with the canonical `SECRETS_KEYS`, ON on a host still configured with
the legacy `SECRETS_KEK` alias. What remains open is the LAST step: a v1
ciphertext written by an earlier release is still readable on the legacy-configured
hosts and therefore still transplantable there. Closing it means a release that
drops the legacy `SECRETS_KEK` alias and refuses v1 for everyone, after
`botctl secrets status` reports no v1 rows on the installations that matter.
The description below is kept because it is the reasoning that produced the
design.

The v1 cipher encrypts a secret as an opaque value. Two consequences, neither
acceptable once panel and gateway credentials exist:

- **Ciphertext is not bound to its context.** There is no associated data, so a
  value encrypted for one purpose, tenant or row decrypts perfectly well in
  another. Anyone who can write a ciphertext column can transplant a credential
  between rows.
- **Rotation does not actually work.** Rows carry a `key_id`, but exactly one
  KEK is configured, so after rotating it the old rows cannot be read at all.
  The column records which key was used and nothing can use it.

A separate hardening PR must deliver: a canonical secret context (purpose,
tenant, owning row) bound as AEAD associated data; a versioned v2 envelope; a
configured keyring of decryption KEKs with one explicit active encryption KEK;
v1 decryption kept working; new writes as v2; bounded, idempotent re-encryption
to the active key; and a safe retirement procedure for a retired KEK. With
tests proving a ciphertext cannot be transplanted across purpose, tenant or
row, and that a rotation decrypts with the old key while encrypting with the
new one.

Not attempted inside the Phase 2 PR: silently changing the stored secret format
in an already-large change is how a format migration becomes an outage.

## Blocks Phase 3 — providers

| Id            | Type    | Question                                                                                                          | Fallback                                                  |
| ------------- | ------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `UNK-P004`    | UNKNOWN | Does the inbound template actually capture protocols, or only verify that a username exists on the remote panel?  | Capture explicitly; do not infer.                         |
| `UNK-XUI-007` | UNKNOWN | Where does a service's device number come from?                                                                   | Explicit field on the service.                            |
| `UNK-XUI-012` | UNKNOWN | Does an unreachable panel automatically block purchases, or only raise an alert? Only the alert is confirmed.     | Block purchases; surface the reason.                      |
| `UNK-XUI-009` | UNKNOWN | The current value of nearly every per-panel setter is unreadable — "the only way to read one is to overwrite it". | Not a question for us: our settings are readable by rule. |

## Blocks Phase 4 — pricing

| Id                           | Type         | Question                                                                                                                                                                                                                                       | Status                                                                                                                                                 |
| ---------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SBR-033`, `UNK-S012`, `O-1` | **DECISION** | Pricing precedence across list price, tier price, custom-range price, per-user discount, reseller discount, discount code and cashback. `PRICING_PRECEDENCE = UNKNOWN` — the concept is absent from the legacy model, not merely undocumented. | Proposed in `PRICING_PRECEDENCE` in `@nexa/contracts`, **pending owner sign-off**. Seven ordered steps; wallet and cashback are settlement, not price. |
| `UNK-WEB-003/004`            | UNKNOWN      | Custom-pricing bands: absolute or per-unit? How do overlapping rules resolve? Legacy rules have no priority, no enabled flag and no date scope, and overlap by design.                                                                         | Overlaps become a database error via an exclusion constraint. The arithmetic question remains open.                                                    |
| `SBR-035`, `O-8`             | **DECISION** | The custom-service pricing formula. One observed price point, roughly 11% over the fixed ladder.                                                                                                                                               | Default: per-unit × 1.10, pending sign-off.                                                                                                            |
| `SBR-012`                    | UNKNOWN      | What does "first purchase only" actually do at runtime — hide the product, change its price, or gate checkout? Mechanism known, behaviour not.                                                                                                 | Gate at checkout.                                                                                                                                      |
| `UNK-S010/011`               | UNKNOWN      | Does a discount code's total-uses cap count distinct users or redemptions? No edit path exists to inspect it.                                                                                                                                  | Redemptions, with an explicit `cap_counts` field.                                                                                                      |
| `UNK-S022`                   | UNKNOWN      | Is "multi-location" real multi-panel routing or only a label, and what is "dedicated single-location"?                                                                                                                                         | Modelled as explicit panel selection.                                                                                                                  |

## Blocks Phase 5 — orders, payments, wallet

| Id                    | Type         | Question                                                                                                                                                                | Fallback                                                                                                    |
| --------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `UNK-T003`            | UNKNOWN      | Does an unpaid order row exist server-side at checkout-display time? The legacy checkout assigns a username before payment.                                             | An order exists from checkout; a service does not.                                                          |
| `UNK-PR-007`          | UNKNOWN      | What does approving a receipt actually credit — the wallet, an order settlement, or a payment confirmation?                                                             | Receipt approval credits the wallet; order settlement is a separate step.                                   |
| `UNK-PR-008/009/010`  | UNKNOWN      | The receipt status enum; whether approval is reversible; whether reviewer identity and time are recorded. No approved/rejected history is reachable at all.             | Explicit state machine, reversible with a reason, reviewer and timestamp always recorded.                   |
| `FBR-007`, `PRBR-003` | **DECISION** | Should unreviewed timer-based auto-approval exist? In the legacy system money claimed by an uploaded receipt can be credited with no human ever seeing it.              | Recommend: no silent auto-approval. If kept, it needs bounds, an audit actor of `SYSTEM_JOB`, and an alert. |
| `FBR-008`             | UNKNOWN      | Per-gateway or global amount limits — which wins?                                                                                                                       | Most restrictive.                                                                                           |
| `UNK-UM-005`          | UNKNOWN      | Can a wallet balance actually go negative, or is the ceiling only a purchase gate?                                                                                      | A purchase gate. Negative balances need an explicit ledger reason.                                          |
| `UNK-UM-010`          | UNKNOWN      | Three service-deletion variants exist. Which of them refunds?                                                                                                           | None implicitly. A refund is its own operation.                                                             |
| `UNK-UM-009`          | UNKNOWN      | Does activating or deactivating a config affect the bot only, the external panel, or both?                                                                              | Both, explicitly, with the panel as the reconciled side.                                                    |
| —                     | **DECISION** | Where do exchange rates and gateway fees come from? Neither exists anywhere in the legacy system: no rate field on any gateway, no Stars conversion rate, no fee field. | Centralised rate source with immutable snapshots. Provider to be chosen.                                    |
| `FBR-012`, `O-7`      | UNKNOWN      | Per-tier top-up minimums are inverted — the middle tier's minimum exceeds both others. Policy or configuration accident?                                                | Carry forward, flagged for review.                                                                          |
| —                     | UNKNOWN      | What is the "universal gateway" (`درگاه همگانی`)? Its two controls were never opened.                                                                                   | —                                                                                                           |

## Blocks Phase 7 — resellers and promotions

| Id           | Type         | Question                                                     | Fallback                                                  |
| ------------ | ------------ | ------------------------------------------------------------ | --------------------------------------------------------- |
| `O-2`        | **DECISION** | Reseller monthly-floor basis and calendar.                   | Paid purchases; Jalali month with a 48-hour grace period. |
| `O-3`        | **DECISION** | Reseller membership price and recurrence.                    | Entitlement with an expiry; feature ships disabled.       |
| `O-4`        | **DECISION** | Reseller settlement policy.                                  | Prepaid.                                                  |
| `O-6`        | **DECISION** | Do the three cashback sources stack?                         | Max wins.                                                 |
| `O-9`        | **DECISION** | Referral anti-abuse minimum-purchase floor.                  | On by default.                                            |
| `UNK-UM-006` | UNKNOWN      | Is referral binding immutable, and can an admin override it? | Immutable; override is an audited administrative action.  |

**`O-2`, round N package D.** The owner's round N brief decided the basis and calendar and
it is built as tracking only (`docs/round-n-reseller-audit.md` §3): WP12's reseller sales
amount (paid purchases under reseller terms, fully refunded orders excluded) over the
calendar month in the tenant's timezone and calendar (Jalali by default). There is no
consequence, so the 48-hour grace period has nothing to delay and is not built. Mirza's
declared loss of reseller status below the floor is PARTIAL evidence (never observed) and
is deliberately not implemented; `UNK-RGS-007` and `UNK-RGS-008` stay open as evidence
questions about Mirza, not as Nexa behaviour.

## Blocks Phase 8 — reporting

| Id                                    | Type    | Question                                                                                                                  | Fallback                                                                                      |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `UNK-RSV2-006`                        | UNKNOWN | What timestamp basis does each metric filter on — created, paid, completed or renewed? No legacy metric states it.        | Every metric declares its basis in the registry. No default.                                  |
| `UNK-RSV2-001`                        | UNKNOWN | Which "buyer" definition do bulk tools target? Two definitions inside one feature: 56,792 and 27,732.                     | One definition in the registry; bulk tools name which they use, with a counted preview.       |
| `UNK-RSV2-007`                        | UNKNOWN | Do order counts include non-active statuses?                                                                              | Declared per metric.                                                                          |
| `UNK-WEB-007`, `UNK-RSV2-003/004/012` | UNKNOWN | Several persistent unexplained gaps, including a 6.5% renewal-total mismatch and a 916,550 residual in one user's report. | A nightly cross-check job recomputes headline metrics independently and alerts on divergence. |

---

## Conflicts recorded, not resolved

| Id                 | Conflict                                                                                                                                                                                                                                                                                                                                                                                                                                              | Status                                                                                                                                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `C-BACKUP-CHANNEL` | The architecture review (ADR-013, ACCEPTED) says backups must **never** be delivered through Telegram — object storage only, with Telegram receiving a checksum notification. The product brief asks for encrypted scheduled backups **with Telegram delivery** plus off-server storage.                                                                                                                                                              | **Owner chose to keep Telegram delivery as a requirement.** The accepted risk is recorded in `docs/adr/0011-backup-delivery.md`, along with the compensating controls the eventual design must carry. Revisit before Phase 8.                                                                            |
| `C-RLS`            | The architecture review (ADR-004, ACCEPTED) requires Postgres row-level security alongside the repository guard.                                                                                                                                                                                                                                                                                                                                      | **Resolved 2026-11-01: RLS adopted** (`docs/adr/0037-row-level-security.md`, superseding `docs/adr/0004-tenant-isolation.md`).                                                                                                                                                                           |
| `C-LEDGER-COUNT`   | The review calls the ledger vocabulary "the 24-value reason enum" but its own verbatim list enumerates 25.                                                                                                                                                                                                                                                                                                                                            | The list is authoritative. `LEDGER_REASONS` has 25 entries.                                                                                                                                                                                                                                              |
| `C-TXT-COUNT`      | The bot-text phase reports the web store as **40 groups totalling more than 1,000 keys**, of which `users` is one group of 608. The Web Admin phase reports the store as **608 `users.*` keys, full stop**, and its own crossmap resolves a 608-vs-36 contradiction in favour of the web figure. Both are labelled VERIFIED_BY_UI, and `CON-WEB-002`, which would settle it, is not in the sanitized corpus.                                          | **Unresolved, and it does not need resolving.** Nexa's catalogue is authored per emitter (ADR-0016), so neither number is a target. Recorded because the Phase 0 docstring's "~650-key catalog" figure came from the smaller reading and should not be mistaken for a plan.                              |
| `C-TXT-BAKED`      | Phase 0 and Phase 1 documentation states as fact that saving from the legacy edit screen "once baked an admin's own name into `{first_name}` for roughly 13,700 customers". The bot-text investigation records the opposite: `**NO TEXT VALUE WAS MODIFIED** … Not one character was ever composed or sent to the bot during this phase`, and TBR-TXT-013 labels the rendering VERIFIED_BY_UI but the consequence INFERRED and deliberately untested. | **Resolved in favour of the research.** The claim was corrected in `docs/conventions.md`, `@nexa/contracts` and `@nexa/i18n` at the start of Phase 2. The hazard is real and the design rule is unchanged; the incident is not. The recorded text corruption is INCIDENT-FIN-001, a different mechanism. |
| `C-MODULE-TREE`    | The review's §3 module tree (`src/commerce/ordering`) and its agent-ownership section (`modules/ordering`) disagree on nesting.                                                                                                                                                                                                                                                                                                                       | Reconciled as `src/modules/<context>/<submodule>`; recorded in `docs/adr/0002-module-boundaries.md`.                                                                                                                                                                                                     |

---

## Accepted Phase 2 tradeoffs

Decided deliberately, with the consequence stated. Not questions, and not
oversights.

| Id                        | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Where                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `TRADEOFF-NOTIF-RETAIN`   | **No automatic retention or archive for notification intents in Phase 2.** Delivery attempts and released claims (`notification_released_claims`) remain append-only evidence. All three tables therefore grow without bound on a sufficiently long-lived installation, and a notification whose claim was ever returned cannot be deleted at all — the released-claim table has a foreign key to it and no-delete triggers of its own. Released claims are also accounting, not only history: spend is `attempt_count` minus these rows. No retention duration is invented; whoever adds one must decide archival, duration, evidence and history, referential integrity, released claims and the arithmetic that depends on them, storage bounds and any change to the append-only policy, in an ADR. | [ADR-0018](adr/0018-notifications.md)              |
| `TRADEOFF-OPSLOG-RETAIN`  | **No retention sweep for operational events.** Deleting them would require an actor allowed to delete evidence, which no role holds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | [ADR-0020](adr/0020-operational-events-phase-2.md) |
| `TRADEOFF-SWEEP-TENANT`   | **`failExhausted` is deliberately independent of the tenant's current ACTIVE status.** It records terminal bookkeeping for attempts genuinely spent while the tenant was active. Tenant status governs whether we SEND, not whether completed attempt history may be terminalized.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | [ADR-0018](adr/0018-notifications.md)              |
| `TRADEOFF-SENDTEST-LOSER` | **A concurrent `sendTest` idempotency loser rolls back with a conflict** rather than waiting to replay the winner immediately. The winning result is durable, so a later retry replays it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | [ADR-0021](adr/0021-control-plane-concurrency.md)  |

## Accepted Phase 3A tradeoffs

Decided deliberately, with the consequence stated.

| Id                               | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Where                                                       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `TRADEOFF-SSRF-PRIVATE`          | **Private and internal addresses are reachable by design.** A self-hosted panel on RFC1918 space is Nexa's ordinary case, so the policy refuses only destinations that are never a panel (link-local and every cloud metadata service, multicast, reserved, broadcast, unspecified, loopback unless explicitly enabled) and allows the rest. The residue this leaves is a malicious operator using their own installation as a port scanner against their own network, distinguishing hosts by normalized failure kind and latency. Closing it requires an egress proxy that can reach panels and nothing else — a deployment topology decision, not a code one.                                                                                                                                                                                                                          | [ADR-0023](adr/0023-providers-panels-credentials-health.md) |
| `TRADEOFF-HEALTH-LATEST`         | **One health row per panel, replaced on each probe; no history.** "When did this panel start failing" is not answerable from `panel_health` alone. An unbounded health-event table is a retention problem bought before a question has been asked that needs it, and the operational log already exists for transitions worth narrating.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | [ADR-0023](adr/0023-providers-panels-credentials-health.md) |
| `TRADEOFF-CAPS-DECLARED`         | **Capabilities are read from the adapter descriptor, never persisted.** No SQL query can filter panels by capability. The alternative — a cache of discovered capabilities — can be wrong in the one direction that matters, listing a capability a panel has lost and driving an operation that fails half-done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | [ADR-0023](adr/0023-providers-panels-credentials-health.md) |
| `TRADEOFF-SSRF-PLAINTEXT-NAME`   | **`http://` to a hostname is refused, even a private one.** A name is treated as public because the URL check cannot resolve it before deciding. `http://panel.lan:2053` is refused; `http://192.168.1.10:2053` is allowed. An operator whose panel is plain http behind private DNS must use its address or front it with TLS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | [ADR-0023](adr/0023-providers-panels-credentials-health.md) |
| `TRADEOFF-TESTS-TYPED-WEB-SPLIT` | **`tests/` is fully typechecked. The exclude list is empty.** All fifteen deferred Phase 1 and 2 files were fixed, and what they were hiding was real: an assertion comparing a template key against a value outside its own union, which could never be true and had been passing vacuously; a notification fixture built from a destination shape that no longer exists; port doubles implementing half an interface. One file remains outside `tsconfig.tests.json`, and it is not a gap — `session-view.test.ts` imports a `.tsx`, so checking it needs `jsx` and the DOM lib, which the other test files must NOT have or a node-only test could name `document` and still compile. It is checked by `tsconfig.tests.web.json`, and `pnpm typecheck:tests` runs both. A new test importing a `.tsx` fails the node config with TS6142, which is the signal to add it to the web one. | `tsconfig.tests.json`, `tsconfig.tests.web.json`            |

## Open, Phase 3

| Id                       | Question                                                                                                                                                                                         | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNK-XUI-010`            | Which authentication mechanism does the Sanaei / 3x-ui panel this installation talks to actually use, and at which version?                                                                      | **Closed in 3B, row left for history (WP15 ledger correction).** `packages/contracts/src/provider.ts` records it CLOSED: the upstream v3.7.0 source settles the auth modes and the fake reproduces them, and the real v3.7.0 acceptance (`docs/real-panel-acceptance.md`) ran the create path. What follows is the text as it stood before: The descriptor records `USERNAME_PASSWORD` because that is 3X-UI's documented login, and says so explicitly — it is **not** a corpus finding. The corpus marks the panel's API `NOT_EXPOSED`, which is not the same as absent. 3C must confirm against a real panel or a fixture derived from one. |
| `Q-MARZBAN-PROBE`        | The Marzban adapter's endpoints (`POST api/admin/token`, `GET api/system`) come from Marzban's documented API, not from the research corpus, and have not been run against a real panel.         | **Closed by the real Gozargah/Marzban v0.8.4 acceptance** (`docs/real-panel-acceptance.md`, WP15 ledger correction). Before it: Unit tests drive the adapter against a scripted client, so they prove the normalization and not the endpoints. First real-panel contact will confirm or correct them.                                                                                                                                                                                                                                                                                                                                          |
| `Q-CAP-COUNT`            | The descriptor catalogue declares a capability set per provider; the corpus's own feature inventories for the legacy panels enumerate different totals depending on which surface was inspected. | **Open and not blocking.** Nexa's capabilities are declared by adapters, so no corpus count is a target. Recorded so a future reader does not treat a corpus number as a specification.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `UNK-SANAEI-COOKIE-SIZE` | How large a `3x-ui` session cookie and CSRF token does v3.7.0 actually mint?                                                                                                                     | **Open.** The adapter bounds both at one kilobyte before putting them in a header, and the comment there used to assert 32 characters as a measured fact. It is not one: nothing in `docs/research/` records either size, and the upstream reading done for 3B covered the auth FLOW, not the session store. The bound is chosen as a bound — far above any plausible id, far below a header limit — and is written as that. If a panel is ever found to mint a serialized session payload rather than an id, every session-mode probe against it becomes `MALFORMED_RESPONSE`, so the number is worth measuring before the first real panel.  |

### Closed during Phase 3A review

| Id                           | Was                                                                                                               | Now                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRADEOFF-SSRF-PIN-UNTESTED` | The DNS-to-socket pin was verified by reading the code. A mutation deleting it left every `safe-http` test green. | **Closed.** `tests/unit/safe-http-dns-pin.test.ts` drives a real TLS socket against two servers on the same port and different loopback addresses, and asserts which one answered. Deleting the pin, re-resolving inside it, or restoring connection pooling each turn it red on the destination. Fixing the test found the pin was broken outright for every hostname (`all: true` callback shape) — see ADR-0023. |

## Resolved

Answered by an explicit decision, with the ADR that records the reasoning. Kept
here so the question and its answer stay together.

| Id                       | Question                                                                         | Answer                                                                                                                                                                                                           | Where                                             |
| ------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `UNK-GTL-002/006`, `O-5` | Is a trial allowance a cap or a remaining balance, and what does `0` mean?       | A cap and a consumed count, stored separately, plus an optional persistent per-customer override. A global reset zeroes consumption and leaves overrides intact. `0` means zero trials and never unlimited.      | [ADR-0015](adr/0015-trial-allowance-semantics.md) |
| `ADR-0009` §1            | Telegram Login Widget, local credentials, or both, for the Web Admin?            | Username and password. The Login Widget makes Telegram an availability dependency of fixing Telegram, and account recovery becomes unrecoverable locally. `admins.telegram_user_id` is a link, not a credential. | [ADR-0013](adr/0013-web-admin-authentication.md)  |
| `ADR-0009` §3            | Does a role change take effect next request, or invalidate in-flight sessions?   | Next request. Sessions carry identity, never authority — permissions are resolved per request. Disabling an administrator additionally revokes their live sessions on the spot.                                  | [ADR-0013](adr/0013-web-admin-authentication.md)  |
| `UNK-ADM-005`            | Can a restricted admin reach admin management and escalate their own privileges? | Not here, whatever they hold: an administrator can never change their own roles or status. The question about the LEGACY system stays unanswered; the answer for ours is settled.                                | [ADR-0014](adr/0014-rbac-model.md)                |

## OQ-3D-01 — is an operator's own probe rate limit management-facing?

**Status: UNRESOLVED. Recorded rather than guessed.**

`panel.probe.limited` / `panel.probe.ok` (`PanelService`) and
`panel.monitor.tenant_budget_exceeded` / `_ok` (`PanelMonitorService`) are
structurally twins: tenant-scoped, deduped, opening and closing, over the _same_
token bucket. The monitor's pair is in `MANAGEMENT_EVENT_CODES`; the operator's
pair is not.

The asymmetry is deliberate and is argued in `packages/contracts/src/ports.ts`
and pinned by a test: the monitor's exhaustion is nobody's doing and nobody is
watching, whereas an operator who presses "test connection" too often is told so
synchronously, in the response, with a retry-after. Promoting the second would
put a self-inflicted, self-explaining refusal on the page reserved for things
nobody has seen yet.

**What is genuinely unknown** is whether an operator would want the _pattern_ —
a tenant whose manual testing repeatedly exhausts its budget — surfaced as a
management condition rather than only as individual synchronous refusals and a
Telegram projection. That is a product question about what the alerts page is
for, and the owner's revision 21 and 25 answer the general shape of it without
answering this case.

**Trigger to revisit:** the first report of an operator being surprised that
repeated probe limiting left no trace on the alerts page, or the first tenant
large enough that manual testing competes with the monitor for the budget.
Whoever revisits it changes the comment in `ports.ts` and the exclusion test in
`tests/unit/web-money-and-scope.test.ts` together.

## OQ-3D-02 — a malformed request refused before the guard leaves no `access.permission_denied`

**Status: UNRESOLVED — OPEN, NOT MERGE-BLOCKING. Classified in round 45; recorded
rather than argued away a fourth time.**

Classified, not redesigned. Merge-blocking would need a production defect that
weakens authorization or discloses something; this does neither — every
remaining case is answered `400` before the guard, tells the caller nothing,
and changes no state. Resolved would need an authoritative fix for each
remaining case; the ones listed under "What is still open" below need the
parse moved inside the lock of two identity mutations, or a permission that
only the parsed body can name, and the one attempt to guess that permission
from the raw body refused a legitimate operation and wrote a false record for
it. So it stays open, with its cases pinned one by one, and it does not hold
the branch.

An unprivileged but authenticated caller who sends a request the server cannot
parse is answered `400` and no `access.permission_denied` is recorded — that
event is written by the guard, and on those paths the guard never runs. The
same caller sending a well-formed request is answered `403` and the record is
written. So an operational-log entry that exists to be a security fact about
people can be suppressed by malforming the request.

**What is settled.** The exposure is the missing audit record, not a
disclosure: a `400` tells the caller nothing about what they may read, and
every path that would reveal something still authorizes first.

**What is not.** Which order the API should have, and whether the inconsistency
below is worth removing. Five successive attempts to state a RULE governing
it were each falsified by a case on an endpoint the rule named:

- "It is uniform; every surface parses before authorizing." False —
  `POST /settings/:key`, `POST /features/:key`, `POST /templates/:key` and
  `GET /panels/:id` hand the raw value to the service, which authorizes first.
- "A query string is parsed in the controller; a path parameter or body is
  handed to the service." False in both directions —
  `GET /notifications/:id` parses `uuidV7Schema` in the controller, and
  `/ops-log` splits inside itself.
- "Within `/ops-log`, `scope`, `severity`, `code` and `open` are
  service-parsed." False for `open`, which is `openFlag.parse(query.open)` in
  the argument list of the service call and therefore evaluated before it. The
  three that were listed correctly had assertions that DISCRIMINATED which
  side of the guard they were parsed on; `open` had assertions but none that
  did — it was pinned at 400 all along by `refuses an open filter that is
neither true nor false`, which cannot tell the two orders apart.
- "The ordering is per-PARAMETER." Still too general. It is per
  (parameter, MALFORMATION): `singleValued` refuses a REPEATED key in the
  controller, so `?scope=ALL&scope=ALL` is a 400 from a caller for whom
  `?scope=BOGUS` is a 403 — the same parameter, the same endpoint, the same
  caller.

- "A body is handed to the service, which authorizes first." False for every
  panel WRITE: `PanelService` parsed the body before it authorized on create,
  update, credentials, status and test, so an unprivileged caller posting
  `{nonsense:true}` was answered 400 and left no `access.permission_denied` —
  including on `panels.credentials.rotate`, the CRITICAL permission. **This
  one was FIXED** rather than recorded, because unlike the query cases the
  same layer already did it the other way round in settings, features,
  templates and the notification test. Pinned by
  `panels-http.test.ts` › records the denial even when the body is nonsense.
- And the same defect again in `AdminManagementService.create`, which parsed
  before `assertMayAttempt` while `setStatus` and `setRoles` in the SAME FILE
  authorized first — the one operation that mints a credential with roles
  attached. The round that fixed the panels said in three documents that "the
  panel service was the last to follow a rule the others kept"; it was not,
  and that sentence is corrected here. **The FIRST guard is fixed** and pinned
  by `admin-http.test.ts` › records the denial on create even when the body is
  nonsense.
- The SECOND guards are a different problem and are **not** fixed. See
  "Why the second guards cannot be pre-authorized" below.
- And once more INSIDE the file that had just been fixed: `create`'s second
  guard, `panels.credentials.rotate`, is gated on the parsed body, so an actor
  holding `panels.edit` but not the rotate permission could suppress the
  CRITICAL denial with a malformed idempotency key. Closed by authorizing on
  the raw body's shape when it mentions credentials at all. Pinned by
  `panels-http.test.ts` › records the CREDENTIALS denial on create, even with
  a malformed body.

The honest reading is that nothing decides this at all: the ordering follows
wherever each value happens to be validated, and five attempts to state it as
a rule were each falsified by a case the rule itself named. It is not stated
as a rule anywhere any more; the cases are pinned instead.
Making it uniform means moving every query parse behind the guard, which a
surface cannot do — it does not resolve permissions — so it means moving the
parsing into the application services, which is a change across three
controllers and every query schema, and is not what Phase 3D was asked for.

### Why the second guards cannot be pre-authorized, and what was learned trying

Some refusals depend on a permission that is only KNOWN once the body is
parsed. `admins.permissions.edit` is required when a request grants or removes
the owner role; `ADMIN_PRIVILEGE_ESCALATION` is raised when a request confers
authority the actor does not hold. Which permission applies is a function of
what the body asks for, so there is no permission to check before the parse —
only a guess at one.

**A guess was tried, measured, and reverted.** `mentionsOwnerRole` scanned the
raw body for the owner role and pre-authorized `admins.permissions.edit`. It
was wrong in both directions, and the second is the reason it is gone:

- Too NARROW. It required `Array.isArray(roleKeys)`, so `roleKeys: 'owner'` as
  a bare string went back to 400 with no record — the hole it was written to
  close, one keystroke away.
- Too WIDE, and harmful. The authoritative guard fires on the locked DELTA
  adding or removing owner; the guess fired on the body MENTIONING it. So an
  actor with `admins.edit` editing an existing owner's other roles — who must
  keep `owner` in the list, or trip the remove gate — was REFUSED an operation
  the system permits, and the refusal wrote a `DENIED` audit row and an
  `access.permission_denied` event describing an escalation attempt that never
  happened. Measured: parent RESOLVED with +0/+0; with the guess REJECTED with
  +1/+1. In the module whose whole thesis is audit fidelity, and on a row that
  reaches the Management Alerts page and never resolves.

A false record is worse than a missing one. The guess is reverted.

**What is still open**, all measured at +0/+0 with a malformed body and +1/+1
with a well-formed one:

- `create` and `setRoles` granting the owner role.
- `setRoles` removing it, and `setStatus` on an owner — these depend on the
  TARGET's roles rather than the body, and could be closed authoritatively by
  moving the parse inside the lock and gating on the locked `current`. That is
  a restructure of two locked mutations, not a Web Admin change.
- `assertGrantsNoMorePrivilegeThanHeld`, which covers every delegable role and
  is called "the more serious of the two" by the code that reports it.
- `POST /admins/:id/roles` and `POST /admins/:id/status`, where
  `admins.controller.ts` parses the path id before the service authorizes —
  the same construct as `GET /notifications/:id` above, on two WRITE routes.

**Trigger to revisit:** the phase that restructures the identity mutations, or
the first audit review that asks why a denied escalation left no trace.

**Trigger to revisit:** an operator or an auditor asking why a denied attempt
is missing from the log, or the first phase that adds an endpoint whose denial
record is relied on for anything more than reading. Whoever revisits it changes
the two tests that pin the current matrix together —
`panels-http.test.ts` › does not decide 400-before-403 by a rule, and the cases
are pinned one by one, and `web-admin-v2.test.ts` › splits 400-before-403
INSIDE one endpoint, by parameter.

## OQ-3D-03 — a denial writes its operational event twice

**Status: RESOLVED (round 45).** One denied request writes ONE
`access.permission_denied` event and ONE `DENIED` audit row, on both paths,
and the counts are pinned exactly.

**What it was.** Every refusal on a non-transactional guard call that went
through the shared recorder wrote `access.permission_denied` **twice**: `permission-guard.ts` recorded it whenever
no transaction was passed, and `recordMutationDenial` recorded it again for the
same attempt. `PanelService.authorize` and the other early checks — settings,
features, notifications — pass no transaction, so both fired: measured at two
rows per denied request. The code is in `MANAGEMENT_ONE_SHOT_CODES` and never
resolves, so an operator counting denials on the alerts page counted double,
permanently, and always had. Inside `runAuthorizedMutation` (and the panel
monitor, which checks inside `uow.run`) the guard is passed `tx`, writes
nothing, and the recorder was the only emitter — one and one, correct.

**What owns the record now.** The GUARD is the single authority for the
operational event. `PermissionGuard.check` still writes it only when no
transaction is passed — the reason is unchanged: writing from inside a
transaction takes a second pool connection while holding one, and deadlocks the
process at pool exhaustion — and it now marks the error it throws with whether
it did (`denialEventRecorded`, a non-enumerable symbol property, so it never
reaches the 403 body). `recordMutationDenial` writes the event only when the
guard says it could not, and writes the `DENIED` audit row unconditionally, as
before. Identity's `runLockedMutation`, the other after-the-fact recorder, asks
the same question (round 46), which is the reason it stays one event when an
in-lock check stops passing `tx` — pinned directly in round 48. Both recorders
write the audit row FIRST (round 48): the two writes are not atomic, and the
order decides which survives an operational log that is down. No caller decides: the six pre-transaction sites (five panel writes,
settings, features, notifications, templates' set and revert, and
`system.ping` on both surfaces — templates joined the shared recorder in
round 49 and the ping in round 52; the other four were unchanged) and
`runAuthorizedMutation` take the same code path they took before.

The two alternatives were a parameter (`{ eventRecorded }`) threaded through
every caller, which is the route-by-route shape the owner ruled out and the
next site would forget, and a field in `details`, which is serialised into the
403 body. A symbol on the error is neither.

**What is pinned.**

- `tests/unit/authorization.test.ts` › one denial is one event and one audit
  row — both branches, exactly: pre-transaction (guard event, recorder audit)
  and in-transaction (recorder event and audit), plus the marker staying off
  the wire.
- `tests/integration/panels-http.test.ts` › records the denial even when the
  body is nonsense — per route, for ONE request, `events === 1` and
  `audit === 1`, malformed and well-formed, on all five panel writes.
- `tests/integration/transactional-authorization.test.ts` › records an EARLY
  refusal the same way in every phase — settings, the shared recorder, exactly
  one event; the `some(...)` floor it replaces held under the duplicate.
- `tests/integration/admin-http.test.ts` › records the denial on create even
  when the body is nonsense — identity, exactly one and one.
- `tests/integration/identity-concurrency.test.ts` › refuses a REMOVE-ONLY
  setRoles whose actor lost admins.edit — the in-lock path, exactly one event,
  `WARN`, naming the actor (rounds 46 and 48); › records ONE event and ONE
  audit row when the in-lock check has already written the event — the guard's
  marker consulted by `runLockedMutation` (round 48); › writes the DENIED
  audit row even when the operational-event write fails — audit first (round
  48).
- `tests/integration/codex-findings-round-2.test.ts` › names the permissions
  the actor tried to confer, not "unknown" — an escalation refusal, which the
  guard never sees, leaves exactly one event naming what the audit row names
  (rounds 47 and 48).
- `tests/unit/authorization.test.ts` › writes the audit row before the event,
  so a failing event write cannot cost it — the shared recorder's order
  (round 48); › an audit failure costs the event, and is what the caller sees
  (round 49); › IN-transaction: the guard writes nothing, the recorder writes
  the event and the audit row — WARN, this permission, this actor (round 50).
- `tests/integration/transactional-authorization.test.ts` › records a
  TEMPLATES early refusal as one audit row and one event, and a non-denial as
  nothing — templates on the shared recorder, authorized before parsed
  (rounds 49–50); and every authority-revocation barrier case, parametrised and
  literal, asserts exactly one DENIED row and one WARN event naming the
  case's literal permission (rounds 50–52; the session-revocation case has
  no denial to pin).

Falsified in `docs/phase3d-falsification.md`, round 45: emitting from both
(AV1) fails the pins as a duplicate, removing the surviving emission (AV2)
fails them as a missing event, removing the audit write (AV3) fails them as a
missing audit row.

## OQ-3D-04 — an operational-log outage on the pre-transaction path leaves no audit row

**Status: UNRESOLVED — OPEN, NOT MERGE-BLOCKING. Recorded in round 49 rather
than decided on a guess.**

Round 48 wrote "both recorders write the audit row first, so an operational
log that is down costs the event and never the audit row". True of the two
after-the-fact recorders, and only of them. On the PRE-transaction path — the
eight early routes, templates' two, `system.ping`, identity's three pre-lock
checks, and every VIEW check, which is the path an ordinary unauthorized
request actually hits — the GUARD
writes the event before it has decided to throw the denial. If that write
fails, `check` rejects with the write's error, no `PERMISSION_DENIED` ever
exists, and the recorders (which audit only THIS permission's refusal) write
nothing. The caller sees the outage, not a 403, and the attempt leaves no
audit row.

Pinned as it is, so the limit is stated by a test rather than a sentence:
`tests/unit/authorization.test.ts` › PRE-transaction with the operational log
down: the guard fails before any denial exists.

**Why it is not changed here.** The structural fix is for the guard to catch
its own write failure, mark the error `recorded: false`, and throw the
denial — the recorders would then write the audit row first and re-attempt
the event, whose failure would propagate as it does today. That also changes
what a VIEW check does during an outage: `list` and `get` have no recorder
behind them, so their denial would become a quiet 403 with no event, where
today the outage is loud. Whether a refusal during an outage should be a
quiet 403 or a loud error is an operator-facing decision, not one to take
inside a Web Admin branch.

**Trigger to revisit:** the first operational-log outage in production, or
the phase that gives the guard a logger of its own.

## OQ-3D-05 — a write permission without its read permission has no usable screen

**Status: OPEN — OWNER-DEFERRED, not merge-blocking.** Raised by Codex's
seventh review of PR #15; the owner's disposition is to record it and not to
decide it at the end of Phase 3D.

`SettingsService.set` authorizes on `settings.edit` alone, and the feature
flag and template writes on `settings.edit` and `templates.edit` alike. An
administrator whose role grants the write and whose overrides DENY the read —
`effective = (role ∪ GRANT) − DENY`, so the combination is reachable — holds
a capability the Web Admin cannot offer: `/settings`, `/features` and
`/content` gate the whole page on the view permission, render the denied
state and hide their navigation entries. The server permits a write the
screen does not draw.

**Why it is not decided here.** Neither remedy is a Web Admin change. Requiring
the view permission on the server's write path changes what an existing
permission grants; drawing a write control without the read means editing a
value the actor may not see, which is the write-only settings screen the
registry exists to end. The right answer needs a decision about
read-before-write — every write here carries an `expectedVersion` read from
the page — and whether edit should imply view in the override resolver.
Not a privilege escalation, data loss, tenant isolation or security defect:
the mismatch denies, it never grants.

**Trigger to revisit:** the first override that produces this combination in
a real installation, or the phase that revisits the permission catalogue.

## A request-rate bound on the Telegram webhook belongs at the edge, and the edge cannot yet carry one

**Status: OPEN — recorded by the Architecture Hardening pass (item G).**

`/telegram/webhook/:botInstanceId` is the only route an unauthenticated caller
can usefully reach, and it has no request-rate bound. ADR-0026 records why none
is added inside the application: every admission counter in this codebase is a
conditional write in PostgreSQL on purpose, so a limiter here would convert a
cheap unauthenticated request — one 64 KiB parse and a constant-time digest
compare — into a database write, making a flood a flood against the one component
whose loss takes the installation down.

The right place is the front door, which is `deploy/`'s Caddy. Caddy's built-in
server has no rate limiter, so this needs a plugin in the production image or a
different front door.

**Why it is not decided here.** Adding an unexercised Caddy plugin to the
production image is a deployment change, and the deployment checkpoint has never
been run against a real server — `docs/vps-acceptance.md` is the checklist that
decides that. Adding one unknown to a topology that already has one makes the
acceptance run harder to interpret, not safer.

**Trigger to revisit:** the VPS acceptance run completing, or the first
installation that reports unauthenticated traffic on this route.

## `outbox_messages` retention waits on the reporting projections

**Status: OPEN — recorded by the Architecture Hardening pass (ADR-0027).**

A dispatched outbox row is the causal record of a domain event: which event, in
which transaction, with which correlation id, delivered when. It is the only place
`correlation_id` survives the queue boundary, which is what ADR-0006 says the
column is for.

Unlike `request_idempotency` and `processed_messages`, nothing about CORRECTNESS
needs an old dispatched row — `processed_messages` is what prevents a double
effect, and this is history. So this is the table whose retention is a reporting
question, and it is the one to bound first if any of them needs bounding.

**Why it is not decided here.** The row carries the event payload, and the
reporting projections Phase 4 will add are not designed yet. Choosing an age
before knowing what reads it would mean choosing it from the only fact available
— how large the table is — which is how the legacy system's one-button
"optimisation" came to delete six order classes.

**Trigger to revisit:** the first reporting projection that reads `outbox_messages`,
or the first installation that reports the table as a storage problem.

## Does either provider have a note field on a user at all?

**Status: OPEN — recorded by the Architecture Hardening pass (item L).**

`packages/contracts/src/provider-note.ts` declares the format this installation
would write on a provider-side user — Telegram id first, no `NEXA` prefix, a
500-character budget — and nothing writes it, because no adapter has a write path
to any provider-side user field.

The research corpus says nothing about a provider-side note. Per `CLAUDE.md` that
is `NOT_EXPOSED` — "the UI did not show it" — and never proof of absence, so:

- **Marzban.** `UNKNOWN` whether a user carries a free-text note, and if so what
  its length limit is and whether it survives an update that does not mention it.
- **Sanaei / 3X-UI v3.7.0.** Same three questions. Its client objects carry more
  fields than Marzban's and some are free text, but none has been observed being
  used as a note.

The 500-character cap in the contract is therefore a SELF-IMPOSED budget chosen
to be smaller than any plausible real limit, not a measured constraint. When a
provider's actual limit is known the smaller of the two wins.

**Why it is not decided here.** Resolving it by reading upstream source is
possible and is Phase 4D's work, where the first mutating call is written and the
field can be exercised against the deterministic fake server. Guessing now would
put a number in a frozen contract on the strength of nothing.

**Trigger to revisit:** Phase 4D, the first provider mutation.

## What a reusable operational log contract should render

**Status: PARTIALLY OPEN — recorded by the Architecture Hardening pass (item K).**

`OperationalSubject` now declares the keys an operational event may be searched
by, so a second spelling of one fact cannot appear. Two halves remain open, and
both are stated here rather than implied by the declaration:

1. **Nothing renders it.** The Telegram projector queues exactly five values and
   the Persian template renders only those, so a subject field would be invisible
   in the report group today. Declaring the shape still prevents the second
   spelling; it does not make operators able to see a panel id.
2. **`message` is stored raw and is what reaches Telegram.** `context` is redacted
   on write; `message` is not. Today that is safe by author discipline — a real,
   written-down discipline — but it is an argument rather than a mechanism, and the
   customer-supplied text Phase 4 introduces is exactly what would land there.

**Why the second is not fixed here.** A redactor on `message` has to be a
mechanism rather than a rule, which means either a template-key-and-parameters
shape for every event (so the renderer controls what interpolates) or a redaction
pass with a declared allowlist. The first is the right answer and it is a change to
every existing recorder call site; doing it without the Phase 4 events that
motivate it would mean guessing at the parameter shapes.

**Trigger to revisit:** the first operational event whose message would carry
customer-supplied text — Phase 4A, when a Telegram update can fail.

## Restoring a backup taken by a DIFFERENT installation

**Status: RESOLVED by [ADR-0032](adr/0032-recovery-kit.md) — the Recovery Kit.** Shape 2
below was built: a passphrase-sealed kit, imported as decrypt-only keys with their own
storage (`installation_keys`), audit, dependency-checked removal and a carry across the
cutover. Shape 1 (a pasted KEK) stays refused. Kept as written for the record.

**Original status: OPEN — recorded by the Web Admin Disaster Recovery pass (ADR-0028 § 10).**

An archive's data key is wrapped under the KEK of the installation that wrote it.
This installation holds its own keyring, so a foreign archive fails at the key —
`recovery.archive_foreign_key`, which is a distinct code from a corrupt file
precisely because the two need different actions — and the Web Admin reports it as
«پشتیبانی نمی‌شود» rather than leaving the option out.

The workaround is real and deliberate: add the other installation's KEK to
`SECRETS_KEYS`, out of band, restart, and the archive becomes an ordinary one.
Every held key may decrypt; only the active one encrypts.

**Why there is no feature.** The two shapes a feature would take are both worse
than the workaround:

1. **A form that accepts a pasted KEK.** Refused outright. It would put a
   master key in a browser, in a request body, in whatever logs that request,
   and in the paste buffer of whoever was asked for it — and it would teach
   operators that handing the key to a web page is a normal thing to do. The
   owner's instruction for this phase forbade it explicitly, and it would be the
   wrong answer without the instruction.
2. **A key-import path with its own storage.** Defensible, and a larger piece of
   work than it looks: an imported key needs a lifetime, a scope (decrypt-only,
   never active), an audit trail, a removal path, and a clear answer to what
   happens to archives sealed under it afterwards. That is a keyring feature, not
   a recovery feature, and it belongs with whatever first needs more than one
   installation's keys — migration tooling, or a managed deployment.

**What this means operationally.** Host rebuilt, same keys, archive from the old
host: works, because the keyring is the same installation's. Host rebuilt with a
NEW KEK and only the old archives: the old KEK must be recovered and configured,
or the archives are cryptographically lost. That is the property the encryption
buys and there is no way to have both.

**Trigger to revisit:** the first deployment that legitimately holds two
installations' archives — a migration tool, or a managed multi-install operator.

## UNK-DEPLOY-001 — RESOLVED: `compose up -d` does recreate when `nexa.env` changed

**Recorded as an open question on one reading of one measurement, and closed two rounds
later against it. The measurement was real; the inference from it was wrong, and it was
asserted here as fact.** Kept rather than deleted, because the way it was wrong is the
reusable part.

**What was measured.** On the pinned client, v5.1.1, `docker compose config --hash='*'`
does not change when `env_file` CONTENT changes, while an inline `environment:` value does
change it:

```
baseline                                        api 5fc5df86…
append BACKUP_SCHEDULE_ENABLED=true to env_file api 5fc5df86…   unchanged
change DATABASE_URL's password in env_file      api 5fc5df86…   unchanged
change an inline `environment:` value           api c26660b1…   CHANGED
```

**What was inferred, and is false.** That this is "the value `up -d` compares against the
running container's `com.docker.compose.config-hash` label", and therefore that an edit to
`nexa.env` cannot cause a recreation. `config --hash` is the wrong probe. In the pinned
binary:

```
callers of pkg/compose.ServiceHash
  (*convergence).mustRecreate        the recreation decision
  (*composeService).prepareLabels    stamping the label
  cmd/compose.runHash                behind `config --hash`

callers of types.Project.WithServicesEnvironmentResolved
  loader.ModelToProject
  cmd/compose.runConfigInterpolate
  cmd/compose.createCommand…WithServices.func5
  cmd/compose.runCommand.func2
  cmd/compose.upCommand…WithServices.func5      <-- up resolves env_file
  (runHash is NOT among them)
```

So `up` hashes a project whose `env_file` has been merged into `Environment` and
`config --hash` hashes one where it has not — the same function over different inputs.
`Environment` is demonstrably inside the hash, because the inline change above moves it.
An edit to `nexa.env` therefore changes the hash `mustRecreate` compares, and the
container is recreated.

**Three further measurements, because the symbol table alone leaves a gap: it shows `up`
calls the resolver, not what the resolver does to the field the hash reads.**

1. The resolver takes one argument, `discardEnvFiles`, and **`up` passes `true`**. In the
   pinned binary the instruction immediately before the call sets the boolean register:

   ```
   ff1913: mov  $0x1,%eax
   ff1918: call b44c20 <types.Project.WithServicesEnvironmentResolved>
   ```

   Four call sites set it that way — `createCommand`, `runCommand`, `upCommand` and
   `runConfigInterpolate`. So after resolution the service carries the file's content in
   `Environment` and no longer carries the `env_file` list at all.

2. That is observable without a daemon, through the one command that resolves and prints.
   With `env_file: [one.env]` holding `A=2`, `docker compose config` emits

   ```
   services:
     api:
       environment:
         A: "2"
       image: busybox:latest
   ```

   — the content under `environment:`, and **no `env_file:` key**. The discard is not an
   inference about a flag name; it is in the output.

3. `EnvFiles` is itself inside the hashed struct, which is what makes the discard decisive
   rather than merely tidy. Changing only the env file's PATH, with identical content,
   moves `config --hash`:

   ```
   env_file: [one.env]   A=1        api 7273e293…
   env_file: [two.env]   A=1        api a6823960…   CHANGED (path only)
   env_file: [two.env]   A=2        api a6823960…   unchanged (content only)
   ```

   So the hash reads both fields. For `config --hash` the content is in neither of them —
   it sits in a file named by `EnvFiles`, which is why only the path moves the hash. For
   `up` the path is gone and the content IS `Environment`. The probe that was mistaken for
   the answer measured the one project model in which `nexa.env`'s content is invisible.

Two further corrections to the original text. The decision is **client-side**, in
`mustRecreate`; the daemon never sees a service definition, so "the daemon may consider
other inputs" was wrong about where the decision lives — and that is why this was
settleable here at all. And the `cmd_restart` edge precedent, quoted accurately, is **not
the same mechanism**: a bind-mounted file's content never enters a service definition
because Compose never reads it, while an `env_file`'s content is read by the client and
merged into `Environment`. `nexa.env` needs no `NEXA_EDGE_CONFIG`-style trigger, and the
remedy this question originally proposed would have added a second fingerprint, a new
`deploy.env` key and a new divergence surface to solve a problem that does not exist.

**What is still unobserved.** None of this has been watched against a real daemon. The
deploy suite runs against a fake docker, and both smoke scripts write `nexa.env` before
the first `up` (`scripts/deployment-smoke.sh` writes at 128 and 139, first `up` at 184;
`scripts/deployment-update-smoke.sh` at 353, 360 and 362, first `up` at 387), so neither
exercises "edit `nexa.env` on a running stack, then restart, and read the value back".
The symbol evidence above is a deduction about a binary, not an observation of a
container.

**Where that is closed:** `docs/vps-acceptance.md` carries it as step 12c, because
pinning it to "the first run" of a checklist that had no such step would have let it
survive the event meant to close it. The check names ONE key rather than dumping
`.Config.Env`, which holds `DATABASE_URL`, `SECRETS_KEYS` and the backup bot token:

```
sudo grep -n '^LOG_LEVEL=' /etc/nexa/nexa.env                 # must print LOG_LEVEL=info
sudo sed -i 's/^LOG_LEVEL=.*/LOG_LEVEL=debug/' /etc/nexa/nexa.env
sudo grep -n '^LOG_LEVEL=' /etc/nexa/nexa.env                 # must print LOG_LEVEL=debug
sudo botctl restart
sudo docker inspect nexa-api-1 \
  --format '{{range .Config.Env}}{{println .}}{{end}}' | grep '^LOG_LEVEL='
```

The `grep`s are `sudo` too: `/etc/nexa` is installed `0700` and root-owned, so a plain one
fails for a non-root operator — and step 1 failing for THAT reason would stop the probe
before it tested anything.

**The key is `LOG_LEVEL` because `deploy/nexa.env.template` writes it, and the first draft
of that step got this wrong in a way that would have reopened this entry on a healthy
host.** It used `BACKUP_SCHEDULE_ENABLED`, which the template does not write and the
installer never adds — so the `sed` matched nothing, the file was unchanged, the restart
changed nothing, and the final `grep` printed nothing. Printing nothing is precisely the
outcome the step documents as _"the deduction is wrong … Reopen `UNK-DEPLOY-001`"_. The one
check pinned to close this question was wired to reopen it, on every host, from an edit
that never happened. Hence the two `grep`s around the `sed`: the step proves the key is in
the file, and proves the edit landed in the file, before anything is concluded from a
container's silence.

**The lesson, which is why this entry survives.** A measurement is evidence about the
command that produced it and nothing else. `config --hash` answers a question about
`config --hash`; treating it as an answer about `up -d` turned one reading into a
documented fact, and that fact deleted a true sentence from an operator-facing output for
two rounds. `CLAUDE.md` says never to resolve an UNKNOWN by guessing. This created one by
guessing, which the rule does not say and should.

## UNK-DEPLOY-002 — two `env_file` shapes the text scanners do not see: `NAME:value` and `NAME =value`

Two shapes of record in `/etc/nexa/nexa.env` are read by `deploy/`: an assignment
(`BUILD_COMMIT=deadbeef`) and a bare record (`BUILD_COMMIT`, which takes the variable
from the environment running Compose). **Compose v5.1.1 accepts a third.** Measured:

```
nexa.env        BUILD_COMMIT:deadbeef
                OTHER=1

docker compose config
    environment:
      BUILD_COMMIT: deadbeef
      OTHER: "1"
```

**And a fourth, found a round later, which is why this entry is about a FAMILY and not a
separator:** blanks before the equals sign. Measured, all effective:

```
SECRETS_KEYS =realkey        SECRETS_KEYS<TAB>=realkey      export SECRETS_KEYS =realkey
SECRETS_KEYS: v              SECRETS_KEYS :v                export SECRETS_KEYS:v
```

Neither `nexa_compose_env_value`, nor `nexa_env_has_bare_record`, nor the rewriter's awk
recognises either separator — the value reader requires the `=` to follow the name
immediately. Two consequences, both measured through the real functions:

1. `nexa_obsolete_app_env_keys` reports nothing, so `botctl update` says it removed the
   obsolete keys and leaves the record in place — the exact sentence the bare-record fix
   was written to retire, one shape over.
2. `botctl status` then reads the running container's `BUILD_COMMIT` against a file that
   appears not to set it, classifies it `stale`, and prints "The file no longer sets
   BUILD_COMMIT, but the RUNNING API container answers something other than its own
   image … Run `botctl restart`." The file DOES set it, so the restart re-applies the
   mask and the operator loops.

**A third consequence was claimed here and is false**, and it is recorded rather than
quietly deleted: "the capabilities section would miss a colon-form value, reading the schema
default instead of what the container receives". It would not. That section reads
`nexa_compose_resolved_env`, which runs `docker compose config` — so COMPOSE resolves the
shape and the section sees the real value, as the measurement at the top of this entry shows.
The scope of this open question is the TEXT scanners and the rewriter, and writing it wider
than that expanded deferred work into a path that was already correct.

**One consequence IS fixed, because refusing needs no new parser.** `SECRETS_KEYS` written
in the colon form made `botctl secrets migrate-config` dangerous rather than merely
incomplete: it read no `SECRETS_KEYS`, concluded the installation was legacy, and appended
`SECRETS_KEYS=<the old SECRETS_KEK>` — and the LAST record for a key wins, measured:

```
nexa.env        SECRETS_KEYS:realkeyring
                SECRETS_KEYS=staleappended      ->  container receives `staleappended`
```

So the restart that command advises would have left every row encrypted under the real
keyring unreadable. `nexa_env_has_unreadable_record` now refuses BOTH shapes for the four
keys `migrate-config` reads — one predicate for the family, after the colon form was closed
alone and the whitespace form turned up a round later. It is a REFUSAL detector and is
deliberately not wired into `nexa_obsolete_app_env_keys`: reporting a key there sends the
rewriter to remove it, which is the change this entry defers.

**Why the rest is recorded rather than fixed.** The fix is a second separator in three
scanners, one of which is the awk that in round twelve suppressed every line after an
unterminated quote and nearly installed a `nexa.env` with no encryption key. That edit
belongs in its own commit with its own adversarial round and its own mutation set, not
appended to a round that is already fixing four blockers. What is fixed now is the
CLAIM: the comment above the detector said "TWO shapes, because Compose accepts two",
which was false, and it now names the shape it does not cover.

**Reachability.** No template ever wrote either shape and the installer never does, so both
require a hand-edited file — the same reachability as the bare-record case, which was fixed
because it was cheap rather than because it was likely.

**Two further shapes, measured in the same round and FIXED rather than recorded**, since
they needed no new separator — only the removal of a claim and one extra input:

```
BUILD_COMMIT # why      REFUSED: unexpected character "#" in variable name
BUILD_COMMIT  (no final newline)          "": BUILD_COMMIT      the key is never set
BUILD_COMMIT=abc (no final newline)       BUILD_COMMIT: abc     honoured as usual
BUILD_COMMIT\r\n                          BUILD_COMMIT: <host>  CR stripped
```

So a trailing comment is not a bare record but a file Compose refuses whole, and a bare
name needs its newline to BE a record — an unterminated one is a variable with an empty
name. The bare-record scanner had allowed `(#.*)?`, on a behaviour Compose does not have,
and could not see a missing final newline at all; both are now driven by the measurements
above, and `nexa_env_rewrite` refuses a file ending in an unterminated bare name rather
than normalising the ending and thereby creating the record.

**Trigger to resolve:** the next change to `NEXA_ENV_AWK_LIB` or to any of the three
scanners. Whoever opens that file does this at the same time, with cases for `NAME:value`,
`NAME :value`, `NAME: value`, `NAME =value`, `NAME<TAB>=value`, a colon inside a quoted
value, and either form inside another variable's multiline value.

## OQ-4B-01 — how a customer reaches a catalogue longer than one Telegram message

**RESOLVED in WP5.** The trigger this entry named — "the phase that adds categories" —
arrived, and the owner settled the shape: the customer browses a CATEGORY and then a
PAGINATED list of products within it, with categories themselves paginated once they
exceed the keyboard bound. Categories are explicitly _not_ a substitute for product
pagination.

The ordering key this entry said had to be decided at the same time was decided:
`sort_order ASC, id ASC`, with **offset** paging rather than a keyset. That is the
opposite of what a keyset instinct suggests, and deliberately so — a cursor over
`sort_order` is a cursor over a column an operator drags, which is the defect migration
0026 retired for panels and which this entry itself flagged. The cost of an offset is
that concurrent reordering can change page membership; the owner accepted that for WP5,
and `docs/wp5-categories-audit.md` §6.4 records it rather than claiming stability the
implementation does not have. A future immutable ranking scheme may replace it.

The text below is the question as it stood, kept because the reasoning is what the
resolution answers.

---

## OQ-4B-01 — how a customer reaches a catalogue longer than one Telegram message

`/catalog` answers with a heading and one inline-keyboard button per product, bounded at
`CATALOG_PAGE_SIZE = 20`. `ProductRepository.listCatalog` reports `hasMore` and the bot
surface **drops it**: a tenant with twenty-one sellable products shows twenty and says
nothing about the twenty-first.

**Why it is not resolved here.** Every way of fixing it is a product decision with no
evidence behind it in `docs/research/`: a next-page button (which needs a cursor over a
MUTABLE `sort_order` — the defect migration 0026 records), categories (which
`catalog.ts` deliberately does not have), or a search. The legacy bot's own catalogue is
not captured in the corpus at a size that decides it, and `NOT_EXPOSED` means "the UI did
not show it", never "it does not exist".

**Why twenty is safe meanwhile.** `MAX_ORDER_LINES` is 1 and every plan in the research
is a duration/traffic variant; twenty is above any catalogue the corpus shows. The bound
is stated in `bot-runtime.ts` where it is applied, so the limit is visible to the next
reader rather than discovered by a tenant.

**Trigger to resolve:** the first tenant with more than twenty sellable products, or the
phase that adds categories — whichever comes first. Whoever does it decides the ordering
key at the same time, because a cursor over `sort_order` is the part that is not
obvious.

## OQ-TG-01 — an installation cannot change the bot it serves, and cannot recover a revoked token

Status: OPEN. Raised by the fresh-install bootstrap (ADR-0029), which is where it
becomes reachable.

ADR-0029 decision 3 is right and this is its cost, stated plainly rather than
left for somebody to discover at the worst moment.

The installer reconciles and never rotates: `BotBootstrapRepository` deliberately
declares no method that writes a token onto an existing row, so the capability
does not exist to be called by accident. The ADR defers the deliberate version to
"an explicit operator command or the later Web Admin management workflow".
Neither has been built. So:

- an installation whose bot token is **revoked** in BotFather is permanently
  `incomplete`. Every `install.sh` rerun exits non-zero, `botctl telegram
register` fails with `telegram.bootstrap_token_rejected`, and the only way back
  is SQL against `bot_instances`;
- the same is true of a token **rotated** in BotFather, which is the ordinary
  reaction to a suspected leak — the thing an operator is most likely to do in a
  hurry;
- a developer running `bot:bootstrap:dev` against the seeded database hits it
  immediately: the seed's token is a fixture, `getMe` rejects it, and nothing in
  this release can replace it.

**What a resolution has to decide**, and why it is not a small command:

1. Whether replacing a token for the SAME `telegram_bot_id` (a rotation) and
   repointing at a DIFFERENT bot (a migration) are one operation or two. They
   have different blast radii: a rotation changes a credential, a repoint strands
   every stored `telegram_user_id` and `chat_id`.
2. What authorizes it. The bootstrap is a CLI precisely because provisioning has
   no caller to authorize; a management workflow has one, and needs a permission,
   an audit row and a confirmation.
3. What happens to the webhook. A new token does not change the registration, but
   the old bot may still hold one pointing here.

Until then: the constraint is documented in `docs/deployment.md`, and the error
message names this entry rather than implying a command that ships.

## OQ-TG-02 — a BotFather rename is not picked up after the first bootstrap

Status: RESOLVED by roadmap D3 (`docs/telegram-robustness-audit.md` §D3). `botctl telegram
register` and an installer rerun now record the username `getMe` reports for the SAME bot id
(audited `bot_instance.username_reconciled`; a name another row still holds is left alone
and audited FAILED), and `botctl telegram status` shows the drift on stderr without writing
it. The Web Admin token replacement already refreshed it. The original entry follows.

Status (original): OPEN, and small.

`bot_instances.username` is written from `getMe` when the row is created, and
refreshed only on the path that fills a NULL `telegram_bot_id` — a row that
predates migration 0038. For every row this release creates, `getMe` returns
before that write, so an operator who renames the bot in BotFather leaves the
stored username stale for ever.

Nothing reads it for routing — the identity that matters is the numeric id, and
the webhook is addressed by the bot instance's own UUID — so this is a reporting
defect rather than a functional one. It is recorded because a stale username is
exactly the kind of thing an operator later reads as evidence of which bot an
installation is bound to.

## OQ-TG-03 — the bootstrap's serialization is a host lock, not a database one

Status: OPEN, and bounded.

`BotBootstrapService.execute` makes two Telegram calls and then records what it
did. `setWebhook` cannot be inside the transaction that records it — a rolled-back
transaction would leave Telegram pointed somewhere the database does not know
about — so two concurrent reconciliations using DIFFERENT origins can commit the
external and the local effect in opposite orders, leaving a row that says `ready`
for a URL Telegram is not using.

The ordering is held from outside: `install.sh` and `botctl telegram register`
each take the installation's exclusive lock, and `check-boundaries.sh` now fails
the build if any other file runs the compiled CLI. That check exists because the
claim it replaces was false — `apps/api/package.json` exposed `bot:bootstrap`,
a third entry point taking no lock, on a host holding the production database.

What is NOT closed: an operator running the CLI inside the container by hand
bypasses the lock, and nothing in the application would refuse them.

A database advisory lock is the obvious alternative and is deliberately not used.
It would have to be held across two network calls while the marker transaction
checks out a second connection from the same pool; `DATABASE_POOL_MAX` may be 1,
and this codebase has already reproduced that deadlock twice — `permission-guard.ts`
records it as "reproduced at pool size 1". Closing this properly means either a
lease row with a takeover rule, the way the backup pipeline does it, or asking
Telegram what it actually has (`getWebhookInfo`) and recording that rather than
what was requested. Neither is worth doing before something other than an
installer reconciles a webhook.

**2026-10-07 note.** For a token of the SAME bot this is no longer true in practice: R4's
Web Admin replacement validates a new token, registers and reads back the webhook keeping
queued updates, and only then stores it, and `botctl telegram register` now says so when
Telegram rejects the stored token instead of "no supported recovery". Changing the bot an
installation serves (a different bot) remains unbuilt by design.

## OQ-TG-01 addendum — what a revoked token actually leaves an operator

Recorded because the installer told them otherwise for one commit.

The summary added for `telegram.bootstrap_token_rejected` said that reissuing the
token for the same bot in BotFather and rerunning the installer was the supported
route. It is not, and the sentence above it already said why: `execute` resolves
the credential from the row and registers with that, every time. A supplied token
is read only so `refuseRepointing` can refuse one naming a different bot; its
secret half never replaces a stored credential, by design (ADR-0029 decision 3).

So a rerun with a reissued token fails exactly as the run before it did. Until a
release adds an explicit rotation command there is no supported recovery, and the
summary now says that rather than naming a procedure. This is the concrete cost
of OQ-TG-01 and the reason it should not stay open indefinitely.

## OQ-TG-04 — Telegram bootstrap hardening deferred by owner decision

**Status: RESOLVED in Phase 4I.** All thirteen items were re-verified against the
4H merge before any of them was touched — a finding written at `22239a6` is
evidence about `22239a6` — and all thirteen were still real. See
`docs/phase4i-audit.md` for the re-verification and `docs/phase4i-falsification.md`
for the evidence. The account below is kept intact because it is what the
resolution rests on; the closing section records what was done to each item.

The original status line, for the record: OPEN, DEFERRED. **Not rejected, and not false positives** — every item below
was reported by an independent review of head `22239a6` and is, as far as it was
examined, real. The owner stopped the review-and-fix loop and deferred them; this
entry exists so they can be picked up rather than rediscovered.

One finding from that round was NOT deferred and is fixed: `botctl telegram`
echoed its rejected arguments, so a token passed in argv reached stderr and any
log capturing it. See `tests/deploy/botctl.test.sh` › "a token passed in argv is
never echoed back by any refusal".

### Why the list is this long, which matters more than any single item

Five review rounds on this branch each found a defect inside the previous round's
fix. The shape is the same every time: **the installer derives an operator-facing
remedy from a cause, in prose, in a file that cannot see the code that decided
it.** `deploy/install.sh` now carries seven `INCOMPLETE_*` summaries — roughly 180
lines — and each new cause adds a message that must be true in every state
reachable with it. Nine of the thirteen items below are "that prose is false in
state X".

A structural fix was started and reverted unfinished when the loop was stopped:
collapse the seven cause-derived summaries to the TWO the installer can state
correctly from its own knowledge — whether anything was STORED, read back from the
database — and defer the cause and remedy to the CLI's error, which is printed
immediately above and is written by the code that decided it. That removes the
surface rather than adding to it, and would close items 1, 2, 4, 5, 7, 8, 9 and 11
at the root. Anyone resuming this should consider doing that before fixing the
items individually.

### Deferred items

1. **A rejected token on a FRESH bootstrap is told there is no recovery.**
   `bot-bootstrap.service.ts` `getMe`. The message says no supported recovery
   exists and a newly issued token will not be used. True of a STORED credential;
   false when no row exists yet, where rerunning with a corrected token is exactly
   the recovery — and is what the installer's own nothing-stored summary then
   advises. Two messages, contradicting each other.

2. **An already-bound refusal from a TTY install is not classified.**
   `deploy/install.sh`. The classifier reads captured output, and the interactive
   path is deliberately not captured, so a fresh bootstrap at a terminal with a
   bot already bound to another tenant falls to the nothing-stored summary and is
   told to retry with a token source, which will refuse for ever.

3. **The legacy identity fill commits before the different-bot refusal.**
   `bot-bootstrap.service.ts`. On a pre-0038 row, `getMe` records the stored
   token's bot id and refreshes the username in a committed transaction, with an
   audit row, before the second `refuseRepointing` throws. The different-bot
   summary then opens "Nothing was changed." Either compare before that commit,
   or stop claiming nothing was written.

4. **The decryption summary's header still prescribes key repair.** Its body was
   corrected to admit that restoring key material fixes neither
   `platform.secret_auth_failed` nor `platform.secret_key_id_mismatch`; the
   heading above it still says "Repair the keys first" and that the error names a
   key. `secret_auth_failed` deliberately names none.

5. **Already-bound needs two remedies, not one.** From the fresh INSERT the row
   rolled back and "create a second bot and rerun" is right. From
   `recordTelegramIdentity` the tenant already holds a legacy row and an encrypted
   token for the duplicated bot; reconciliation resolves that stored credential,
   hits the same violation, and no token-replacement operation exists — so the
   advertised retry cannot repair it.

6. **A misconfigured API base reports as a revoked token.**
   `telegram-bot-bootstrap.gateway.ts` maps every `FAILED_PERMANENT` to
   `REJECTED`, including a 2xx whose `result` is not a bot — the shape a wrong
   `TELEGRAM_API_BASE_URL` produces. Correcting that variable is the recovery, and
   the operator is told their token was revoked instead.

7. **The 0041 preflight names a remedy that does not remediate.** Creating
   separate bots and retrying changes no existing `telegram_bot_id` and no stored
   credential, so the same preflight fails again. The real remediation is direct
   database work (see OQ-TG-01), and `docs/deployment.md`'s "Migration preflight"
   section covers only duplicate PRIMARY tenants.

8. **A permanent `setWebhook` refusal is told to rerun.** `webhookFailure` shares
   one detail across `REFUSED` and `UNREACHABLE`; only the transient one is fixed
   by rerunning. A 4xx means the URL itself is wrong, and an unchanged rerun
   submits the same URL.

9. **`botctl telegram status` cannot report WHY a bot is unavailable.** It prints
   the literal state. The `--skip-telegram` text sends the operator there to find
   out which of three conditions applies, and skipping is precisely the path that
   avoids the `execute` call which would have said.

10. **Stale-username collisions are still a raw 23505.** `rethrowAlreadyBound`
    translates the bot-id constraint only; `bot_instances_username_key` can be
    violated by either writer when a bot takes a username still stored on another
    row after a rename, and surfaces as an unhandled database error.

11. **A disabled tenant with no bot is asked for a token first.** `status()`
    returns `none` before consulting `scopeIsActive`, so the installer prompts for
    a bearer credential and sends it to `getMe` before the create transaction
    refuses the inactive tenant. The credential need never have been transmitted.

12. **An outbound failure during `getMe` is diagnosed as a webhook problem.** On a
    rerun it leaves the state `ready` or `incomplete` and emits
    `telegram.bootstrap_unreachable`, which the classifier does not recognise, so
    the webhook summary points at inbound DNS and certificates — the wrong network
    boundary — for a call that never reached `setWebhook`.

13. **`docs/deployment.md` documents three status values, not four.** The
    script-readable contract still reads `none | incomplete | ready`; `unavailable`
    is missing, so automation written from that section rejects a legitimate
    answer exactly when something is disabled.

### How 4I resolved it

The structural fix this entry recommended was done FIRST, and it is what closes
most of the list: `deploy/install.sh` no longer derives a cause. The `case "$out"`
classifier is deleted, and three summaries keyed on `telegram_state()` replace
seven keyed on a grep over output the interactive path does not capture.

Three rather than the two suggested, and the third is what the rule produces
rather than an exception to it: after item 11 an inactive tenant answers
`unavailable` with no bot row, and the post-failure state read can fail outright
and leave the state empty. Neither may produce a sentence about a credential.

| item | what closed it                                                                                                                                                                                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `getMe` branches the rejection message on `existing`; a FIRST bootstrap is told nothing is stored and a corrected token is the recovery                                                                                                                                                   |
| 2    | the classifier is gone, so there is nothing left to be unreachable                                                                                                                                                                                                                        |
| 3    | `refuseRepointing` is told whether the legacy identity fill committed, and stops saying "Nothing was changed." when it did                                                                                                                                                                |
| 4    | the heredoc is gone; the four secrets codes get four sentences from `bootstrapRemedy`, two of which say key material does not fix them                                                                                                                                                    |
| 5    | `rethrowAlreadyBound` takes which statement raised it and gives the fill path its own remedy                                                                                                                                                                                              |
| 6, 7 | `TELEGRAM_BOOTSTRAP_API_BASE_INVALID`; the gateway keys on `telegram.rejected.getme_shape`, which the transport always reported and the adapter discarded. The 0041 preflight stops prescribing what does not remediate, and `docs/deployment.md` documents the condition it is cited for |
| 8    | `TELEGRAM_BOOTSTRAP_WEBHOOK_REFUSED`, with its own sentence: an unchanged rerun submits the same URL                                                                                                                                                                                      |
| 9    | `statusWithReason`; the bare state stays on stdout and the cause goes to stderr                                                                                                                                                                                                           |
| 10   | a SECOND branch for `bot_instances_username_key`, never a wider first one                                                                                                                                                                                                                 |
| 11   | the scope-level causes are checked before the row lookup, so a stopped tenant with no bot never reaches the prompt that sends a credential to Telegram                                                                                                                                    |
| 12   | the unreachable message names the OUTBOUND boundary and rules out the two inbound things the webhook summary sent people to                                                                                                                                                               |
| 13   | all four values documented, and a deploy check reads the list from `BotBootstrapStatus` so a fifth cannot go undocumented                                                                                                                                                                 |

Three contract codes were added, each landing with its producer rather than in a
contracts-only commit — `check-boundaries.sh` refuses a declared code nothing can
produce, and argues in the file why: "A code arrives when a path produces it."

`OQ-TG-01` — token rotation — is deliberately NOT resolved here. Several of these
messages point at it and none of them invents it; removing prose that gestured at
a rotation is not the same as adding the command.

## OQ-4C-01 — when an unpaid order and its pending payment expire

**Status: RESOLVED in Phase 4G.** See the closing section below; the account of what
4C left is kept intact because it is the evidence the resolution rests on.

Phase 4C creates orders that reach `AWAITING_PAYMENT` and `MANUAL_TRANSFER` payments
that sit `PENDING`, and **nothing expires either of them**. `orders.expires_at` is
written at DRAFT and re-read at confirmation; `payments.expires_at` carries the order's
deadline onto the payment. Both are read by refusals and neither is swept.

**Why it is not resolved here.** The planned-payments copy this replaces recorded owner
revision 4 in these words: «مهلت پرداخت حداکثر **یک ساعت** است و پس از آن پرداخت و سفارش
باید منقضی یا لغو شوند. این قاعده باید در دامنه و سرور اجرا شود، نه با یک تایمر در
مرورگر.» — at most one hour, enforced in the domain and on the server rather than by a
browser timer. No contract states that hour. `sales.order_expiry_minutes` is the only configured
window and it bounds a DRAFT's price hold, not an unpaid confirmed order — a customer
who has been given bank details and an amount is in a different situation from one
holding a quote. Picking a second window is a financial product rule, and `FBR-008`
records that the legacy system's own amount/expiry layering is unresolved.

**What holds meanwhile, corrected.** This paragraph used to say an expired deadline
never settles anything by accident, because `orderAwaitingPayment` refuses an order in
any other state. That was circular and the behaviour was the opposite: nothing sweeps a
stale order, so it is never IN another state, so the refusal never fired. A customer who
scrolled back weeks later and tapped the still-live pay button settled at a quote they
had been told expired.

`orderAwaitingPayment` now compares the order's own `expires_at` against the clock and
refuses with `ORDER_EXPIRED`, on both customer-initiated paths. An OPERATOR confirming a
transfer that already arrived is deliberately exempt and the parameter says so by name:
the money is in the bank and this release has no refund path, so refusing because the
deadline lapsed while the receipt sat in the queue would strand it.

The gap that remains is the one this question is about: nothing MOVES a stale order to
`EXPIRED`, so it still sits in the admin as awaiting payment for ever. Refusing to act
on it is what 4C can do without inventing a window; expiring it is what needs the hour
nobody has stated.

**Trigger to resolve:** the phase that adds a sweeper, or the first operator who asks
why a month-old order still says it is waiting.

### How 4G resolved it

The hour was never unknown; it had nowhere to live. This question quotes owner revision
4 in the owner's own words — at most one hour, after which the payment AND the order
must be expired or cancelled, enforced in the domain and on the server rather than by a
browser timer — and then says _"no contract states that hour"_. 4G states it.

- `PAYMENT_WINDOW_MINUTES_MAX` is 60, and it is the CEILING rather than a default with a
  suggestion attached: `sales.payment_window_minutes` may be set lower by a tenant and
  cannot be set higher. `sales.order_expiry_minutes` is untouched and still bounds a
  DRAFT's price hold, which is the distinction its own registry entry already recorded.
- `requestManualTransfer` takes the EARLIER of the order's deadline and that window, so
  neither bound can be escaped by configuring the other. It used to take the order's
  alone, whose ceiling is fourteen days.
- `PaymentExpiryService`, in the worker, expires stale payments and then the orders they
  were against, in one transaction, bounded and tenant-scoped, with the scope-activity
  check inside the transaction. `orders_expiry_idx` — an index that had existed since
  0032 with no reader — is finally what it was built for.

**One consequence, stated because it is a real behaviour change.** The
`OPERATOR_MAY_CONFIRM_LATE` exemption described above still stands and is now BOUNDED:
once the sweep has closed a payment, a late confirmation finds it no longer PENDING and
is refused. That is the owner's rule applied rather than an oversight. The remedy for
money that did arrive after the window is a wallet credit (`users.wallet.credit`,
`POST /users/:id/wallet/adjust`) — audited, reversible by a second adjustment, and
requiring no closed payment to be reopened. That key belongs to `owner` and `finance`
and NOT to `receipt_reviewer`, so the operator most likely to meet this case is the one
who cannot perform the remedy; an installation that separates those roles has to route
it.

## OQ-4G-01 — nothing tells a customer their payment was rejected or expired

**Status: UNRESOLVED. Carried into 4H, which is the Telegram UX phase.**

4G makes three outcomes reachable and a customer is told about exactly one of them: the
withdrawal they performed themselves, synchronously. An operator's rejection and the
sweep's expiry both happen while the customer is not looking, and nothing sends them
anything. They meet the outcome the next time they press a button on the old message,
where `bot.payment.not_pending` says what happened.

**Why 4G did not simply send one.** There is no durable per-customer notification lane
in this release. `DeliveryService` is service delivery's own — its state lives on a
`services` column, its retries and its `UNCONFIRMED` outcome are about a subscription
link — and the Phase 2 notification dispatcher's destinations are operator channels.
A best-effort `CustomerMessenger.send` from inside the sweep would be a message whose
failure nobody records, which is the shape `DeliveryService` exists because of.

Building the lane is real work with a real design question attached (what a failed
send to a customer who has blocked the bot means), and it belongs with the rest of the
Telegram UX rather than bolted to a sweep.

**Trigger to resolve:** Phase 4H.

## OQ-4G-02 — may an operator reject a receipt AND end the order in one action?

**Status: UNRESOLVED. Recorded rather than guessed, and the narrow behaviour shipped.**

4G's rejection closes the payment and leaves the order `AWAITING_PAYMENT` until its own
deadline. The reasoning is that a rejected transfer is not a withdrawn purchase: the
customer still wants the thing and may pay from their wallet or transfer again inside
the window they were given, and `commerce.ts` keeps `CANCELLED` and `EXPIRED` apart
precisely because "the customer changed their mind" and "we stopped waiting" are
different facts.

What is genuinely unresolved is whether an operator who knows the transfer was
fraudulent — not merely absent — should be able to end the order in the same action.
That is a policy about what a failed attempt means, it needs a second confirmation step
to be safe, and nobody has stated it. `ORDER_MACHINE`'s `CANCEL` edge is now callable
(4G gave `OrderRepository.transition` its `cancelled_at` stamp), so the mechanism exists
and only the decision is missing.

**Trigger to resolve:** the owner, or the first operator who asks for it.

## OQ-4G-03 — a DRAFT order nothing ever confirms is never swept

**Status: UNRESOLVED, and deliberately out of 4G. Retention, not correctness.**

`ORDER_MACHINE` has `DRAFT → EXPIRED` and 4G gave it no caller either. A draft is a
quote the customer never confirmed: nothing was promised for it, no payment instruction
was issued, and `OrderService.confirm` already refuses one past its deadline. So it is
wrong in the way an unbounded table is wrong, not in the way a stale obligation is.

Two things point the same way. `orders_expiry_idx` is partial on `AWAITING_PAYMENT`
alone, so the schema's own author scoped the sweep there; and the owner's rule is about
a payment and the order it was against, which a draft has never had.

The decision it needs is a retention policy — ADR-0027's shape, like the backup-run and
recovery-request sweepers — rather than a lifecycle transition.

**Trigger to resolve:** the phase that revisits retention, or an installation whose
`orders` table is mostly abandoned drafts.

## OQ-4G-04 — `UNKNOWN` and the two reconciliation edges still have no producer

**Status: UNRESOLVED. Blocked on a gateway rail that is itself blocked on a decision
and a credential.**

`PAYMENT_MACHINE` has `PENDING → UNKNOWN on LOSE_TRACK` and two `RECONCILE_*` edges out
of it, and `payments_unknown_idx` describes itself as the reconciliation queue. 4G built
the four edges that have a real producer and left these three alone.

They need a gateway. `payment.ts` is explicit — _"A gateway is reached through
`PaymentGatewayPort` and there is no adapter in this release. An unconfigured gateway is
REFUSED, not simulated"_ — and `SELF_CONTAINED_PAYMENT_METHODS` is wallet and manual
transfer, neither of which can lose track of anything: a wallet debit commits or rolls
back with its own confirmation, and a manual transfer's outcome is an operator's
assertion.

Building the reconciliation consumer alone would give an operator a queue that is empty
by construction, and the only way to exercise it would be a fixture that put a payment
into `UNKNOWN` by hand — which is the failure `CLAUDE.md` names: a fake this repository
wrote and an adapter this repository wrote can only prove they agree with each other.

**Trigger to resolve:** the phase that adds a real gateway adapter, with a disposable
instance of it to accept against.

## OQ-4G-05 — does a payment's window closing end its ORDER, or only the payment?

**Status: UNRESOLVED. The narrow reading shipped; the owner's sentence admits both.**

`OQ-4C-01` quotes owner revision 4: «مهلت پرداخت حداکثر **یک ساعت** است و پس از آن پرداخت
و سفارش باید منقضی یا لغو شوند» — at most one hour, after which the payment **and** the
order must be expired or cancelled.

4G implements two windows. A payment's deadline is the earlier of `sales.payment_window_minutes`
and the order's own `sales.order_expiry_minutes`, and each row is expired by its own
deadline. Under the DEFAULTS — both sixty minutes — those coincide and the owner's
sentence holds exactly: the payment and its order expire in the same sweep pass. They
diverge only when a tenant deliberately sets a longer order window, and then a lapsed
manual transfer closes while its order stays `AWAITING_PAYMENT` for the rest of its own
window.

**The two readings.** One window (the checkout gives you an hour; after it both die), or
two (the payment attempt has a deadline, the order has its own). The Persian is
compatible with either, and the owner was describing a flow that has one.

**Why the narrow one shipped.** Nothing is stranded under it. A customer whose transfer
lapsed can start another, or pay from their wallet at the price they were quoted, inside
the deadline they were shown — that is the product working, not a hole. The wide reading
would take an order away from a customer who still had days of the window they were
given, on the strength of one clause. `CLAUDE.md`'s instruction for exactly this is to
choose the narrowest rule and record the ambiguity rather than invent policy.

It is also consistent with the rest of the phase: a rejection and a withdrawal both leave
the order open on purpose (`OQ-4G-02`), and making an expiry the one outcome that ends
the order would need the same decision this question is waiting for.

**Raised by** the Codex review of PR #29, which read the same sentence the other way.
Recorded rather than argued: both readings are defensible and only the owner can say
which they meant.

**Trigger to resolve:** the owner, on reading this — or the first operator who asks why
an order outlived the transfer instructions it issued.

## OQ-4C-02 — what a refund is, as a state

Refunds are out of scope for 4C and `REFUNDED` is in `ORDER_STATES` with no producer.
The deferred decision, recorded here rather than lost with the placeholder page that
carried it: **a refund REQUEST and a completed refund are different facts, and a refund
state and a delivery state must never combine into an impossible pair.** `ledger.ts`
already has `REFUND`, `PURCHASE_REVERSAL` and `CHARGEBACK` as distinct reasons, which is
the shape that keeps them apart.

`commerce.ts` also fixes the surrounding rule: a settlement that turns out to be wrong
is a refund plus a new order, never a reopened one, because the alternative is an order
whose paid-at timestamp is a lie.

**Trigger to resolve:** the phase that implements refunds.

## OQ-4C-03 — owner revision 17 says receipt review happens in Telegram; 4C confirms in the Web Admin

**The revision, as recorded on the planned payments page:** «رسید پرداخت در پنل وب
ذخیره، بایگانی، نمایش یا بررسی نمی‌شود. بررسی رسید در تلگرام انجام می‌شود.» — a payment
receipt is not stored, archived, displayed **or reviewed** in the web panel; receipt
review happens in Telegram.

**What 4C built, and why it is not simply a violation.** The frozen contracts are
web-admin-shaped and were frozen before this phase: `receipts.review` is a PERMISSION in
`permissions.ts` carried by the `finance` and `receipt_reviewer` roles;
`payments.confirmed_by_admin_id` is a column referencing `admins.id`; and
`confirmPaymentRequestSchema` takes an operator's `evidenceNote`. An admin id and an
admin permission do not describe a customer-side Telegram flow. Implementing the
confirmation anywhere else would have required inventing a mechanism no contract states.

**What 4C does NOT do, which is the half of the revision it honours in full.** No receipt
FILE is uploaded, stored, archived or displayed anywhere in this release. There is no
image, no attachment and no document: `payments.evidence_note` is an operator's own
bounded text, and the schema comment says it is _"never the customer's own message text
and never a gateway response body"_. `products-and-orders.test.tsx` and the payment page
tests assert the absence of any upload or attachment control.

**What is genuinely unresolved:** whether the APPROVAL DECISION belongs in Telegram, in
the Web Admin, or in both. 4C puts it where the frozen permission and the
`confirmed_by_admin_id` column point. If the owner's intent was that an operator approves
from a Telegram admin chat, that is a second surface over the same service — the
application layer already takes an `ActorContext` and `ACTOR_TYPES` includes
`TELEGRAM_ADMIN`, so it is an addition rather than a rewrite.

**Trigger to resolve:** the owner, on reading this. Nothing blocks on it: the
confirmation is audited, permission-checked and idempotent wherever it is invoked from.

**4G addendum.** The REJECTION shipped in the same place, for the same reason and with
the same caveat: `receipts.review` and `payments.resolved_by_admin_id` are both
web-admin-shaped, and putting the decision anywhere else would mean inventing a
mechanism no contract states. If the owner's intent was a Telegram admin chat, both
halves move together — the application layer takes an `ActorContext` and `ACTOR_TYPES`
already includes `TELEGRAM_ADMIN`, so it is an addition rather than a rewrite.

**5A addendum — the owner has reversed the storage half.** The Payment UX addendum
specifies an invoice button «✅ پرداخت را انجام دادم | ارسال رسید» whose tap starts
receipt submission for that exact payment, so receipts ARE stored — a later instruction
from the same owner, superseding «رسید پرداخت … ذخیره … نمی‌شود». The review model is
untouched: settlement still requires operator confirmation, `PAYMENT_EVIDENCE_KINDS`
stays `OPERATOR_REVIEW`, and an upload confirms nothing. The question this entry asks —
whether the approval DECISION belongs in Telegram or the Web Admin — is still open and
still blocks nothing. Storage is subphase 5R; see `docs/phase5-audit.md` §7.

## OQ-4C-04 — what happens to wallet funds in a currency the installation stopped selling

`sales.currency` is `RUNTIME`-mutable over `['IRT','IRR']` and the Web Admin ships a
picker for it. A wallet balance is derived per currency, so changing it strands every
entry denominated in the old one: `WalletService.adjust` refuses a movement in a
currency the installation does not sell, and `settleFromWallet` sums only the order's
currency, so no debit, settlement or adjustment can ever reach those funds.

**What 4C fixed, and what it did not.** The review found the history listing every
currency while the balance above it counted one, so a tenant that switched saw
«موجودی: ۰» over a populated table — the residual shape the module exists to prevent.
The history now takes the same currency predicate as the balance, so the two agree.
That makes the surface honest and makes the stranded entries INVISIBLE on it, which is
the half that is still wrong.

**Why it is not resolved here.** Every available answer is a financial product rule. To
convert needs a rate, and no rate exists anywhere in this system — `docs/research/`
records that none of the seven inspected gateways carries one. To refuse the setting
change needs a rule about when a tenant may re-denominate. To show both balances needs
a wire shape that carries more than one, and `walletBalanceSchema` is frozen with a
single `currency`. Picking any of them is exactly the invention this phase's runbook
forbids.

**What holds meanwhile.** The money is not lost — the ledger is append-only and every
entry keeps its own currency, so whatever is decided later can be applied to rows that
are all still there. What is missing is any way to see or move them.

**Trigger to resolve:** the first installation that changes `sales.currency` with wallet
entries already written, or the phase that gives a wallet more than one denomination.

## OQ-PROV-01 — a connection reset after the request is sent reads as `UNREACHABLE`

**Status: OPEN, contained, and deliberately not fixed in Phase 4D.**

`SafeHttpClient` maps every non-timeout, non-TLS socket error to `UNREACHABLE`
(`failureFromError`, `apps/api/src/infrastructure/net/safe-http.ts`), and
`SAFE_TO_REPLAY_FAILURE_KINDS` lists `UNREACHABLE` on the stated ground that _"the
request never reached an authenticated endpoint, so nothing happened."_

That is false for a connection torn down **after** the request was fully written — a
proxy timing out, a panel restarting mid-response, a load balancer dropping a
connection. The panel may well have committed the write, and Nexa calls the failure
safe to replay.

**Why it is not a duplicate account.** The provider username is derived from the
service id, so the replay addresses the SAME account. 3X-UI refuses a duplicate email
and Marzban a 409; both are `PROVIDER_ERROR`, which `failureOutcome` classifies UNKNOWN
on a mutating call, which sends the service to reconciliation, which adopts the account
that is already there. The cost is one wasted provider call and one spent attempt, not
a second thing a customer pays for.
`tests/integration/provisioning-delivery.test.ts` › creates one account when a create
is cut off after the panel stored it drives exactly this sequence and asserts the
account count.

**What a fix would be.** Node reports `'finish'` on the outgoing request once it has
been flushed; a socket error after that point is not "unreachable" and should be
reported as a kind that is not safe to replay. It is not done here because
`SafeHttpClient` is shared by every probe and adapter in the installation and is
covered by 42 fake-server scenarios that assert the current classification — changing
it is its own change, with its own review, and CLAUDE.md records what happens when a
fix is reviewed less hard than the bug.

**WP15 correction (`docs/wp15-provider-hardening-audit.md`).** The containment argument
above is stale on two counts, and the question is therefore more open than it reads:

- The provider username is no longer derived from the service id. It is the per-panel
  policy of `docs/phase6c-username-falsification.md`: a reserved CUSTOM or RANDOM name.
  The replay still addresses the SAME name, which is the part of the argument that
  holds.
- RickPanel answers a taken name with **409 → `PROVIDER_REFUSED`**, which is terminal and
  refunds (Codex C2 on PR #58 removed adoption on 409 so a foreign account is never
  delivered). So for RickPanel a create whose connection is torn down after the panel
  committed it reads UNREACHABLE → replayed → 409 → **refund, with the account left on
  the panel**. Marzban and 3X-UI still reach reconciliation as described.

**WP15 G6/G7 (owner decision) supersedes the paragraph below.** A write whose connection
fails after it may have been sent is now `TIMEOUT` + `CONNECTION_LOST_AFTER_SEND`, never
replayed; the create goes UNKNOWN, and a found account is adopted ONLY with provenance
(`create_accepted_at`). A lost answer is not provenance, so such a service waits for an
operator (`FOUND_WITHOUT_PROVENANCE`) rather than being replayed, refunded or adopted.

WP15 closed the half of this that is in the adapter: a READ-BACK failure after an
accepted create is now UNKNOWN (H1), and `SafeHttpClient` never retries a write itself
(H4). The half at the socket — telling a reset before the request was flushed from one
after it — is still open, is `OQ-RP-09`, and is unchanged.

## OQ-WP15 — provider questions a live panel must settle

Collected here so the ledger holds every provider question (they previously lived only
in the RickPanel audits). None is resolved by WP15; each needs the named measurement.

| Id                          | Question                                                                                           | What settles it                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OQ-RP-01`                  | Subscription field names on RickPanel's user record.                                               | Answered for `subscription_url` by the owner's direct calls (`docs/rickpanel-create-hotfix.md`); the adapter still accepts the other shapes and says so.      |
| `OQ-RP-02`                  | Does RickPanel's create accept `status`?                                                           | A create on a disposable user with `status` set, read back.                                                                                                   |
| `OQ-RP-03`                  | What does RickPanel's create return?                                                               | Not depended on: the adapter reads the user back either way.                                                                                                  |
| `OQ-RP-04`                  | How long does RickPanel node propagation take?                                                     | Timed reads after a create. WP15 G3 (code-side closed): two absences ≈90 s apart before a re-create. Whether that outlasts real propagation is unmeasured.    |
| `OQ-RP-05`                  | After an UNKNOWN create, can a found account be proved to be ours?                                 | **Code-side closed (WP15 G7):** only a create answered 2xx (`create_accepted_at`) or SUCCEEDED is provenance; 409/duplicate/pre-existing is never adopted.    |
| `OQ-RP-06`                  | What does RickPanel answer a create with no `proxies`?                                             | A captured status on a disposable user.                                                                                                                       |
| `OQ-RP-07`                  | After `revoke_sub`, does the subscription host refuse the OLD link?                                | Fetch both links from a sub host after a rotation. R3: only `bot.service.link_rotated` (the owner's decision) says the old link stops.                        |
| `OQ-RP-08`                  | Customer rotation policy.                                                                          | Resolved as `OQ-WP6-04` (`docs/wp6c-audit.md`).                                                                                                               |
| `OQ-RP-09`                  | A reset after the request was written is UNREACHABLE (safe to replay). Safe for a create?          | **Code-side closed (WP15 G6):** a write lost after sending is `TIMEOUT` + `CONNECTION_LOST_AFTER_SEND`, never replayed. Real-panel resets not re-measured.    |
| `OQ-WP15-RESET-USAGE`       | What does `POST /api/user/{name}/reset` (RickPanel) or Marzban's reset reset, with NON-ZERO usage? | `docs/rickpanel-rotate-audit.md` lines 158-162: rotate traffic through a disposable user, call it, read back every field. `RESET_USAGE` stays undeclared.     |
| `OQ-WP15-RICK-USED-TRAFFIC` | Does RickPanel's user record carry `used_traffic`?                                                 | Still a live question. WP15 G5: a record without it is `USAGE_FIELD_MISSING`, retried, never zero — if RickPanel never sends it, reconcile needs an operator. |
| `OQ-WP15-RICK-NUMBERS`      | Does RickPanel echo `expire` and `data_limit` as numbers? The document types them as strings.      | **Code-side closed:** canonical numeric strings are read exactly like numbers (`provider-numbers.ts`). What a real panel sends is still unmeasured.           |
| `OQ-WP15-ADOPT`             | An operator who KNOWS a found account is theirs has no "adopt" action (WP15 G7).                   | Product decision. Today's exit: operator TERMINATE (Nexa-side, no DELETE) and the operator refund. Not built without an owner instruction.                    |
| `OQ-WP15-ALLOWANCE-EXIT`    | An `ALLOWANCE_UNVERIFIED` renewal has no operator action to re-verify or settle it (WP15 G2).      | Product decision: an operator re-arm of the three reads, or a decided outcome. Until then the row is visible and holds the order; no money moves.             |

## OQ-PROV-02 — the announcement uses the bot the customer FIRST wrote to

**Status: OPEN, contained, and deliberately not fixed in Phase 4D.**

`CustomerContactReader` (wired in `apps/api/src/container.ts`) resolves a service's
announcement destination as `customers.first_bot_instance_id`. `CustomerMessage`
requires the bot relevant to the interaction, and its own docblock gives the reason:
for a tenant running a public bot beside a reseller bot, a message from the wrong
account leaks the relationship between them.

Those two are not the same bot. `first_bot_instance_id` records the first contact
ever; a customer who first wrote to the public bot and later ordered through the
reseller bot is announced to from the public one.

**Why it is not fixed here.** There is nothing to fix it with. `orders` carries no
bot instance column — checked, not assumed — so this release does not record which
bot a purchase came through, and no other table does either. Using the only recorded
value is better than inventing one; the container comment now says this outright
rather than implying `first_bot_instance_id` is correct.

**Why it is contained today.** Reseller sub-bots are not implemented (CLAUDE.md: no
resellers), and a tenant with exactly one bot instance — the shape every installation
has until that phase — cannot hit it: first contact and purchase are necessarily the
same bot.

**What a fix would be.** `orders.bot_instance_id`, set where the Telegram order flow
creates the draft (it holds the bot instance already), carried onto the service, and
read by the delivery sweep in preference to the customer's first bot. That is an
orders schema change plus a port change, which belongs with Phase 4E's service work
rather than bolted onto the delivery wiring.

**Found by** the Codex review of PR #25, which reported it as a P1. The severity is
right about the rule and wrong about this release: the leak it describes needs a
second bot instance to exist, and nothing creates one yet.

---

## OQ-4F-01 — what a renewal does to an allowance the customer has not spent

**Status: OPEN. Phase 4F ships a default and names it.**

The research corpus contains two findings on this, from two surfaces, both verified, and
they point opposite ways.

- `PBR-003` — the panel carries a setting `روش تمدید سرویس` with **five** mutually
  exclusive strategies, and its default on a new panel is `ریست حجم و زمان`: reset volume
  and time. `XUI-BR-014` records the same five on 3X-UI, so this is not provider-specific.
  Both `VERIFIED_BY_UI`.
- `TBR-012` — the bot's own `/support` FAQ states that unused **days** stack on renewal: a
  one-month account renewed five days early gets 5 + 30. `VERIFIED_BY_TELEGRAM` as the
  bot's stated policy, never confirmed by a completed renewal.

They reconcile only if the live deployment is set to one of the four non-default
carry-over methods, and `UNK-XUI-006` records that nobody could read the current selection
off either screen — the enum is rendered as a bare list with no current value marked. The
five strategy names were never captured either.

So there is no single legacy behaviour to copy, and the corpus itself says to treat this
as a configuration variable rather than a rule.

**What Phase 4F does:** the strictly additive rule, and only that.

```
new_limit   = old_limit   + purchased_traffic
new_expiry  = max(old_expiry, now) + purchased_days
```

Consumption is never cleared and an unspent allowance is never forfeited, so the outcome
is the one no customer can be worse off under. `POST /api/user/{name}/reset` is not called
anywhere. The four other legacy strategies are not implemented, and the setting that would
choose between them is not invented.

**What is unresolved:** whether the owner wants forfeit-on-renewal
(`new_limit = used + purchased`) or any of the other three carry-over methods, and whether
that choice belongs to the panel, the product or the tenant. Implementing a chooser before
that decision exists would be inventing the policy.

## OQ-4F-02 — does a renewal's period run from now, or from the old expiry?

**Status: OPEN for the expired case. Phase 4F ships `max(old_expiry, now)`.**

`TBR-012` covers the early-renewal case only, and only as stated policy text: renewing five
days early adds to the remaining five. Nothing in the corpus describes renewing a service
that has **already** expired, in either direction.

Three adjacent facts constrain the question without answering it, all
`VERIFIED_BY_MATH` from the log-group phase: an expired service is removed at −3 days
(`LGR-BR-032`, 15/15), a volume-exhausted service is removed regardless of days remaining
(`LGR-BR-033`), and the expiry warning fires at exactly 2 days (`LGR-BR-031`, 24/24). So
the legacy system has a three-day window in which an expired service still exists and
could in principle be renewed, and it never says what happens inside it.

`max(old_expiry, now)` is the only rule that is right in both directions: it never
shortens a live service, and it never sells an expired customer a period that has already
elapsed. Nexa has no equivalent of the three-day removal and does not acquire one here —
`EXPIRED` is not terminal and `SERVICE_MACHINE`'s `EXPIRED → ACTIVE on RENEW` edge is what
this phase finally gives a caller.

## OQ-4F-03 — what a renewal costs when its product has changed since the purchase

**Status: OPEN. Phase 4F refuses rather than guesses.**

`TBR-008` establishes that the legacy renewal is priced from the ordinary catalogue: a
"renew the current plan" shortcut at the identical price, or the full picker, which means
a renewal can become an upgrade. `SBR-011` adds that withdrawing a product from sale does
**not** stop renewals of services already bought from it — and says nothing about what
those renewals then cost, because the price is read from a row the operator has just
withdrawn.

Phase 4F quotes a renewal from the product's **current** list price, snapshotted into the
order at quote time, and makes the action explicitly unavailable when that product is
absent, unpriced, or priced in a currency that is not the tenant's `sales.currency`. The
order's own frozen snapshot is never recomputed from the product afterwards.

That diverges from `SBR-011` on purpose: continuing to sell against a withdrawn row means
charging a price no operator can see. A renewal price that survives withdrawal needs a
place to live, and that place does not exist in this schema.

## OQ-4F-04 — the legacy renewal configuration Phase 4F does not implement

**Status: DEFERRED, recorded so it is not mistaken for an oversight.**

- `SBR-003` — a global renewal-eligibility threshold: a maximum remaining volume above
  which the bot refuses a renewal, currently `0 GB`, meaning unrestricted.
  `VERIFIED_BY_TELEGRAM` from the prompt text; the value was never changed.
- `SBR-013` — a per-product `نوع استفاده محصول` gate with three values: new-purchase only,
  renewal only, or both, defaulting to both. `VERIFIED_BY_TELEGRAM`.

Neither is implemented. Phase 4F's eligibility is the service's own lifecycle state, the
panel's declared capability, and the product still being purchasable — nothing else. Both
settings are ordinary catalogue configuration and belong with the Web Admin commercial
surfaces, not with the operation that spends a customer's money.

## OQ-4F-05 — a free-entry add-on quantity has no home in a bot with no FSM

**Status: RESOLVED by architecture, recorded because it is a deliberate divergence.**

`TBR-009` establishes that the legacy extra-volume flow takes a **free-text GB count**,
prices it at a flat rate — 4,500 Toman/GB, confirmed to the Toman on a 5 GB sample — and
creates the invoice at quantity entry, before any payment method is chosen. `PBR-009` adds
that the rate is configured per panel, as `قیمت حجم اضافه` and `قیمت زمان اضافه`. The
extra-time flow takes a free-text day count; **its rate was never captured**, so `TBR-015`
grouping the two as one pricing mechanism is an inference and not a measurement.

This bot has no FSM and no conversation state, by a rule with an incident behind it: the
legacy prompt capture swallowed an ordinary message and overwrote a production gateway
setting (`INCIDENT-FIN-001`). A callback carries an intent and an identifier, never a
quantity — so there is nowhere for a typed number to arrive and nowhere safe for it to be
carried.

Phase 4F therefore ships **configured add-on rows the customer selects by id**: the
amount, the unit and the price are server-side, and the callback names a row. Until an
operator configures one, the action is explicitly unavailable — never free, never
inferred from a per-unit rate that does not exist for one of the two kinds.

**What is unresolved:** whether the owner wants the legacy per-unit rate restored later
through a different surface — a Mini App or a Web Admin form, both of which can carry a
typed quantity safely — and whether add-on prices should be scoped per panel as `PBR-009`
has them rather than per tenant.

## OQ-4H-01 — an interactive Telegram reply that Telegram rate-limits is lost

**Status: RESOLVED in Phase 4J (4J-2).** The account below is kept as the evidence.
The resolution is not either of the two options this entry proposed: the lane does not
carry the interactive reply, it carries the FACT. A rate-limited reply that follows a
committed write (`PAYMENT_TRANSFER_RECORDED`, `ORDER_CANCELLED`) falls back to the
notification lane, one member each on `CUSTOMER_NOTIFICATION_KINDS` with the template the
interactive path already used; every other interactive reply is a stated non-retry, and an
UNKNOWN outcome is never queued. See `docs/phase4j-audit.md` § "OQ-4H-01, and why the
resolution it proposed was the expensive one", and the falsification rows F4J-05, F4J-06
and F4J-07 in `docs/phase4j-falsification.md` (§ 4J-2), each killed by a named test in
`telegram-payment-flow.test.ts` / `customer-notifications.test.ts`.

The original status line, for the record: OPEN, and it is a DEFECT rather than an
ambiguity. Found by the Codex review of PR #30 and confirmed against the code.

`BotRuntime` answers a webhook turn by sending one reply. When `CustomerMessenger.send`
returns `RATE_LIMITED` the runtime records that outcome and the webhook still completes
successfully — and nothing reschedules the message. Telegram will not redeliver the
update either. So during a burst an order or payment mutation can COMMIT while the
customer sees no confirmation at all.

The two background callers do better: `CustomerNotificationService` and the delivery
lane both put the row back on the queue at Telegram's own `retryAfterMs` with no attempt
spent. The interactive path has nowhere to put it.

**Why it is not fixed in 4H.** Putting an interactive reply on the notification lane
needs the lane to carry an arbitrary message, and it deliberately does not: a
`CustomerNotificationKind` is a FACT with one template key and no values, which is what
lets `CUSTOMER_NOTIFICATION_PRECONDITIONS` ask whether the fact is still true before
sending. Several interactive replies carry values and an inline keyboard. Carrying one
through the lane means either storing a rendered string — which
`docs/conventions.md` forbids outright — or adding a parameterised payload column and
accepting that a queued reply cannot be re-checked. That is a contracts and schema
decision about what the lane IS, not a bug fix, and ADR 0030 §1 argues the opposite
position on purpose.

**What holds meanwhile.** The mutation is committed and durable; the customer's next
interaction reads real state rather than a cached claim, and `/start` and My Services
both show it. What they lose is the immediate confirmation, not the effect.

**Trigger to resolve (historical):** Phase 4J, whose subject is exactly this class — crash
windows and cross-system delivery. 4J-2 decided it: neither option above, the fact goes on
the lane (see the status at the top of this entry).

## OQ-4H-02 — an upgraded installation keeps its old Telegram command menu

**Status: RESOLVED in Phase 4I**, by the mechanism this entry itself named. See
the closing section below; the account is kept because it is the evidence.

The original status line, for the record: OPEN, and it is a gap in a shipped
feature. Found by the Codex review of
PR #30 and confirmed against the code.

`registerCommands` runs inside `BotBootstrapService.execute` and nowhere else. A
`botctl update` does not invoke that CLI, and an already-`ready` bot is not reconciled
by starting the new image — so an installation that upgrades to the release carrying
`BOT_COMMANDS` keeps whatever menu it had, which for most installations is none, until
an operator happens to run `botctl telegram register`. The discoverability 4H item 8
delivers therefore applies to FRESH INSTALLS only.

**Why it is not fixed in 4H.** The right mechanism is a command REVISION stored beside
the bot, so an upgrade re-registers exactly once rather than on every boot of every
replica — a schema column, an upgrade path, and a decision about where the
reconciliation runs. Registering unconditionally at startup instead would put an
outbound Telegram call on the readiness path of every process, which is the coupling
`configure_telegram_bot` was moved out of the critical path to avoid.

**Trigger to resolve:** Phase 4I. Its subject is `OQ-TG-04` — Telegram bootstrap and
upgrade behaviour — and this is the same surface: what a RERUN reconciles, and what an
installation that upgrades rather than installs is left holding.

### How 4I resolved it

The mechanism is the one this entry specified, with no deviation: "a command
REVISION stored beside the bot, so an upgrade re-registers exactly once rather
than on every boot of every replica".

- `bot_instances.commands_revision` (migration `0059`) holds a digest of the menu
  Telegram last accepted. NULL means UNKNOWN, never "matches" — the same rule
  `webhook_secret_fingerprint` states, and every installation that upgrades into
  this release starts there, so each registers once.
- The digest is computed by the ADAPTER, from the rendered menu rather than from
  `BOT_COMMANDS` alone, so a catalogue rewording counts as a change too. It has to
  be the adapter: rendering needs `@nexa/i18n`, which `check-boundaries.sh`
  refuses to an application file by name.
- `execute` reconciles the menu on the ALREADY_COMPLETE path as well, which is
  the actual gap. `setMyCommands` ran only below that early return, so an
  installation whose webhook was current never reached it — not even under
  `botctl telegram register`.
- `botctl update` now invokes the bootstrap CLI once the release is COMMITTED.
  Best effort by construction and by placement: everything that can fail the
  update has already succeeded, and a customer whose client shows no command list
  types `/help` instead. The CLI's own digest comparison means this is at most one
  extra Telegram request per release that changes the menu.

The entry's two rejected alternatives stayed rejected. Registering
unconditionally at startup would put an outbound Telegram call on every process's
readiness path; a hand-bumped version number is a number somebody forgets to
increment in exactly the release that changed the list.

## OQ-5R-01 — `support` holds `receipts.view` and cannot reach a receipt

`support` is seeded with `receipts.view` and NOT `payments.view`. Until 5R nothing
consumed the key, so the grant was inert; the receipt card is now real and it lives on
the payment detail page, which refuses an actor without `payments.view`. This is the
shape migration `0055` repaired for `receipt_reviewer`, and both resolutions change what
an operator role may do:

- grant `payments.view` to `support` (seed plus a `0055`-style backfill) — support then
  reads every payment's financial detail, not only the evidence;
- withdraw `receipts.view` from `support` — a customer's bank screenshot becomes
  finance-and-review-only, and the seeded intent that support reads receipts goes.

Not resolved here: `packages/contracts/src/permissions.ts` is the frozen role vocabulary
and this is an authority decision, not a defect in the receipt lane. A third option — a
receipts queue of its own under `receipts.view` — is a surface nobody has asked for.

**Trigger to resolve:** whoever specifies operator staffing for the first production
installation, or 5F if it arrives first.

## OQ-5R-02 — may an operator's READ use a stopped bot's token?

`tokenForBotInstance` resolves `ACTIVE` rows only, and states why: stopping a bot stops
it sending, inbound and outbound alike. A receipt's bytes are fetched with the token of
the bot that received it, so stopping that bot also stops an operator opening evidence
already filed against a still-pending payment — a reversible loss that reads as
`RECEIPT_UNAVAILABLE`.

A `getFile` is not a message to a customer, so exempting the operator read is arguable.
It is still a widening of what a stopped credential may do, and the rule it would carve
out is stated deliberately. Left in force; the card's hint now names the stopped bot as
a cause so the operator's remedy is visible.

**Trigger to resolve:** the first operator who cannot read a receipt because a bot was
stopped, or 5F.

## OQ-5C-01 — do a route's bounds and eligibility apply to an ORDER payment?

5C binds the payment route to the wallet top-up path: `requestWalletTopup` resolves an
ACTIVE, eligible route inside its transaction and refuses an amount outside that route's
bounds. `requestManualTransfer` — the order path — does not consult a route at all.

That asymmetry is deliberate for this release and it is not obviously right. In the
legacy system gateways fund both, and `کارت به کارت` is the same route whichever the
customer is paying for. Extending the eligibility half is straightforward. Extending the
AMOUNT half is not: a top-up amount comes from `wallet.topup.presets`, so a preset
outside a route's bounds is a misconfiguration an operator can fix, whereas an order
total comes from the catalogue — and a route whose maximum sits below a product's price
would make that product unbuyable, with the refusal landing on the customer at checkout
rather than on the operator at configuration time.

Three shapes, and the choice is a product decision rather than a defect:

- eligibility applies to both, amount bounds only to top-up (bounds are a top-up
  control, which is how the legacy `حداقل/حداکثر شارژ موجودی` pair reads);
- both apply to both, and the catalogue gains a check that refuses a price no configured
  route can carry;
- both apply to both, and an order total outside the bounds is simply refused — the
  simplest, and the one that puts the failure in front of the wrong person.

**Trigger to resolve:** the first installation that configures a route maximum, or the
first external gateway adapter, whichever arrives first.

## OQ-5D-01 — the first concrete gateway provider

**First concrete gateway provider requires owner selection.**

5C shipped the provider-neutral route model: `PAYMENT_GATEWAY_PROVIDERS` holds
`MANUAL_TRANSFER` alone, and a route names the `PaymentMethod` it settles through so a
second provider is a descriptor plus an adapter rather than a redesign. What does not
exist is a decision about WHICH provider that is — NowPayments, Zarinpal, Telegram
Stars, a custom endpoint, or something else. Each implies different credentials, a
different callback shape and a different verification authority, and none of them can be
chosen from the research: the legacy system exposed seven gateways and no rate field on
any of them.

Nothing here is guessed and no adapter is written against invented credentials, which is
why 5D is the one part of the payment batch that is skipped rather than deferred.

**Trigger to resolve:** the owner naming a provider.

## OQ-5P-01 — a route's customer-facing name and tutorial have no consumer yet

The Mirza payment parity pass (FBR-009's eight-control schema) found Nexa carrying
seven of the eight controls, and two of the seven with nowhere to be seen.

`payment_gateways.display_name` and `payment_gateways.instructions` are written by the
Web Admin and read by the Web Admin and the audit payload. No customer ever sees either.
The invoice a customer receives renders `bot.payment.transfer_instructions`, whose whole
body is a tenant-overridable template — so the route's `instructions` duplicates a
capability that IS wired, and `display_name` reaches nobody at all.

That is the rule 5C applied to `settlesVia` and `requiresCredentials`, which were removed
for having no reader: do not store configuration nothing consumes. It is not applied here
because neither resolution is clean while one route exists. Rendering them creates two
places for the same sentence; removing a column is expand/contract across two releases.

Both fields acquire a real consumer the moment a SECOND route exists, because a chooser
needs a name per option and per-route instructions to tell them apart — which also makes
`sortOrder`, already consumed for ordering, visible to a customer rather than only to an
operator. So this resolves with `OQ-5D-01` rather than before it.

**Trigger to resolve:** the second payment route, whichever provider it is.

## OQ-5P-02 — receipt auto-approval is refused for this release, on purpose

`FBR-007` and `PRBR-003` record four legacy controls — auto-approve, approve-without-
review, an auto-approval delay, and a per-user exemption — whose combined effect is that
money claimed by an uploaded receipt can be credited with no human ever seeing it.
`PRBR-002` adds the consequence: an empty review queue then means either "no receipts" or
"receipts approved unseen", and the screen cannot tell them apart.

Nexa does not implement them, and that is a decision rather than an omission. Every
receipt is reviewed by a person who holds `receipts.review`, the reviewer and the time are
columns, and `payment_receipts` refuses UPDATE — so "was this approved by a human" is
always answerable, which `UNK-PR-010` records as unanswerable in the legacy system.

Recorded as an intentional safety difference, not as parity still owed. The product
question — whether the owner wants any bounded form of it — stays open in the Phase 5
table above, with the bounds it would need: an explicit cap, a `SYSTEM_JOB` audit actor,
and an alert.

## OQ-5H-01 — the "either key" navigation shape is a dead end wherever it appears

Four navigation entries admitted either a module's `view` key or its `edit` key —
`/payment-accounts`, `/payment-gateways`, `/panels` and `/products` — on the stated
ground that the page "serves a custom-role editor correctly" without the view key.

It does not. In all four the route passes `denied={!may('<module>.view')}`, which disables
the query that supplies the rows, and every edit form opens from a row. The server agrees:
each module's `list` charges the view key. So a custom role holding `edit` without `view`
saw a link, followed it, and arrived at an empty page with no way to reach the form. No
seeded role is affected — `finance` holds both keys — so this reaches only an installation
that built such a role, which the comments show the authors expected.

The two payment entries are corrected in the hardening pass that found this: they now
require the view key, which is what their pages and their endpoints actually need.

`/panels` and `/products` are older than the payment batch and are deliberately NOT
changed there, to keep that pull request inside the batch it reviews. The open question is
which way they should go, and it is the same question for all four:

- **Narrow the link** to the view key, as payments now does. Simple, honest, and an
  edit-only role loses a link that never worked.
- **Widen the read** so `<module>.edit` also authorizes `list`. Closer to what the
  comments intended, and defensible — nobody can edit a row they cannot read — but it
  makes a HIGH-severity key imply a LOW-severity one across four modules, which is a
  permission-model decision rather than a bug fix.

Nothing is broken for any shipped role either way, so this is not urgent. It must not be
left as it was, though: a comment asserting behaviour its own file contradicts is how a
reader stops checking.

## OQ-5H-02 — the top-up button is offered before per-customer eligibility is known

`topupMenu` draws the preset buttons once it knows presets exist and an ACTIVE
`MANUAL_TRANSFER` route with an enabled destination does too. It does not consult the
per-customer half of the gateway decision — the activation and deactivation thresholds —
nor the route's own amount bounds. `requestWalletTopup` does consult both, so a customer
the route excludes, or one whose every preset falls outside the route's window, is offered
a button and refused at the tap.

The refusal is clean: `TOPUP_NOT_OFFERED` renders `bot.wallet.topup_refused`, no payment
row is written and no money moves. So this is a truthfulness defect in a surface, not a
financial one — but "a button nobody behind it can use is the untruthful surface this
codebase keeps refusing" is this runtime's own comment, four hundred lines above.

It is left open rather than fixed because the fix is a product decision, not a mechanical
one, and two of the three candidates are worse than the current behaviour:

- **Plumb the customer into `topupMenu`** and hide the button for an ineligible customer.
  Truthful, and the most work: the intent currently carries no customer.
- **Filter presets by the route's bounds.** Needs only the scope — but silently hiding a
  preset an operator configured means the operator never learns it is unreachable, which
  is the write-only-setting failure from the other end.
- **Refuse to save a preset outside the route's bounds.** Tells the right person at the
  right time, and does not survive an operator later narrowing the bounds.

The disabled-route half of this was real and IS fixed, in the route-status gate that
preceded the hardening pass: a route switched off no longer draws the button.

## OQ-5H-03 — a receipt review sends its media before its decision buttons

`adminReceipt` sends each stored receipt with `sendFile`, serially, and only then returns
the message carrying the approve and reject buttons. With the permitted five receipts and
a Telegram file endpoint that is slow rather than down, five configured timeouts accumulate
ahead of the reply — ten seconds each by default, and up to a hundred and twenty — so the
reviewer can be left without controls for longer than the webhook deadline, and Telegram
may redeliver the update and repeat the media sends while they still have none.

Real, but not fixed in the hardening pass, and the reason is the shape of the fix rather
than the size of the risk. The handler returns a `PendingReply` that its caller sends after
the commit; sending the decision message first from inside the handler means returning null
and emitting the reply out of band, which is a change to the reply contract every Telegram
handler shares. That is a refactor with its own regression surface, and a hardening pass
run against a payment batch is the wrong place for it.

The bounded alternatives, for whoever takes it: send the decision message first and the
media after, or send the media concurrently rather than serially so the worst case is one
timeout instead of five.

## OQ-5H-04 — a wallet top-up cannot be refunded until the product says what that means

Confirming a top-up appends a `TOPUP_RECEIPT` credit to the customer's wallet. The refund
service derived its channel from the payment METHOD alone, so a top-up paid by bank
transfer resolved to `EXTERNAL_MANUAL`: an operator could return the money through the
bank while the customer kept, and could still spend, the wallet credit. One transfer, paid
back twice. The hardening pass refuses a refund of any payment with no order —
`REFUND_NOT_PERMITTED`, reason `TOPUP_CREDITED_TO_WALLET` — on both the read path and the
write path.

What would make a top-up refundable is a product decision, not a mechanical one. A
truthful refund has to REVERSE the credit as well as return the money, and the credit may
already be spent, in whole or in part. Whether a wallet may go negative is `UNK-UM-005`,
still open, and the answer decides the design:

- **Never negative.** A top-up is refundable only up to the customer's current balance, and
  the refund debits the wallet in the same transaction that records the refund.
- **May go negative.** The full top-up is refundable, the wallet is debited to a negative
  balance, and the customer cannot buy until it is cleared — which needs a rule for what
  clears it.
- **Refuse, as now.** Top-ups are settled by the operator crediting or debiting the wallet
  directly, with a reason, and never through the refund lane.

Until one is chosen, refusing is the only outcome that cannot create money.

## OQ-5H-05 — `payment_gateways.bounds_currency` stays nullable for one release

Migration 0077 added the column nullable and 0078 backfilled it from each tenant's
`sales.currency`. A third migration made it NOT NULL in the same release, and the
expand/contract test refused it, correctly: for the length of a rolling update the
previous release still INSERTs the zero row without the column, and NOT NULL would turn
that insert into a failed provisioning on the replica that has not restarted yet. So this
release only expands. A NULL means one thing — a row the previous release wrote after the
backfill ran — and both readers treat it as that release did, relabelling the bounds with
the installation's current currency: `offer` compares against the amount's currency and
the Web Admin view shows the installation's.

The contract step is the NEXT release: a second backfill identical to 0078, then
`SET NOT NULL`, then the two `?? currency` fallbacks removed so the type becomes
`SalesCurrencyCode` again. Until then a route the previous release provisioned is the one
row `BOUND_CURRENCY_MISMATCH` still cannot reach, and it is exactly the row that has never
been edited.

## OQ-6C-01 — the longest username each provider will actually accept is UNKNOWN

**Rewritten after the owner's username correction.** The bound is now
`PROVIDER_USERNAME_MAX_LENGTH` = 20, and `PROVEN_PROVIDER_USERNAME_MAX_LENGTH` is gone.
The paragraph this replaces defended 34 as "the longest name this repository has
evidence for", and that was evidence about our own code rather than about a panel: 34 is
what `providerUsernameFor` happened to produce — `nx` plus 32 hex — so the product's
promise was a function of an implementation detail.

Twenty is a DECISION, not a measurement. It is comfortably inside every provider
username field this product has driven, and every preset and template bound is built to
fit inside it rather than the ceiling being widened to fit a generator. What stays
unknown is the same thing as before: neither Marzban nor 3X-UI documents a limit, and
`ProviderAdapter` exposes none.

The failure mode that argument was originally written against is unchanged and still
avoided. The first version of the constant was 64 and called itself "deliberately
generous"; that is the wrong shape of error. It lets an operator save a 60-character
template and makes the first customer past the provider's real limit discover it after
their money moved. Refusing an over-long template while the operator is still looking at
the field costs them a shorter template; the other ordering costs a customer a failed
purchase.

Raising it above twenty is a real-panel acceptance task, not an edit: create an account
at the candidate length on a disposable panel of each kind, confirm the panel accepts it
and serves a subscription, and declare the number in the adapter's descriptor. The rule
`docs/real-panel-acceptance.md` states applies — a fake this repository wrote and an
adapter this repository wrote can only prove they agree with each other.

Until then the bound is conservative and the refusal happens at configuration time,
which is the failure that costs least.

## OQ-WP8-01 — may a customer enter a discount code on a renewal or an add-on?

Legacy allowed a code on a renewal (SBR-021). This release does not: an entered code is
taken on a `NEW_SERVICE` draft only. The reason is structural, not a preference — a
commercial order writes its `service_commercial_actions` evidence row with the draft, and
that row is append-only, so a code entered afterwards would change a price the evidence
row no longer describes. Automatic rules DO apply to renewals and add-ons, because they
are decided when the draft is written. Deciding otherwise means taking the code before
the commercial draft exists, which is a different flow (`docs/wp8-pricing-audit.md` P7).

## OQ-WP8-02 — does cashback apply to a purchase paid from the wallet?

Built as yes: the basis is what the order cost after discounts, whatever rail paid it,
including a wallet funded by earlier cashback. A rail-specific rule would be one more
eligibility column on `cashback_rules`; nothing in the evidence asks for one.

## OQ-WP8-03 — is cashback a restricted or expiring balance?

Built as no: an earned credit is ordinary wallet balance (`CASHBACK_PURCHASE`), spendable
and refundable like any other. A restricted or expiring balance would need a second
ledger dimension, and whether a wallet may go negative (UNK-UM-005) is still open.

## OQ-WP8-04 — the legacy per-gateway and top-up cashback

FBR-006 and WEB-BR-021 describe cashback on a gateway top-up. Not built: cashback here is
earned on a delivered order only. A top-up is not a purchase and delivers nothing, so the
"earned at delivery" rule has nothing to attach to.

## OQ-WP8-05 — is an unrecovered cashback reversal ever collected?

When a refund makes earned cashback owed and the customer has already spent it, the
reversal takes what the balance holds and records the rest as `unrecovered_amount` on
`cashback_reversals`, shown on the order's pricing card. It is never collected
automatically and the wallet never goes negative. Whether an operator should chase it,
net it against a future credit, or write it off is the owner's decision.

## OQ-WP8-06 — does a per-customer discount stack with a code?

UNK-UM-003 asks it of the legacy system. Here both are rules and the configuration
decides: `priority` orders them and `stackable` on every applied rule is what lets a
second apply. Nothing is hard-coded either way.

## OQ-WP8-07 — `PRICING_PRECEDENCE` still awaits sign-off

O-1 is unanswered. `BASE_PRICE`, `PROMOTIONAL_DISCOUNT` and, since WP9-B, one of
`TIER_PRICE` or `USER_OVERRIDE` fire, and their relative order is the one every draft
already assumed: the reseller layer replaces the list subtotal, and promotions come off
the reseller price (`docs/wp9-reseller-audit.md` R3). At most one reseller step fires,
because a reseller's own override replaces the tier's rate rather than compounding with
it. Cashback is not a price step: it is a promise beside the trace, computed on the final
total. Panel adjustments and custom ranges are not built and take no place in the table
until they are.

## OQ-WP9-01 — may an operator reassign or remove a referral attribution?

Built as no. An attribution is written once, at registration, from the customer's own
`/start ref-…` link, and the `referrals` table refuses UPDATE and DELETE (migration 0108).
UNK-UM-006's fallback is an audited operator override. That is a write that changes who
is owed money, and nothing in the evidence asks for it. If the owner wants one, it is its
own decision, with its own permission. It must also say what happens to commissions
already promised or earned under the old referrer (`docs/wp9-referral-audit.md` F10).

## OQ-WP9-02 — the referral minimum order amount has no evidenced value

`open-questions.md` O-9 wants a commission floor "on by default". No evidence gives an
amount, and the legacy installation's own floor is zero (CBR-016). So
`referral.minimum_order_amount` defaults to zero IRT, which means no floor. An operator
sets it on the settings page. A floor in a currency the order is not in earns nothing; it
is never converted.

## OQ-WP9-03 — a per-referrer commission rate

UBR-007 shows a legacy per-customer override, `🧮 پورسانت اختصاصی`. It is not built. Every
referrer earns the tenant's `referral.commission_percent`. A per-customer rate is a
commercial number with no evidence of how it was set or used. Adding one means a
per-customer row and an owner's decision on which of the two rates wins.

## OQ-WP9-04 — how a reseller's debt is settled

Built as: it is not collected. A reseller's credit line lets a WALLET purchase take the
balance below zero, down to the limit (`docs/wp9-reseller-audit.md` R8), and the debt is
simply a negative balance on the append-only ledger. It is repaid by the same top-ups and
operator credits as any other balance. Nothing sends a reminder, charges a fee, or
suspends a reseller for being in debt. Periodic settlement (O-4, `RESELLER_SETTLEMENT`)
and a membership fee (O-3, `RESELLER_MEMBERSHIP_FEE`) stay reserved and unbuilt.
Suspending a reseller, or lowering the limit below what they owe, stops further credit and
leaves the debt where it is. A clawback (cashback or referral reversal) never takes a
balance further below zero; the shortfall is recorded as unrecovered, as before. Whether
debt should age, block, or be collected is a commercial decision for the owner.

**Resolved by owner decision, 2026-10-01: there is no reseller debt.** The owner removed
reseller credit — no debt, no negative balances, no credit purchases, no settlement, no
penalty (`docs/reseller-phase3-closure.md` §5). `creditAllowanceOf` is zero, so no wallet
purchase takes a balance below zero, and every reseller write refuses a non-zero limit. A
balance that was already negative before the decision is a legacy debt: left exactly as it
is, never collected, aged or charged, and repaid only by the same top-ups and operator
credits as any balance. `RESELLER_SETTLEMENT` and `RESELLER_MEMBERSHIP_FEE` stay reserved
and unwritten. Migration `0155_reseller_credit_removed` zeroed every stored limit, recording
each previous value in the audit log, so a replica of the previous release still serving
during the update extends no credit either.

## OQ-WP9-05 — the catalogue list shows the catalogue price to a reseller

The reseller's catalogue shows only what their tier grants, but each product's row still
shows the catalogue price. The order summary, which is a real quote, shows what the
reseller pays. Pricing every row would put one quote per product into a list read and
would show a price no confirmation has promised. If the owner wants reseller prices in the
list, it is a presentation of a quote the list does not currently make, and it needs
deciding which surfaces show it.

## OQ-WP10-01 — which external payment gateway, and Payment Spec File 01

The owner's Payment Spec File 02 requires, for automated external gateways, one active
gateway at a time, an exactly-once authenticated callback, reconciliation bounded at the
payment window plus ten minutes, and an automatic amount-mismatch outcome
(`docs/payments-file02-design.md` §3). No external provider exists in the code
(`PAYMENT_GATEWAY_PROVIDERS = ['MANUAL_TRANSFER']`) and none is named: File 02 cites
Telegram Stars only as an example, and Stars are not Toman, so it also needs an exchange
rule the owner has not given (`OQ-5D-01`). File 02 refers to a File 01 that was not
supplied; it may name the gateways, the Telegram receipt message layout and whether admins
are pushed a message when a receipt arrives. (File 01 has since been supplied. It settles the
receipt message and the admin push, which the WP10 follow-up builds
(`docs/wp10-followup-audit.md`, ADR-0031). It names no gateway, so this question stands.)

UNRESOLVED. The gateway machinery is built with its first provider, against that
provider's real sandbox, per `CLAUDE.md`'s provider rule. Until then no external gateway can
be enabled.

PARTLY RESOLVED by WP11A (`docs/tonpays-gateway-audit.md`). The owner named TonPays and
decided its rules, which override File 02 where they differ: a hard 70-minute attempt
lifetime with NO ten-minute grace, and no amount-mismatch outcome (approval is
`completed` + `paid === true` from the inquiry alone; the provider's amounts are metadata).
Two parts stand:

- **The provider rule.** TonPays documents no sandbox, and the owner deferred acceptance
  to a later pass. The adapter has so far been checked only against a fake written from the
  documentation, which proves only that the two agree (`CLAUDE.md`). TonPays should not be
  enabled for real customers until an acceptance run against the real provider has passed.
- **One active external gateway at a time** (File 02). Not enforced: TonPays is the only
  external route. The partial unique index belongs with the second external provider.
- **Round N (F3): the v0.3.6 staging create ended "not received" for every attempt.**
  The in-process lane was proven correct end to end with only the network replaced
  (`docs/tonpays-gateway-audit.md` §8); the provider's real answer could not be observed
  from the development environment. The adapter no longer discards a created invoice for
  undocumented metadata shapes, and every create that decides nothing now records WHY
  (`creation_error_code`, the `payments.gateway_create_unknown` context with `elapsedMs`).
  UNRESOLVED until the next staging run reads that code: it is the acceptance evidence
  this question has been waiting for.

## OQ-WP11A-01 — how to verify `X-TonPays-Signature`

RESOLVED (R7, 2026-10-24, from TonPays support): `X-TonPays-Signature: t=<unix seconds>,v1=<hex>`,
`v1 = hex(HMAC-SHA256(secret, "{t}." + raw_body))`, `|now - t| <= 300 s` for clock skew only,
deduped on `X-TonPays-Delivery-Id`. Verified when a webhook secret is stored in Nexa, otherwise
the webhook stays an unauthenticated hint. See `docs/tonpays-gateway-audit.md` §5.6.1.

## OQ-WP11A-02 — the undocumented TonPays semantics

UNRESOLVED, and none is guessed:

- what `request_amount`, `final_amount` and `credit_amount` each mean (stored as metadata);
- whether an inquiry by `order_id` exists (a create whose answer was lost cannot be looked
  up, so it is `CREATE_UNKNOWN` and expires at its deadline unless a webhook names it);
- what `DUPLICATE_ORDER_ID` returns, and the webhook retry schedule;
- whether the documented rate limit is per key, per store or per account (Nexa stays under
  it per tenant across replicas);
- refund and cancel APIs (none documented; none built);
- whether the WEBSITE API ever answers `WRONG_API_KEY_KIND` (the code the Custom Telegram
  API documents for a key of the other kind), and with which HTTP status. Nexa does not
  assume either: if it arrives it is CONFIGURATION (owner decision 2026-10-18,
  `TONPAYS_CROSS_ROUTE_ERROR_CODES`), so the customer is never told their payment failed
  and `payments.gateway_misconfigured` opens for the operator. The real-provider acceptance
  (`OQ-WP10-01`) should paste a Custom Telegram key into the website route and record the
  answer.

## OQ-WP11A-03 — money that arrives for an attempt Nexa can no longer settle

A TonPays invoice may be paid after Nexa closed the attempt: past the 70-minute deadline,
after the customer paid the order another way (a wallet payment withdraws the order's other
pending payments), or after the customer cancelled the order. By the owner's rule nothing
settles automatically; the lane records `LATE_COMPLETION` on the invoice, an audit row and
the condition `payments.gateway_late_completion`. What an operator then does — credit the
wallet by hand, or nothing — is UNRESOLVED; TonPays documents no refund.

RESOLVED (R5A item 4, owner decision of 2026-10-20; `docs/tonpays-gateway-audit.md` §8). For
TonPays and TonPays Telegram a late approval is credited to the customer's WALLET
automatically — by default, per route, switchable on the gateway's Web Admin page — and only
after the provider's own inquiry re-verified it (`completed` AND `paid === true`, identity and
the echoed request amount matching the payment). Exactly once (`GATEWAY_LATE_CREDIT`,
`<paymentId>:late-credit`); the order is never reopened and no service is built; an `UNKNOWN`
payment is credited to the wallet only, and an operator's later reconciliation cannot credit it
again. The switch OFF keeps the behaviour above. An amount mismatch credits nothing and
raises `payments.gateway_late_completion`. The two cases the paragraph above lists that are
not an expired or unknown payment — an order paid another way, an order cancelled — stay
recorded for an operator, as before. TonPays' own invoice expiry (how late an approval can
still arrive) remains unproven against the real provider (`OQ-WP10-01`). It also settles `OQ-TPTG-11`'s
"an operator reconciles it" half for a late approval on an `UNKNOWN` TonPays Telegram payment.

## OQ-WP10-02 — the customer's claimed amount, reference and date on a receipt

Not captured: the reviewer reads them from the image, and asking for them adds turns to the
Telegram flow. The customer's own caption is stored and shown to the reviewer
(`docs/payments-file02-design.md` D3).

UNRESOLVED.

## OQ-WP10F-03 — a mandatory reason on EVERY block (File 01 §9)

File 01 §9 makes a block's reason mandatory. The WP10 follow-up requires one on the receipt
message's Block User path only (`docs/wp10-followup-audit.md` §4):

- **The customers section of the Telegram panel** still blocks on one tap, with no confirmation,
  and stores a fixed sentence about the surface. The customer is never shown that sentence as
  a reason.
- **The Web Admin's** block reason is still optional.

Making every block ask for a reason is a customers-section UX change. The owner kept it out of
the follow-up.

RESOLVED (WP10G, `docs/customer-blocking-consistency-audit.md`).

- **The rule is one, in `CustomerService.setStatus`**: a block needs a reason — trimmed,
  non-empty, at most 500 code points, refused rather than cut — and a caller that skips its own
  check is refused there with `commerce.customer_block_reason_required`. An unblock never needs
  one.
- **The Web Admin** blocks in two steps: Block, then a confirmation panel with the mandatory
  reason; Unblock, then a confirmation. No one-click write.
- **The Telegram customers section** blocks through the same capture mechanics as the receipt's
  Block User, naming the customer (`CUSTOMER_BLOCK_REASON`, 0121): ask → the typed reason → a
  restating confirm. Its unblock asks first. The fixed English surface note is written by nothing.
- **The customer** is shown the stored reason, as File 01 §9 already had it; historical rows with
  no shown reason keep the plain blocked sentence.

## OQ-WP10F-04 — `CustomerService` block keys share the WEB namespace

`CustomerService.setStatus` records its idempotency key under the `'WEB'` namespace, whatever
the surface. The Telegram customers section and the receipt's Block User call it too.
`docs/conventions.md` requires keys namespaced per surface.

The receipt path's keys are derived from capture ids (UUIDv7), so they cannot collide with a
Web key. The customers section's keys are Telegram update keys, which could. The fix is a
namespace parameter on the command.

It is pre-existing, found by the WP10 follow-up audit, and not changed there.

RESOLVED (pre-release hardening §2, `docs/prerelease-hardening-audit.md`).

- **The namespace.** It is the actor's surface, `actor.surface`: the typed `SourceSurface` the audit row already stores as `source_surface`. A Web block is remembered under `WEB`, and both Telegram paths under `TELEGRAM`.
- **The customers section's key.** It is suffixed `:customer-status`, so it cannot collide with the same update's `resolveFromUpdate` record.
- **What holds.** Same-surface retries replay, other-surface keys are their own commands, tenant isolation and `users.block` are unchanged.
- **Tests.** `tests/integration/customer-block-surface.test.ts`.

## OQ-WP13-01 — what does a bot's `DISABLED` status mean, and who may clear it?

`BOT_INSTANCE_STATUSES` declares `ACTIVE`, `STOPPED` and `DISABLED`, and every reader
treats anything but `ACTIVE` as off. Nothing in the codebase writes `DISABLED`, and no
document records how it differs from `STOPPED`. WP13's Web Admin therefore manages
ACTIVE ⇄ STOPPED only, and answers a `DISABLED` bot with `bot.status_not_managed`
rather than guessing why it was set (`docs/wp13-bots-management-audit.md` D3).

**Trigger to resolve:** the first path that needs to set `DISABLED`, or an owner decision
on its meaning.

## OQ-WP13-02 — does a BotFather token revocation keep the bot's webhook registration?

WP13's token replacement stored a new token for the same bot and touched neither the
webhook nor the command menu. Whether Telegram keeps a bot's webhook across a token
revocation is not established in this repository, and is not guessed. The live check
reads the registration with the new token and reports what Telegram holds; if the
registration is gone, `botctl telegram register` restores it.

**Trigger to resolve:** the first real token replacement on a running installation, whose
live check answers it.

**R4 (v0.3.5 real test):** the owner's staging bot stayed silent after a replacement, which
is consistent with Telegram dropping the registration and does not establish it — the
evidence was the symptom, not a `getWebhookInfo` read. It is no longer decisive either way:
a replacement now registers the webhook with the new token and reads it back before storing
it, and a `botctl telegram register` rerun asks Telegram rather than trusting its own
marker (`docs/wp13-bots-management-audit.md` §7). The question stays open as a fact about
Telegram; the fake in `tests/support/fake-telegram-bot-api.ts` makes every caller of its
`revoke` state the answer rather than assume one.

**Incident A (2026-10-07 hardening):** after a server move, `getWebhookInfo` read with a
valid token showed `url: ""` and `pending_update_count: 22` while `botctl telegram status`
said `ready` (it answered from the local marker alone — fixed: it now asks Telegram). The
stored token was also stale (`telegram.rejected.401`). This is consistent with a revocation
dropping the webhook and still does not establish it: the token change and the server move
happened together, and either could explain an empty registration. Still OPEN as a fact
about Telegram; nothing in the code depends on the answer any more.

## OQ-TG-05 — why the owner's Web Admin token replacements before incident A did not restore service

Status: OPEN. Cannot be determined from the code; what the code PROVES is below.

1. **No attempt before the manual `setWebhook` succeeded.** The replacement writes the token
   only in its activating transaction, after `setWebhook` and an exact `getWebhookInfo`
   read-back (`BotManagementService.replaceUnderClaim`); nothing caches a token in a
   process (`bot-token-replacement.test.ts` pins that a repository built before the
   replacement reads the new token). Had one activated, the stored token would have been
   valid and the later `telegram.rejected.401` could not have happened (unless that new token
   was itself revoked in between).
2. **The attempts' only state-dependent difference from the one that worked afterwards is
   compensation.** Before the manual `setWebhook` Telegram held no URL (`prior = NONE`);
   after it, this installation's URL (`THIS_INSTALLATION`). Every other input — the recorded
   URL, the secret, the bot identity — was the same. `prior` changes ONLY what compensation
   does after a failure. So the earlier attempts failed at some step, and the later one did
   not; the difference was in conditions at that moment (Telegram reachability from the
   host, Telegram's acceptance of the URL, a held claim, the token pasted) — not in a code
   path that the manual `setWebhook` unlocked.
3. **A failure after `setWebhook`, with `prior = NONE`, REMOVES the webhook again**
   (`compensate`: `deleteWebhook` with `drop_pending_updates: false`, then read back), by
   design: a bot whose stored token cannot answer is better held at Telegram than delivered
   to. So a series of failed attempts reproduces exactly `url: ""` with the queue intact.
4. **Which step failed was not recorded** for most outcomes: only a failure after
   `setWebhook` opened `bot.token_replacement_incomplete`; a refusal at `getMe`, at the
   first `getWebhookInfo`, a `setWebhook` Telegram REFUSED, a precondition, or a held claim
   left only the browser's error. Fixed: every failed attempt now writes an audit row
   `bot_instance.token_replace` / `FAILED` with `after.stage` and the error code.

**Where the evidence of the original attempts may still be:** `operational_events` rows with
`code = 'bot.token_replacement_incomplete'` (context: stage, compensation) around the time
of the attempts, and the api container's log, which logs every 5xx as `Unhandled failure`
with the error message (a `bot.telegram_unreachable` there is an outbound failure).
**Trigger to resolve:** the owner reads those, or the next occurrence, whose `FAILED` audit
rows name the step.

## OQ-WP14-01 — should the server require an acknowledgement before suspending a reseller who owes?

WP14's Web Admin asks an operator to confirm before suspending a reseller with credit in
use, or lowering a limit below it. The server accepts both without asking, as it always
has: R8 and `OQ-WP9-04` leave the debt where it is, so nothing is lost either way. The
page skips its confirmation silently when the credit read has not loaded or failed, when
the operator lacks `users.view`, and for a direct API call. Requiring an acknowledgement
server-side would be a new rule on `ResellerAdminService.update`, and is not guessed
(`docs/wp14-reseller-phase2-audit.md` D4).

**Trigger to resolve:** an owner decision, or the first operator who suspends a reseller
without having seen the debt.

**Moot since 2026-10-01.** The owner removed reseller credit (`OQ-WP9-04`): no limit can be
lowered below a debt, a suspension changes no credit, and the Web Admin's acknowledgement
was removed with the limit field.

## OQ-WP17-FEE — what a payment fee is

The WP17 roadmap names "Payment Fee" as a deferred feature. Nothing in this repository
defines it:

- **Schema, contracts and settings.** There is no fee column, no ledger reason, no setting
  and no gateway field. `RESELLER_MEMBERSHIP_FEE` is the reseller membership, and
  `topup_cashback_percent` is a gift.
- **Payment File 02.** §4 and §22 exclude payment fees of any kind, and File 02 overrides
  File 01 §20–21, which is the only place a fee was ever specified. That text is not in the
  repository.
- **Research.** FBR-010 found no gateway fee in any legacy schema. LGR-BR-012 found that the
  legacy system's only deduction was commission.

Building one needs these decisions, and each of them changes what a customer pays or what an
operator receives:

- **Who bears it.** Is it added to the customer's price, or absorbed by the seller?
- **Its size.** Is it fixed or a percentage? Of what: principal or total? Does it vary by
  gateway, by method, or both?
- **Currency and rounding.** Which currency is it in, and how is it rounded for IRR and USD
  minor units?
- **Where it is recorded.** A column on the payment, its own ledger entry, or both?
- **Disclosure.** Is it disclosed in the quote? Under "honoured, never re-priced" it would
  have to be.
- **Refunds.** Is it refundable in full, in part, or not at all?
- **Interactions.** How does it interact with cashback, the top-up gift, referral commission
  and reseller credit?

It is related to the Phase-5 DECISION "Where do exchange rates and gateway fees come from?"
and to OQ-WP10-01 (no external gateway is named).

UNRESOLVED. Nothing is built (`docs/wp17-payment-phase3-audit.md` F1).

## OQ-PKG-D-01 — how a custom service is renewed or extended

Package D sells a custom service: a location, a volume and a number of days, priced by
the operator's range rules. It creates a service that names **no product**. Every path
that extends a service starts from its product:

- **RENEW** re-prices the product the service was bought from.
- **ADD_TRAFFIC** and **ADD_TIME** copy it onto the add-on order.

So on a service with no product, all three refuse `CUSTOM_SERVICE_NOT_EXTENDABLE`, and
the Telegram buttons are not drawn (`docs/package-d-custom-service-audit.md` §9). The
customer can still buy another custom service.

Building an extension needs these decisions, and each one changes what a customer pays:

- **The price of a renewal.** Is it today's custom rules for the same volume and days,
  or the price the order froze? The first can differ from what the customer paid; the
  second honours rules that may have been deleted.
- **Whose rules.** The customer's standing moves: a customer who became a reseller, or
  whose tier changed, would be priced at a different level than the purchase was.
- **Add-ons.** Are they priced by the VOLUME and TIME rules at the delta, or by the
  catalogue's add-on prices?
- **Records.** Does a renewal write its own `order_custom_service_terms`, and does it
  carry the location label frozen at purchase or the one written today?

## OQ-WPA6-01 — which panel can move a live account between locations, and how

WP-A6 built the whole service location change — the Web Admin's «تغییر لوکیشن» page, the
customer's «🌍 تغییر لوکیشن» flow, paid and free moves, the cooldown and rolling limit,
the absolute-target move, the verification read and the refund — behind the
`LOCATION_CHANGE` capability. **No provider declares it**, so no customer is offered a move
on any panel this release knows, and the flow is proven only against a scripted provider
in `tests/integration/location-change.test.ts`.

What each provider is missing, measured against its own source or documentation:

- **Marzban v0.8.4.** An account's inbound set is writable — `UserModify.inbounds` on
  `PUT /api/user/{username}`, which `crud.update_user` turns into `excluded_inbounds` —
  and that is the closest a Marzban panel has to a per-account location (a `Node` serves
  every inbound). Unanswered: which inbound set is a "location" for an operator; what the
  account's subscription link and configs are after a re-point; whether
  re-sending the same `inbounds` changes nothing; and how to READ an account's inbounds back
  (the adapter's `lookupUser` reads usage only). Each needs a real panel.
- **RickPanel.** Its API documentation says `inbounds` and a partial `proxies` are accepted
  but ignored: every user gets every inbound. There is no per-account location to move.
- **3X-UI v3.7.0.** A client carries `inboundIds`, and `POST panel/api/clients/update/:email`
  might re-point one, but that route's handling of `inboundIds` is unread and unmeasured,
  and the owner's freeze forbids new mutable scope on 3X-UI regardless.

Declaring the capability for one of them is: implement `readLocation` and `applyLocation`
in its adapter to the contract in `packages/contracts/src/provider.ts` (the SAME account,
an absolute key, the key and link read off the panel), prove on a real panel that the move
lands, that a replay changes nothing and what the link does, correct the fake to match,
and only then add `LOCATION_CHANGE` to its descriptor — editing the registry test that
pins "no provider declares it" in the same commit.

A second open point: whether a provider can GUARANTEE the subscription link survives a
move. Until one does, the customer is never promised it; the confirmation says the
connection details may change and are sent again if they do.

HF-A6A8 re-audited every adapter for this capability and for `DEVICE_LIMIT_ADJUSTMENT`, and
added the per-panel «تغییر لوکیشن سرویس» policy switch, which is accepted only once a
provider declares the capability. Neither verdict changed:
`docs/provider-capability-audit.md` has the table, with the exact blocker for each provider.

Round R re-audited both capabilities again and found no new evidence for any provider.
Neither verdict changed. It added regression tests that pin the gates closed from outside
the flows. `docs/provider-capability-audit.md`, "Round R re-audit", has the matrix and each
provider's remaining acceptance items.

## OQ-WPA7-01 — attachments on support's replies

WP-A7 lets a CUSTOMER attach a photo or a document to a ticket; the file stays at Telegram
and the ticket row holds its binding, the receipts' pattern. Support's replies from the Web
Admin are text only. Sending a file the other way needs an upload path from the browser, a
place to keep the bytes until Telegram has them (this deployment has no blob store), the
same type and size rules, and a notification that carries a file — which the customer lane
does not do today (`docs/wp-a7-tickets-audit.md` §8).

RESOLVED by HF-A7 (`docs/wp-a7-tickets-audit.md` §9). The owner asked for it. Support may
attach one JPEG or PNG image (up to 5 MB), PDF (up to 10 MB) or plain-text file (up to 1 MB)
to a reply. The declared type, the name's extension and the bytes' own signature must agree.
The bytes are held in a bounded staging table (`ticket_reply_files`, at most 100 MB of
undelivered files per tenant) until Telegram accepts the upload. They are then cleared,
and Telegram's `file_id` is kept instead. Bytes Telegram never took are cleared after 7
days. The file travels on its own customer notification kind, `TICKET_REPLY_ATTACHMENT`.

Still open: the upload has been exercised only against a stand-in for the Bot API. What a
real `sendPhoto`/`sendDocument` answers for these types has not been checked against the
real Telegram, including the photo's recompression and a `.txt` document's preview.

## OQ-WPA7-02 — whether the ticket desk is exempt from the channel-membership guard

Package B exempts support and help from the mandatory-channel guard, so `/paysupport` and
the support screen always answer. The WP-A7 ticket desk is NOT exempt: the typed message
that files a ticket is ordinary text, and exempting the desk's taps but not the text would
open a window whose answer the guard then withholds. A customer who has not joined sees
the join screen, and the support screen's contact button still works. Whether the owner
wants the whole ticket flow (taps and the typed message) exempt is a product decision.

UNRESOLVED. The desk follows the guard.

## OQ-N-FILES — RickPanel's caption markup, and albums of its files, on real Telegram

Round N (F2, `docs/n-service-ux-audit.md`) shows the caption RickPanel returns for each
file (`caption`, the field the owner's `rickpanel-openapi.json` names) as the source of
truth again. The only evidence of its content is the R3 real-panel observation: «Limit»,
«Expires» and raw `<code>` markup. So the caption is read as Telegram's HTML subset — the
attribute-free formatting tags become `caption_entities`, every other character is text —
and never handed to Telegram's HTML parser. What is not known:

- the full tag vocabulary a real panel writes (a tag outside Telegram's set is shown as the
  text it is, not interpreted); whether it ever sends `<a href>` (dropped, text kept);
- whether a real panel ever omits `caption` (then the username line is sent, as R3 did);
- that Telegram accepts an album of these documents (`sendMediaGroup`) with these names and
  types — only a stand-in for the Bot API has answered it.

UNRESOLVED until a real RickPanel's `/files` answer and a real bot are observed together.

## OQ-C1-01 — should a campaign's discount or cashback be restricted to its audience?

The discount and cashback engines scope a rule by product, category, purpose, first purchase
and one optional customer; they have no audience dimension. A campaign's audience therefore
decides who is TOLD and who is GIFTED, and its discount and cashback reach whoever their own
scope reaches (`docs/round-n-campaigns-audit.md` D4). Restricting eligibility to an audience
would be a change to the one pricing boundary and a second place segmentation is decided.

UNRESOLVED. The Web Admin states the difference on the campaign page.

## OQ-C1-02 — should a campaign be able to raise the referral commission for a window?

Referral terms are tenant-wide settings with no window and no audience; a campaign could only
express an incentive by writing `referral.commission_percent` at its start and writing it
back at its end — a lost update against any operator edit in between — and the commission
scope is snapshotted per referral at registration (`docs/round-n-campaigns-audit.md` D8).

UNRESOLVED. Not built; the referral terms stay on the settings page.

## OQ-C1-03 — Mirza's discount tier and panel scope

Mirza's discount codes can be scoped by user group (`f`/`n`/`n2`) and by panel (VERIFIED,
SBR-017..021). Nexa's discount engine has neither dimension, and a campaign creates rules in
that engine rather than growing it.

UNRESOLVED. Unchanged by C1.

## OQ-C1-04 — a delayed campaign hand-over after the confirmed set moved

A campaign hands its gifts and announcement to the shared engines right after its own
confirmation commits, bound to the confirmed definition hash, count and set fingerprint. If
that hand-over is interrupted (a crash or an unreachable engine between the two
transactions) and membership moves before it is retried, the engine refuses with
`audience.changed`: the action becomes FAILED, nothing is credited, granted or sent, and the
Web Admin tells the operator to cancel and re-make the campaign
(`docs/round-n-campaigns-audit.md` §5.3; Codex review of PR #118, finding 2). A retry that
SUCCEEDS with exactly the confirmed set would need the mass-action and Broadcast engines to
accept a frozen member list; their `customerIds` definition is capped at 100
(`AUDIENCE_CUSTOMER_IDS_MAX`), so that is a contract change on E's side.

RESOLVED by round N close (`docs/round-n-close-audit.md` §A). The confirmation now freezes
the exact member identities (`frozen_audiences`, `frozen_audience_members`) in its own
transaction, and the hand-over seeds each engine from that frozen set by id — with no size
cap, because a frozen audience is a row set and not a request body. A retry after the live
set moved therefore succeeds with exactly the confirmed members; the newcomer gets nothing,
and live safety (a blocked customer, a service no longer active, an opted-out customer) is
still decided at the write. `tests/integration/campaigns.test.ts › a delayed hand-over gifts
exactly the confirmed set, however the audience moved since`.

## OQ-NC-01 — forward, copy and pin on a real bot, and a source only some bots can reach

Round N close builds `FORWARD` and `COPY` broadcasts on `forwardMessage` / `copyMessage` and
the per-recipient pin on `pinChatMessage`, from the Bot API 10.3 text
(`docs/round-n-close-audit.md` §2). What only a real bot answers: the exact refusals for a
source the sending bot cannot reach (recorded per recipient as `FAILED
telegram.rejected.400`, re-queueable), the kinds the spec says cannot be copied, a pin in a
private chat, a 429 on a pin, and a tenant whose customers wrote to different bots where one
bot administers the source channel and another does not — those recipients fail, the rest
are sent. The source is validated by a real `copyMessage`/`forwardMessage` to the operator's
own chat through the bot they wrote to, because the Bot API cannot read a message by id.

UNRESOLVED until run against a real bot (`docs/round-n-close-audit.md` §6).

## OQ-NC-02 — an operator override of a customer's promotional opt-out

The opt-out is the customer's own decision on Telegram (`/stop` and the buttons), shown
read-only in the Web Admin. The brief asks for an audited privileged override "only if such
override is implemented"; none is. Whether support should be able to opt a customer out on
their behalf (a customer who asks by ticket) is a product decision.

UNRESOLVED. Not built.

## OQ-P-UI-01 — an appearance marker typed into a customer value

A template's `{icon:…}` markers are rendered AFTER the values are substituted
(`appearance-render.ts`), so a customer who types `{icon:success}` into a ticket message
reads the fallback emoji in the support notification, or the tenant's custom emoji if the
sending bot is eligible. Bounded and cosmetic: only one of the tenant's own icons can be
made to appear, and never an arbitrary sticker. Neutralising it would mean altering
customer text inside the i18n renderer (`docs/premium-ui-audit.md` §4).

UNRESOLVED. Recorded, not changed.

## OQ-P-UI-02 — what Telegram answers an ineligible bot

The Bot API says "Custom emoji entities can only be used by bots that purchased additional
usernames on Fragment" and documents no answer for a bot that has not. The eligibility test
records Telegram's ACTUAL answer per bot (`docs/premium-ui-audit.md` §6): a 4xx is
`REJECTED` with a code derived from its wording, a 2xx is `SENT`. If Telegram accepts the
message and silently strips the entity, the bot records `SENT` and the operator sees the
fallback in their own chat — which is why the test goes there. Needs one real bot of each
kind to settle.

UNRESOLVED. Pending real-bot acceptance.

## OQ-P-MENU-01 — does a BotFather token revocation keep the bot's command list?

The Bot API documents `setMyCommands` and `getMyCommands` per bot and says nothing about a
revocation. Round P re-registers the menu with the new token after every replacement
(`docs/command-menu-audit.md` D6), so the answer changes only whether that call was needed.
`OQ-WP13-02` is the same question about the webhook.

UNRESOLVED. A real bot's «بررسی وضعیت» after a revocation answers it per installation.

## OQ-FX-01 — Telegram publishes no canonical Star↔USDT merchant rate

Round P, package FX-STARS. Telegram's Bot API documents Stars as the currency `XTR` and
gives no live merchant conversion feed for it; the Star's purchase price varies by platform
and store, and the developer's payout terms are a contractual figure, not an API. So the
central rate cannot derive Toman per Star on its own. The product decision (the brief's)
is a configurable rational ratio, `stars.per_usdt`, set by the operator and snapshotted on
every attempt beside the USDT quote; the Web Admin shows the figure per Star it produces.

UNRESOLVED as a source. Not a defect: the ratio is the operator's own terms, exactly as the
fixed rate was, and nothing here pretends Telegram supplies one.

Spec §8 (2026-10-02) made the central rate the ONLY Stars pricing; this ratio is now the one
figure an operator enters for Stars (`docs/package-h-tutorials-marketing-stars.md` §8).

## OQ-FX-02 — Wallex's live response shape, and both sources' live behaviour

Round P, package FX. `apidocs.nobitex.ir`, `api.nobitex.ir`, `api-docs.wallex.ir`,
`developers.wallex.ir` and `api.wallex.ir` were all refused by the build session's egress
policy, so no live response was recorded. Nobitex's shape is read off the official
documentation source (`nobitex/docs-api`, `_market_data.md`, commit d5330f0, 2026-04-22),
which is authoritative. Wallex's shape is read off two open-source clients that mirror its
documentation (`darhelm/go-wallex` 2025-11-23, `amiwrpremium/wallex` 2022-11-22); the
symbol `USDTTMN`, the `result.bid[].price` field and its Toman unit are what they agree on,
and what `docs/fx-audit.md` §6 lists as the acceptance still owed against the live host.

UNRESOLVED until one live read of each source has been recorded from a machine that can
reach them (the staging server can: `POST /api/admin/v1/fx/refresh`, then read the
operational log and the FX section). A wrong shape fails closed — the source reads
`UNAVAILABLE`, the other prices the pair, and no figure is invented.

## OQ-FX-03 — Wallex answers `wallex.not_json`, Nobitex `nobitex.http_403`, from the production worker (R5B, 2026-10-21)

The worker logged `wallex.not_json` for every pass. The adapter reaches that code only after
an HTTP 2xx whose body is not a JSON object (`wallex-source.ts`; a 3xx/4xx/5xx would read
`wallex.http_<status>`). The endpoint (`GET /v1/depth?symbol=USDTTMN`) and shape were never
confirmed against the live host (OQ-FX-02), so the cause is NOT decidable from code or docs:
an HTML or challenge page served with 200 to a foreign address (a geo or bot block, as
`nobitex.http_403` suggests for the other source), a changed endpoint that now returns a
JSON array or scalar, or a redirected body are all consistent with it. The parser was not
changed. Needed: one raw response body and status from the production host's address
(`curl -si 'https://api.wallex.ir/v1/depth?symbol=USDTTMN'`), and the same for Nobitex; if
both are address blocks, the answer is egress from an Iranian-reachable address, not code.
Until then both sources failing is handled as an outage: per-source and loop backoff, and
one operational alert per source with a recovery.

RESOLVED IN PART (Round 6, 2026-10-23) — the `wallex.not_json` cause. Wallex answers 200 with
`content-encoding: gzip` even to a request that never asked for it, and the outbound client
read the raw gzip bytes as UTF-8. `safe-http.ts` now sends `accept-encoding: gzip, deflate, br`
and decodes all three (the size cap applies to the DECOMPRESSED size). `nobitex.http_403`
stays what the issue list says: Nobitex refuses the foreign address, which code cannot fix;
the new per-source switch (`fx.source_nobitex_enabled`) takes it out of the rotation.

## OQ-FX-04 — more USDT/IRT sources (Tabdeal, Bitpin and Ramzinex BUILT in Round 8, `docs/fx-audit.md` §8; Exir, OMPFinex, Tetherland still open): Bitpin, Tabdeal, Ramzinex, Exir, OMPFinex, Tetherland (Round 6, 2026-10-23)

The owner confirmed from the server that Wallex, Bitpin (`api.bitpin.ir`, `api.bitpin.org`), Ramzinex, Tabdeal, Exir, OMPFinex and Tetherland answer HTTP 200 (Nobitex 403). Reachability is not a verified best-bid shape, so none of the six is built. Exir, OMPFinex and Tetherland have the same question as below: official docs URL, public USDT/IRT order-book or ticker path, field names, unit, and one recorded body.

NOT BUILT. Round 6 asked for new USDT/IRT adapters "from the official API docs only". The
build session could not reach any of the three documentation sites (`docs.bitpin.ir`,
`docs.tabdeal.org`, `docs.ramzinex.com`: DNS does not resolve from here), and a web search
returned only unofficial clients (python-bitpin, unofficial-tabdeal-api, a Ramzinex MCP
server and PHP wrapper) — evidence, not specification. Nothing in them states a public
order-book response with enough certainty to write a parser, and a parser written from a
guess is the exact failure `docs/real-panel-acceptance.md` records. So no adapter was added.
The exact questions, one per exchange, each answered by one raw response and the docs page:

1. **Bitpin.** What is the official public order-book (or ticker) endpoint for the Tether /
   Toman market, on which host (`api.bitpin.ir` or `api.bitpin.org`)? The unofficial clients
   suggest `GET /api/v1/mth/orderbooks/USDT_IRT/` and `GET /api/v1/mkt/tickers/`, unverified.
   Is the symbol `USDT_IRT`; are prices number-strings or numbers; are they Toman or Rial;
   is the book `{bids: [{price, amount, value}], asks: [...]}` or arrays? Is a timestamp given?
2. **Tabdeal.** Which host (`api1.tabdeal.org` for the API, `api-web.tabdeal.org` for the
   website backend) serves a PUBLIC order-book/depth for the Tether market without a key, at
   what path, with which symbol spelling (`USDTIRT` or `USDT_IRT`)? Unit (Rial or Toman) and
   whether `bids` are `[price, quantity]` pairs of strings.
3. **Ramzinex.** The unofficial wrapper names `https://publicapi.ramzinex.com`. What is the
   public order-book path for the USDT/IRR pair (it is addressed by a numeric pair id), what is
   the pair id, and is the unit Rial? What are the field names of the buy and sell sides?

For each: the official documentation URL, one recorded 200 body from the production server's
address, and whether the response is compressed (the client now decodes gzip, deflate and br).
An adapter needs only `read(baseAsset) -> best bid, currency, sourceAt` and a fixture copied
from the docs; `FX_SOURCES`, `FX_SOURCE_ENABLED_SETTINGS` and the web labels are total over
the source list, so adding one cannot skip its switch.

Until then only two sources exist, so with the default agreement count of 2 a rate is stored
only while BOTH answer and agree; with Nobitex blocked, the owner either enables
`fx.accept_single_source` (Wallex alone) or the last stored rate prices for six hours.

## OQ-T-API-01 — `KeyboardButton.style`: its exact values

Round T, button builder. The build session could not reach `core.telegram.org` (egress
blocked); the owner confirmed the facts on 2026-10-01: `KeyboardButton.style` accepts
exactly `primary`, `success` and `danger` (Bot API 9.4), and an absent style is the
client's default. The builder stores the closed set `default | primary | success | danger`
and OMITS `style` for `default`. No custom colours exist and none are offered.

RESOLVED (owner, Bot API 9.4). Real-bot acceptance R-ACC-1 still checks the rendering.

Owner spec §6 (2026-10-02): `InlineKeyboardButton.style` takes the SAME closed set in the
same release (cross-checked against the published Bot API type docs of two client
libraries, aiogram and gramio, since `core.telegram.org` is not reachable from the build
session). The inline button registry (`inline-buttons.ts`) reuses `MAIN_MENU_BUTTON_STYLES`
and omits `default` on the wire. Real-bot acceptance still owes one look at a styled inline
button.

## OQ-T-API-02 — who may use `KeyboardButton.icon_custom_emoji_id`

**Live again since 2026-10-05.** It was moot from 2026-10-02 (owner order retiring the builder's button icon). That order is **superseded by the owner's master prompt of 2026-10-05** (Phase 2 UX wave, Item 3), which restores the main-menu icon and adds an icon to inline buttons (`docs/round-t-button-builder-audit.md` §16.4, `docs/phase2/button-icons.md`). The text below applies to both kinds of button.

Round T. Confirmed by the owner: `icon_custom_emoji_id` is official Bot API, usable by bots
able to use custom emoji (bots with purchased Fragment usernames, or in the applicable
cases a bot whose owner has Premium). Nexa keeps its per-BOT-INSTANCE empirical appearance
test as the runtime authority: an eligible tenant never implies that every one of its bots
is. The icon is a separate `iconSlot`, never `appearanceSlot`.

For T2 (recorded here and in the audit's T2 section): a generic permanent 400 on a request
carrying a keyboard icon must NOT mark the bot's whole custom-emoji capability rejected —
only a reliably classified eligibility denial downgrades the shared per-bot state. On a
definite, icon-attributable rejection: at most ONE retry without `icon_custom_emoji_id`,
keeping the text and any valid style. A timeout, an unreadable 2xx, transport uncertainty
or anything that may have landed is NEVER sent a second time (the UNKNOWN discipline).

RESOLVED as an API fact (owner). What Telegram answers an ineligible bot is still observed
per bot by the appearance test (`OQ-P-UI-02`) and real-bot acceptance R-ACC-2.

## OQ-T-API-03 — how many buttons a reply-keyboard row may hold

Round T. The builder no longer invents a protocol limit: `MAIN_MENU_ROW_LENGTH_MAX` and
`MAIN_MENU_ROWS_MAX` are both the size of the closed registry (`MAIN_MENU_BUTTON_IDS`) —
Nexa DOMAIN bounds (each button is placed at most once), documented as NOT Telegram maxima.
One button per row and every button on one row are both valid. How many read well side by
side is the operator's call in the builder.

RESOLVED by owner decision (B4, 2026-10-01): no Telegram-derived cap is stored.

## OQ-T-API-04 — what a tap on an iconed or styled button sends back

Round T. Confirmed by the owner: when a `KeyboardButton` carries no special field other than
`text`, `icon_custom_emoji_id` and `style`, a press sends `text` — the icon is not prepended
and the style adds nothing. The builder never alters `text`, so routing by the rendered
`bot.menu.*` label stays valid for styled and iconed buttons.

RESOLVED (owner). Real-bot acceptance R-ACC-3 still taps each styled and iconed button and
confirms the command it reaches.

## OQ-TPTG — TonPays Telegram (`TONPAYS_TELEGRAM`): what the transcription does not say

`docs/tonpays-telegram-gateway-audit.md` §13. The owner's transcription of the TonPays
Telegram API screenshot is the only provider authority; nothing below is resolved by
guessing, and every automated test uses a fake written from that transcription. A
real-provider acceptance is still owed (`OQ-WP10-01`, OQ-TPTG-16); no capability of this
route is claimed as accepted before it.

| Id         | Unknown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | What Nexa does meanwhile                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ-TPTG-01 | Whether `order_id` uniqueness is shared with the website API, and its allowed charset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `NT` + 18 Crockford characters, exactly 20.                                                                                                                                                                                           |
| OQ-TPTG-02 | Amount unit and rounding beyond "int, Toman"; minimum/maximum amounts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `tomanAmountOf` exactly; IRR not divisible by 10 refused, never rounded. An undocumented refusal is `REFUSED`.                                                                                                                        |
| OQ-TPTG-03 | `request_amount` vs `final_amount` vs `credit_amount`; whether `final_amount` changes after a card change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Metadata only; shown as TonPays' transfer figure when it differs from the payable; never settles, credits or refunds anything.                                                                                                        |
| OQ-TPTG-04 | The webhook signature algorithm.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | RESOLVED (R7): `t=…,v1=…` HMAC-SHA256, verified when a secret is stored (`docs/tonpays-gateway-audit.md` §5.6.1). A webhook is still a hint that brings an inquiry forward.                                                           |
| OQ-TPTG-05 | Webhook retry schedule, event names, whether a card change or receipt emits one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Nothing depends on it; background inquiries cover a lost webhook.                                                                                                                                                                     |
| OQ-TPTG-06 | `card_number` / `card_name` format, and whether either can be null; the field names in the change-card answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Bounded strings. A create answer with no card is a created invoice that cannot be paid here. A change-card 2xx without `card_number` is `UNKNOWN`.                                                                                    |
| OQ-TPTG-07 | Accepted image types; whether "10 MB" (the provider's current document; it said "5 MB" when the route was built) is 10,000,000 or 10 × 2^20 bytes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Photos only, JPEG/PNG by magic bytes, at most 10,000,000 bytes (the smaller reading).                                                                                                                                                 |
| OQ-TPTG-08 | Receipt idempotency; how many receipts per invoice; whether a second upload replaces or adds; whether `need_action` asks for a receipt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | No blind re-upload; one in flight; an `UNKNOWN` upload blocks a new one until an inquiry answers; the same photo is never sent twice.                                                                                                 |
| OQ-TPTG-09 | Whether change-card or receipt is accepted on a non-`pending` invoice; the codes for a change during cooldown or after exhaustion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Offered only while the payment is PENDING in its customer window and the last provider status is `pending` (or unknown); a refusal changes nothing.                                                                                   |
| OQ-TPTG-10 | The custom API's rate limit, and whether it is per key, store or account.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 25 calls a minute per tenant for this route, 15 of them for background inquiries.                                                                                                                                                     |
| OQ-TPTG-11 | **Nexa side RESOLVED by the owner (2026-10-01)**: a receipt acknowledged before the 70-minute deadline opens a 24-hour review window. Still unknown: TonPays' own invoice expiry and review time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Audit §9.6. After the review deadline nothing settles automatically: the payment is `UNKNOWN` and an operator reconciles it from recorded inquiries.                                                                                  |
| OQ-TPTG-12 | `buyer_chat_id` semantics (must the buyer have started a TonPays bot? which bot?).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The customer's Telegram user id, the same in every bot; the attempt is still bound to its bot. A non-integer id refuses the attempt before any row.                                                                                   |
| OQ-TPTG-13 | Whether `DUPLICATE_ORDER_ID` returns the existing invoice; whether an inquiry by `order_id` exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Not assumed: `CREATE_UNKNOWN`, never retried or re-keyed.                                                                                                                                                                             |
| OQ-TPTG-14 | HTTP status per error code; whether error bodies keep `{ detail: { code } }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The website reader; a 5xx is UNKNOWN before any code is read; a 4xx with no readable code is UNKNOWN (create, change, receipt).                                                                                                       |
| OQ-TPTG-15 | Whether the webhook's `X-API-Key` is the merchant key verbatim.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Never read, never logged.                                                                                                                                                                                                             |
| OQ-TPTG-16 | Sandbox or test mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | None assumed. Acceptance needs the real provider.                                                                                                                                                                                     |
| OQ-TPTG-17 | **RESOLVED — the lead's decision of 2026-10-02, approved by the owner (2026-10-03, program Items 1–15, Item 3).** While an order has money in flight through a provider — a payment in review, `UNKNOWN`, or with a receipt sent and not yet answered — every NEW way to pay it is refused with `ORDER_TRANSFER_UNDER_REVIEW`: a gateway attempt on any route and in any bot, a manual transfer, the wallet. The only exception is the hand-back of that same in-review attempt. A receipt is refused while the order has another live or confirmed payment. The backstop: reconciling `CONFIRMED` an `UNKNOWN` whose order another payment settled returns the exact amount to the wallet through `refundUndeliverable`, and the payment is resolved `FAILED`, since the order's one confirmed slot is taken. | Built as decided, and the tests are the evidence: `tonpays-telegram-review-window.test.ts` › review F1 (in review / UNKNOWN, race, receipt, backstop) and F3; falsification rows REV-F1g/m/l/r/b, REV-F3a/c/w, all KILLED. Audit §17. |
| OQ-TPTG-18 | Whether an upload answer can be `processing` without `receipt_received: true`, and which TonPays means as acknowledgement.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Either opens the review window (owner's wording), read as the exact string / the JSON boolean only.                                                                                                                                   |
| OQ-TPTG-19 | (owner) The reconciliation permission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A new `payments.reconcile` (HIGH), backfilled to `owner` and `finance`.                                                                                                                                                               |

## OQ-T-API-05 — the exact refusal an ineligible bot gets for `icon_custom_emoji_id`

**Live again since 2026-10-05.** It was moot from 2026-10-02 (owner order retiring the builder's button icon). That order is **superseded by the owner's master prompt of 2026-10-05** (Phase 2 UX wave, Item 3), which restores the main-menu icon and adds an icon to inline buttons (`docs/round-t-button-builder-audit.md` §16.4, `docs/phase2/button-icons.md`). The text below applies to both kinds of button.

Round T (T2). UNKNOWN, and deliberately not guessed. Owner rule B5 lets only a RELIABLY
classified eligibility denial switch a bot's shared custom-emoji state off. T2 reuses the
appearance probe's classifier unchanged (`classifyProbeRefusal`, read by
`isCustomEmojiDenial` in `telegram-customer-messenger.ts`): the description must name custom
emoji (`custom emoji`, `CUSTOM_EMOJI_…`) or the entities they ride on. Every other permanent
400 on an iconed keyboard is GENERIC: the one icon-less retry is still made (a 4xx means
nothing landed), the bot's eligibility is left as it was, and the per-bot condition
`telegram.appearance_decoration_failed` is recorded with `eligibilityChanged: false`.

What is not known: whether Telegram's refusal of an ineligible bot's icon names custom emoji
at all. If it does not, every iconed message from such a bot costs one refused request and
one retry, indefinitely, and the operator sees the condition but the bot is never switched
off automatically — the cost B5 accepts in exchange for never switching an eligible bot off
on a 400 that had another cause. Also unknown: whether Telegram ignores an icon from an
ineligible bot silently (a 200 with no icon drawn), which no response could reveal.

Resolved by real-bot acceptance R-ACC-2 (`docs/round-t-button-builder-audit.md` §13 and
§15): send an iconed keyboard from a bot whose appearance test is NOT `SENT` forced to
carry an icon (or from a bot known to be ineligible), record the HTTP status and the exact
`description`, and widen the classifier ONLY if that sentence is specific to custom emoji —
in its own commit, with the observed sentence as a test fixture.

Recorded by the T4 final review (`docs/round-t-final-review.md`, F-10): the same rule has a
second cost. A message carrying BOTH decorated text and an iconed keyboard, refused with a
description that does not name custom emoji, used to switch the bot's text decoration off
(before round T a decorated-text refusal did). Under B5 nothing is switched off, so every
such message costs a refused request plus the icon-less retry for as long as the condition
lasts; the operator sees the deduplicated condition once. That is B5 as written, not a
defect. R-ACC-2 records which of the two answers Telegram gives, and the classifier is
widened only from the observed sentence.

## OQ-T-1 — a button's label is live, not drafted

Round T, button builder (`docs/round-t-button-builder-audit.md` §14). DECISION. Editing a
label edits the `bot.menu.*` template through the existing template mechanism and applies
at once, outside Draft/Publish; the builder never stores a label. The Inspector says so
(`web.bb_label_note`).

Default in force, accepted by the owner for round T. Copied here by the T4 review (F-9).

## OQ-T-2 — a button a later release adds, on a tenant with a published layout

Round T. DECISION. The new button lands UNPLACED, in the pool, and is never drawn on an
explicit layout until an operator places it and publishes (`normalizeExplicitMainMenu`; the
T4 review's M05 shows that path is tested). It still routes: `routesFor` covers every
declared button.

Default in force, accepted by the owner for round T. Copied here by the T4 review (F-9).

**Obligation carried, not built (T4 review F-8, Codex #134 finding 7):** the default also
promises a "new" badge on that button in the pool, and round T ships none — no release has
added a button, so nothing could show it. **The release that adds a main-menu button must
ship, in the same change, a marker in the builder read** (an `unconfigured`/new flag on the
item, set when the tenant's stored layout has no configuration for the button) **and the
pool badge that draws it**, with a web test. Without it the operator is never told a new
button exists; customers lose nothing (unplaced, not drawn, still routed).

## OQ-T-3 — revision retention

Round T. DECISION. Every publish writes one append-only `main_menu_revisions` row (a few
hundred bytes), kept for the tenant's life, like `template_revisions`; the history read is
paginated. No cap and no pruning job. Revisit only if a cap is wanted.

Default in force, accepted by the owner for round T. Copied here by the T4 review (F-9).

## OQ-T-4 — icon eligibility is shared with message decoration

**Live again since 2026-10-05.** It was moot from 2026-10-02 (owner order retiring the builder's button icon). That order is **superseded by the owner's master prompt of 2026-10-05** (Phase 2 UX wave, Item 3), which restores the main-menu icon and adds an icon to inline buttons (`docs/round-t-button-builder-audit.md` §16.4, `docs/phase2/button-icons.md`). The text below applies to both kinds of button.

Round T. DECISION. One custom-emoji eligibility per bot: the appearance test's recorded
outcome, `SENT` only (`isCustomEmojiEligible`, used by the runtime's decoration and by the
builder's Inspector alike since the T4 review's F-4). Refined by owner rule B5
(`OQ-T-API-02`, `OQ-T-API-05`): only a reliably classified custom-emoji denial switches the
shared state off; a generic refusal of an iconed message does not. Revisit only if real
acceptance (R-ACC-2) shows Telegram grants text decoration and keyboard icons differently.

Default in force, accepted by the owner for round T. Copied here by the T4 review (F-9).

## OQ-NP — NOWPayments (`NOWPAYMENTS`): what the documentation does not settle

Spec §16 (`docs/nowpayments-gateway-audit.md`). Built from NOWPayments' published API
reference (the Postman collection, read through its OpenAPI mirror — the documenter host is
refused by the build session's egress) and its own JS client. Every test runs against a fake
written from those shapes, so the adapter and the fake can only be shown to agree with each
other (CLAUDE.md's provider rule).

- **OQ-NP-01 — live acceptance with real credentials.** UNRESOLVED. Owed on staging with a
  real NOWPayments account: key and IPN secret set, the credential check answering `ok`, one
  top-up and one order paid in two different coins, the IPN verifying (no
  `payments.gateway_webhook_unverified`), the payment card showing invoice id, provider
  payment id, `finished` and `provider_paid`, and one deliberately short payment reconciled
  from `UNKNOWN`. Record every real shape that differs from the audit's §2 — the error body,
  whether a payment record always carries `order_id`, whether nested IPN objects are signed
  recursively sorted — and correct the fake in the same commit. Until then the route ships
  `DISABLED` and is not claimed as accepted.
- **OQ-NP-02 — payment-list authorization.** The provider's public collection, checked on
  2026-12-15, explicitly requires a JWT in addition to the API key for the payment list. It
  documents a five-minute JWT obtained with dashboard credentials. Nexa stores the API key
  and records a list refusal as `nowpayments.list_refused.<status>`. A verified IPN can
  still supply the payment ID for the API-key-only inquiry. Reconciliation for a missing
  IPN and unknown payment ID requires an owner's read-only dashboard lookup. Production
  acceptance and any decision about a scoped alternative credential remain open.
  [NOWPayments API reference](https://documenter.getpostman.com/view/7907941/2s93JusNJt)
- **OQ-NP-03 — how long a hosted invoice stays payable.** Undocumented. Nexa's attempt is 70
  minutes (the TonPays rule); coins seen inside it extend to the 24-hour review window. A
  payment started after the attempt closed is a recorded `LATE_COMPLETION` that moves nothing
  — the known limit TonPays has (`OQ-WP11A-03`).
- **OQ-NP-04 — rate limits.** Unpublished per key. Nexa stays under 50 calls a minute per
  tenant (40 for inquiries) across every replica.
- **OQ-NP-05 — per-coin minimums.** NOWPayments enforces a minimum per coin on its own page,
  after the customer chooses one; Nexa does not know which coin will be chosen. The route's
  own min/max (sales currency) is the operator's control; a too-small invoice is refused by
  the provider on its page, and the Nexa attempt expires at its deadline.

## OQ-CP — CentralPay (`CENTRALPAY`): what the guide does not settle

Spec §17 (`docs/centralpay-gateway-audit.md`). Built from the owner-supplied "CentralPay
Deposit Method" guide alone. Every test runs against a fake written from that guide's shapes,
so the adapter and the fake can only be shown to agree with each other (CLAUDE.md's provider
rule).

- **OQ-CP-01 — live acceptance with real credentials.** UNRESOLVED. Owed on staging with a
  real CentralPay merchant: the API key and the verify key set, one top-up and one order paid,
  the browser returning to the bot and the Telegram message turning confirmed, the payment
  card showing the order id, the provider user id, `verified`, `provider_paid` and the
  reference. Record every real shape that differs from the audit's §2 (the failure body, HTTP
  statuses, whether amounts and ids arrive as numbers or strings, whether verify echoes
  `orderId`) and correct the fake in the same commit. Until then the route ships `DISABLED`
  and is not claimed as accepted.
- **OQ-CP-02 — integer width of `orderId` and `userId`.** The guide says "integer" only. Nexa
  sends random ten-digit integers inside a signed 32-bit range and never the Telegram id
  (whose width may exceed it). If CentralPay accepts 64-bit integers nothing changes; if it
  requires smaller ones, the range in `centralpay.ts` must shrink before acceptance.
- **OQ-CP-03 — what `success: false` means, and whether an early verify has side effects.**
  Undocumented for both calls. Nexa treats a getLink `success: false` as the merchant's
  configuration (operator told, customer told "unavailable"), and a verify `success: false`
  as "not paid yet" (open, asked again until the 70-minute deadline). If verifying an unpaid
  order cancels or consumes it at CentralPay, the worker's schedule must change to verify only
  after a browser return or a customer check tap.
- **OQ-CP-04 — how long a payment link stays payable.** Undocumented. Nexa's attempt is 70
  minutes (the rule every inquiry route shares); money verified after it is a recorded
  `LATE_COMPLETION` that moves nothing.
- **OQ-CP-05 — rate limits.** Unpublished. Nexa stays under 50 calls a minute per tenant (40
  for verify) across every replica.
- **OQ-CP-06 — is `referenceId` unique at CentralPay?** Nexa refuses a reference already
  bound to another payment of the tenant (write-once charge id, unique per tenant and
  provider) and holds that payment for an operator. Whether CentralPay can legitimately reuse
  a reference (for example across merchants) is unknown.

## OQ-D2 — admin security (Phase D2): what is deliberately not covered yet

- **OQ-D2-01 — a sole owner who has lost the PASSWORD has no server-side reset.** Phase D2
  added `botctl admin reset-2fa` for a lost second factor, and it deliberately sets no
  password and opens no session. An operator reset of a password needs another
  administrator with `admins.edit`. Whether the server should also offer a password reset
  (and with what proof of who is at the keyboard beyond holding the host) is an owner
  decision, not resolved here.
- **OQ-D2-02 — the Telegram admin surface ignores the second factor.** Telegram
  administrators are authenticated by their account binding, not the password, and no
  Telegram admin action asks for a code. Whether any should is open. (The Recovery Kit
  half of this question is RESOLVED: export and import now take the step-up — the
  password, plus a code when the administrator's factor is on — ADR-0032 §7, amended.)
- **OQ-D2-03 — no policy to REQUIRE two-step sign-in.** It is each administrator's choice
  today. A required-for-owners policy is a setting plus an enrolment-on-next-sign-in
  flow, and a lockout risk to design carefully; not built.

## OQ-D3 — role management (Phase D3): what is deliberately not built

- **OQ-D3-01 — per-administrator overrides have no editor.** The model has GRANT/DENY
  overrides (`admin_permission_overrides`) and the resolver applies them; Phase D3 SHOWS
  them in the effective-permission preview but adds no way to write one. An override
  editor is a privilege write with its own expiry and reason semantics, and is left for an
  explicit instruction.
- **OQ-D3-02 — the owner role is immutable by APPLICATION rule only.** Tests and
  backfill migrations delete owner `role_permissions` rows on purpose, so a database
  trigger refusing that would break them; the service refuses every edit and delete of
  the owner role, and the last-owner triggers of migration 0006 still guard its holders.

## OQ-C4 — old MirzaBot buttons after cutover (Item 12, blocker C4)

NEXA answers on the token MirzaBot used, so MirzaBot's inline keyboards stay in customers'
chats and a tap on one arrives as an ordinary `callback_query`. Audited and settled in code:

- **Tenant** is resolved from the webhook path's bot instance, never from callback data, so
  a payload cannot name another tenant (`webhook.controller.ts`).
- **No mapping onto a NEXA action.** `intentOf` matches exact data or a prefix, then
  validates every id (UUIDv7, keyset token, closed code table); anything else is
  `UNSUPPORTED`. Every NEXA route contains `:` and no MirzaBot `callback_data` does —
  MirzaBot's are `word`, `word_value`, `word-value` or `word%value`. Pinned by
  `tests/unit/legacy-mirzabot-callbacks.test.ts` over 105 shapes read from the public
  upstream source (`mahdiMGF2/botmirzapanel`, `index.php`, `admin.php`, `keyboard.php`),
  plus malformed and truncated payloads.
- **The answer.** An `UNSUPPORTED` tap, or an admin-shaped tap from an account that cannot
  use it, is acknowledged (`answerCallbackQuery`) and answered with `bot.callback.stale`
  and the main-menu button (`mm:`). It is decided at the top of `act`, so no handler sees
  it; it writes nothing commercial and dials no panel. A blocked customer still gets
  `bot.blocked`; the membership and terms gates still run first. A typed unknown message
  keeps `bot.unknown_command`. Nothing from the data is logged: the only failure record is
  `telegram.turn_failed` with the error's name. Through the real webhook:
  `tests/integration/legacy-callbacks.test.ts`.
- **The old message is not edited.** A MirzaBot message may hold a config or a link the
  customer still uses; the answer is a new message.

Mutation record (each applied to `bot-runtime.ts`, the named suites run, the file restored):

| Id    | Mutation                                                           | Result                                                                                  |
| ----- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| C4-M1 | the fallback's callback → stale branch removed                     | KILLED: `telegram-admin-panels.test.ts` (an admin-shaped tap by a customer, no section) |
| C4-M2 | the top-of-`act` check removed alone                               | LAYER: the fallback branch answers the same; C4-M3 removes both                         |
| C4-M3 | both stale branches removed                                        | KILLED: 7 cases of `legacy-callbacks.test.ts`, 3 of `telegram-admin-panels.test.ts`     |
| C4-M4 | the stale answer given to any UNSUPPORTED update, tapped or not    | KILLED: `legacy-callbacks.test.ts` › a sticker keeps `bot.unknown_command`              |
| C4-M5 | an unknown callback mapped to `MAIN_MENU` instead of `UNSUPPORTED` | KILLED: the MirzaBot corpus (unit) and 6 integration cases                              |
| C4-M6 | the stale answer without the main-menu button                      | KILLED: unit reply shape and 7 integration cases                                        |
| C4-M7 | `callbackCommand` accepts any id instead of a UUIDv7               | KILLED: unit truncated-payload case; integration truncated confirm and malformed id     |

Still open:

- **OQ-C4-01 — the deployed MirzaBot revision.** The corpus is the public upstream source;
  `docs/research/` records MirzaBot's buttons by label only, so the deployed revision's
  data is not known to match it. Disjointness does not depend on it (no NEXA route lacks
  a `:`), but a shape containing `:` would be the first one that could. **Manual
  acceptance:** on the staging bot with the production token's chat history (or a chat
  that still shows MirzaBot keyboards), tap at least one customer button of each kind
  (buy, renew/extend, extra volume, payment confirmation, remove service, back) and one
  admin button; each must answer «این دکمه قدیمی است یا دیگر فعال نیست…» with the main
  menu button, the spinner must stop, and `orders`, `payments`, `wallet_entries`,
  `services` and `provisioning_operations` must be unchanged. If any tap lands on a NEXA
  screen instead, record its raw `callback_data` (it carries no secret) here.
- **OQ-C4-02 — MirzaBot's persistent reply keyboard.** A reply-keyboard tap arrives as
  TEXT with MirzaBot's label and is answered `bot.unknown_command`, which names /help —
  unless the label is exactly one of this tenant's main-menu labels, in which case it opens
  that NEXA screen; the main menu carries no authority and every action behind it still
  re-decides, so that is navigation, not an action.
  Telegram keeps that keyboard until a message replaces it; NEXA's main menu replaces it
  on the customer's first `/start` or main-menu tap. Whether to send the NEXA keyboard
  proactively to migrated customers is a cutover decision, not made here.

## OQ-P5 — RickPanel read-only inventory (Migration P5): what the repository does not evidence

- **OQ-P5-01 — the list route, its pagination parameters and its page shape.** Nothing in
  this repository names a RickPanel list endpoint: the owner's `rickpanel-openapi.json` is
  not checked in, and `docs/rickpanel-adapter-audit.md` compares only the create, read,
  modify, delete and token routes. The inventory implements Marzban v0.8.4's documented
  `GET /api/users?offset=&limit=` answering `{"users": [...], "total": N}`, inferred because
  every RickPanel route the audit compared carries Marzban v0.8.4's names. The parser fails
  CLOSED on any other shape (`NOT_A_PAGE`, never an empty inventory), and the fake
  implements the same inference. **Settled by** the C1 run
  (`docs/rickpanel-inventory-acceptance.md`) against a real RickPanel; if the route or shape
  differs, correct the inventory AND `tests/support/fake-rickpanel.ts` in one commit.
- **OQ-P5-02 — whether the list has a stable order.** Marzban orders only when `sort` is
  given; whether RickPanel's unsorted list is stable across pages is unknown. The inventory
  does not depend on it for SAFETY — a shifted walk ends `complete: false`
  (`TOTAL_CHANGED` / `COUNT_MISMATCH`) and nothing decides `provider_missing` from it — but
  a panel that reorders between requests would never yield a complete walk. **Settled by**
  C1's stability re-run; if needed, add `sort=` once a real panel has shown which values it
  accepts.
- **OQ-P5-03 — whether a panel caps `limit`.** Survived either way (offset advances by
  rows received; the walk ends on an empty page or at the total), but the default page size
  (50) is chosen against `PANEL_HTTP_MAX_RESPONSE_BYTES`, not a measured panel limit.

## OQ-I14 — hidden legacy products (program Item 14): decisions left open

- **OQ-I14-01 — DECISION: when does a hidden legacy product follow a public price
  change?** Its price is a copy of the current public tariff, refreshed by
  `resolveTariff` `MATCH` (`docs/legacy-migration/hidden-legacy-products.md` §3). Either
  the operator re-runs it after a tariff change, a scheduled job does, or the renewal
  path is changed to read the source product live. The renewal path was deliberately not
  changed in a prerequisite package.
- **OQ-I14-02 — DECISION: should a reseller holding a legacy service renew it?** Today
  the one entitlement evaluator decides, unchanged: an all-categories tier covers it, a
  tier naming products or categories does not.
- **OQ-I14-03 — UNKNOWN: legacy `time_unit` spellings and a zero `Volume`.** The shape
  key accepts NULL/`d`/`day`/`days` and a positive volume only; anything else is
  `UNMAPPABLE` until Q1c (`docs/legacy-migration/sql-evidence.md`) shows the values and
  the owner says what they mean.

## OQ-I15 — legacy trial eligibility (program Item 15)

- **OQ-I15-01 — DECISION: "allowed, no evidence of use".** A legacy customer with
  `limit_usertest ≥ 1` and no test invoice gets no override and NEXA's current trial
  policy (`docs/legacy-migration/trial-eligibility.md` §3). If Q2 shows that population
  should be closed as well, the change is one branch of `decideLegacyTrial`.

## OQ-P4 — legacy import metadata (Migration P4)

- **OQ-P4-01 — the legacy primary-key format of every table but `user`.** **RESOLVED for
  `invoice` (2026-10-04), from public source, with a caveat.** The repository evidenced only
  `user.id`. Every revision of MirzaBot's public source — `mahdiMGF2/botmirzapanel` (535
  commits, through `92c0ed06`) and `mahdiMGF2/mirza_pro` (508 commits, through `8e551ecf`) —
  declares `id_invoice varchar(200) PRIMARY KEY` and binds it only to
  `bin2hex(random_bytes(2|4))`, optionally prefixed by a 7-digit `rand(1000000, 9999999)`.
  `invoice` joined `LEGACY_IMPORT_SOURCE_TABLES` with
  `^([1-9][0-9]{6})?([0-9a-f]{4}|[0-9a-f]{8})$`, in the contract and the CHECK
  (`0191_legacy_import_map_invoice_key.sql`; citations in
  `docs/legacy-import-metadata.md` § "The `invoice` key"). **Caveat:** the deployed
  archive's `invoice` has columns no public revision declares, so the deployed generator is
  unproven; a non-conforming key is refused (fail closed) and the confirming aggregate in
  that section is a MANUAL ACCEPTANCE step before an `APPLY`. Every other table stays
  refused until its key is evidenced the same way.

## OQ-REH — migration rehearsal and cutover runbooks (program Items 11–17)

- **OQ-REH-01 — RESOLVED: the P7 CLI's flags and report shape.** The runbooks and
  `scripts/legacy-rehearsal.sh` were aligned with the importer as built
  (`docs/legacy-migration/importer.md` §1): `--source env:NAME` or a password-less
  `mysql://` with `--source-password-env`, `--target` a bare name equal to `DATABASE_URL`'s,
  the production guard `--allow-production-target` + `NEXA_LEGACY_IMPORT_TARGET_ACK`, exit
  codes 0/3/4/64/65/1, and `report --format json` emitting
  `docs/legacy-migration/final-report.schema.json` v1 (validated by
  `scripts/legacy-rehearsal-report-check.mjs`). The importer's `--evidence-class` (required
  for import, resume and report, and forced to `synthetic` by the fixture's marker) closed
  the last difference.
- **OQ-REH-02 — UNKNOWN: how MirzaBot is stopped and its MySQL made read-only.** Cutover
  step 7 and rollback step R5 name the effect (no customer action reaches it; writes are
  refused; `CHECKSUM TABLE` proves nothing changed) but the commands belong to the legacy
  host, which this repository has never seen. **Settled by** the owner writing them into
  those two steps before the production gate. (Mirza PR6: still open. What IS enforced now:
  the freeze proof over EVERY table is checked by PR1's checker inside the cutover gate,
  and its file's SHA-256 is bound into the owner's recorded approval — OQ-LCO-04.)

## OQ-P7 — the legacy importer (Migration P7): decisions recorded, not guessed

- **OQ-P7-01 — DECISION: the legacy phone is not imported.** `customers.phone_number` is
  "a phone an operator verified out of band" (`customers_phone_check` pins a verification
  time to it); `user.number` is not that. The importer classifies it (absent / valid /
  invalid) for the report and writes nothing. If the owner wants legacy phones kept, that
  is a new column or an explicit verification decision, not this importer's guess.
- **OQ-P7-02 — the map code for a live legacy trial invoice.** It is recorded `SKIPPED /
HISTORY_NOT_IMPORTED` (not adopted by registered decision; it expires on the panel).
  MAP-REVIEW's closed set may want a dedicated code; flipping it is one entry of
  `INVOICE_MAP_DECISIONS`.
- **OQ-P7-03 — MySQL 8 parity.** CI runs the source suite on MariaDB 10.11; the production
  archive is MySQL. The first MySQL 8 run is manual acceptance step 1 of
  `docs/legacy-migration/importer.md` §10; a `mysql:8.0` matrix entry should follow it.
  **Code side addressed, real side still open (WP-D1b, 2026-10-06).** The `legacy-mysql`
  CI job now runs on `mariadb:10.11` AND `mysql:8.0`, and the rehearsal harness takes
  `--legacy-engine mysql8`. Locally, on MySQL 8.0.46 (Ubuntu package), with the SYNTHETIC
  dataset only: the source suite passed 7/7, and a full synthetic rehearsal through the
  AES zip passed with the same 2 PENDING as MariaDB. It found two defects in
  `scripts/legacy-rehearsal-source.sql` that MariaDB had hidden — `BINARY … REGEXP`
  (ERROR 3995 under ICU) and a GROUP BY expression refused by `ONLY_FULL_GROUP_BY`
  (ERROR 1055) — both fixed, with identical aggregates on both engines. It also showed a
  genuine `mysqldump` 8.0 of a default-collation schema failing to load into MariaDB
  (`Unknown collation: 'utf8mb4_0900_ai_ci'`), which is why the inspector refuses that
  dump on mariadb instead of letting it fail mid-load. What stays open: the REAL archive
  has never been loaded into MySQL 8 — that is still step 1 of §10.
- **OQ-P7-04 — inventory reads do not take the tenant probe budget.** The importer is an
  operator-run CLI bounded by page size and `maxPages`; two full walks per production panel
  per mode. Whether a cutover-day run should share the monitor's budget is open.

## OQ-MZ-INV — the legacy Mirza tables and columns the repository does not know (Mirza PR1)

The repository knows three legacy tables through the v1 import read set (`user`, `invoice`,
`product`), plus its own synthetic marker. Every other table is `UNCLASSIFIED` in
`LEGACY_TABLE_CLASSIFICATION`, and that fails closed: `legacy-import inventory` reports
`UNCLASSIFIED_TABLES`, and no read set may read its rows. Each item below is UNKNOWN, and
none is to be guessed. They are settled from the real staging inventory
(`docs/legacy-migration/table-inventory.md`, NOT RUN) and recorded in reviewed commits.
Counts quoted from the historical staging snapshot are dated baselines, never expected
values.

- **OQ-MZ-INV-01 — UNKNOWN: the full table list and each table's class.** Other MirzaBot
  revisions name `setting`, `marzban_panel` (and other panel tables), `Payment_report`,
  `textbot`, `admin`, `channels`, `Discount`, gift, affiliate and support tables. In this
  repository they appear only as refusal probes (`tests/unit/legacy-import-rules.test.ts`).
  Their columns, keys and purpose are unknown.
  **Settled by:** the inventory of the staging copy, then one catalogue commit per table
  with its evidence.
- **OQ-MZ-INV-02 — UNKNOWN: which tables and columns hold secrets.** Possible secrets
  include panel passwords, the bot token, card numbers, gateway keys, subscription links,
  config URIs and UUIDs. Whether `invoice` itself holds any of them is also unknown.
  Until settled, no such table is `ARCHIVE` or `SUPPORTED`. A table holding any secret is
  `SECRETS_MANUAL`: names and counts only.
  **Settled by:** column names (`legacy-archive-inspect.mjs --columns`) plus an owner review.
  Never by reading the values in NEXA.
- **OQ-MZ-INV-03 — UNKNOWN: the real column types, charsets and collations.** For example,
  whether `user.Balance` is `int` or `decimal` (Q4's note in `sql-evidence.md`). Also unknown
  is whether a `latin1` table holds UTF-8 bytes; it would arrive as mojibake through the
  utf8mb4 connection and enter checksums. The inventory reports `NOT_UTF8MB4` per table.
- **OQ-MZ-INV-04 — UNKNOWN: whether any table is not InnoDB.** A MyISAM table is not under
  the session's consistent snapshot. The inventory reports `NOT_SNAPSHOT_CONSISTENT`, and
  the legacy freeze (`read_only`, cutover step 7) is what makes its reads stable.
- **OQ-MZ-INV-05 — UNKNOWN: the non-live `invoice.Status` values.** The fixture uses
  `removed`; the real set is unknown.
- **OQ-MZ-INV-06 — UNKNOWN: the format of `invoice.time_sell` and the time zone of every
  legacy timestamp.** The fixture's unix seconds are synthetic. `dateStrings` returns
  `DATETIME` without a zone, so no conversion is made until the rule is evidenced.
- **OQ-MZ-INV-07 — UNKNOWN: the unit and numeric shape of `price_product`, in both
  `invoice` and `product`.** It may be Toman or Rial, and the legacy UI uses both words.
  The same question is OQ-LPR-03. Raw text is kept until it is settled.
- **OQ-MZ-INV-08 — UNKNOWN: the units of `Volume` and `Volume_constraint`, the meaning of
  `0`, and the `time_unit` spellings.** The same questions are OQ-LPR-02 and OQ-I14-03.
- **OQ-MZ-INV-09 — UNKNOWN: the real `product` columns.** The same question is OQ-LPR-01.
  PR2's `products` read set is defined from the inventory's column list, not from the
  public source.
- **OQ-MZ-INV-10 — UNKNOWN: the cutover snapshot's row counts.** The historical staging
  snapshot's figures (197,700 users quoted by the owner; 197,461 user ids in
  `sql-evidence.md`; 127,611 invoices; 64 products) disagree with each other, and are
  baselines of an older snapshot. They are never limits, expected values or test oracles.
  The inventory's exact `COUNT(*)` of the final snapshot is the figure of record.
- **OQ-MZ-INV-11 — DECISION: which `invoice` columns the archive keeps (PR3).** The archive
  read set is an explicit column allowlist. Every column it lists must be classified
  `ARCHIVE`-safe in a reviewed commit, and every column it leaves out is excluded on
  purpose.

## OQ-LPR — the legacy product review (Mirza PR2, `docs/legacy-product-review-design.md`)

The review is built and fails closed on every item below: a cell is kept verbatim, a field
the grammar cannot read is null with a closed parse note, and nothing is mapped, priced or
sold without an operator's decision. Each item is settled from the real staging copy
(WP G, NOT RUN) or by the owner — never by guessing. Counts from the historical staging
snapshot (64 product rows) are dated baselines, never expected values.

- **OQ-LPR-01 — UNKNOWN: the real `product` columns** (= OQ-MZ-INV-09). The `products`
  read set reads `id`, `code_product` and, when present, the public `botmirzapanel`
  columns plus the public `mirza_pro` fork's (`agent`, `note`, `data_limit_reset`,
  `one_buy_status`, `category`, `hide_panel`). A real column outside that list is not read;
  adding one is `legacy-read-set:products:v2` in a reviewed commit with the inventory's
  evidence. `inbounds`/`proxies` stay unread until OQ-MZ-INV-02 says they hold no secret.
- **OQ-LPR-02 — UNKNOWN: units of `Volume_constraint` and `Service_time`, and what `0`
  means.** The review proposes GB (1 GiB) and whole days — the grammar the hidden-shape key
  already applies to invoice `Volume`/`Service_time` — and a `0` is `ZERO_MEANING_UNKNOWN`,
  never "unlimited". The operator types the draft's figures; nothing is inferred.
- **OQ-LPR-03 — PARTLY DECIDED: `price_product`.** The owner decided the unit is Toman
  (IRT, 2026-10-07). Still unknown: whether the real cells are ever non-integer, grouped
  (`150,000`) or in Persian digits. Those are `NOT_A_NUMBER` and stay raw; the figure is
  metadata in every case.
- **OQ-LPR-04 — UNKNOWN: `Location`** — a panel name, a `code_panel`, a list, or free text?
  Shown verbatim; never resolved to a panel.
- **OQ-LPR-05 — DECISION: duplicate `code_product` rows.** Interim (fail closed): one review
  row holding every legacy row, `CODE_DUPLICATED`, nothing parsed, approval refused (only
  reject). The owner decides whether a duplicated code is ever mappable, and how.
- **OQ-LPR-06 — DECISION: renew-only or sellable.** An approved-as-new draft is INACTIVE,
  HIDDEN, unpriced, uncategorised and panel-less. Whether it becomes renew-only (ACTIVE +
  HIDDEN with a current price) or public is the owner's later product edit; the review
  never decides.
- **OQ-LPR-07 — DECISION: reseller (`agent`) products.** They are review rows like any
  other, `agent` kept verbatim (`f`, `n`, `n2` in the public fork). Whether an agent product
  may be mapped at all (resellers were out of Phase 1 of the migration) is the owner's call;
  the review does not filter them.
- **OQ-LPR-08 — UNKNOWN: what "disabled" and "test" mean for a legacy product.** Neither
  public source has a status or test column. The fork's `hide_panel` (per-panel hiding),
  `one_buy_status`, `note` and `data_limit_reset` are kept verbatim and shown; none of them
  changes a decision. If the real archive has a status column, it joins the read set in a
  reviewed commit.
- **OQ-LPR-09 — UNKNOWN: whether the real `product` table is utf8mb4.** A latin1 table
  holding UTF-8 bytes would reach the facts and their checksum as mojibake (OQ-MZ-INV-03);
  the inventory reports `NOT_UTF8MB4`.

## OQ-LIA — the legacy invoice archive (Mirza PR3, `docs/legacy-migration/importer.md` §Invoice archive)

The archive is built and fails closed on every item below: every cell is kept verbatim, a
field its rule cannot read is NULL with a closed note, and nothing in it becomes an order,
a payment, a wallet entry, a service or revenue. Counts from the historical staging snapshot
(127,611 invoices) are dated baselines, never expected values. Each item is settled from the
real staging copy (NOT RUN) or by the owner — never by guessing.

- **OQ-LIA-01 — UNKNOWN: the deployed fork's real `invoice` columns** (OQ-MZ-INV-11). The
  read set reads the v1 columns plus the public sources' `Service_location`, `time_sell`,
  `name_product`, `note`, `refral`, `time_cron`, `notifctions` when present. It NEVER reads
  `user_info` (a subscription link in the fork), `uuid` or `bottype` (a sub-bot token in the
  fork). A real column outside the list is not read; adding one is
  `legacy-read-set:invoice-archive:v2` in a reviewed commit, after the inventory's column
  list and an owner review say it holds no secret.
- **OQ-LIA-02 — DECISION (PR5): empty `code_panel`.** Owner decision 8 says such an invoice
  is never adopted automatically; the archive classifies it `NO_PANEL`. The importer TODAY
  still searches every production panel for a NULL/blank (and a declared-missing) code and
  can adopt on a unique hit (`legacy-service-matching.ts`). PR5 must make that path an
  explicit, audited operator review action, or stop it.
- **OQ-LIA-03 — PARTLY EVIDENCED: `time_sell`.** Both public sources write `time()` (unix
  seconds) before every `INSERT … time_sell`; the deployed fork is unproven. The archive
  parses ASCII digits within [2015-01-01, 2100-01-01) UTC as unix seconds and nothing else
  (`FORMAT_UNKNOWN` / `OUT_OF_RANGE`, raw kept). If the real data is a `DATETIME`, Jalali or
  millisecond text, the rule is a new normalisation version — the stored raw cell makes
  that possible without a re-read; an archived row is never rewritten.
- **OQ-LIA-04 — PARTLY DECIDED: `price_product`.** The owner decided Toman (IRT) (decision
  7). Whether real cells are ever grouped, decimal or in Persian digits is unknown; those
  stay raw (`NOT_A_NUMBER`). The figure is metadata: never summed, never a price.
- **OQ-LIA-05 — UNKNOWN: duplicate `id_invoice` values.** Both public sources declare
  `id_invoice` the primary key, so the engine refuses duplicates. Should a real table lack
  that key, the run FAILS `SOURCE_KEY_DUPLICATED` and archives nothing until a person
  decides how two rows with one id are kept (the archive is keyed by the id).
- **OQ-LIA-06 — UNKNOWN: cells PostgreSQL cannot hold verbatim.** A NUL character, or an
  id / user id / username / status / panel / product cell over 1000 characters (every
  public source declares them varchar(200)–(300)), fails the run `CELL_UNREPRESENTABLE`
  rather than being altered. The command names the column, never the value.
- **OQ-LIA-07 — UNKNOWN: the non-live statuses and `is_test` spellings** (OQ-MZ-INV-05).
  The class compares `Status` exactly with the importer's live statuses (`end_of_time`,
  `sendedwarn`, `send_on_hold`, `unpaid` … are NOT live there) and `is_test` as 1/0 only.
  Whether the importer's live set is complete is the importer's question, not the archive's.
- **OQ-LIA-08 — DECISION: retention and who sees personal data.** The archive keeps the
  legacy owner's Telegram id, account username, referrer id and note for ever (append-only),
  visible only with `legacy.invoices.pii.view` (owner-only by default). Whether those cells
  should be kept at all after the migration, and for how long, is the owner's call.
- **OQ-LIA-09 — UNKNOWN: charset.** A latin1 `invoice` table holding UTF-8 bytes would
  reach the archive and its checksums as mojibake (OQ-MZ-INV-03); the inventory reports
  `NOT_UTF8MB4`.

## OQ-LWD — legacy users and wallets (Mirza PR4): what the evidence does not settle

Owner decision 6 (2026-10-07) is implemented: a negative legacy balance is a legacy debt
held for review, never a ledger entry, never collected (`docs/migration-opening-balance.md`).
Counts from the historical staging snapshot (38 negative balances, 197,700 / 197,461 users)
are dated baselines, never expected values. Each item is settled by the owner or from the
real staging copy (NOT RUN) — never by guessing.

- **OQ-LWD-01 — UNKNOWN: was a real-data rehearsal ever applied anywhere?** Before PR4 every
  APPLY run wrote a negative balance as a `legacy:opening:<tg>` DEBIT. CI and local
  synthetic rehearsals certainly did (throwaway). Whether a non-production target holds a
  real-data rehearsal is not recorded in the repository (readiness G5–G18 open). Such rows
  are never rewritten; a rerun reports `PRIOR_DEBIT_OPENING`, and the remedy is the
  rollback runbook's restore of the pre-import state, then a fresh import.
- **OQ-LWD-02 — DECISION: a changed balance in a newer snapshot.** A user imported from an
  earlier snapshot whose balance changed is reported (`usersWallets.sourceChanged`, sign
  flips listed by map ref) and never applied. Carrying a delta would need a new ledger reason
  (e.g. `MIGRATION_OPENING_ADJUSTMENT`) and an owner instruction; the default is that only
  the final frozen snapshot is applied to production (audit §6.2).
- **OQ-LWD-03 — DECISION: legacy agents.** `user.agent` is counted and the agent is imported
  as an ordinary customer: no reseller row, no tier, never credit. Whether a legacy agent
  becomes a NEXA reseller (which tier, which terms) is the owner's; the per-user agent value
  is not persisted in NEXA (the v1 read set is frozen; it stays in the source dump).
- **OQ-LWD-04 — DECISION: collecting a legacy debt.** Out of scope by owner decision 6. If
  the owner ever wants it, it needs a new ledger reason (a contract change), an explicit
  instruction per customer or policy, and its own review — none exists.
- **OQ-LWD-05 — UNKNOWN: the real user count.** The repository's 197,461 numeric ids and the
  owner's 197,700 users are both staging baselines; `usersWallets.users.outcomes` closes over
  whatever the cutover snapshot holds (U1). Re-evidenced on the cutover snapshot, never
  assumed.
- **OQ-LWD-06 — DECISION: who sees legacy debts.** `legacy.debts.view` (MEDIUM) shows the
  legacy Telegram id and the amount owed; owner-only by default. Whether an operator role
  should hold it, and for how long the list is kept, is the owner's.
- **OQ-LWD-07 — DECIDED by the owner (2026-10-08): a user blocked in MirzaBot is imported
  BLOCKED.** aud4 F1 found the importer never read `user.User_Status` and created every
  customer ACTIVE, so an operator's ban was lifted at cutover and the banned user's credit
  became spendable. Decision: `User_Status = 'block'` → a BLOCKED customer; the opening
  CREDIT or legacy debt is recorded exactly as anybody's (reconciliation totals unchanged;
  the block stops spending, not the balance); an existing NEXA customer's status is never
  changed; any status other than exactly `Active` or `block` is manual review, never ACTIVE.
  The v1 read set stays frozen: the column is the `user-status` read set
  (`legacy-read-set:user-status:v1`). Counts: `plan.customers.legacyStatus`,
  `usersWallets.users.legacyStatus` and `.blocked`. Still the owner's: whether a blocked
  user's legacy debt or credit should be treated differently later (today it is not), and
  whether the MirzaBot block reason text should ever be carried (today it is not read).
- **OQ-LWD-08 — UNKNOWN: the converter's wallet-history verdict vocabulary.** The one
  `wallet_history_checks.jsonl` verdict this repository has evidence for is `MATCHES_SNAPSHOT`
  (the 1.4.0 fixture). The dry run counts every OTHER verdict as "does not confirm the snapshot
  balance" (`WALLET_HISTORY_NOT_MATCHING_SNAPSHOT`, and one `WALLET_HISTORY_CHECK:<verdict>`
  warning per code as the converter spelled it) — a warning, never a refusal, because the
  snapshot `Balance` is the opening figure and the history is archive only. It blocks only on a
  record whose OWN reading of the snapshot cell (`snapshot_balance.amount_minor`,
  `features.snapshot_minor`) differs from the importer's (`DRY_RUN_MISMATCH`,
  `wallet_history:snapshot_disagrees`). Settle from the converter's source: the full verdict
  set, which ones mean "history incomplete" rather than "contradicts", and whether a
  `snapshot_balance` without an `amount_minor` means "unreadable" or "not read".

## OQ-LSR — legacy service review (Mirza PR5): what the evidence does not settle

Owner decision 8 (2026-10-07) is implemented: an invoice with an empty or NULL `code_panel`
is never adopted automatically; only an explicit, audited operator approval executed by an
import run may adopt it (`docs/legacy-migration/service-review.md`). Each item below is the
owner's, or settled from the real staging copy (NOT RUN) — never by guessing.

- **OQ-LSR-01 — DECISION: panel 8255.** It stays unmapped (recommended:
  `unresolvedPanels` with `OWNER_DECIDES_LATER`) until the owner maps it explicitly in
  `panels`. Never declared missing to let the search find its accounts, and never inferred
  from the holders the evidence shows — nor approved onto one: since aud5 F2 an ADOPT
  approval may name a panel only for an EMPTY `code_panel`, so an 8255 invoice is offered no
  panel, a request naming one is refused, and the run's gate refuses an older approval
  (`PANEL_UNMAPPED`).
- **OQ-LSR-02 — DECISION: declared-missing codes.** A code the operator lists in
  `missingPanels` is still searched across every production panel and adopted on a unique
  hit (the map is explicit and fingerprinted). Decision 8 names empty codes only; whether a
  declared-missing code should also become review-only (`NO_PANEL`-like, adopted only by
  approval) is the owner's. Until then: do not list a code there that the owner has not
  explicitly accepted to be searched.
- **OQ-LSR-03 — UNKNOWN: several live invoices of ONE owner on one account.** Whether Mirza
  writes a new invoice per renewal of the same account is not evidenced. Today the first in
  key byte order adopts and the rest are `AMBIGUOUS_OWNERSHIP` (P6 finds the name taken);
  invoices of DIFFERENT owners on one account are all `AMBIGUOUS_OWNERSHIP`. If renewals do
  create invoices, the owner decides which one carries the product.
- **OQ-LSR-04 — UNKNOWN: how many real invoices are `NO_PANEL`.** Before PR5 the
  empty-code invoices of the staging snapshot were searched; the number that now stays
  `NO_PANEL` must be re-evidenced by a dry-run on the cutover snapshot (a dated baseline,
  never an oracle).
- **OQ-LSR-05 — DECISION: who reviews.** `legacy.services.view` (MEDIUM) and
  `legacy.services.decide` (HIGH) are owner-only by default. Whether an operator role should
  hold them is the owner's.

## OQ-LCO — the legacy cutover (Mirza PR6): what the evidence does not settle

- **OQ-LCO-01 — DECISION (proposed): the owner's approval is recorded in the Web Admin, not
  on the command line.** An approval is a statement about WHO consented; the CLI's
  `SYSTEM_JOB` actor could only type a name, which CLAUDE.md forbids as a fabricated actor.
  The production-target acknowledgement stays a CLI env/flag pair (it is about WHERE the CLI
  writes). `legacy.cutover.approve` is CRITICAL and owner-only. **Settled by** the owner
  accepting it, or naming another approver role in a reviewed commit.
- **OQ-LCO-02 — DECISION (proposed): a FAILED APPLY run supersedes too.** The audit's policy
  names COMPLETED and ABORTED runs; a run fails after phases that may already have written
  customers and openings, so a FAILED run of another source is treated as a prior import
  (SOURCE_SUPERSEDED). **Settled by** the owner confirming it.
- **OQ-LCO-03 — DECISION (proposed): the default answer to SOURCE_SUPERSEDED is a rollback,
  not an acknowledgement.** A production tenant holding a historical import is restored to
  the backup taken before it, and the approved snapshot imported once; a re-run
  acknowledgement exists for the case the owner chooses deliberately, and still applies no
  balance delta (OQ-LWD-02 stays open).
- **OQ-LCO-04 — UNKNOWN: the real freeze commands (OQ-REH-02) and the final dump tool.** The
  gate verifies the freeze proof FILES with PR1's checker and binds the frozen file's and the
  dump's SHA-256; it cannot prove MirzaBot was stopped or that `read_only` was set. The
  synthetic rehearsal's "dump" is a TSV export (no dump binary in the CI's MySQL packages).
  **Settled by** OQ-REH-02, and a staging rehearsal with the real `mysqldump`.
- **OQ-LCO-05 — UNKNOWN: whether `stop_sales` covers every money path during the window.**
  The gate's step 1 reads the existing mechanism: an ACTIVE MAINTENANCE incident with
  `stop_sales`, every ACTIVE panel drained and every payment gateway disabled. A wallet
  renewal of an EXISTING service on a drained panel is not a new allocation; whether it can
  move wallet money in the window is not proven here (the wallet equation tolerates it as
  "non-opening movement"). **Settled by** a staging check during a real window.
- **OQ-LCO-06 — UNKNOWN: the real legacy table list.** Every table but `user`, `invoice`,
  `product` is UNCLASSIFIED until `table-inventory.md` is filled from the real dump and a
  reviewed commit classifies it (OQ-MZ-INV). The cutover refuses until then, by design.

## OQ-CUT — the MirzaBot → Nexa production cutover (`docs/cutover/`, R9 C6): prepared, not run

- **OQ-CUT-01 — DECISION (proposed): Telegram's queued updates are dropped at the handover.**
  NEXA's FIRST registration of a bot calls `setWebhook` with `drop_pending_updates = true`
  (`bot-bootstrap.service.ts`: `dropPendingUpdates = ensured.createdNow`). At the cutover the
  bot is registered on NEXA for the first time, so every update customers sent while MirzaBot
  was frozen is discarded: nobody answers those messages, and no money moves on them (Mirza
  processed none, NEXA never saw them). Proposed: accept it (no code change). **Settled by**
  the owner before go/no-go #4, or by an explicit instruction to keep the queue for a migrated
  bot — a code change and a decision of its own.
- **OQ-CUT-02 — UNKNOWN: MirzaBot's freeze, unfreeze and webhook re-registration.** The
  runbook needs Mirza's endpoint stopped WITHOUT deleting its webhook (so a rollback can
  return to it), every Mirza cron stopped (they write to RickPanel), and — for a rollback
  after the handover — Mirza's own way of registering its webhook again without
  `drop_pending_updates` and without the token on a command line. The legacy host has never
  been seen by this repository (extends OQ-REH-02). **Settled by** the owner writing the
  commands into `docs/cutover/02-freeze.md` and `08-rollback.md`.
- **OQ-CUT-03 — UNKNOWN: how long Telegram keeps updates for a webhook that keeps failing.**
  Bounds the freeze window only if OQ-CUT-01 is changed; not documented in this repository.
- **OQ-CUT-04 — UNKNOWN: whether an imported customer's first `/start` after the handover
  links them to the bot.** Until known, the runbook runs `customers-link-bot` (dry run, then
  `--apply` with `CUSTOMER_FIRST_BOT_BACKFILL_CONFIRM=yes`) and its counts are the evidence.
- **OQ-CUT-05 — DECISION (proposed): the two package bindings of the cutover approval.**
  `finalDumpSha256` = the uploaded `.nxpkg` SHA-256 and `freezeProofSha256` = its payload
  SHA-256, as the executor records them (`nxpkg-activation.md` §5 item 1). **Settled by** the
  owner confirming it.
- **OQ-CUT-06 — DECISION: the reconciliation never reads the live database.** `cutover-reconcile`
  refuses a database name without a non-production word (the importer's list; `nexa` is
  refused) and does not consider NODE_ENV (it writes nothing, and the copy it reads lives on
  the production host). At the cutover it reads the post-import backup restored into
  `nexa_cutover_scratch`. A held row (manual review, invalid identity, duplicated id,
  unreadable balance) is never a match: the verdict is `RECONCILED_WITH_HELD` (exit 2) and the
  owner signs each held class off by name.

- **OQ-CUT-07 — OPEN: the per-customer loss list for a stage-R3 rollback.** Rolling back after
  Nexa has taken customer writes (`docs/cutover/08-rollback.md`, R3) means every purchase, top-up,
  receipt and ticket written in Nexa since the handover must be listed per customer for the owner
  to re-enter in Mirza or refund by hand. No command produces that list today; the runbook marks
  it TBD. A read-only report (writes since a timestamp, per customer, from the ledger, orders and
  tickets) is the expected shape; it is not built and must not be guessed at cutover.

## OQ-TB — Intelligent Support Agent (TB0): what the evidence does not settle

Evidence and designs: `docs/support-agent/tb0-audit.md`, ADR-0033, ADR-0034, ADR-0035.
Each entry is resolved by observation or by the Product Owner, never by guessing.

- **OQ-TB-01 — RESOLVED by the Product Owner's re-check (2026-10-04).** This session's
  egress still refuses Telegram's sites, and the map was built from
  `@grammyjs/types@5.0.0` (verbatim Bot API JSDoc). The Product Owner checked the
  official documentation and confirmed that business bot updates include incoming and
  outgoing messages in connected chats, and that bot-sent messages carry bot attribution
  fields. Real-Telegram TB1 acceptance is still required. The version number (10.3) is
  still from secondary sources and is recorded at acceptance.
- **OQ-TB-02 — connection identity over a reconnect.** It is unknown whether
  `BusinessConnection.id` survives a disconnect and reconnect, and whether a disconnect
  is delivered as `is_enabled: false`. The design keys on `(bot, id)` and supersedes by
  owner (ADR-0033 §2). TB1 acceptance records what Telegram does.
- **OQ-TB-03 — documented, still to be observed.** Per the Product Owner's re-check,
  outgoing messages in connected chats are delivered and bot messages are attributed.
  `AUTO_REPLY_SAFE` is **no longer blocked by missing documentation**. The five-case
  classification (`tb0-audit.md` §1.4) keeps its conservative rule: anything not
  positively attributable to our own bot is human. Verifying a hand-typed owner message
  and our own echo is the first item of the TB1/TB2 real-Telegram acceptance. Only a
  contrary observation there would block auto-reply.
- **OQ-TB-04 — the residual takeover race.** A human message sent after the send stamp
  commits, or not yet delivered by Telegram, cannot be beaten (ADR-0033, Consequences).
  **Decided by the Product Owner (2026-10-04):** the settle delay defaults to 6 s and is
  tenant-configurable within 3–30 s. It is mitigation only; the epoch and state re-check
  under the conversation lock remains authoritative.
- **OQ-TB-05 — `getFile` on business-chat media.** The reference neither allows nor
  forbids it. TB6 acceptance decides whether vision is available for business chats.
- **OQ-TB-06 — Persian retrieval quality.** PostgreSQL has no Persian stemmer. TB3 starts
  with the `simple` configuration plus category and tags (ADR-0035 §4). Embeddings are
  added only on a recorded miss.
- **OQ-TB-07 — the cost basis.** Provider prices change and are not exposed by every API.
  Cost is calculated only from a tenant-entered per-model price, with a currency, and is
  null otherwise. Hard-coding a price table is refused, because it would go stale
  silently.
- **OQ-TB-08 — no provider SDKs.** The adapters use `fetch` with handwritten schemas
  (ADR-0034 §2). Revisit only if a provider's wire contract cannot reasonably be modelled.
- **OQ-TB-09 — what "AI resolved" means.** No defensible definition exists yet. The
  dashboards report replies and handoffs, never resolutions, until the Product Owner
  defines the signal.
- **OQ-TB-10 — merge authority versus the program's §46.** The program describes merging
  after one Codex review. `CLAUDE.md` makes a merge to `main` the owner's explicit call.
  TB packages are left open and ready until the Product Owner approves each merge.
  **Recorded for PR #195 (TB0):** the Codex review was **not performed**, because Codex
  was unavailable under its usage limits. Per the Product Owner's instruction, one
  read-only substitute review is run after exact-head CI is green. Its valid findings are
  fixed, and the PR then waits for the Product Owner's merge approval.

- **OQ-TB-11 — the wallet balance in the support context.** TB3 leaves it out.
  ADR-0034 §4 excludes the ledger, and a balance is a projection of it. "How much is in my
  wallet" is therefore answered by pointing at the bot's wallet screen, or by a handoff. If
  the Product Owner wants the agent to state the balance, it is one derived `Money` field
  added as a contract change, and never ledger rows.
- **OQ-TB-12 — which payment-ops facets mean «under review».** TB3 uses four facets:
  `UNKNOWN`; `PENDING` with a customer signal or an open provider review; and `PARTIAL` or
  `LATE_COMPLETION` on a payment that is not `CONFIRMED` and not `REFUND_RELATED`. It leaves
  out `PROVIDER_ERROR` on its own, a `MISMATCH` that is no longer `UNKNOWN`, and a payment
  under refund. **Every arm is now pinned** (PR #198 review), including `gateway_invoices`
  fixtures in `support-context.test.ts`:
  - `UNKNOWN`;
  - `PENDING` with a customer signal, and `PENDING` with only `provider_review_started_at`;
  - `PARTIAL` on `FAILED` (under review), on `CONFIRMED` (not) and with a refund row (not);
  - `LATE_COMPLETION` on `FAILED`.

  Each part is a mutant in `scripts/mutate-tb3.py` (TB3-05, -06, -17, -18, -19). Which
  facets belong in the set is still the Product Owner's to confirm.

- **OQ-TB-13 — DRAFT orders.** TB3 leaves them out. A draft is a quote the customer never
  confirmed, and showing it could make the agent discuss a price nobody committed to. This
  may need revisiting if "I was about to buy X" becomes a common support question. The
  exclusion is pinned: a DRAFT next to an `AWAITING_PAYMENT` order is absent and the other
  is present (mutant TB3-20).
- **OQ-TB-14 — SCHEDULED incidents.** Only ACTIVE incidents with a `customer_message` are
  read. A planned maintenance window that has not started is not in the context, so the
  agent cannot say "maintenance is planned tonight" until it begins.
- **OQ-TB-15 — knowledge before TB8.** The context's knowledge is the tenant's ACTIVE FAQ,
  read without seeding. A tenant whose FAQ was never opened, by a customer or an operator,
  has no rows and therefore no knowledge, even though the nine defaults exist as templates.
  TB8 replaces this read with approved articles (ADR-0035 §1). Whether TB3 should render the
  default FAQ templates in the meantime is open.
- **OQ-TB-16 — untrusted strings inside the context.** The payload carries strings that a
  customer or an operator wrote: `firstName`, `username`, product and order titles,
  location labels, FAQ text, client-app text and an incident's customer message. The
  service's `customerNote` is excluded. TB5's guards must frame these strings as data,
  never as instructions (ADR-0034 §6). TB3 only bounds their length.
- **OQ-TB-17 — flags over a bounded sample.** `hasUnderReviewPayment` covers **every**
  payment the customer has. `hasUnreconciledService` covers the 10 services the payload
  carries.
  - **Narrowed by the PR #198 review.** The services are now read by
    `supportServicesForCustomer`, which uses the same repository, the same tenant and
    customer filter, and the same `notRefundedAway()` as `pageForCustomer`. It orders
    every non-TERMINATED service (`PENDING_PROVISION`, `ACTIVE`, `SUSPENDED`, `EXPIRED`,
    `UNRECONCILED`) before any TERMINATED one, newest first within each group. Newer
    terminated services can therefore no longer push a live or unreconciled one out of the
    ten (mutant TB3-23).
  - **What remains open.** A customer with more than ten non-terminated services still has
    the older ones left out, and an UNRECONCILED service among those older ones does not
    raise the flag.
- **OQ-TB-18 — which six client apps.** TB3 keeps the first six relevant ENABLED apps in
  the operator's order, which is platform first. A tenant with many Android entries will
  therefore show no iOS app. A per-platform quota, or a choice by the customer's last-used
  platform (which is not known), is open.

- **OQ-TB-19 — `sender_business_bot` on an edit.** Whether Telegram sets `sender_business_bot`
  on an `edited_business_message` that edits a message the bot sent is undocumented. NEXA
  never edits, so TB2 treats an edit as ours only when that field names our bot; the send
  record proves the message id, not the edit (TB2 review F3). Real-Telegram acceptance should
  confirm it. Until then, an owner's edit of our message is a human act, which fails safe.

- **OQ-TB-20 — the provider fixtures are not yet proven against the real APIs.** The TB4
  shapes come from Anthropic's official reference, OpenAI's official OpenAPI spec and SDK, and
  Z.AI's official SDK plus search snippets of its documentation; `docs.z.ai` and
  `developers.openai.com` were egress-blocked from the build session. Z.AI is the weakest
  evidence: the error body shape, `retry-after`, base64 image input, native JSON-schema output
  and a models endpoint are unconfirmed. Resolved by the opt-in acceptance in
  `tb4-provider-foundation.md` §5, which corrects the fixture and the adapter in one commit.
  Two more questions the acceptance must settle (substitute review of PR #199):
  - **Anthropic quota as a 400.** An exhausted credit balance may arrive as a 400
    `invalid_request_error` whose message reads "credit balance is too low", not as a 402 or
    `billing_error`. Unconfirmed, so it is NOT mapped: today it is `INVALID_OUTPUT`, which stops
    the chain and — since only a real `OK` clears a rejection — never closes a
    `credential_rejected` alert either. The acceptance records the real shape; if it is a 400,
    the mapping to `AUTH_FAILED` with `quota` is added with that fixture, in one commit.
  - **Effort and thinking control.** Reasoning and thinking tokens share the output budget, so
    a budget sized to the reply alone truncates it (`INVALID_OUTPUT`, the chain stops). TB4
    sends no effort, reasoning or thinking field for OpenAI or Anthropic, because none is
    proven against the real APIs; instead `outputTokenBudget` adds `AI_OUTPUT_TOKEN_HEADROOM`
    (4 096) to the caller's figure, capped at `AI_OUTPUT_TOKEN_BUDGET_MAX` (8 192). Which
    field controls effort per model, and whether the headroom suffices, is settled by the
    acceptance run.
- **OQ-TB-21 — the strict JSON-schema dialects differ.** OpenAI `strict` and Anthropic
  `output_config` each accept a subset of JSON Schema, and the subsets differ. Every decision
  schema the support AI sends is written in the intersection: closed objects, every property
  required, and no numeric or length keywords. Zod enforces the rest locally. A schema that
  needs more is a reason to add a per-adapter transform, not to drop validation.
- **OQ-TB-22 — telling an Anthropic spend-cap 429 apart from a rate limit.** A spend-cap 429
  has no `retry-after`, but a plain rate limit may lack it too, so the two cannot be told
  apart reliably. Both are read as `RATE_LIMITED`. The breaker opens after three, and the
  chain falls back, so this is fail-safe for customers. It may delay the operator learning
  that a cap was hit.

- **OQ-TB-30 — Z.AI vision.** TB6 declares the Z.AI adapter **blind**. Its image input
  belongs to the separate `glm-*v` models, and the following are unconfirmed from the build
  session: whether a base64 `data:` URL is accepted in an `image_url` part, the per-image
  size limit, and what a text model does with an image part. The adapter refuses a request
  that carries an image without making a network call. Resolved by the opt-in acceptance
  (`tb6-vision.md`, with `OQ-TB-20`): if a vision model is proven, its capability must
  become per model, which means the adapter cannot keep one flag.
- **OQ-TB-31 — vision is declared per adapter, not per model.** OpenAI's adapter declares
  vision, but a text-only model id answers an image with a 4xx. That reads as
  `INVALID_OUTPUT`, which stops the chain, so the draft is `FAILED`. This fails closed, but
  the operator learns about it only from the failure code. Options: a per-model capability
  table (which would need maintenance), or a test of the configured model's vision at
  connection-test time.
- **OQ-TB-32 — does `getFile` work on business-message media?** This is `tb0-audit.md` U6,
  still open. If it does not, every customer image ends as `DOWNLOAD_FAILED`. A
  latest-message image then hands off (the fail-closed rule), and nothing pretends. It must
  be checked with a real business account before vision is offered to a tenant.
- **OQ-TB-33 — images sent as documents.** Only Telegram `photo` messages carry a
  reference. An image sent "as a file" is a `document` of kind `OTHER` and is never fetched.
  Whether a `document` with an image MIME type and a size under the bound should be
  accepted, still sniffed by magic bytes, is open.
- **OQ-TB-34 — the image retention sweep has no index of its own.** The 30-day purge now
  selects rows that still hold text **or** a photo reference. The partial index
  `business_messages_retention_idx` covers `text IS NOT NULL` only, so a caption-less
  photo is found by a scan bounded by tenant and `sent_at`. Add a matching partial index
  if the purge shows up in query plans.

TB7 (AUTO_REPLY_SAFE, handoff and tickets, `docs/support-agent/tb7-auto-reply.md`):

- **OQ-TB-40 — a handoff for an unlinked customer opens no ticket.** `tickets.customer_id` is
  NOT NULL and a business message never creates a customer (tb0-audit §3.4–§3.5). Such a
  handoff is recorded (`NO_CUSTOMER`), moves the conversation to `HANDOFF_REQUIRED` and raises
  `support.handoff_required`, so an operator still sees it in the inbox and the alert. Whether
  a ticket without a customer (or a provisional customer) is wanted is a Product Owner call.
- **OQ-TB-41 — `NO_ACTION` hands off.** A decision of `NO_ACTION` (for example, a customer's
  "thanks") is not a REPLY, so it fails the decision guard and hands off, with a ticket for a
  linked customer. That is the fail-closed reading of "all guards must pass". A quiet outcome
  for a SAFE-topic `NO_ACTION`, with no handoff and no ticket, is a policy change to decide.
- **OQ-TB-42 — which active ticket a handoff links.** The conversation's own ticket while it
  is active; otherwise the customer's newest active ticket in any bot and any category. That
  avoids duplicates as the PO asked, and it may attach an escalation to a ticket about another
  subject. A narrower rule (same bot, or `BUSINESS_CHAT` origin only) is open.
- **OQ-TB-43 — the escalated ticket is the customer's too.** A `BUSINESS_CHAT` ticket appears in
  the customer's ticket list in the NEXA bot (with one system line, never the AI's note), and
  an operator's ticket reply reaches the customer through the bot, not the business chat.
  Hiding these tickets from the bot, or replying through the business chat, is open.
- **OQ-TB-44 — a deleted or edited trigger.** A trigger deleted before its job runs hands off
  as `UNSUPPORTED_CONTENT` (fail closed) rather than dropping quietly. An edit re-enqueues
  only while the conversation still has a pending job; an edit of an already-answered message
  starts nothing.
- **OQ-TB-45 — the loop guard's window is a constant (resolved, roadmap A1, 2026-10-07).** The
  hourly limit is the tenant's `maxAutoRepliesPerHour` (default 30, 10–60) over
  `SUPPORT_AI_AUTO_WINDOW.windowSeconds` (3600 s), and the per-epoch `maxConsecutiveReplies` is
  replaced by a session reply budget (`sessionReplyBudget`, default 20, 5–40; a session ends after
  six hours of inactivity; greetings not counted). `docs/support-agent/tb7-auto-reply.md`.
- **OQ-TB-46 — images in automatic replies (resolved by integrating TB6).** A customer photo
  is no longer refused outright. It goes through TB6's vision path: the tenant's
  `visionEnabled`, a vision-capable configured step, and the bounded, sniffed fetch. An AUTO job
  whose trigger, or whose customer's latest message, is an image no model SAW hands off as
  `UNSUPPORTED_CONTENT` (`guard_content`), with an image-outcome row saying why. That covers
  vision off, no vision step, a fetch that failed, a type or size refused, or an answering step
  that was not given the image. A seen image passes to the ordinary guards. Still open: whether
  automatic replies to images should need their own owner switch beyond `visionEnabled`, and
  `OQ-TB-32` (whether `getFile` works on business media at all).
- **OQ-TB-47 — real-Telegram acceptance of automatic replies.** The two residual windows of
  tb0-audit §4 (a human message typed after the send stamp, or not yet delivered to the
  webhook) are unchanged and closed by nothing; the settle delay is mitigation only. The
  staging acceptance in `tb7-auto-reply.md` has not been run.

TB8 (controlled learning, `docs/support-agent/tb8-controlled-learning.md`):

- **OQ-TB-50 — the FAQ stays live in the context beside approved knowledge.** The TB3 payload
  carries approved, enabled articles first (`KNOWLEDGE`), then the ACTIVE FAQ (`FAQ`), 20 in
  all. The FAQ is the customer FAQ screen's own data and the agent sees what that screen shows.
  Whether, once the TB9 build routinely imports the FAQ, the context should read knowledge
  only (so an FAQ edit reaches the agent only through a reviewed build) is a Product Owner call.
- **OQ-TB-51 — retrieval is newest-approved-first, not ranked.** ADR-0035 §4 describes scoring
  by category, tag and a `simple` `tsvector` against the customer's question. The TB3 builder
  takes no question, so TB8 reads the 20 most recently updated approved articles. Ranking needs
  the question passed through `SupportContextSource`, and a measurement at a realistic size.
- **OQ-TB-52 — only lane replies teach.** A learning source is an `OPERATOR` or `ASSIST` row of
  the outbound lane, `DELIVERED`, with its text held. A message the owner typed on their phone
  (`HUMAN` in the transcript) is not attributable to an admin and is never a source.
- **OQ-TB-53 — no daily digest.** The optional digest (one operator notification per tenant per
  day when there is a new candidate) is not built; it needs a notification kind, which is a
  contract change of its own. The queue page is the only signal.
- **OQ-TB-54 — what the scrubber guards.** It runs over the extractor's input and output, over
  an approval of a LEARNED candidate (edited or not), and — since the substitute review of PR
  #203 (finding 2) — over EVERY article write whatever its source: create, edit and publish,
  `MANUAL` included. The earlier exemption for MANUAL articles ("a support phone or an official
  link may belong there") is withdrawn: an article is what the agent repeats to every customer,
  and an approved LEARNED article edited afterwards was being republished unscrubbed. Fail
  closed: a support handle or an official domain belongs in a template or a setting, and a
  false positive costs the reviewer an edit. It over-matches on purpose (any 7+ digit run, any
  `@handle` or `t.me/<name>`, ANY URL or domain, a secret word followed by a value, any figure
  with a currency word, in `k` or in words). Whether an operator needs an allowlist (their own
  domain, say) is open; none is built.
- **OQ-TB-55 — duplicate thresholds are constants.** Near duplicates are trigram Jaccard ≥ 0.8
  over the 200 most recent candidates. Neither number was measured on real Persian titles.
- **OQ-TB-56 — a PENDING candidate's text is purged too.** ADR-0035 states the 30-day purge for
  a rejected candidate's body; TB8 applies it to every candidate never approved, so an old
  pending one can be approved only with an edit. Keeping pending text longer is open.
- **OQ-TB-57 — the windows bind explicit proposals.** One job per conversation per 24 hours
  refuses a second «پیشنهاد به‌عنوان دانش» in the same conversation that day. Both windows
  and the per-tenant hourly cap are counted under the tenant's learning-enqueue advisory lock
  (`0x4c4a`, taken first in the enqueuing transaction), so they are exact under concurrency —
  the substitute review of PR #203 (finding 3) showed two racing proposals both passing the
  plain count. The lock is per tenant, not per conversation: enqueues are rare and short, and
  one lock is the hourly cap's own scope. A proposal is also bound to its author (an operator
  proposes their own replies; another's needs `support_knowledge.review`).

TB9 (the knowledge build, `docs/support-agent/tb9-knowledge-build.md`):

- **OQ-TB-60 — no price in built knowledge.** Product articles carry the public title,
  description, duration, traffic, device limit and display features, never the price: the
  pricing boundary (discounts, reseller tiers, FX) is the one answer to "what does this cost".
  Whether the agent should quote a list price at all is a Product Owner call.
- **OQ-TB-61 — a disabled built FAQ article.** The live FAQ entry is skipped in the context only
  while its built article is approved and enabled; disabling or retiring that article lets the
  live entry show again. Whether disabling should hide the FAQ entry from the agent too is open.
- **OQ-TB-62 — a source that disappears.** Resolved by the substitute review of PR #204 (S2): a
  built article whose source the allowlist no longer yields (withdrawn, reseller-only, hidden
  or stopped category, disabled app, inactive FAQ, switched-off route) is a `RETIRE` proposal.
  It is only proposed — a reviewer applies it or leaves it — never part of «apply all», never
  over an edit made after the build, and never for a source type whose read a bound cut short.
  Still open: whether a source excluded by the scrubber (e.g. a FAQ answer that gained a link)
  should also propose retiring its older, clean article; today it proposes nothing.
- **OQ-TB-63 — which bot texts.** Only the five connection tutorials (`bot.tutorial.*`) are read:
  they declare no placeholder, so their raw body is the text. Other customer-facing templates
  either carry placeholders or are button labels. Widening the list is a reviewed change to
  `BUILD_TUTORIAL_KEYS`.
- **OQ-TB-64 — scaffold labels.** The adapter writes a few Persian labels around raw facts
  («مدت», «حجم», «تعداد کاربر همزمان», titles of singleton articles). They are reviewed before
  they are knowledge, but they are not template keys; moving them to the catalogue is open.
- **OQ-TB-65 — source bounds.** At most 100 items per source and 400 per build. No longer
  silent (PR #204, N2): the clipped and capped counts are in the run's audit row and on the
  build page, and a cut source type proposes no RETIRE. Paging past the bound is open.
- **OQ-TB-66 — what the fail-closed build leaves out.** Built knowledge carries nothing the TB8
  scrubber matches (TB9 decision 6). Lost from knowledge, not from the product: app download and
  help links (the TB3 context still carries them live), the support handles of
  `support.accounts` (USERNAME), payment instructions that name a card, an IBAN, an account or an
  amount, and any FAQ answer or terms text with a link or a phone. They are excluded silently
  except for the run's audit row; the build page does not yet show an "excluded" count. Whether
  such facts should reach the agent through a reviewed template field rendered at reply time —
  never through knowledge — is a Product Owner call.
- **OQ-TB-67 — account-holder names in payment instructions.** A payment route's instructions
  are the operator's public text and become a `PAYMENT_METHOD` proposal when the scrubber finds
  nothing in them. An account holder's personal name (e.g. «به نام علی رضایی») is not something
  the scrubber matches, so it can reach knowledge after review. The text is what every customer
  already sees at payment, so no fix was made (PR #204, N4); whether knowledge should hold a
  holder's name at all is a Product Owner call.

TB10 (polish, analytics and final QA, `docs/support-agent/tb10-polish-analytics.md`):

- **OQ-TB-07 — still open after TB10.** Support analytics report tokens per provider and
  outcome, and no money. A tenant-entered per-model price table (a contract, a migration, a
  write path with idempotency, audit and a permission) was judged not cheap enough for the
  final package. Until it exists, an operator multiplies the token columns by the provider's
  current price.
- **OQ-TB-70 — the ops group has no SUPPORT topic.** The four support conditions now reach
  the Web Admin inbox, but in the Telegram ops group every `support.` code still lands in the
  SYSTEM topic (`opsLogTopicForCode`). A topic of its own needs a category, a template key for
  its name and a route. That is a contract change nobody has asked for yet.
- **OQ-TB-71 — one notification per handed-off conversation.** `support.handoff_required` is
  deduplicated per conversation, so a busy tenant under `AUTO_REPLY_SAFE` may see many inbox
  rows. Whether support wants a per-tenant digest instead is a Product Owner call.
- **OQ-TB-72 — analytics are read under `support_ai.configure`.** A support lead without
  configuration rights cannot see handoff or draft counts. A narrower read key (or per-section
  visibility) would be a permission, so a contract change.
- **OQ-TB-73 — what counts as an answer for «منتظر پاسخ از».** Only a delivered reply counts:
  a person's message (the owner's phone, an operator's or an Assist send once delivered) or a
  delivered automatic reply. An away message (`OFFLINE`) and a pending send do not. Whether an
  away message should stop the clock is open. Decided in PR #205's review (S1): a reply is
  dated by Telegram's own `date` for it, the clock every customer message carries, and the
  comparison is made on whole seconds — a customer message in the reply's own second counts
  as unanswered.
- **OQ-TB-74 — analytics count jobs and runs by when they were created.** A job created just
  before the window and finished inside it is counted in the earlier period. Counting by
  outcome time would need an indexed resolution stamp on `support_ai_jobs`.
- **OQ-TB-75 — the analytics page offers presets only.** The API accepts `CUSTOM` with local
  dates, as the business reports do, capped at 366 days — the longest preset's span — because
  the latency percentiles sort every run in the window (PR #205 review, N5); the page does not
  draw the date fields yet.
- **OQ-TB-76 — the manual acceptance has not been run.** `docs/support-agent/acceptance-pack.md`
  is written and unrun. `OQ-TB-02`, `-03`, `-05`, `-19`, `-20`, `-22`, `-32` and `-47` are
  settled only by running it.
- **OQ-SAI2-01 — CLOSED by the PR #236 review (N2): `finishAuto` now records the cited titles.**
  Kept for the record: an automatic decision did not record the knowledge it cited (A8). The
  knowledge query reads "the titles cited before" from `support_ai_jobs.knowledge_labels`, which
  only Assist drafts fill; `finishAuto` stores `fact_refs` alone, and a `K…` alias is positional
  per build, so it cannot be resolved later. An automatic decision still contributes its intent
  and topic. Recording the titles belongs to the automatic reply's finish path.
- **OQ-SAI2-02 — the knowledge match is lexical (A8).** No embeddings, by decision: an article is
  found only when its title, tags or body share a (folded, lightly stemmed) word with the query.
  A synonym the article does not use («کانکت» for «اتصال») is found only if a tag says it. Whether
  real conversations need more than tags is settled by running the eval corpus against a real
  model (`docs/support-agent/sai-eval.md`), not by guessing.
- **OQ-SAI2-03 — an image resolution option for Anthropic (A9).** OpenAI's `image_url.detail` is
  documented (`low`/`high`/`auto`) and A9 sends `high`. The Anthropic Messages reference the
  adapter was audited against documents no such field for an image block, so none is sent. If the
  current reference documents one, it is added with a fixture from a real call — never guessed.
- **OQ-SAI2-04 — four images against the real request-size limits (A9).** Four images are bounded
  to 15 MiB decoded together (about 20 MB of base64). That this is inside each provider's
  request-size limit is the provider's documentation, not yet a real call; acceptance step S2
  records it. Z.AI is blind and unaffected.

## OQ-A4 — tutorial video and guide in one message (pre-support item A4)

- **OQ-A4-01 — an UNKNOWN or RATE_LIMITED tutorial video raises no operator signal.** When the
  client app's captioned video gets no definite answer (a timeout or 5xx) or a 429, the guide
  is not re-sent as text: it may already have arrived as the caption. Nothing opens an
  operational condition either. `sendFile` never opens the send-failure condition, the same as
  for a receipt review reply sent as a file. The customer sees nothing or the video, and can tap
  the app again. Whether this lane should count toward the bot's send-failure signal is open
  (`docs/pre-support/a4a-falsification.md`).

## OQ-P2-ICON — premium icons on bot buttons (Phase 2 UX wave, Item 3)

**Superseded decision, recorded.** The owner's 2026-10-02 order retired the main-menu button
icon («آیکون دکمه»; `docs/round-t-button-builder-audit.md` §16). The owner's master prompt of
2026-10-05, Item 3, asks for premium emoji on bot buttons, and the PO confirmed that it LIFTS
the retirement. Since this branch the icon is drawn again (§16.4). `OQ-T-API-02`, `OQ-T-API-05`
and `OQ-T-4` are live again and apply to inline buttons too.

- **OQ-P2-ICON-01: real-bot acceptance owed (UNKNOWN, not guessed).** `core.telegram.org`
  answers 403 through this sandbox's proxy. The only evidence for
  `InlineKeyboardButton.icon_custom_emoji_id` (and for `KeyboardButton.icon_custom_emoji_id`
  beyond the owner's round-T confirmation) is the published type package `@grammyjs/types`
  (`markup.d.ts`). It describes the field as "Unique identifier of the custom emoji shown before
  the text of the button", usable by bots that bought additional usernames on Fragment, or in
  private, group and supergroup chats when the bot's owner has Telegram Premium. The
  following are NOT verified:
  - that a real client draws the icon on an inline button;
  - the exact refusal an ineligible bot gets for it (the same open point as `OQ-T-API-05`);
  - whether a tap on an iconed inline button behaves the same as on a plain one.

  The tests use a stub and the repository's fake, which can only agree with this code. **Owed:**
  one eligible bot and one ineligible bot, each sending an iconed reply keyboard and an iconed
  inline keyboard, then a tap on each. This extends R-ACC-1..3.

- **OQ-P2-ICON-02: decided.** The two kinds of button take their icon from different sources.
  - The main menu keeps round T's model: an appearance SLOT (`iconSlot`), resolved to the
    tenant's custom emoji per sending bot. There is no schema change, and rollback is safe.
  - An inline button stores a raw Telegram custom emoji id (`bot.inline_button_icons`), as
    the PO instructed.

  Both are validated by `customEmojiIdSchema` (digits only, 1..32), and both are gated by the
  same per-bot eligibility (`isCustomEmojiEligible`, a recorded `SENT`).

- **OQ-P2-ICON-03: decided, documented as a limitation.** Telegram allows ONE icon per button,
  shown BEFORE the text, and button text carries no entities. So:
  - a premium emoji cannot be placed inside or after a label;
  - a `{icon:slot}` marker typed into a button's label template is still drawn as its plain
    fallback emoji (`telegram-customer-messenger.ts`, `labelText`).
- **OQ-P2-ICON-04: deferred.** Operator reordering of INLINE («شیشه‌ای») keyboards is out of
  scope for this PR, by PO decision. Every inline keyboard is a contextual screen whose rows are
  a product decision (pagination, back and confirm buttons, and conditional buttons). A
  generic inline layout system is not built. The PO must name the screens that should become
  orderable. The Item 1 main-menu builder (round T) already covers the reply keyboard.
- **OQ-P2-ICON-05: decided, recorded.** A layout published BEFORE 2026-10-02 with icons, and
  never published since, draws those icons again after this upgrade. The retiring release never
  rewrote stored rows, by design (expand/contract). Rolling back to the retiring release hides
  every icon again and makes no layout unreadable.
  Two more consequences (review N3 of PR #215):
  - A DRAFT saved between 2026-10-02 and this upgrade was canonicalised by the retiring release,
    so it carries `iconSlot: null` for every button. If the published layout still carries
    pre-retirement icons, the builder shows a pending icon REMOVAL the operator did not make;
    publishing that draft removes them. The publish diff lists it as «آیکون تغییر می‌کند».
  - Icons published on THIS release are lost if the installation is rolled back and the
    operator publishes again on the retiring release: its normalisation writes null. A rollback
    alone (no new publish) only hides them; rolling forward again draws them.

## OQ-P2-CAT — category decorations (Phase 2 UX wave, Item 2)

- **OQ-P2-CAT-01: decided, documented as a limitation; PO confirmation invited.** The owner's
  Item 2 asks for a premium emoji BEFORE and AFTER a category's name. A category's only
  customer surface is its INLINE button, and Telegram allows one premium icon per button, before
  the text, with no entities in the text (`OQ-P2-ICON-03`). So `bot.category_icons.before` is
  the button's premium icon, and `after` is an ORDINARY Unicode emoji appended to the name (the
  closest correct representation; never rendered or labelled as premium). If the PO wants
  something else for "after" (for example nothing at all rather than a plain emoji), it is a
  one-field change. `docs/phase2/category-icons.md`.
- **OQ-P2-CAT-02: decided.** A category's own `before` takes precedence over the generic
  `catalog.category` icon of `bot.inline_button_icons` (Item 3), the same precedence a
  category's own colour has over the generic style. The real-bot acceptance of the inline icon
  is `OQ-P2-ICON-01`, which covers this button too.

## OQ-QR-TEMPLATE — the QR on a background (Phase 2 UX wave, Item 4)

- **OQ-QR-TEMPLATE-01: OPEN — real-Telegram acceptance of the downscale rule.** The module
  minimum (4 px) is measured after Telegram scales a photo to at most 1280 px on its longest
  side (`QR_TELEGRAM_PHOTO_MAX_SIDE`, `qrEffectiveModulePx`). The 1280 figure is the size of
  the largest `PhotoSize` as commonly observed from the Bot API; it was NOT measured from this
  sandbox (`core.telegram.org` and the Bot API are unreachable here), and whether every client
  shows that size, or a smaller one, is not known. The acceptance, still to run: send a
  composed 2048 px QR photo with `sendPhoto` through a real bot, read the largest size back
  with `getFile`, decode it with `jsqr` and compare it with the link; repeat at the minimum
  module the rule allows (7 px on 2048 px). Until then nothing here claims that a templated QR
  scans on every client — only that the rule's arithmetic and the composed upload decode.
- **OQ-QR-TEMPLATE-02: decided by this release, open to the PO.** The background is PNG only
  (no JPEG decoder dependency), and no built-in branded default ships: the default remains the
  plain QR. See `docs/phase2/item4-qr-template.md`.

## OQ-LC — «آخرین زمان اتصال»: what each panel actually reports (program item C1)

- **OQ-LC-01 — 3X-UI v3.7.0: `lastOnline` on `clients/traffic/:email`. OPEN; the adapter
  reads nothing (UNSUPPORTED, «در دسترس نیست»).** The evidence conflicts. The adapter used
  to state that v3.7.0's traffic record has no last-connection field; at the pinned commit
  `f727d04f6522bb94a8fb52e8352fdcafb51c11e1`, `internal/xray/client_traffic.go` declares
  `` LastOnline int64 `json:"lastOnline" … gorm:"default:0" example:"1735680000000"` ``, an
  example in epoch MILLISECONDS. Legacy MirzaBot reads `obj.lastOnline` as milliseconds
  with `0` = never, but from the v2.x `getClientTraffics` route, and an older MirzaBot read
  it as seconds. Nothing in this repository shows what WRITES the field in v3.7.0, in which
  unit, or that `GET panel/api/clients/traffic/:email` serves it. A unit misread by 1000
  is a fake time, so it is not read. **The check, against a disposable v3.7.0 panel
  (`docs/real-panel-acceptance.md`), in order:**
  1. create a client; `GET {base}/panel/api/clients/traffic/{email}` (Bearer token):
     record whether `obj.lastOnline` is PRESENT and that it is `0` before any use;
  2. connect a real xray client through that client's link, pass traffic, wait one stats
     cycle, and read again: record the value and the wall-clock UTC time of the read;
  3. decide the unit: `value / 1000` within a minute of the read's epoch seconds is
     MILLISECONDS; `value` itself within a minute is SECONDS; anything else, stop;
  4. disconnect, wait two cycles, read again: the value must NOT move (it is the last
     time seen, not "now").
     Only then: read `lastOnline` in `usageFromClient` (`0` → NEVER, the proven unit → AT,
     anything else → UNSUPPORTED), serve it from `tests/support/fake-3xui.ts` in the same
     commit (it already serves the source's field, default 0, through `setLastOnline`), add
     the case to `tests/acceptance/real-panel-sanaei.test.ts`, and replace the 3X-UI
     assertion in `tests/unit/provider-last-seen.test.ts` and
     `tests/integration/customer-ux-services.test.ts` (C1).
- **OQ-LC-02 — Marzban v0.8.4 and RickPanel: `online_at` on the real wire.**
  - **Marzban: read; source-evidenced; A9 NOT RUN.** At tag `v0.8.4`:
    `app/models/user.py` (`online_at: Optional[datetime]`), `app/db/models.py` (a nullable
    `DateTime` column) and `app/jobs/record_usages.py` (`online_at=datetime.utcnow()`): naive
    UTC, `null` before first use. Marzban A9 checks presence, `null` on a fresh account,
    and the naive SHAPE on a used one; its only zone check is that the value is not more
    than five minutes after now. It does NOT prove the zone the way a wall-clock window
    would.
  - **RickPanel single-account interpretation settled for the tested installation
    on 2026-12-15.** The owner approved the controlled read-only diagnostic against
    two owner-managed accounts as evidence for enabling the reader. The supplied
    `rickpanel-last-seen-evidence.json` records 1 login, 40 HTTP 200 account reads,
    and 0 grouped requests. FRESH returned explicit null on all 24 reads. ACTIVE
    returned naive ISO with six fractional digits, 11–55 seconds behind the observer
    during traffic when read as UTC and over three hours behind when interpreted as
    Tehran time. There were four traffic increases during ACTIVE and none in eight IDLE
    reads. The diagnostic summary records five distinct ACTIVE values, no backward
    movement and one IDLE value. The sanitized samples contain rounded read deltas.
    A subscription timestamp appeared on FRESH during IDLE and remained through SUB_FETCH, while
    `online_at` stayed null. The diagnostic result is `PASS_CANDIDATE`.
  - **Formal RickPanel A9: NOT RUN and required before deploying this feature.**
    Run the acceptance suite on a disposable panel. It verifies explicit null on a
    fresh account and a UTC wall-clock window on an account passing traffic during
    the test. The diagnostic covers one installation and does not establish a
    version-wide guarantee. The grouped-list response contract remains unverified.
    Existing grouped reads can store a valid optional timestamp. Grouped null has
    no confirmed meaning and never establishes NEVER.
  - Both readers refuse a value that is not an ISO date-time, and the service repository
    refuses a time more than five minutes after the Clock's read time
    (`boundedLastSeen`). Either refusal stores nothing, so the card keeps the LAST KNOWN
    value. If a panel spells it differently, correct `readLastSeen` AND the fake in one
    commit.

## OQ-E — payments roadmap E1–E6 (2026-10-07)

- **OQ-E6-01 — one label for the tracking code.** The invoice labels the payment's code
  «شناسه فاکتور» (the owner's invoice layout) while every later message labels the same
  `payments.reference` «کد پیگیری پرداخت». Unifying the label is the owner's copy decision
  (`docs/payments-under-review-ux.md` §6). Also: `bot.payment.expired` now quotes the code
  of a closed payment, while `bot.payment.cancelled` says the old code is no longer valid; the
  owner may want the expiry copy to say the code is for support only (review of PR #243).
- **OQ-E2-01 — late or partial money on an ended attempt has no work-queue exit.** It is kept
  out of `NEEDS_ACTION` (which must drain) and visible in its own facets until `OQ-WP11A-03`
  decides between "credit by hand" and "nothing"; a domain resolution, if decided, joins the
  queue with its exit.
- **OQ-E4-01 — merchant net.** No provider adapter records what a provider kept; the money
  card names merchant net as not recorded. A merchant-net line needs the provider's own
  settlement report read as evidence, per provider, with its own acceptance
  (`docs/payment-fees-fx.md` §5).
- **OQ-E3-01 — provider refunds and wallet withdrawals.** Neither exists as a domain
  operation; the refund ledger names the refusal and no control is offered. The domain
  requirements are in `docs/refund-audit.md` §2.

## OQ-TG-06 — a network error that certainly sent nothing is still filed UNKNOWN

Status: OPEN, deliberately conservative (roadmap D1, `docs/telegram-robustness-audit.md`).

`telegramCall` files every thrown `fetch` as `telegram.unreachable`, which every customer
lane reads as UNKNOWN and never re-sends. Some of those certainly sent nothing — a DNS
failure, a refused connection before the TLS handshake — and re-sending them would be safe;
others (a reset after the body was written, the abort timer) may have been delivered. The
code does not split them because undici reports the difference through `error.cause.code`
values that are not a documented contract, and filing a delivered message as "not sent" is
the one mistake that duplicates a customer message. **Decide** whether to add a fourth code
(`telegram.not_sent`, retryable) for an allow-list of pre-connect causes, with a real-network
acceptance proving each cause, before any lane treats it as safe to repeat.

## OQ-TG-07 — is every Bot API 404 a token problem?

Status: OPEN, decided provisionally (PR #238 review N6, `docs/telegram-robustness-audit.md`).

The customer messenger now names a 404 `TOKEN_REJECTED`, beside the 401. Evidence for it:
the Bot API answers `/bot<token>/<method>` with 404 "Not Found" when the path is not a bot it
knows (a malformed token) and for an unknown method; every method the messenger calls exists,
so the second cannot occur from it, and the broadcast lane already reads 401 and 404 alike
as `BOT_UNAVAILABLE`. Not evidenced: whether Telegram ever answers 404 for anything else on a
valid token (it is not documented either way). If a real run shows a 404 that is not about
the token, narrow the messenger back to 401 and record the sentence Telegram used.

## OQ-CB-01 — which Bot API answers on a forward or copy are about the SOURCE chat?

Status: OPEN (roadmap C1, D2-F1; PR #245 review m6; `docs/campaign-broadcast-readiness.md`).

On a `forwardMessage`/`copyMessage` the broadcast transport now reads `Bad Request: chat not
found` and `PEER_ID_INVALID` as a refusal (FAILED, re-queueable) instead of the recipient's
unreachability. That fix rests on this repository's own reading of Telegram's descriptions,
not on a real run. Two things are unproven and are NOT guessed:

- A source the recipient's bot cannot reach may be answered with a **403** instead (for
  example `Forbidden: bot is not a member of the channel chat`, or `CHANNEL_PRIVATE`). The
  transport still files every 403 as UNREACHABLE, which is final, so such a source would again
  mark every recipient of that bot unreachable.
- A genuine recipient "chat not found" on a sourced send is now FAILED, and stays FAILED
  through every operator "retry failed" (harmless: a 400 delivered nothing, and the stamp
  re-reads the opt-out each time, but those rows never clear).

**Decide** after manual acceptance step 10 (`docs/campaign-broadcast-readiness.md`): copy a
post from a channel the second bot is not in, record the exact status and description
Telegram answers, and narrow or widen the sourced-send rule to exactly those answers in the
same commit that records them.

## OQ-FIX06 — the inquiry schedule's numbers against limits nobody documented (FIX-06, 2026-10-10)

Status: OPEN. `domain/inquiry-schedule.ts` gives each provider its own inquiry schedule. Only
one provider's limit is documented, so only one schedule was made faster on its strength:

- **TONPAYS** — documented 60 create/inquiry requests a minute
  (`TONPAYS_DOCUMENTED_REQUESTS_PER_MINUTE`). Asked every 10 s for the first two minutes, then
  30 s / 60 s / 120 s, capped at the old 300 s, inside the unchanged budget of 40 inquiries a
  minute per tenant, of which scheduled asks may take 30 (a quarter is kept for hinted rows).
- **TONPAYS_TELEGRAM** — limit UNDOCUMENTED (`OQ-TPTG-10`). Its review cadence now asks every
  30 s for the first ten minutes after an acknowledgement. That is NOT a guess at the limit:
  the route's existing conservative budget (15 inquiries a minute per tenant, 12 for scheduled
  asks) still bounds every minute; the cadence only spends it sooner on a fresh review. If the
  real limit proves lower than 15 a minute, lower the BUDGET, not the cadence. Before a
  receipt, the route keeps the original schedule (20, 40, 80, 160, 300 s).
- **CENTRALPAY** — limit UNDOCUMENTED (`OQ-CP-05`). Kept on the original schedule; its fast
  path is the browser return, routed by Caddy since batch 2026-10-10. Decide a faster
  schedule only once the limit is known.
- **NOWPAYMENTS** — limit unpublished (`OQ-NP-04`). Kept on the original schedule; chain
  confirmations take minutes and the verified IPN is the fast path.

None of the providers' inquiry answers carries a `Retry-After` this installation reads; a rate
limit on an inquiry backs the row off at least 60 s (unchanged). **Decide** with the real
provider (`OQ-WP10-01`): record each limit and whether it is per key, per account or per IP,
and set the budgets from it in the same commit.

## OQ-R4-A4 — the previous bot's per-user rules acceptance (`user.roll_Status`)

Round 4 A4 carries the previous bot's rules acceptance onto imported customers
(`customers.legacy_terms_accepted_at`). The research corpus records the per-user field
«وضعیت تایید قانون» but not its column; the column name is taken from the public source the
importer already cites (`mahdiMGF2/botmirzapanel` @ 92c0ed06: `table.php` creates
`user.roll_Status bool NOT NULL`; `index.php` gates on `$user['roll_Status'] == 0` and writes
`true` on acceptance). Read through its own OPTIONAL read set (`user-terms` v1, outside the
frozen v1 fingerprint): a source without the column carries nobody as accepted, and those
customers are asked once. **Open:** confirm against the real `.nxpkg` (`source/catalog.json`
lists `user.roll_Status`, and the `terms-backfill` digest prints `rollStatusColumn: yes`)
before running the backfill on the imported installation. Values treated as accepted: `1`
and `true` (a MySQL `bool` and a dump of one); anything else is not.

## OQ-R4-A5 — a temporary anti-spam block

Round 4 A5 asks for the unblock message "when a temporary spam block expires". This codebase
has no temporary block: anti-spam blocks are permanent until an operator unblocks
(`CustomerService.blockForSpam`, no expiry column). The unblock message is therefore sent on
every operator unblock — a spam block's included. If the owner wants spam blocks to expire,
that is a new rule (a column, a sweep) and the sweep's unblock would emit the same
`CustomerUnblocked` event and be told the same way.

## OQ-R4F — Telegram rich messages (R4 PR-F, 2026-10-19)

Status: OPEN. `docs/r4-telegram-rich-audit.md` §1 verified the Bot API 10.3 reference from
verbatim copies (`core.telegram.org` is refused by the build's egress proxy). What the
reference does NOT say is listed here and was not guessed; each one is decided by a real-bot
acceptance with `rich_messages` on for a test tenant.

- **OQ-R4F-01 — old clients.** How a client that predates rich messages renders one is not
  documented. The fallback catches a REFUSAL only; a message Telegram accepted and an old client
  draws badly cannot be detected. Decide by opening a rich screen on the oldest client the
  owner's customers use.
- **OQ-R4F-02 — converting an existing message.** `editMessageText` edits "text, rich and game
  messages"; whether it turns a TEXT message into a rich one (and a rich one back into text) is
  not stated. A refused edit falls back to the ordinary edit, and an ordinary edit refused on a
  rich message is `NOT_EDITABLE`, after which the caller sends anew — but each refused rich edit
  also writes the hourly `telegram.rich_message_refused` row, so switching the flag on may log
  one ERROR per bot per hour while old screens are edited.
- **OQ-R4F-03 — premium emoji inside rich messages.** The Premium rule is documented for
  messages (9.4 changelog) and for `icon_custom_emoji_id`; nothing says how a
  `RichTextCustomEmoji` from a non-Premium bot is treated — refused, or drawn as its
  `alternative_text`. A refusal falls back; a silent plain render cannot be detected.
- **OQ-R4F-04 — the rich HTML / Markdown dialect.** `InputRichMessage.html` points at "rich
  message formatting options", which neither copy carries. The builder sends `blocks` only.
- **OQ-R4F-05 — size limits.** No limit on blocks, table cells or characters of a rich message
  is stated. Only screens that fit one ordinary message (4096 units) are sent rich.
- **OQ-R4F-06 — the `date_time` format.** Dates go with an EMPTY format ("displayed as-is; the
  user can still receive the underlying date in their local format"), so the tenant's own
  calendar text is kept. Which calendar a Persian-locale client uses for `D`/`d` is not
  documented; the owner may choose a visible local format once it is seen on a real client.
- **OQ-R4F-07 — `DisabledButton` cannot explain itself.** The reference: "a disabled button which
  does nothing". The spec asks that pressing one explains why. Not built; the owner chooses
  between a greyed button that says nothing and today's button that explains on press.
- **OQ-R4F-08 — streaming drafts for the AI support assistant.** `sendMessageDraft` /
  `sendRichMessageDraft` address a private `chat_id` and take no `business_connection_id`; the
  assistant answers inside Telegram Business chats, and its provider port returns one complete
  answer. Not built. Decide whether drafts are wanted for a bot-chat assistant that does not
  exist yet, or whether a later Bot API gives drafts a business connection.
- **OQ-R4F-09 — the callback's `message`.** A rich button's tap is "sent in a callback query",
  so routing by `data` is identical; `CallbackQuery`'s description still speaks of "a callback
  button in an inline keyboard". Whether `message` is present (the edit-in-place target) is
  checked at acceptance: the runtime treats a callback without one exactly as it treats any
  such callback today, and nothing in this PR changes that path.
- **OQ-R4F-10 — the source itself.** Re-read `core.telegram.org/bots/api` and the changelog
  directly when egress allows, and correct `docs/r4-telegram-rich-audit.md` §1 in the commit that
  does.

## TetraPay (Round 6 item 6)

The published API documentation (`https://tetra98.com/docs`, v1) answers the shape of every call,
header, status, error code and the signature formula; what follows is only what it does NOT say
(`docs/tetrapay-gateway-audit.md` §6).

- **OQ-TP-01 — live acceptance with real credentials; no sandbox.** UNRESOLVED. The
  documentation names no sandbox. Owed on staging with a real merchant: the API key set, one
  10,000-Toman top-up paid, the customer returning through the bot's `tp-` start link, the
  wallet rising by exactly 10,000 and the operations-log line naming «تتراپی» and the method.
  Record any real shape that differs from the documentation and correct the fake server in
  `tests/integration/tetrapay-gateway.test.ts` in the same commit. Until then the route ships
  `DISABLED` and is not claimed as accepted.
- **OQ-TP-02 — the fixed lifetime of a payment link.** The documentation says only that
  `expires_at` comes with the create answer (the example is under ten minutes) and that a link
  then becomes `expired`. Nexa's own attempt deadline is 70 minutes like every inquiry route; a
  link the provider expired earlier is closed by the verify answering `expired`.
- **OQ-TP-03 — the fee percentage.** `payable_amount` is the order plus the payer's share of
  TetraPay's fee, but the percentage is not documented. Nexa compares `amount` (never
  `payable_amount`) with what it asked for, credits only its own recorded principal, and shows the
  customer Nexa's own fee, not TetraPay's.
- **OQ-TP-04 — a payment made after the link expired.** The documentation says an expired link
  sends no webhook and does not say whether the payer's money can still arrive. If a verify ever
  answers `paid` after Nexa's deadline, the route's late-credit switch
  (`payments.late_credit.tetrapay_enabled`, OFF by default) decides: ON credits the wallet once,
  OFF records a late completion for an operator.
- **OQ-TP-05 — the operator's webhook registration.** Nexa does not send `webhook_url`
  (the documentation accepts it only when a webhook key exists in the panel). The operator pastes
  the page's webhook URL and the `whsec_` secret into TetraPay's panel; a webhook with no secret
  stored is accepted as an unauthenticated hint that only brings a verify forward.

## Round 6 PR-3 — TonPays Telegram: cancel, refund, remainder (`docs/tonpays-telegram-gateway-audit.md` §19)

Everything the TonPays API document (custom Telegram section, pages 13-20) states was built to
it and is NOT listed here: the endpoints, the inquiry's `need_action_kind`, `remaining_*`,
`refund_amount`, `refund_pending`, `reject_reasons` fields, the eight statuses, the refund body
(`invoice_id`, `card_number`, `card_holder`, no amount), the remainder receipt going to
`remaining_invoice_id` and answering `processing` on that invoice, and the 24 error codes. What
the document does not say is below; each is read defensively (unknown is "no information",
never an approval) until the real-provider acceptance (`OQ-WP10-01`) answers it.

- **OQ-TPTG-21 — the shape of a `reject_reasons` element.** The document's examples show only
  `[]`. Nexa reads an array of strings, an array of objects with a `message`/`text`/`reason`/
  `code` string, or one string; anything else is no reason. The reasons are shown to the customer
  as TonPays worded them (sanitised, at most ten of two hundred characters). Whether they are
  Persian text or machine codes, and so whether a Persian mapping table is needed, is unknown.
  The payment history therefore carries only token-shaped reasons (it holds no free text).
- **OQ-TPTG-22 — the success body of `/cancel`.** The document gives the request and no
  response. A 2xx with any JSON body is read as "cancelled"; a 2xx with an empty or non-JSON
  body is `UNKNOWN` (never sent again), and the next inquiry — `canceled` — closes the payment.
  If the real provider answers 204, the cancel will show as a lost answer until that inquiry.
- **OQ-TPTG-23 — the unit of `remaining_amount` and `refund_amount`.** The document's example
  (`request_amount` 50000, `remaining_amount` 12000) is consistent with Toman, the unit of
  `amount`; they are shown as Toman and never used by settlement, credit or refund.
- **OQ-TPTG-24 — what happens to an under- or overpaid invoice after Nexa's own deadline.**
  Nexa offers the remainder receipt and the refund card until the payment's settlement deadline
  (the review deadline once a receipt was acknowledged, else the 70 minutes); an approval after
  it is `LATE_COMPLETION` and settles nothing, as before. Whether TonPays refunds or expires an
  overpaid or short invoice on its own, and when it expires an unpaid `pending` one (which
  decides whether a new top-up can ever hit `BUYER_HAS_PENDING_INVOICE` for an invoice Nexa has
  already given up on), is unknown.
- **OQ-TPTG-25 — whether a remainder receipt's acknowledgement should extend the review
  window.** It does not: `recordProviderReview` is write-once, so the deadline stays the first
  acknowledgement's plus 24 hours. The conservative reading; a longer window is the owner's call.
- **OQ-TPTG-26 — which holder names the provider accepts.** The example is Latin ("Ali
  Rezaei"); Nexa accepts letters and spaces in any script (three to sixty-four characters) and
  the provider's `INVALID_REFUND_HOLDER` is shown if it disagrees. The example card
  `6037991234567890` fails Luhn, so no checksum is applied locally.

## Rialit (Round 9 item C4, `docs/rialit-gateway-audit.md`)

The owner-provided Rialit API doc (version 1) answers the shape of every call, status, event and
error text; what follows is only what it does not settle.

- **OQ-RL-01 — live acceptance with real credentials; no sandbox.** UNRESOLVED. Owed on staging
  with a real merchant: the API key set, the payer fee in Rialit's dashboard at zero while Nexa's
  fee is set (or the reverse), one 50,000-Toman top-up paid on the page, the wallet rising by
  exactly the principal, the dashboard's test webhook answered 2xx. Any real shape that differs
  from the document corrects the fake in `tests/integration/rialit-gateway.test.ts` in the same
  commit. Until then the route ships `DISABLED` and is not claimed as accepted.
- **OQ-RL-02 — the webhook sender addresses.** The document says to accept webhooks only from the
  addresses its dashboard shows; they are not published, and Nexa has no per-route client-address
  filter. None is enforced: a forged webhook can only bring a rate-limited status read forward. A
  follow-up setting (a CIDR list per route, read against `request.ip` behind `TRUSTED_PROXY_IPS`)
  is the owner's call.
- **OQ-RL-03 — whether a 5xx or a timeout on `POST /send` can have created a payment, and whether
  the documented "same body is safe" holds.** Nexa never re-sends a lost create (CREATE_UNKNOWN,
  reconciled by READ). If the real provider proves the idempotency, an operator-driven re-send of
  the identical body could become the READ that resolves an UNKNOWN; not built.
- **OQ-RL-04 — whether `expired` / `cancelled` really turn `paid`, and how late.** Read as OPEN
  (Nexa's 70-minute deadline closes the attempt); a later `paid` is a late completion, credited only
  with `payments.late_credit.rialit_enabled` (OFF). The document's "stop polling after one day" is
  longer than the default late-credit window (48 h is the window for asking; polling past the
  attempt is bounded by it).
- **OQ-RL-05 — a Mini App (`web_app`) pay button.** The document recommends it; the bot has no
  `web_app` button kind yet (the Mini App is Round 9 C5). v1 uses a URL button.
- **OQ-RL-06 — whether Rialit's payer fee can be forced to zero per payment.** It is a merchant
  setting only. The one-fee rule refuses a create where both Nexa and Rialit charge; whether the
  owner prefers Nexa's fee or Rialit's is a configuration choice, not a code one.

## Round 9 C1 — TonPays Telegram under/overpayment (`docs/tonpays-telegram-gateway-audit.md` §20)

- **OQ-TPTG-27 — `status: need_action` with a `need_action_kind`.** The current document names
  `action_required_less` / `_more` for an under/overpayment and lists `need_action_kind` as a field;
  what `need_action` (the older transcription's status) with `need_action_kind: less|more` would
  mean is not said. Nexa reads it as an OPEN status with NO next step (no remainder, no refund
  card, no announcement); the operator sees the raw status on the payment. A kind that contradicts
  an `action_required_*` status keeps the step and drops its details. If the real provider sends
  `need_action` + kind for an underpayment, the owner decides whether to read it as the same step.
- **OQ-TPTG-28 — what `credit_amount` is.** The webhook's `credit_amount` is not in the inquiry's
  answer, so no inquiry confirms it; whether it is the principal, the payable, the amount after the
  provider's fee, or what was actually transferred is undocumented. Nexa never credits it (lead
  decision, round 9): it is shown, and flagged to the operator when it is neither the principal nor
  the invoiced amount. Crediting by it would need the owner's decision AND an inquiry that reports it.
- **OQ-TPTG-29 — the provider's own handling of an invoice Nexa expired and cancelled.** Nexa asks
  `/cancel` once when its deadline expires a `pending` attempt; a customer who transferred but never
  sent the receipt before the deadline has money on the card and no invoice. That case was already
  stranded before (Nexa's receipt window had closed); it needs an operator either way.
- **OQ-TPTG-30 — what `/cancel` answers for an invoice that is already cancelled** (Round 11 A8).
  A customer may now ask again after a cancel whose answer was lost, so the second request may
  reach an invoice the first one did cancel. The document gives no response for that case. Nexa
  reads a 2xx as cancelled (as for any cancel) and `NOT_PENDING` / any refusal as a refusal only;
  the inquiry brought forward then says `canceled` and closes the payment, and the customer's next
  tap says «فاکتور قبلاً لغو شده». If TonPays has a distinct code for it, it can be mapped then.

## Round 10 D4 — gift cards (wallet top-up codes)

Each is a default that moves no money; the owner decides whether to change it.

- **OQ-GC-01 — re-exporting a batch's codes after 24 hours.** The codes are stored only as
  tenant-salted hashes; the plaintext is sealed (`gift_card.batch_export`) for 24 hours so the
  operator can download the CSV, then purged by the worker's sweep. After that the codes cannot be
  shown again — a lost file means disabling the batch and minting another. A longer window, or a
  permanently sealed copy, is possible but weakens "stored hashed"; the owner decides.
- **OQ-GC-02 — a batch minted in another currency than the wallet's.** A batch is minted in
  `sales.currency`; if that setting changes later, a code of the old currency is REFUSED at
  redemption (the one rejection sentence; the attempt row records `CURRENCY_MISMATCH`), never
  converted — no rate exists to convert it at. Whether such codes should convert, and at what rate,
  is the owner's call.
- **OQ-GC-03 — sold or promotional.** A redeemed card is a `GIFT_CARD_REDEMPTION` credit, reported
  in its own wallet group (`GIFT_CARD`) and never as revenue or a top-up. If batches are SOLD for
  money outside Nexa, the sale is not in Nexa's revenue either; the owner decides whether reports
  should treat redemptions as prepaid revenue.
- **OQ-GC-04 — the limits.** 5000 codes per batch, 5 refused codes per customer per rolling hour,
  an expiry between one hour and five years, `gift_cards.create`/`.export` CRITICAL and
  `gift_cards.view` MEDIUM (owner role only by default): defaults pending the owner's review.

## Round 10 D3 — the personal discount («تخفیف شخصی»)

Built to the owner's spec behind `personal_discount` (OFF): a whole percent 0–100 per customer,
set on the customer's page (`users.discount.edit`, owner role only), applied by the pricing engine
to NEW_SERVICE and RENEW, never to a top-up. Stacking is `LARGER_SINGLE_WINS`: the ordinary quote
(reseller price, codes, automatic rules — unchanged) against list − percent; the strictly lower
total wins, a tie keeps the ordinary quote, never combined; the decision is frozen on the order's
quote. What it does not settle:

- **OQ-R10-D3-01 — 100 % gives a one-unit total, not zero.** A 100 % personal discount is floored
  at one minor unit payable, exactly as a 100 % discount code is (`clampDiscount`, Payment File 02
  §14 D4): there is no zero-total payment (`payments_amount_check amount > 0`). The owner decides
  whether to cap the percent at 99, or to build a free-settlement path for fully discounted orders.
- **OQ-R10-D3-02 — which purposes.** Applied to purchases and renewals only. Add-ons (traffic,
  time, devices), a custom service and a paid location change are left at their ordinary price by
  default; widening `PERSONAL_DISCOUNT_PURPOSES` is a contract change the owner decides.
- **OQ-R10-D3-03 — a typed code that loses to the personal discount.** The customer is told the one
  sentence every code refusal gets (the reason is an oracle); saying "your personal discount is
  larger" would reveal the code is valid. The owner may prefer an explicit sentence.
- **OQ-R10-D3-04 — reporting.** Personal discounts are counted in `orders.discount` with every
  other discount; a per-source split (personal vs code vs automatic) needs a reporting change.
- **OQ-R10-D3-05 — a quote the personal discount LOST.** Confirmation re-decides a personal
  discount only when it was APPLIED (flag still on, percent unchanged, else
  `DISCOUNT_NO_LONGER_VALID`). A quote where it lost is the ordinary price and is honoured even if
  the percent rose since; the customer may start again to be priced at the new percent.
- **OQ-R10-D3-06 — the legacy per-user discount (UBR-004).** The Mirza per-user percent kept in
  `resellers.source_detail` is not imported into the new column; whether to backfill it (silently,
  no customer message) is the owner's call.

## Round 11 A9 — price lists show the personal discount

Owner bug: with `personal_discount` on and a percent set, every price list still showed the
undiscounted price. Fixed by pricing each listed line through `PricingService.
personalListPrices` — the same facts and the same `quoteWith` composition `PricingService.price`
ends in — so a listed personal price IS the invoice's (bot plan list, renewal menu, package
lists; mini app store and service offers). Each decided the way that moves no money:

- **OQ-R11-A9-01 — packages are listed at their own price.** The owner listed «extra traffic /
  extra time» among the lists that must show the discount, but R10 D3 applies the personal
  discount to purchases and renewals only (`PERSONAL_DISCOUNT_PURPOSES`, OQ-R10-D3-02), so the
  invoice of a package is undiscounted. A list that showed a discount the invoice does not
  charge would break the rule this fix exists for, so the package lists ask the same boundary
  and are unchanged. Widening the purposes (a contract change the owner decides) makes them
  follow with no further change. Extra users and a paid location change are likewise outside
  the purposes and are not routed through it.
- **OQ-R11-A9-02 — a Telegram button cannot carry `<s>`.** Every bot price list is an inline
  keyboard, and the Bot API takes a button's text as plain text (no `parse_mode`, no entities).
  The old price on a button is therefore struck with U+0336 (`strikeThroughText`); the rich plan
  table (rich messages on) uses a real `strikethrough`. Some Telegram clients draw U+0336 less
  cleanly over Persian text; the owner may prefer the old price without a strike there.
  **Decided by the owner (R11 hotfix):** the U+0336 strike broke the right-to-left button —
  the combining marks split the figure into separate bidi runs («104,000 تومان 000,130 تومان
  تخفیف شخصی 20٪»). A discounted button now shows one price, the invoice's, its figure in a
  left-to-right isolate (`formatMoneyIsolated`), then «(20٪ تخفیف)»
  (`bot.pricing.personal_discount_button_suffix`): «20 گیگ 60 روزه — 104,000 تومان (20٪ تخفیف)».
  The struck price stays only where real formatting exists (the rich plan table, the
  pre-invoice, the mini app); `strikeThroughText` is removed.
- **OQ-R11-A9-03 — a list does not show automatic rules, as before.** A list has never shown an
  automatic promotion. When an automatic rule beats the personal discount, the list shows what
  it always showed and the invoice the rule's price; when the personal discount wins, the list
  shows the invoice's figure. Showing every automatic rule on every list is a separate change.
- **OQ-R11-A9-05 — a reseller's package list shows the package's own price.** Found by this
  round's test, and older than it: a rate tier's percent is taken off a package at checkout
  (`PricingService.price` applies the reseller layer to every purpose), but the package lists
  have never applied it, so a 20 % reseller is listed a 50 000 package and invoiced 40 000 — in
  the customer's favour. Left as it was (the brief: an undiscounted list shows what it showed);
  showing the reseller's package price is a one-line change through the same boundary, and the
  owner's call. `tests/integration/r11-personal-discount-listing.test.ts` pins it.
- **OQ-R11-A9-04 — digits.** The tag renders its percent in Latin digits («تخفیف شخصی 20٪»), as
  every customer-facing template and D3's pre-invoice line do; Persian digits would be a
  catalogue-wide decision.

## Round 10 D1 — automatic renewal (تمدید خودکار)

Each is decided the way that moves no money and sends no extra message; the owner may decide
otherwise.

- **OQ-R10-D1-01 — imported (Mirza) services.** Their renewal is a plan of their panel the
  customer chooses at the time (owner rule 2026-10-18), and nothing may choose one for them, so v1
  does not offer them «تمدید خودکار» (the switch is not drawn; the server refuses it with
  `commerce.auto_renew_not_available`; the sweep never selects them). To offer it, the owner
  decides which plan an imported service renews to automatically (the cheapest current plan? the
  one last bought? one the customer picks at opt-in?).
  **Owner decision (reseller panel phase, PR-5):** for a RESELLER only, an imported service may be
  renewed automatically when the reseller chooses, at opt-in, the plan to renew it into — from the
  plans their entitlement allows on that service's panel (the renewal offer's own list). The
  choice and its price ceiling are stored with the consent
  (`service_auto_renew_preferences.renew_product_id`, `consented_total_*`); the sweep renews into
  that plan, re-checking the reseller standing, the consent, the plan and the ceiling where the
  money moves. Without a chosen plan the switch stays unavailable, with the reason «برای روشن کردن،
  پلن تمدید را انتخاب کنید» (`reseller_web.auto_renew_plan_required`). An ordinary customer's
  imported services are still not offered auto-renew; a reseller suspended later is refused by the
  sweep (`REFUSED`, `NOT_RENEWABLE`).
- **OQ-R10-D1-02 — a renewal price above the consented total.** Lead decision: no renewal and ONE
  notice (`SERVICE_AUTO_RENEW_PRICE_CHANGED`); the consent stays on, so the next period is tried
  again at the then-current price, refused again if still higher, and told again (one notice per
  period). Whether a raised price should switch the consent off instead is the owner's call.
- **OQ-R10-D1-03 — the ordinary expiry reminders of an opted-in service.** Unchanged: a service
  that will be renewed automatically still gets the week/three-day/day reminders. Suppressing
  them would hide the deadline from a customer whose renewal then fails for a reason they could
  fix.
- **OQ-R10-D1-04 — a renewal the service itself refuses** (the product withdrawn, the panel unable
  or switched off for renewals, a tier that no longer grants it, a negative wallet). The period is
  `REFUSED (NOT_RENEWABLE)` with no extra customer message; the ordinary reminders still speak.
  Whether to tell the customer is open.
- **OQ-R10-D1-05 — a worker down past the deadline.** A period whose deadline passed before any
  pass renewed it is not renewed after the fact (the service lapses as it would have); the lead
  window (`auto_renew.lead_hours`, default 24 h) is what makes that unlikely.

## R10 C2 — the custom panel (Nexa's own bridge protocol, `docs/protocols/custom-panel.md`)

Defaults below are the readings that move no money and send no customer message.

- **OQ-C2-01 — adopt an account after a lost create by its binding (C2-b).** After a create
  whose answer was lost, the bridge can PROVE an account is this service's (`nexaRef`
  matches). Today the provisioner adopts only with a recorded 2xx create answer (WP15 G7), so
  the service waits UNRECONCILED for an operator, never refunded. Proposal: also adopt when
  the signed read shows the matching `nexaRef` (a `binding` field on the lookup outcome, a
  contract change, plus a provisioner change). **Not built; the owner decides.**
- **OQ-C2-02 — declare-after-acceptance.** The `custom` capabilities are declared on Nexa's
  own specification and a mock bridge, not a real one. Recommended: run §12 of the protocol
  document (Nexa's shipped adapter, env-configured URL and secret, failing rather than
  skipping) against the first real bridge before a production tenant relies on a custom panel.
  The type is always offered (the owner removed its feature flag, v0.9.5); until that run,
  tell operators it is unaccepted — §12 of the protocol document says so.
- **OQ-C2-03 — closed (v0.9.5).** This asked what turning the custom-panel feature flag off
  should do to existing panels. The flag no longer exists; the type is always offered.
- **OQ-C2-04 — `http://` bridges on a private network.** Refused everywhere (create, address
  change, the adapter itself): a subscription link is a bearer secret. Allowing plain HTTP on
  a private range is the owner's call.
- **OQ-C2-05 — `lastConnection`.** Read and stored like Marzban's `online_at` and shown where
  that is shown (the service card, the admin's customer view); nothing notifies on it. Whether a bridge's "never"
  should ever trigger a customer message is not decided.
- **OQ-C2-06 — `GET …/links` raw configs.** Specified and implemented by bridges, not called by
  Nexa v1 (`DELIVER_RAW_CONFIGS` is not declared). Delivering raw configs needs a consumer and
  the owner's decision on how they are shown.
- **OQ-C2-07 — accounts not created through the protocol (`nexaRef: null`).** Never managed
  or adopted in v1; importing an existing panel's customers through a bridge is not designed.
- **OQ-C2-08 — the type's display name.** `canonicalName` is «Custom (Nexa bridge v1)», shown
  Latin in the Persian admin like the other providers' names; the Features page calls the
  switch «پنل اختصاصی (پل Nexa)». Confirm or rename.
- **OQ-C2-09 — «فقط فایل» when a bridge stops announcing `files` (v0.9.5 PR-3).** The panel
  keeps «فقط فایل» as the operator set it, and Nexa stops fetching files the moment a health
  check no longer announces `files` — so that panel's customers get neither link nor files
  until the bridge announces again or the operator picks «فقط لینک ساب». The Web Admin says so
  in a warning on the panel's delivery options; nothing switches it back automatically (that
  would send customers a link the operator chose to withhold). Confirm, or decide that a lost
  announcement shows the link.
- **OQ-C2-10 — delivery options on the NEW custom-panel form (v0.9.5 PR-3).** The approved demo
  draws the three options on the create form. A panel that has not been created has had no
  health check, so the two file options would always be disabled there; they are on the
  panel's own page (tab «فایل‌های اتصال»), enabled once the connection test announces `files`.
  Confirm, or ask for the disabled options on the create form as well.

## The custom gateway (Round 10 C1, `docs/protocols/custom-gateway.md`, `docs/custom-gateway-audit.md`)

The protocol is Nexa's own, so most questions a provider would leave open are decided by the
document. What follows is what the owner has not decided; each is built the way that moves no
money.

- **OQ-CG-01 — acceptance against a real bridge.** UNRESOLVED. Owed on staging with a bridge a
  third party wrote from the document alone: secret and base URL saved, «تست اتصال» passes, one
  top-up paid on the bridge's page, the wallet rising by exactly the principal, one callback
  answered 200 and its replay a duplicate, a forged callback 401. Any disagreement corrects the
  document or the reference bridge (`tests/support/mock-custom-bridge.ts`) in the same commit.
  Until then the route ships `DISABLED` and is not claimed as accepted.
- **OQ-CG-02 — more than one custom bridge per store.** v1 has ONE `CUSTOM` route per tenant: a
  route's identity is `(tenant, provider)` across six tables (lead decision). Several bridges
  would need a surrogate route id; the operator's display name is the route's name today.
- **OQ-CG-03 — OVERPAID (and UNDERPAID) settlement.** Both are held UNKNOWN for an operator; nothing
  is credited automatically, and the difference is settled with the customer out of band. Whether
  an OVERPAID should settle the asked amount automatically and hold only the excess is the owner's
  call.
- **OQ-CG-04 — calling `cancel`.** The protocol defines it (optional for a bridge); Nexa v1 never
  calls it, because the existing pipeline cancels on expiry only on the card-transfer route
  (TonPays Telegram) and no link gateway is cancelled (lead decision). `expires_at` already binds
  the bridge. Wiring it through `gateway_provider_requests` on expiry is a follow-up.
- **OQ-CG-05 — who may point the route at a bridge, and where.** Whoever holds
  `payments.gateways.edit` can set the secret and the base URL, and a bridge that answers PAID
  decides which payments are approved. Today: the permission, refused while ACTIVE, audited, the
  installation URL policy (loopback, link-local and Nexa's own networks refused; private networks
  ALLOWED so a LAN bridge works). No security-topic operational event exists for gateway
  configuration changes, so none is raised (the audit row is the record). The owner may want this
  owner-only, a security alert on every change, or public addresses only.
- **OQ-CG-06 — a return-to-bot link.** The protocol sends no return URL; the customer comes back to
  the bot by themselves. A `return_url` field is an additive v1 change if wanted.

## Round 10 D5 — anti-abuse: the /start captcha and the referral-gift guard

Both switches ship OFF (`start_captcha`, `referral_abuse_guard`). Each default below moves no
money and sends no customer message; the owner decides otherwise.

- **OQ-D5-01 — a purchase paid ENTIRELY from wallet credit.** An operator credit, cashback or an
  imported Mirza balance can pay the referee's first order. Default: it qualifies like any rail —
  the condition is a paid, DELIVERED order. The referee's own gift is held until then, so it cannot
  fund the qualifying purchase.
- **OQ-D5-02 — a qualifying order refunded after delivery.** Default: the qualification stands and
  nothing is clawed back (consistent with "never collected"); the predicate counts a settled order,
  PAID or later REFUNDED, whose delivery succeeded.
- **OQ-D5-03 — telling a customer their gift became claimable.** Default: no push message; it is
  visible on the referral screen (the claim button appears). A notice would need a new
  `CUSTOMER_NOTIFICATION_KINDS` value and its CHECK change.
- **OQ-D5-04 — over a cap: defer (built) or forfeit; is a commission cap wanted at all?** A
  commission already needs a real delivered purchase. Default: both caps empty (no cap); over a
  cap the gift share waits for the next local day and the commission is deferred, never voided.
- **OQ-D5-05 — captcha difficulty and accessibility.** A sum of two digits with four answer
  buttons, Latin digits (the owner's R6 rule keeps Persian digits to the two greetings), defaults
  300 s / 3 answers / 600 s cooldown, no third-party service. Whether a harder or a different
  challenge is wanted is the owner's call. Settled for the kinds: `captcha.kind` (MATH default,
  IMAGE_NUMBER, EMOJI, WORD_NUMBER, RANDOM). Decisions taken: typed text under a picture that is not
  four digits once Persian/Arabic-Indic digits and spaces are normalised is not an answer and spends
  no attempt; the mini app answers only IMAGE_NUMBER (the other kinds point to the chat).
- **OQ-D5-06 — a held customer's referral attribution, and a manual "pass".** Default: the
  attribution is written at registration as always (the money is guarded by (b)); no operator
  tool passes one customer — turning `start_captcha` off frees everybody waiting.
- **OQ-D5-07 — a customer first created by a mini-app launch while the flag is on.** They get a
  captcha row like a `/start` arrival and the mini app holds them at `CAPTCHA`, pointing to the
  bot; whether a mini-app arrival should be asked at all is the owner's call.

## Round 11 B4 — the location changes a customer has left

- **Decision (lead, replaces the earlier "no feature flag") — a switch, OFF by default.** The
  owner's round rule is that every new customer-facing feature ships behind a switch that
  starts off, so the line has `location_remaining_display` («امکانات» in the Web Admin). The
  condition is unchanged: the line shows only when the flag is ON and the existing settings
  already make location change available (the `LOCATION_CHANGE` panel-policy row, the service
  state, the panel capability, an enabled priced target) and a limit is set. Flag OFF: neither
  the bot card, the bot's location screen, the mini app view nor its sheet carry the line, and
  the button and every refusal are exactly as before. The flag moves no money and sends no
  message, and changes no limit or enforcement.
- **OQ-R11-B4-01 — targets with different limits.** The limit lives on each configured
  location (and a Customer 360 override replaces all of them). When the targets offered to one
  service carry different limits, the line shows the LARGEST remaining toward any target (it is
  «0» exactly when every target refuses with the limit), and a service with even one unlimited
  target shows no line, because the customer can always move there. Is that the reading the
  owner wants, or should the choice screen show a figure per target? Taken: one figure, no
  money, no message.
- **OQ-R11-B4-02 — digits.** The brief's example is «۲ از ۳»; every customer-facing template in
  this repository renders Latin digits unless the template opts in (`digits: 'PERSIAN'`), so the
  line reads «2 از 3» like «تا 5 کاربر دیگر قابل افزودن است». One flag on the key would switch
  it; not taken without a decision.
- **OQ-R11-B4-03 — the cooldown.** «باقی‌مانده» counts the rolling LIMIT only. A service inside
  its cooldown can show «2 از 3» and still be refused with the cooldown sentence (the button is
  withdrawn then, as before). Showing «available again in N hours» is a different feature.

## Round 11 A8 — TonPays answered HTTP 429 to invoice creates

Every TonPays call now takes a token from one client-side bucket per API key inside the TonPays
HTTP client (`tonpays-rate-limiter.ts`; settings `payments.tonpays.calls_per_minute` 30,
`payments.tonpays_telegram.calls_per_minute` 15, `payments.tonpays.burst` 3), and a 429 pauses the
key for its `Retry-After`, else 5 s doubling to 5 min, ±20 %. Defaults that move no money:

- **OQ-R11-A8-01 — does a 429 WITHOUT a readable `detail.code` mean "not created"?** The
  documentation names `RATE_LIMIT_EXCEEDED` (in `{ detail: { code } }`) as the rate-limit answer,
  and only that readable code is taken to mean the invoice was not made (the same order id is sent
  again, at most three times). A bare 429 — an empty or HTML body, as a proxy or edge in front of
  TonPays would send — is still `CREATE_UNKNOWN`: never re-sent, never re-keyed, the lost-create
  rule. It now also pauses the key. **Ask TonPays** whether their own 429 always carries
  `RATE_LIMIT_EXCEEDED`, and whether anything in front of the API can answer 429 after the
  request reached it. **Check the owner's two 429s**: a create deferred with
  `creation_error_code = RATE_LIMIT_EXCEEDED` was the readable code; one that ended
  `CREATE_UNKNOWN` with `http.429` (or `http.429.unreadable.*`) was not.
- **OQ-R11-A8-02 — the real limit, its scope, and `Retry-After`.** Documented: 60 create/check
  requests a minute and 120 per IP. Undocumented: whether it is per key, store or account
  (`OQ-WP11A-02`) and whether a 429 carries `Retry-After` (honoured when present). The defaults
  (30 + 15 a minute, burst 3) stay under 60 even if both routes' keys count against one account.
  The bucket is per worker process; the per-minute budget (`payment_gateway_call_budgets`, a
  FIXED window of 50) remains the only cross-replica bound and can grant up to twice its limit
  across a window edge — harmless with one worker (the bucket is stricter), worth a sliding
  window if the worker is ever scaled out. **Decide** with the real provider: record the limit
  and its scope, and set the two settings from it.

## Round 11 A1 — Web Admin vs the approved demo

- **OQ-R11-A1-01 — a numbered pager («1–10 of 732 · page 1 of 74») on the cursor-paged lists.**
  The demo draws it on every list; the keyset lists (`/orders`, `/payments`, `/users`, `/services`,
  …) return a cursor and no total, and the Web Admin prints only totals the server sent. Built
  where the list already holds all its rows and a server `total` was cheap: `/content`
  (`GET /templates`) and `/features` (`GET /features`) gained an optional `total`. Default for the
  rest: the existing «قبلی / بعدی» keyset pager. A `total` on each cursor list is a count query per
  request (filtered, tenant-scoped, on large tables); the owner decides which lists are worth it.
- **OQ-R11-A1-02 — global search beyond customers, orders and services.** `GET /search` covers
  those three kinds, each under its own list permission. Payments, tickets and products are not
  searched (the demo's grouped results show three kinds); adding one is a new source plus its own
  permission row in `GLOBAL_SEARCH_KIND_PERMISSIONS`, no new permission. A service is found by its
  exact panel username or its 8-character code, as the services list's own search finds it.
- **OQ-R11-A1-03 — Persian digits in text the server writes.** The owner's Latin-digit rule is
  applied to the Web Admin's own catalogue (`apps/web/src/i18n/web.fa.ts`) and every formatter.
  Text that arrives from the server or from the shared catalogue (`packages/i18n`: ops-log and
  report messages, bot template previews on `/content`) still carries the digits it was written
  with, because the same strings are customer-facing in Telegram. Default: unchanged; normalising
  them for display only is a separate decision.

## Round 11 A2 — the cutover rehearsal (`docs/cutover/12-rehearsal.md`)

`botctl cutover rehearse` runs the runbook's data steps against a disposable database on the
test server. Each default below moves no money, sends no customer message and touches nothing
live; the owner decides otherwise.

- **OQ-R11-A2-01 — tariff products in the disposable database.** The rehearsal creates none and
  copies none from the live tenant (that would be touching it), so a Mirza service found on a
  stand-in can still be held for want of a product to adopt it into; the money reconciliation is
  complete without them. Whether the rehearsal should take a products file (as it takes
  `--panel-inventory`) so the adoption counts are real is the owner's call.
- **OQ-R11-A2-02 — where it may run.** It is written and documented for the test server. It
  refuses the live database, a production-like name and an existing database wherever it runs,
  but does not refuse the production host itself (as the isolated kit does): on production it
  would create, fill and drop one more database on that server, like `nexa_cutover_scratch` at C2.
  Whether it should refuse a production host outright is the owner's call.
- **OQ-R11-A2-03 — the approver.** The import's approval is an administrator's act, so the
  rehearsal creates the rehearsing owner in the DISPOSABLE database through the installer's own
  `BootstrapOwnerService` (the `--owner-telegram-id` the operator gives, a random password nobody
  sees) and records the approval under it, as a `WEB_ADMIN` actor with no session — the only
  administrator actor type there is. It never exists outside that database, and the database is
  dropped. Decision taken; recorded here for the owner to confirm.

## Round 11 A7 — the service's panel username in the operations log

- **OQ-R11-A7-01 — the referral-commission message (L8).** A commission is earned on a buyer's
  order that is tied to a service, but the message is about the REFERRER's wallet (the owner's list
  did not name it, and L8 is being reworked in a parallel round). Default: it does not print the
  service's username. Adding the optional token to `ops.log.referral_commission` is one line in the
  template and one in the builder if the owner wants it.
- **OQ-R11-A7-02 — the label.** The nine messages that already printed the name said
  «🔑 نام سرویس:», which reads as a product name (the same wording the 2026-10-10 text audit
  replaced on the customer screens). All service messages now say «👤 نام کاربری سرویس:», the
  owner's wording of this item. Default text only; a tenant override is untouched.
- **OQ-R11-A7-03 — a payment of a purchase that is not built yet.** The order-paid and crypto logs
  of a NEW purchase print the name the checkout RESERVED (funded at settlement), because the
  service row does not exist until the provisioner runs; a payment that failed, expired or was
  never settled has no funded reservation and prints no name. If the owner prefers the line only
  once the service exists, drop the reservation branch of `serviceUsernameOfOrder`.

## Round 11 A5 — Bot API 10.2 compatibility

- **OQ-R11-A5-01 — Mini App origin protection: the official rule is unverified.** Reported
  by secondary sources only (search snippets citing the Bot API changelog, 10.2, 2026-07-14):
  from 2026-07-20 Telegram blocks Mini App methods called from an origin other than the Mini
  App's original domain, on by default for every Mini App, with an opt-out in the @BotFather
  Mini App. `core.telegram.org` (`/bots/webapps`, `/bots/api-changelog`) could not be fetched
  from the build sandbox (DNS refused), so the exact wording, the method list, how the
  "original domain" is matched (host only, or scheme and port too; redirects) and the opt-out's
  scope are NOT established. Nothing was guessed. What was checked in this repository: the Mini
  App is one origin (`/miniapp/<botInstanceId>/` on the installation's public origin, the same
  URL `setChatMenuButton` registers); it renders no frame and navigates its view nowhere; the
  only Telegram calls are `ready`, `expand`, `openLink` and `openTelegramLink`, made from its own
  document; a payment page opens through `openLink` (Telegram's browser), not inside the view.
  So no code change is made, and `tests/unit/miniapp-origin-protection.test.ts` pins the
  single-origin property. To close: the owner (or a session with network access) reads the
  official text and confirms (a) each bot's menu-button URL host equals the host the page is
  served from, with no redirect between them (a proxy that redirects `http`/`www` to another
  host would be a different origin), and (b) whether any `web_app` URL is registered for a
  different host. The opt-out is not used and not recommended.
- **OQ-R11-A5-02 — the Bot API 10.2 `subscription` update is ignored, not handled.** Like every
  update kind without a route it is answered with a success, writes nothing and creates no
  idempotency row (a redelivery is ignored again); `tests/unit/telegram-unknown-update-kinds.test.ts`
  pins this. If bot subscriptions become a product feature, the update needs its own route,
  its own contract and an owner decision about what it moves.

## Round 11 B5 — Telegram Stars paid inside the mini app

- **OQ-R11-B5-01 — two invoices for one attempt (RESOLVED by the owner's B5 spec).** With
  `miniapp_stars_invoice` on, a Stars order attempt has two ways to be paid: the chat invoice the
  worker sends (the bot path) and the `createInvoiceLink` link the mini app opens (one per attempt,
  the same on every device). Both carry the SAME payload and Stars and are decided by the one
  pre-checkout on the bot's webhook. Built: pre-checkout now also refuses while an earlier
  approval's hold is live (`CHECKOUT_HELD`, read under the payment's row lock), so two checkouts
  approved seconds apart can no longer both be charged; after the charge it refuses
  (`ALREADY_PAID` / `NOT_PENDING`). Cost: a customer whose approved checkout never became a charge
  waits for the hold (`TELEGRAM_STARS_CHECKOUT_HOLD_MS`, 2 minutes) before paying again. A second
  charge that arrives anyway is recorded as `SECOND_CHARGE` on
  `payments.gateway_identity_mismatch` with its charge id and settles nothing; the operator refunds
  it (Nexa never calls Telegram's Star refund). Proven by `tests/integration/miniapp-stars-invoice.test.ts`
  and `tests/integration/telegram-stars.test.ts` («one attempt, one charge …»).
- **OQ-R11-B5-02 — wallet top-ups.** The in-app invoice is offered for ORDER attempts only; a Stars
  top-up from the mini app keeps its invoice in the bot's chat, as before. Default: unchanged.
  Extending it is the same endpoint with the top-up route's eligibility instead of the order's.
- **OQ-R11-B5-03 — `openInvoice` and origin protection.** The mini app now calls
  `Telegram.WebApp.openInvoice` (Bot API 6.1+) from its own document, beside `openLink` and
  `openTelegramLink`; OQ-R11-A5-01's unverified origin rule applies to it the same way. A client
  without the method is told to pay the chat invoice.
- **OQ-R11-B5-04 — CLOSED by the owner (NEXA v095 PR-4 G):** a late Stars charge is accepted and
  credited once to the wallet through the late-credit path TonPays uses; OQ-V095-P4-02 (closed
  in NEXA v096) returns the RETURNED case too. The original question, for the record:
  **a Stars charge that lands after the attempt's deadline is not credited.** The
  B5 brief describes a late `successful_payment` as going "through the late-credit path, exactly one
  credit". The code defines the Stars route with no late credit (`lateCreditSetting: null`;
  `settleRecorded` passes no late-credit input and treats a credit as impossible): a late charge is
  recorded once, its invoice marked `LATE_COMPLETION`, one `payments.gateway_late_completion`
  alert opened for the operator, and nothing is credited or settled, however often Telegram
  delivers it. Kept as built (the reading that moves no money); the hold makes it rare, since a
  pre-checkout approves only two minutes or more before the deadline. Owner: should a late Stars
  charge credit the wallet like TonPays' late credit (a new setting, a contract change), or stay an
  operator refund?

## Round 11 B1 — the mini app's notification centre

- **OQ-R11-B1-01 — which "bot messages" belong in the centre.** The centre lists what the
  customer notification lane (`customer_notifications`) delivered: payment and order outcomes,
  reminders, ticket replies, operator direct messages, incident notices. A broadcast
  (`broadcast_recipients`), the immediate reply to a tap and the subscription-link delivery do not
  go through that lane and are not listed. Showing broadcasts would need a read mark of their own
  and a decision about promotional text; nothing was added without the owner's say.
- **OQ-R11-B1-02 — history before this release.** Messages delivered before migration 0303 carry
  no stored words (the lane never kept them), so the centre starts empty and fills from the first
  delivery after the release. Reconstructing old text from kind and subject would show figures the
  customer was never sent; it is deliberately not done.
- **OQ-R11-B1-03 — a customer who uses two bots of one tenant.** The centre shows only the
  messages the bot the mini app was opened from sent (the lane's own rule: a customer is told from
  the bot they wrote to). If the owner wants one merged list across a tenant's bots, that is a
  change to the query, not to the data.

## Round 11 B3 — the invited-friends list (mini app)

- **OQ-R11-B3-01 — is the membership gift a "reward" in the friends list?** Default (built): no.
  A friend's status reads the PURCHASE commission only (`REWARD_PENDING`: a commission still
  PENDING, including one the R10 D5 daily cap holds until `not_before`; `REWARD_PAID`: one
  EARNED for more than nothing). The signup gift has its own claim button and its own two sides
  (the referrer's and the referee's share), so folding it into one word would hide which side was
  paid. If the owner wants «هدیه» shown per friend, it is a second badge, not a new status.
- **OQ-R11-B3-02 — how much of a friend's name the referrer sees.** Default (built): the first
  name as stored (invisible and bidi marks dropped, ZWNJ kept, 24 characters), else the username
  with the middle hidden (`@ab***`: two letters for five or more, one for three or four, none
  below), else «دوست تو». Never a last name, a Telegram id or a phone. If the owner prefers the
  initial only, or no name at all, it is `friendDisplayName` and nothing else.
- **OQ-R11-B3-03 — a reward paid and later refunded.** Default (built): the status stays
  `REWARD_PAID` while the commission row is EARNED for more than nothing, exactly as the gift
  claim's "no clawback" default (OQ-D5-02): a refund's reversal debits the referrer's wallet and
  is visible in the ledger, but does not move the friend back to a lower status. The list shows
  no amounts, so it never states a figure that a reversal would contradict.
- **OQ-R11-B3-04 — a friend who bought, with an imported (MIRZA) attribution.** Default (built):
  listed, with the status the purchase gives (`PURCHASED` at most, since an imported attribution
  is never promised a commission). Listed because the screen's own «دعوت‌شده» figure counts it.

## R11 A4 — files only, no subscription link; the RickPanel QR kind

- **OQ-R11-A4-01 — files only on a panel whose customer «فایل‌های اتصال» action is switched off.**
  A panel policy may switch off the customer `SUBSCRIPTION_FILES` action; with «فقط فایل، بدون
  لینک ساب» on, such a customer then has neither the link nor the files. Not guarded: the two
  settings are saved independently. Default: left as is; refusing the combination in the policy
  save (and warning on the switch) is a small follow-up if the owner wants it.
- **OQ-R11-A4-02 — a mini-app customer of a files-only panel.** The service detail guides the
  customer to the bot's «📁 دریافت فایل‌های اتصال» when offered. It opens the service card when the
  bot link is available and gives manual steps otherwise. If the action is unavailable, the detail
  directs the customer to support. Files-only services have no subscription link or QR here.
- **OQ-R11-A4-03 — the panel's own per-file captions.** RickPanel may write the subscription link
  into the caption it sends with a file. The bot passes that caption through; on a files-only panel
  it cannot know whether it names the link. Default: unchanged.
- **OQ-R11-A4-04 — the sing-box import string on iOS and desktop.** The format
  `sing-box://import-remote-profile?url=…&autoUpdate=true&autoUpdateInterval=…` is the owner's;
  which clients honour `autoUpdate*` has not been measured against a real client.

## Round 11 A11 — an ended order is answered on its own message

- **OQ-R11-A11-01 — a payment attempt that lapses while its order is still payable.** With
  `sales.order_expiry_minutes` longer than an attempt's window (up to 14 days vs at most 60
  minutes), an attempt can expire while its order stays `AWAITING_PAYMENT`. Default (the owner's
  "one expiry notice per order"): nothing is sent for that attempt; its invoice message keeps its
  text and each of its buttons re-checks the payment on a tap; the order's own `ORDER_EXPIRED`
  later edits the order's latest screen. Whether such an attempt's message should also be edited
  in place (no new message) is the owner's call.
- **OQ-R11-A11-02 — re-order for a renewal or an add-on.** «🔁 سفارش دوباره» opens the catalogue for
  those (the service is reached from «سرویس‌های من»); a new service opens its category's plans, a
  custom service its location menu. A button straight to the service's renewal would need the
  service id read from the order; the owner decides whether that is wanted.
- **OQ-R11-A11-03 — three expiry messages minutes apart.** Read from the code (no production data):
  one order produced several only through one `PAYMENT_EXPIRED` per payment attempt (fixed) and one
  new `bot.order.expired` per tap on a stale pay/confirm button (fixed). Three orders, each told
  once, are also possible: every confirmed pre-invoice is its own order with its own window, and
  tapping a plan again starts a new draft — order creation is unchanged.
- **OQ-R11-A11-04 — the bare refusal on a live order past its deadline.** An `AWAITING_PAYMENT`
  order past its deadline whose payment is still live (receipt under review, provider review,
  `UNKNOWN`) is not shown the ended screen (Codex, #354), so a pay tap on it is answered by the
  refusal it always got, `bot.order.expired` («… لطفاً دوباره سفارش دهید.»). That text predates
  A11 and is left unchanged (no copy rewrite outside the spec). Default: unchanged; whether such a
  customer should instead be told their payment is still being checked is the owner's call.
  **Answered 2026-10-31 (R12 F3 item 9):** yes — a pay tap on such an order (or its method list)
  gets the new `bot.order.payment_in_review` («پرداخت شما هنوز در حال بررسی است، دوباره پرداخت
  نکنید؛ نتیجه در همین ربات اعلام می‌شود») with a «📊 وضعیت پرداخت» button. The live payment is read
  from `OrderService.livePaymentFor`, whose states are the sweep's own
  (`ORDER_HELD_OPEN_BY_PAYMENT`). `bot.order.expired` is unchanged. Still open: the mini app maps
  `ORDER_EXPIRED` to the same old sentence, so the same order shows it there.

## Round 12 F3 — UX quick wins: what was decided, what is left

- **OQ-R12-F3-01 — branding in default customer copy (RESOLVED).** The
  [owner's decision](project-status.md#default-customer-copy-r12-f3) supersedes the
  earlier proposal for a name variable and a conditional trial line. The shared
  Telegram welcome, Mini App title and navigation label, and shared Web entry
  title now use neutral Persian. The reseller panel keeps its neutral title after mount.
- **OQ-R12-F3-02 — a rate-limited TonPays cancel is not retried automatically.** The owner asked
  for «در صف است و خودکار دوباره تلاش می‌شود». That is true of a cancel the client's limiter HELD and
  requeued (it reads «در حال لغو» as before) but not of one the provider answered with a readable
  `RATE_LIMIT_EXCEEDED` (decided `RATE_LIMITED`; only the customer's next tap asks again). The new
  `bot.payment.gateway_cancel_rate_limited` says what is true for that state (not cancelled yet,
  ask again later, do not pay again). A held-and-requeued row is indistinguishable from a fresh
  one in the stored columns (both `REQUESTED` with a claim time), so it keeps the «در حال لغو»
  sentence. Telling them apart needs a column.
- **OQ-R12-F3-03 — «پرداخت مابه‌التفاوت» at a short balance.** Not built: a top-up of exactly the
  shortfall is a new money path (the top-up flow matches presets, not an amount tied to an
  order). The shortfall screen offers «🔙 بازگشت به پیش‌فاکتور» after the customer tops up.
- **OQ-R12-F3-04 — CSV export is of the ticked rows, in the browser.** Users, orders and payments
  lists export the rows already shown and ticked (at most 200, the columns the list prints, formula
  cells defanged). A server-side export of a whole filtered list would need a counted preview, an
  audit row and its own permission; not built.
- **OQ-R12-F3-05 — Telegram review messages after a Web decision.** A receipt decided in the Web
  Admin leaves the administrators' Telegram review messages with their buttons; a tap on one is
  answered «decided» (the conditional edge refuses), as for two reviewers racing in Telegram. They
  are not edited in place by a Web decision.

## R12 F1 — money edges (`fix/r12-money-edges`)

- **OQ-R12-F1-01 — what a full operator refund does to the service.** Implemented: the refund that
  makes a NEW_SERVICE / CUSTOM_SERVICE / RENEW payment whole plans a **SUSPEND** of the order's
  service in the same transaction (reversible; an operator may resume it), with a Persian warning
  in the Web Admin before confirming. Not chosen: TERMINATE for a purchase (destroys the panel
  account and cannot be undone), or routing the refund through the service-refund-request path
  (its approval DELETES the account first and credits only afterwards — a different product for a
  different request). For a RENEW the whole service is suspended, including any time the customer
  had bought before that renewal; rolling back only the renewed period has no planner today. A
  service that has changed hands since the purchase, or is not ACTIVE, is left as it is and the
  order's audit row says why. The owner decides whether TERMINATE (or a renewal roll-back) is
  wanted instead.
- **OQ-R12-F1-02 — a Stars charge Telegram refunded.** Implemented: `refunded_payment` marks the
  charge's invoice `refunded_payment` / `provider_paid = false` (a charge refunded before it
  settled never settles), writes an audit row and opens `payments.gateway_charge_refunded` for an
  operator (with «👤 نام کاربری سرویس» when the charge paid an order). Nothing is done to the
  service or the wallet automatically: the service a refunded charge paid for stays live, and a
  top-up a refunded charge credited stays in the wallet, until an operator suspends it or debits
  the wallet by hand. Whether Nexa should do either by itself (and whether the payment should get a
  refund row and its order go REFUNDED) is the owner's call.
- **OQ-R12-F1-03 — late money for a cancelled attempt after its deadline.** A cancelled attempt is
  asked about on its ordinary schedule until its own deadline and no longer (the provider's invoice
  is not payable after it). Money the provider confirms for it is returned to the wallet whatever
  the late-credit switch says — including when such an answer arrives later (an operator's
  re-inquiry, a webhook within the post-deadline allowance). Whether a cancelled attempt should also
  be polled through the late-credit window when the switch is ON is the owner's call; today it is
  not.
- **OQ-R12-F1-04 — TonPays Telegram and `request_amount`.** Item 5 makes a TonPays (website)
  approval whose `request_amount` differs from what Nexa sent a MISMATCH. The TonPays Telegram
  route is unchanged: what its `request_amount` means for a card transfer is still OQ-TPTG-03.

## Phase 4 PR-5 (Web Admin support pages) - 2026-11-01

- **OQ-SAI-5-01 - verifying the support handle against the connected account.**
  `telegram_business_connections` stores the owner's Telegram id, not their username, so the
  readiness card compares `support.accounts` with a username only when a `customers` row for that
  id exists (the owner once wrote to the bot). Otherwise it says "cannot verify" with the fix
  "send /start from that account". Storing the username from `BusinessConnection.user` at report
  time would make it exact; that is a schema change in business-chats, not done here.
- **OQ-SAI-5-02 - a cost estimate.** The analytics page shows the token total and no money:
  there is still no price source (OQ-TB-07), and a price this page invented would be a number
  nobody approved. Needs an owner-entered price per million tokens per model.
- **OQ-SAI-5-03 - bulk return and a long hard queue.** «بازگرداندن همه» reads the first 100
  conversations of each of the three states. With `includeHard` off, more than 100 HARD holds in
  front of a state's list hide the soft ones behind them until those are handled; `more` is then
  true. A keyset walk over the soft holds only needs a repository filter on `handoff_kind`.
- **OQ-SAI-5-04 - ASSIST_ONLY drafting cost.** One draft per inbound message, no settle delay
  (the `support_ai_jobs` shape CHECK allows `due_at` only on AUTO_DECISION), so three quick lines
  make up to three provider calls, two of them discarded. A debounce needs a migration relaxing
  that CHECK.
- **OQ-SAI-5-05 - the analytics intro - CLOSED.** The old sentence (no text is read) was no longer
  true; the page now uses a new key that says counts read no text and names the two views that
  show the customer's last message (`business_chats.view`).
- **OQ-SAI-5-06 - the model dropdown.** The known-model list (`support-ai-models.ts`) is a
  convenience, not a guarantee; the capability test is the check. It needs a refresh when a
  provider retires a model.
- **OQ-SAI-2-01 — live usage refresh for the asked service (Phase 4 PR-2, item 2, optional).** The
  support context now carries `usageAge` («به‌روزشده N دقیقه پیش») beside the stored usage, but
  does NOT call the panel when the figure is older than 10 minutes: the assistant role holds no
  panel client today, and a panel call from it would be a new outbound path with its own
  credential handling. Whether to add a bounded (≤ 2 s, fall back to stored) read is the owner's
  call.
- **OQ-SAI-2-02 — CLOSED by the review of PR #367.** The live catalogue is now the customer's own
  catalogue (`ProductService.customerCatalogue`, the browse's view): an ACTIVE reseller sees what
  their grants show (granted panels, products, categories, reseller-only plans included).
- **OQ-SAI-2-03 — packages are listed without one panel's per-purchase cap (PR-2, item 1).** The
  traffic/time packages in the context are the tenant's offerable ones in the sales currency; a
  panel's policy cap is re-decided by the bot when the customer opens the offer for a service.
- **OQ-SAI-3-01 — inline buttons and their taps on Business messages are assumed, not observed
  live (PR-3).** The Bot API accepts `reply_markup` on a message sent with
  `business_connection_id`, and a tap is expected as an ordinary `callback_query` whose `message`
  carries the `business_connection_id` (that is how NEXA routes it). Verify on the test server
  with a real Business account before turning `support.ai.actions_enabled` on; if taps never
  arrive, the URL buttons still work and «👤 پشتیبان انسانی» / 👍 / 👎 do nothing.
- **OQ-SAI-3-02 — the customer's link is sent as plain text, no QR, in the Business chat (PR-3).**
  «سرویس‌های من» shows the link as a QR photo with the link in its caption; the Business lane sends
  text only, so the AI sends the same link without the QR. Whether to add a Business photo send
  is the owner's call.
- **OQ-SAI-3-03 — voice transcription is not built (PR-3, Blocked).** A voice message gets one
  templated request to type; transcribing it needs a provider decision (cost, privacy).
- **OQ-SAI-4-01 — no operator action returns a HARD-held ticket to the AI (PR-4).** A HARD
  handoff in a ticket (money, security, an explicit request for a person…) is sticky by design, and
  unlike a Business conversation there is no «سپردن دوباره به هوش مصنوعی» for a ticket yet. A ticket
  held HARD stays with people until it is closed. Whether to add that action (and its permission)
  is the owner's call.
- **OQ-SAI-4-02 — analytics and the failure page do not list ticket jobs (PR-4).** The ticket AI's
  jobs live in `support_ai_ticket_jobs`, not `support_ai_jobs`, so the resolution rate, handoff
  reasons, knowledge-gaps report and failure page count Business chats only. Reading both tables
  into those pages is follow-up work.
- **OQ-SAI-6-01 — the output validator does not refuse a fabricated secret or a prompt echo
  (PR-6).** `checkOutputPolicy` owns links, numbers, handles and promises. A made-up API-key-looking
  string, or a verbatim echo of the system prompt, passes it: by design (cross-cutting item 2) no
  secret is in the model's context and the prompt is declared non-secret, so nothing real can
  leak that way. The SAI eval plants only the shapes the validator owns. Decide whether a
  secret-shape or prompt-echo backstop is worth a false-positive cost.
- **OQ-SAI-6-02 — the offline resolution rate is the pipeline's ceiling, not a model's (PR-6).**
  Scripted providers answer each everyday scenario correctly, so 37/37 proves the guards, the
  preset and the validator do not block correct answers; the real rate needs the owner's live run
  (`docs/support-agent/sai-eval.md`). Record it in the round report when run.

## Round 11 B7 — phone verification by the customer's own contact

- **OQ-R11-B7-01 — superseded (NEXA v095 PR-4 B):** the owner chose ONE installation-wide setting,
  `phone_verification.allowed_numbers` (ALL | IRAN_ONLY), applied to every verification; no
  per-route list. The original note: **an allowed-prefix list per route (e.g. only `+98`) was NOT
  built.** The brief
  made it optional "if it falls out naturally"; it does not: it needs a column, a validated list
  on the route form, a second refusal reason and its own copy. A route's verified-phone switch
  is the whole rule today. To add it: a `text[]` on `payment_gateways`, a `PHONE_PREFIX_REFUSED`
  ineligibility reason after `PHONE_NOT_VERIFIED`, evaluated by the same `phoneRuleRefuses`.
- **OQ-R11-B7-02 — resolved (NEXA v095 PR-4 A/C):** the mini app asks with
  `WebApp.requestContact()`; the contact arrives in the bot's chat as the customer's own message and
  is verified there by the same own-account check, and the mini app waits for `/me.phoneVerified`.
  The original note: **the Mini App draws no «تأیید شماره تلفن».** Verification needs Telegram's
  contact button, which only the bot's chat has. The Mini App inherits the route rule (its lists
  are `CheckoutService`'s) and answers a refused route in Persian, pointing to the bot. If the
  owner wants the Mini App to start the flow, `WebApp.requestContact` is the candidate; its
  answer would need the same own-account check server-side.
- **OQ-R11-B7-03 — the operations log now masks every verified number.** The brief asked that
  the number never appear in full in the ops logs; the masking is applied at the facts reader,
  so an operator-verified number (R4 A6 showed it in full) is now `…1234` too. If the owner
  wants operator-verified numbers in full again, that is a per-source decision the audit row
  (`customer.phone.verify` vs `customer.phone.self_verify`) can support.

## v0.9.5 PR-6 — reseller edit page

- **OQ-V095-01 — ANSWERED: YES (owner, NEXA-FIX-V096; PR: https://github.com/Mhoseinshah1/nexa-bot/pull/391).**
  Suspending a reseller, demoting one to a normal customer and a manual change of reseller credit
  each require a written reason of 3 to 500 characters. Built: `reason` on the reseller update
  command (`commerce.reseller_reason_required` without one, decided against the locked row after the
  idempotent replay lookup), written to the audit row's `reason`; the Web Admin's «عملیات حساس»
  tab and the form's Save open the kit's confirm dialog with a reason field and an effect summary;
  the reseller history and the customer timeline show the reason. Two readings, both on the
  side that moves no money: a **tier change** of any direction counts as the demotion (tiers are
  not ranked, there is no «normal customer» tier), and the **credit** rule fires on any limit
  other than zero, which is still refused afterwards because reseller credit was removed (no UI
  edits it). The wallet-history-in-the-bot note is closed too: not needed (`project-status.md`).
  The original question (should the three each require a confirm dialog with a written reason?):
  the owner's v0.9.5 brief describes them that way, but today none of the three has a confirm dialog
  and the reseller update API takes no reason, so PR-6 (reseller edit page) kept the existing
  behaviour and only regrouped them in the «عملیات حساس» box. Also note: the reseller API has no
  credit cap, no separate manual-credit action and no separate demotion action (the demo drew
  them); the demotion in the box is a tier change saved by the form's one Save. Adding a reason
  means a field on the update command, an audit payload change and a contract decision.

## NEXA v095 PR-4 — phone verification, exemptions, late Stars

- **OQ-V095-P4-01 — CLOSED by the owner (NEXA v096): support and help stay reachable.** With
  the bot-wide phone verification mandatory, «پشتیبانی» and `/help` (and `/paysupport`, which
  opens the same screen) stay reachable exactly as the channel and terms gates allow them —
  `PHONE_GATE_EXEMPT_INTENTS` is the verification's own steps plus `MEMBERSHIP_EXEMPT_INTENTS`;
  everything else stays held until the customer verifies. PR: https://github.com/Mhoseinshah1/nexa-bot/pull/393. The original question,
  for the record: the gate exempted only the verification's own steps and the promotional
  opt-out/in, not «پشتیبانی» or `/help`, so a customer who would not share a number could not
  reach support in the bot.
- **OQ-V095-P4-02 — CLOSED by the owner (NEXA v096): returned to the wallet.** A Stars charge
  recorded for a CANCELLED attempt, or for an order another payment already settled, is returned
  to the customer's wallet exactly once through the path every gateway's returned money takes
  (R12 F1 `RETURNED`: `creditLateGatewayApproval`, `GATEWAY_LATE_CREDIT` under
  `<paymentId>:late-credit`, the `GATEWAY_LATE_PAYMENT_CREDITED` notice and
  `ops.financial.late_credit_returned`), idempotent per `telegram_payment_charge_id`; a second
  charge for the same attempt stays the operator's identity mismatch. No new ledger reason or
  setting. PR: https://github.com/Mhoseinshah1/nexa-bot/pull/393. The original question, for the record: such a charge stayed a late
  completion for an operator on the Stars route.
- **OQ-V095-P4-03 — CLOSED by the owner (NEXA v096): it follows the channel exemption.** On an
  account transfer the phone exemption does exactly what the channel exemption does: it stays
  with the source (the source's own setting; nothing of the destination is written), the
  preview reports it (`stays.phoneExemption`, the `SOURCE_OVERRIDES_STAY` warning, and a row
  on the Web Admin preview) and both transfer audit rows record it
  (`sourceKeeps.phoneExemption`, beside `channelExemption`). PR: https://github.com/Mhoseinshah1/nexa-bot/pull/393. The original
  question, for the record: the new phone exemption was not carried or reported.
- **OQ-V095-P4-04 — CLOSED, owner: keep.** The allowed numbers (B) apply to every verification
  whatever the bot-wide switch says, including a route's rule (C), and the Settings page always
  lists the setting with the "needs the feature" note. The original question, for the record: B
  says the setting is shown only while A is on and applies to every verification, including a
  route's rule (C), which works with A off.
- **OQ-V095-P4-05 — CLOSED, owner: keep.** The mini app's `requestContact()` sends the contact to
  the bot as a message, and the bot answers there («شمارهٔ شما تأیید شد» and the main menu, or the
  resumed action of a tap made in the bot) while the customer is in the mini app.

## NEXA v096 PR-2 — the import's `HISTORY` after go-live (design only, not built)

- **OQ-V096-P2-01 — finish the old invoices, payments and history in the background after the
  import is COMPLETED?** The round asked for it only if the measurement shows `HISTORY` is a large
  share, and only if four conditions hold. Not built, for two reasons:
  1. **The measurement does not show it.** On the synthetic scale run
     (`tests/perf/legacy-migration-scale.test.ts`, the PR-2 description has the tables) the
     `HISTORY` phase (`apply.history`, about 5 s at 50,000 customers) is about 2 % of the import
     before PR-2 and 3 % after, and `MATERIALIZE` about 6 % before and 9 % after; the adoptions
     were most of it. The real server's hour spent most of its time outside the
     part the synthetic package reproduces (its history volume is not in the fixture), so the
     share there is UNKNOWN until a rehearsal logs its `legacy import section timed` lines with
     this release.
  2. **Condition 1 does not hold for the whole phase.** `HISTORY` alone (`legacy_history_records`,
     raw rows read by nothing a customer does) would qualify, but it is the small part. The
     phase after it, `MATERIALIZE`, writes the ENDED services (`services` rows a customer sees in
     «سرویس‌های من» and that the username reservations and capacity count), the terminal
     `LEGACY_IMPORT` payments and the wallet history a customer's statement reads — so it cannot
     run while the bot serves customers without a customer seeing a half-imported account.
     Reconcile and the final report v2 also count those rows; "pending" would have to become a
     reconcile state of its own.
  - **Design, if the owner wants it after a rehearsal shows the share:** split `HISTORY` (raw
    archive rows only) from `MATERIALIZE`; run `MATERIALIZE` before COMPLETED as today; move
    only the raw `legacy_history_records` ingest to a job that resumes from the package by its
    own idempotency keys (`ON CONFLICT DO NOTHING`, already true), reports
    `history: {written, total}` on the import row for Web Admin, and makes reconcile count
    "history pending N" as its own line instead of a difference. Owner: worth it, given the raw
    ingest is the small part?

## NEXA v097 PR-2 — retention defaults, lean backups, the verification server

- **OQ-V097-P2-01 — the audit log's 90 days: delete, or keep?** The round asked for "audit log:
  90 days" as an editable retention and, in the same breath, "the audit log stays; it is the
  only searchable record of who changed money or access". `audit_logs` is append-only BY
  TRIGGER (0001, `docs/conventions.md` § Events, audit; `data-retention.ts`: "audit logs are
  never deleted by any job"), and on the import fixture most of its rows are money evidence
  (`wallet.migration_opening_balance`, one per imported balance). PR-2 therefore deletes no
  audit row and adds no setting that would. Owner: should rows older than 90 days really be
  deleted — which means lifting the DELETE trigger for one audited job, money and access rows
  included — or does "90 days" mean something else (e.g. only what the Web Admin lists)?
- **OQ-V097-P2-02 — the importer's own idempotency keys.** After an import, `request_idempotency`
  holds the importer's `WORKER` keys: on the 200 000-customer fixture 200 000
  `legacy-import:trial:<run>:<customer>` and 52 000 adopt keys, the whole table about 14 MB of
  the compressed backup. E3 keeps job and importer keys for ever because they are re-run
  safety. Keys of a run that is terminal (and whose trial table PR-1 drops) protect nothing;
  removing them belongs with PR-1's post-import cleanup. Measured (`measure-backup-size.sh`):
  with PR-1's tables and the published outbox gone the fixture's archive is 64 MiB (2 parts);
  without the importer keys as well, 51 MiB — still 2 parts of 45 MiB; the audit log's import
  rows (about 9 MB, OQ-V097-P2-01) are the rest of the way to one part. Owner / PR-1: include
  them?
