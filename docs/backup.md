# Backup and restore

The design and its reasoning are ADR-0025. This is the operational half: what to
configure, what the commands do, and what this system does **not** do for you.

## What a backup is here

Six stages, in order, and the order is the guarantee:

```
DUMP  →  CHECKSUM  →  ENCRYPT  →  VERIFY_RESTORE  →  DELIVER  →  CLEANUP
```

`DELIVER` is reachable only from a `VERIFY_RESTORE` that passed. Every backup
this system reports as successful has been decrypted through the real restore
path and restored into a real, empty PostgreSQL database, and the restore
produced tables. A run that fails verification deletes its archive instead of
delivering it.

The dump is the whole database's SCHEMA, and its data except a closed list (v0.9.7):
`backup-exclusions.ts` names each table whose ROWS are left out with the reason losing them on a
restore is harmless, including `admin_login_throttle` (login rate-limit counters) and `panel_probe_claims`
(when a panel test last started). The manifest's `exclusions` carries every entry, so a
restorer reads what is missing and why. Nothing is excluded by prefix or because a table looks
transient. `pg_dump` cannot filter rows, so the short-lived tables whose rows are partly work
or re-run safety — `outbox_messages` (unpublished messages), `request_idempotency` (job and
importer keys), the notification attempts and released claims (the dispatcher's invariant),
`processed_messages` (the dedupe ledger) — stay in, and are bounded at the source instead: the
retention jobs below keep only their window.

The installation dump and the tenant archive both omit `miniapp_download_grants` data.
A browser download ticket lasts at most 90 seconds and can be spent once across API replicas.
After a restore the customer must request a new ticket. Restoring `miniapp_sessions` preserves
launch replay protection without reviving consumed tickets. During a rollback, run backups
and restores only with a version that knows this exclusion. An older tenant archiver refuses
an unclassified table and an older installation dump could include its rows.

## The archive: 7-Zip with the owner's password, in ≤ 45 MiB parts (Round 4 PR-E)

**Two containers, one open.** Once the owner sets a **backup password** («بکاپ و بازیابی» →
«رمز فایل بکاپ»: typed twice, behind the account password, never shown again, stored with
`SecretCipher` as purpose `backup.archive_password`), every backup is a **7z archive**:
`pg_dump -Fc --compress=0` (so LZMA2, not gzip, compresses), then 7-Zip with **LZMA2
`-mx=9`**, **AES-256** and **encrypted headers** (`-mhe=on`), non-solid, holding two
entries: `manifest.json` (identity, versions, the dump's SHA-256) and the dump, plus a
third, `keys.json`: every keyring key that a secret in the dumped database is sealed under,
each **wrapped with a key derived from the backup password** (never in plaintext). It opens
in **7-Zip on Windows with the password alone** — no keyring, no Recovery Kit — and it
**restores on any server with only the file and that password** (see Encryption below). Without a
password the archive stays the keyring `.nxb` it always was. Both are opened by the same
`DualFormatBackupArchiver.open`, chosen by the file's magic bytes, for the pipeline's
VERIFY_RESTORE, the Web Admin recovery, the recovery executor and the CLI.

The password reaches 7-Zip on **stdin**, never as `-p<secret>` in argv (which any user on
the host could read in `/proc`). A replaced password is superseded, not deleted, so older
archives on this server still open. **Changing the password affects future backups only**: an
older archive still needs the password it was made with. Because `keys.json` carries this server's own key
(wrapped), an archive **and** its password together expose that key as well as the data: if both
leak, rotate the key (`SECRETS_KEYS`, then `botctl secrets rewrap`) as well as the password. Keep it somewhere other than the operations group: the
group holds the parts, and the parts plus the password are the whole database.

**Parts.** An archive above **45 MiB** (`BACKUP_PART_MAX_BYTES`, under Telegram's 50 MiB bot
ceiling) is delivered in parts `….7z.001`, `….7z.002` … — **byte ranges of the one verified
archive**, which is exactly 7-Zip's multi-volume layout. Nothing is copied to make them: each
part is a range of the file VERIFY_RESTORE opened, so what is delivered is what was verified,
and `cat` of every part in order is the archive. Each part has its own SHA-256 and is sent as
its own document with its **own recorded outcome and Telegram `message_id`**
(`backup_run_parts`). The plan is on the row before the first send.

- Parts go **in order**. A part whose answer was lost (`OUTCOME_UNKNOWN`), or whose
  connection was never made (`CONNECT_FAILED`), is **sent again**: at most 3 sends, 30 s then
  2 min apart (a 429's `retry_after` honoured up to 10 min) — NEXA-BACKUP-DELIVERY, below. A
  part that still did not arrive, or that Telegram refused, **stops** the delivery; the parts
  after it stay `NOT_ATTEMPTED`. ADR-0025's three outcomes hold per part, and each part's row
  records its reason code and how many times it was sent.
- When every part arrived, **one summary message** follows: date, total size, part count,
  every part's SHA-256, «همهٔ بخش‌ها را در یک پوشه بگذارید و فایل ‎.001 را با 7-Zip باز کنید»,
  and the `botctl restore` command. (Above Telegram's message limit the per-part digests are
  left to each part's caption, where they always are.) A single part's caption is the summary.
- Some parts delivered and not all is **`backup.delivery_partial`**, routed to the **ERRORS**
  topic; none delivered is `backup.delivery_failed` as before.

**Local copies.** A run's local directory is removed by the worker's housekeeping only once
**every part has a recorded Telegram message id**, outside the newest
`backup.local_copies_keep` such runs (default **1**, **0** allowed). A run delivered in part,
not at all, or whose answer was lost is never removed by this rule; the older
`backup.archive_keep_count` / `backup.archive_keep_days` retention still applies to it.
With «نگه داشتن نسخه روی سرور» off (`backup.archive_keep_on_host`, § Archive retention ›
Keeping no copy on the server) the count is read as 0 and the copy goes at once.

**Disk.** The plaintext dump is removed right after the seal, before verification decrypts a
second copy, so an uncompressed dump and its verification copy are never on disk together.

### Compression: LZMA2 inside the 7z (measured)

Measured on a 1 GiB synthetic stream shaped like the imported tables (`legacy_history_records`
JSON payloads with the constant flags and Persian text, audit rows, outbox rows), pinned to two
cores of a 4-CPU box shared with other jobs (load 5–18 during the run, so the times are
pessimistic and noisy; sizes are exact):

| Method                         | Output   | Wall time | Peak RSS |
| ------------------------------ | -------- | --------- | -------- |
| gzip -6 (pg_dump's default)    | 244.0 MB | ~27 s     | —        |
| zstd -19 --long=27 -T2         | 192.7 MB | 746 s     | 531 MB   |
| 7z LZMA2 -mx=9 -mmt=2 (chosen) | 182.1 MB | 1464 s    | 704 MB   |
| 7z LZMA2 -mx=5 -mmt=2          | 189.1 MB | 1465 s    | 204 MB   |

LZMA2 `-mx=9` is the smallest (5.5 % below zstd) and is 7-Zip's native method (a zstd stream
inside a 7z would need a 7-Zip fork on Windows). `BACKUP_SEVEN_ZIP_BIN` (default `7z`) names
the binary — the image installs Debian's `7zip` and links its `7zz` to `7z`.

**Memory (Round 5B).** Left to itself 7-Zip sizes its dictionary and threads to the host, and
`-mx=9` with every core reached about 2.4 GB resident on a 4 GB / 2 vCPU server, where the
kernel killed it half way through the archive. The seal now always passes `-mx`, `-md` and
`-mmt` explicitly, chosen from the table in `seven-zip-levels.ts` — the strongest row whose
measured peak fits `min(BACKUP_SEVEN_ZIP_MEMORY_MB, MemAvailable − BACKUP_SEVEN_ZIP_HEADROOM_MB)`
(defaults 600 and 256 MiB). Peak resident memory of `7z a`, 7-Zip 23.01, over a synthetic dump
(`scripts/measure-seven-zip-memory.sh`; wall time on a shared 4-CPU box):

| Level (`-mx` / `-md` / `-mmt`) | Peak RSS | Archive (150 MB input) | Wall time |
| ------------------------------ | -------- | ---------------------- | --------- |
| 9 / 64m / 2 (`max`)            | 687 MiB  | 131 MiB (620 MB input) | 12m 39s   |
| 9 / 64m / 1 (`high`)           | 680 MiB  | 32 MiB                 | 4m 18s    |
| 7 / 32m / 1 (`balanced`)       | 376 MiB  | 32 MiB                 | 3m 40s    |
| 5 / 16m / 1 (`light`)          | 192 MiB  | 33 MiB                 | 2m 47s    |
| 3 / 4m / 1 (`minimal`)         | 38 MiB   | 46 MiB                 | 0m 24s    |

The default budget selected `balanced` (`-mx=7`, one thread). **That table is superseded by
§ Speed below**; it is kept as the 2026-10 measurement. `BACKUP_SEVEN_ZIP_LEVEL` and
`BACKUP_SEVEN_ZIP_THREADS` are only ceilings on the choice. When not even the lightest plan fits, the run is refused before the dump with `backup.memory_insufficient`; a 7-Zip (or `pg_dump`)
the kernel kills anyway is recorded as `backup.tool_oom_killed`. Neither is retried by the
scheduler for an hour. 7-Zip, `pg_dump` and the verification's `pg_restore` run under
`nice -n 10` and `ionice -c3` (`-c2 -n7` where idle is refused, nothing where the binaries are
missing). The verification's `pg_restore` also runs `--jobs=1` with
`maintenance_work_mem=64MB` and no parallel index workers for its own session.

### Speed: the seal uses the cores it is allowed (2026-11)

**The incident.** The owner's server (aarch64, 4 vCPU / 8 GB) took 26 minutes to seal a 196 MB
archive from a ~2 GB dump. Cause: `seven-zip.ts` rewrote `-mmt` to 1 whenever a CPU quota was in
force (always: the default is 70), and the table's strongest rows were `-mx=9 -md=64m`, about
1.3 MiB/s per core on dump-like text.

**What changed.**

- _Threads follow the container._ `cgroup-limits.ts` reads the cgroup CPU quota (v2 `cpu.max`,
  v1 `cfs_quota_us / cfs_period_us`), floors it, takes at least 1 and at most the host's cores.
  `BACKUP_SEVEN_ZIP_THREADS` (default now 16) is a ceiling on that. The CPU quota setting stays
  a duty cycle on the whole process, so with N threads it allows `percent` of N cores, and the
  bot keeps its share through `nice`/`ionice`; the old forced `-mmt=1` (`cappedThreadArgs`) is gone.
- _Memory follows the container too._ `readMemAvailableMb` is now the LESS of the host's
  `MemAvailable` and the cgroup's `memory.max` (v1 `limit_in_bytes`) minus usage not counting
  reclaimable page cache: clean, unmapped file pages on either LRU list, the same rule the
  heavy-job gate's container floor uses (OPS-01). Before, a role limited to 819 MiB on an 8 GiB host was told it had
  gigabytes.
- _A plan, not a fixed level._ A row fixes `-mx` and `-md`; the thread count is the allowed cores,
  reduced until the memory estimate fits `min(BACKUP_SEVEN_ZIP_MEMORY_MB, available - headroom)`.
  Among the rows that fit the highest estimated throughput wins; the last-resort row (`-mx=3`,
  1.5x the archive size) is used only when nothing else fits.
- _Estimate._ LZMA2 with the binary-tree match finder (`-mx` 5+) runs `-mmt=N` as `floor(N/2)`
  block coders, each with its own dictionary. `peak MiB = blocks * (12.5 * dictMiB + 32) + 48`
  (`-mx` 5+), `blocks * (9.5 * dictMiB + 16) + 16` (hash-chain, `-mx` 4 and below). The unit
  tests assert the estimate is not below any measured peak below.
- _Rows._ `balanced` 5/16m, `fast` 5/4m, `compact` 5/1m, `minimal` 3/4m (last resort). The
  `-mx=9/7` rows are gone: on database text they were 3 to 8 times slower for an archive no
  smaller.
- _pg_dump_ was already written `--format=custom --compress=0` when the archive is 7-Zip (E4,
  `uncompressed: true`), so nothing is compressed twice; `pg_restore` reads an uncompressed
  custom dump as any other. Custom format cannot be dumped with `--jobs`.

**Measured** (`scripts/measure-backup-pipeline.sh`, this repository's sandbox: x86-64, 4 vCPU,
16 GB, 7-Zip 23.01, PostgreSQL 16; synthetic ledger table, 9.5 M rows, custom-format dump
2611 MiB, ratio about 10:1 like the owner's). Unthrottled; "verify" is `7z t` + `7z x` +
`pg_restore` into a scratch database; "deliver" is network time and not measurable here.

| Plan (`-mx` / `-md` / `-mmt`) | dump | seal              | peak RSS | archive | verify | size vs before |
| ----------------------------- | ---- | ----------------- | -------- | ------- | ------ | -------------- |
| 9 / 64m / 1 (before)          | 23 s | 2243 s (37.4 min) | 680 MiB  | 255 MiB | 104 s  | 1.00x          |
| 5 / 4m / 4 (`fast`, new pick) | 24 s | 265 s (4.4 min)   | 135 MiB  | 266 MiB | 80 s   | 1.04x          |
| 5 / 16m / 4 (`balanced`)      | 24 s | 428 s (7.1 min)   | 485 MiB  | 245 MiB | 71 s   | 0.96x          |
| 5 / 1m / 4 (`compact`)        | 24 s | 244 s (4.1 min)   | 48 MiB   | 268 MiB | 83 s   | 1.05x          |
| 3 / 4m / 4 (`minimal`, last)  | 24 s | 139 s (2.3 min)   | 183 MiB  | 386 MiB | 71 s   | 1.51x          |

Slice figures that chose the rows (400 MB of the same dump, one thread): `-mx=9 -md=64m` 318 s
and 37 MiB; `-mx=7 -md=32m` 302 s; `-mx=5 -md=16m` 183 s and 35 MiB; `-mx=5 -md=4m` 117 s and
40 MiB; `-mx=3 -md=4m` 29 s and 56 MiB (1.5x, hence last resort). `-mmt=2` and `-mmt=3` do not
add a block coder (peak 199 MiB at 16m, as for 1); `-mmt=4` doubles it (485 MiB), `-mmt=8` is
955 MiB.

With the default 70 % duty cycle the seal takes about 1/0.7 of those times: `fast` on 4 cores
is about 6.3 minutes of seal, 7.1 minutes with the dump, inside the 8-minute target, with
135 MiB of 7-Zip memory. The before-run is one core unthrottled; the owner's 26 minutes for
2 GB at 70 % is consistent with it. These are sandbox numbers: the owner's aarch64 server has
not been measured with this change.

### Delivering the parts: the real cause, the resend, the re-delivery (NEXA-BACKUP-DELIVERY)

**What happened.** On the owner's test server the 197 MB «آرشیو ربات قبلی» archive (5 parts,
45/45/45/45/16 MB) ended part 1 `OUTCOME_UNKNOWN` «The request did not complete: fetch failed»,
parts 2–5 `NOT_ATTEMPTED`, and the legacy compaction failed `archive_not_delivered`. Two causes,
both in the code: the transport used Node's global `fetch`, whose bundled undici dispatcher
has its **own** `headersTimeout` and `bodyTimeout` of **300 s** beneath the 10-minute
`BACKUP_DELIVERY_TIMEOUT_MS` (a 45 MB upload on a slow link, or Telegram taking its time to
store the file before it answers, is cut off by undici and reported as `fetch failed`); and
the transport kept only `error.message`, so the real cause on `error.cause`
(`UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_SOCKET`, `ECONNRESET`, …) was never recorded. Which of
them it was on that run cannot be recovered from its row.

**The transport now** (`telegram-backup-delivery.ts`) speaks HTTP through `node:https`
directly — Node offers the bundled `fetch` no other dispatcher without the `undici` package —
so its only deadline is `BACKUP_DELIVERY_TIMEOUT_MS`. The part is a byte range streamed from
disk with an exact `Content-Length`, never buffered. Every failure's detail names the whole
cause chain with each `code`, how many bytes had been written and after how long; the same
goes to the log. A connection never made is `FAILED_DEFINITIVE` with `CONNECT_FAILED`: not one
byte reached Telegram.

**The resend rule (owner, round NEXA-BACKUP-DELIVERY).** The Bot API gives a bot no way to
look a document up in a chat — no search, no history — so whether a part whose answer was
lost arrived **cannot be checked**. The owner's rule decides: **sent twice is acceptable, lost
is not.** Such a part is sent again within the bounds above; the two copies are
byte-identical (same part, same SHA-256), and the resend's caption says «ارسال دوباره». A
refusal (4xx) is never resent: the same bytes would be refused the same way.

**Kept on the server by design.** The Mirza restore's protective and post-import backups and a
server-move member are `deliver: false`: nothing is sent, as designed. Their row now records
`delivery_reason` `LOCAL_ONLY_IMPORT` / `LOCAL_ONLY_SERVER_MOVE` and the detail «طبق طراحی فقط
روی سرور نگه داشته شد (بکاپ ایمپورت)», and the Web Admin shows «فقط روی سرور (طبق طراحی)» instead
of a delivery that did not happen. A row from before this release with the old English detail
reads the same way.

**«ارسال دوبارهٔ بخش‌های نرسیده»** (the backup history, `backup.run`, audited as
`backup.redeliver_requested`): sends again, in order, only the parts of a finished, verified
run that carry no Telegram message id, from the archive still on this host, through the same
resend rule, then the summary. A run's re-delivery holds its own lease
(`redelivery_owner` / `redelivery_lease_until`), so a double press, or a press racing the
compaction, answers «در جریان است» instead of sending twice at once. Never offered for a run
kept on the server by design, a running or unverified run, or one whose archive is gone. The
destination is decided at the press, like a run's: if the operations group became unusable in
between and the dedicated chat is configured, the missing parts land there.

**The part size** is `backup.part_mb` on «زمان‌بندی بکاپ خودکار»: 10–45 MiB, default 45 (under
Telegram's 50 MB bot limit with room for the envelope). Smaller parts are shorter uploads and
cheaper resends on a slow link. It applies from the next backup.

**The legacy compaction** keeps its gate exactly: nothing is deleted unless every part of the
«آرشیو ربات قبلی» archive has a Telegram message id. Before it fails, it re-delivers the
archive's missing parts (bounded to 30 minutes) and applies the same gate again; its card lists
each part, its state and the reason.

### Restoring a backup that came in parts

- **On Windows:** put every part in one folder and open the `.001` with 7-Zip; it asks for the
  backup password and yields `manifest.json` and the dump (`pg_restore` reads the dump).
- **`botctl restore --target <empty-db> <part.001> <part.002> …`** on the server: joins the
  parts in name order inside the api container, asks for the password (no echo) when the
  archive is a 7z, and restores into the EMPTY database you created (`createdb` first); the
  live database is refused.
- **`backup verify|restore`** (the CLI): repeat `--archive` for every part, or name the `.001`
  alone; add `--password-stdin` for a 7z. A missing part is refused by name.
- **The Web Admin** («عملیات بازیابی»): choose every part at once; the browser joins them in
  order without reading them and refuses a set with a gap; for a 7z, type its password before
  «بررسی» (used for that verification only, never stored — a verified 7z is re-sealed under
  the keyring in place, so the executor never needs it). Then the ordinary restore.
- **«آرشیو ربات قبلی» and a later daily backup:** the archive the legacy compaction takes
  (`docs/legacy-migration/compaction.md`) is an ordinary full backup with its own title;
  restoring it gives back the legacy rows the compaction removed. A daily backup taken after
  the compaction is restored the same way and holds the compacted state.

## Data retention (Round 4 PR-E, E3)

Two worker sweepers, hourly, in batches of 5000, skipped while a recovery holds the
installation:

| Setting                                  | Default | Removes                                                     | Never removes                                                            |
| ---------------------------------------- | ------- | ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `retention.outbox_published_days`        | 7       | outbox messages PUBLISHED before the cutoff                 | an unpublished, failing or exhausted message; `processed_messages`       |
| `retention.idempotency_interactive_days` | 7       | `WEB` and `TELEGRAM` idempotency keys older than the cutoff | `WORKER`/`SCHEDULER`/`API` keys (importer and money jobs' re-run safety) |

Audit logs are never deleted by any job. (v0.9.7: the interactive keys' default went from 30
to 7 days; the round's "audit log: 90 days" is OQ-V097-P2-01 — the audit table is append-only
by trigger, so nothing deletes it until the owner answers.)

### Data compaction (Round 9 C3)

The round prompt calls this "R5D"; no earlier R5D record exists in the repository, so it is
built from the prompt's description, beside E3 above and the legacy compaction
(`docs/legacy-migration/compaction.md`) and repeating neither. Code:
`apps/api/src/modules/platform/data-compaction/`; the allow-list with the reason per table and
the protected tables is `application/allow-list.ts`, held by
`tests/unit/data-compaction-allow-list.test.ts` and `tests/integration/data-compaction.test.ts`.

**Removing is the default (v0.9.7).** `retention.compaction_mode` starts at `APPLY` («حذف»): the
worker's daily pass (SYSTEM_JOB, `maintenance.run`) removes what is past its retention. The
v0.9.7 migration moved an installation that had stored `DRY_RUN` to `APPLY` too, with one
`settings.set` audit row per tenant and no message to anyone; a stored day value was left as
the operator set it. `DRY_RUN` («فقط شمارش») stays a choice: it records what the pass WOULD
remove and removes nothing. Until v0.9.7 the default was `DRY_RUN`. The Web Admin («بکاپ و بازیابی» → «فشرده‌سازی داده‌های
قدیمی») shows the same dry run on request; the owner's CLI applies with a counted confirmation:

```bash
pnpm data-compaction                               # dry run: counts per table, records the run
pnpm data-compaction --apply --confirm-rows <n>    # n = the total the dry run reports NOW
```

| Setting                                 | Default | Removes (strictly older than the cutoff)                                                                                                                 | Never removes                                                                                       |
| --------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `retention.ops_notifications_days`      | 7       | a SENT or FAILED operations-lane notification, WITH its delivery attempts and released claims (0279 lets the delete through only in an APPLY pass)       | a PENDING notification or its evidence                                                              |
| `retention.customer_notifications_days` | 30      | a DELIVERED/FAILED/SUPERSEDED customer notification of a reminder, low-balance or reseller-minimum kind, or of an operation already stamped announced_at | PENDING and UNCONFIRMED; every payment, order, refund, wallet, ticket, direct-message and bulk kind |
| `retention.receipt_windows_days`        | 30      | a CLOSED `receipt_captures` window; a CLOSED `gateway_receipt_captures` window that no provider receipt names                                            | an open window; `payment_receipts`; `gateway_receipt_submissions`                                   |

Every days setting is 7 to 3650 (v0.9.7; until then 30 to 3650, with defaults 90 / 180 / 90). A pass runs in keyset batches of 5000, each its own
unit-of-work transaction (so the recovery quiesce refuses it) that re-checks scope activity,
removes one batch with its children, adds its counts to the `data_compaction_runs` row and
writes one `data.compaction.batch` audit row. Nothing starts while a recovery is in any active
state or a backup is running. There is no gateway webhook delivery table to compact: the only
webhook record is `gateway_invoices.last_webhook_delivery_id`, a settlement's dedupe, which is
protected, as are `processed_messages` and every ledger, payment, order, service, receipt,
refund, audit and legacy row. The nightly summary's cleanup line (L30) carries one more row:
what the day's APPLY passes removed per class, or what its dry run would remove.

## Configuration

Most of it is environment configuration in `/etc/nexa/nexa.env`: a dump is of the
whole database, and the restore CLI has to work when the database is what is broken.
The two things an operator changes in normal operation — whether automatic backups
run, and how often — are also in the Web Admin (see **The automatic schedule** below),
and the environment values are then only their defaults.

| Variable                     | Default                 | Notes                                                                              |
| ---------------------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| `BACKUP_SCHEDULE_ENABLED`    | `false`                 | The DEFAULT; a value set in the Web Admin wins.                                    |
| `BACKUP_INTERVAL_MS`         | 24 h                    | The DEFAULT; measured from the last **verified** run, not from process start.      |
| `BACKUP_TICK_MS`             | 5 min                   | How often the worker asks whether one is due. Not a readiness knob.                |
| `BACKUP_WORK_DIR`            | `/var/lib/nexa/backups` | On the data volume. Never `/tmp`.                                                  |
| `BACKUP_TELEGRAM_CHAT_ID`    | empty                   | The FALLBACK destination, used only with no operations group connected.            |
| `BACKUP_TELEGRAM_BOT_TOKEN`  | empty                   | Set with the chat id, or not at all. Its own bot, not the customer-facing one.     |
| `BACKUP_DUMP_TIMEOUT_MS`     | 2 h                     | The dump watchdog's CEILING (sized per run, below); also 7-Zip's seal limit.       |
| `BACKUP_RESTORE_TIMEOUT_MS`  | 2 h                     |                                                                                    |
| `BACKUP_DELIVERY_TIMEOUT_MS` | 10 min                  | Per send of one part: upload, Telegram storing it, and its answer. The only timer. |
| `BACKUP_PG_BIN_DIR`          | empty                   | Where `pg_dump`/`pg_restore`/`psql` live, if not on `PATH`.                        |
| `BACKUP_VERIFY_PGHOST`       | empty                   | v0.9.7: the verification's server; compose pins `backup-verify`. Empty: live.      |
| `BACKUP_VERIFY_PGPORT`       | 5432                    | Its port. Same credentials as `DATABASE_URL`.                                      |

The chat id and the bot token are refused unless BOTH are set or NEITHER is.
Neither set is a real configuration: the archive is verified and kept on the
server, which is a backup. One alone is an installation whose operator believes
their backups are leaving the host when they are not.

## Where the archive goes

Decided per run, at `DELIVER`, in this order (`RoutedBackupDelivery`):

1. **The operations log group's «💾 بکاپ‌ها» topic**, when a group is connected
   («گروه گزارش‌های مدیریتی» in the Web Admin). This is the canonical destination:
   scheduled runs, «تهیه بکاپ جدید» and the recovery's pre-restore backup all post
   there. Nexa creates the topic itself, through the same conditional claim as every
   other topic it owns, so two worker replicas delivering at once create it once. A
   topic an operator deleted is recreated — once per stale thread — and the archive is
   sent once more, which is safe only because Telegram's "thread not found" is a
   definitive refusal: nothing was posted.
2. **The dedicated chat** (`BACKUP_TELEGRAM_CHAT_ID` + `BACKUP_TELEGRAM_BOT_TOKEN`),
   only when no group is connected, when the group's latest check found a PROBLEM (bot
   removed, cannot send, no topic right) or its bot has no token, or when its topic
   could not be made ready — an answer or a thrown error — before anything was sent. It is the explicit fallback, kept so an
   installation configured that way keeps working unchanged.
3. **Nowhere**: the run is `NOT_ATTEMPTED` with nothing configured, or
   `FAILED_DEFINITIVE` naming why when a group is connected and unusable with no
   fallback. The archive is verified and on disk either way.

The status card's «مقصد ارسال فایل بکاپ» is computed by the same decision from the
database, so it names the recipient the next run would actually pick.

**Why the group's own bot, and not `BACKUP_TELEGRAM_BOT_TOKEN`.** Only a member of a
chat can post in it, and the group's bot is the one Nexa has verified is an
administrator there with the topic right. A second token is therefore not needed for
the group; the environment token is read only for the fallback chat. ADR-0011's
control that the backup chat is DEDICATED now applies to the operations group: its
membership is who can read the encrypted archives, so review it as such (an archive is
useless without the KEK, which never reaches Telegram).

A fallback is taken only when nothing was sent to the group. Once a send to the group
has been attempted its answer is the run's answer: an `OUTCOME_UNKNOWN` is never
followed by a copy anywhere else. The same part may be sent to the same destination again
under the bounded resend rule (§ Delivering the parts, above).

**Delivery never fails the backup.** A destination that cannot be resolved, a group
that is unusable, a channel that throws — each is recorded on the run's delivery
columns, and the run stays `SUCCEEDED` with its verified archive retained on the
server — also with «نگه داشتن نسخه روی سرور» off, which removes only a CONFIRMED delivery's
archive (§ Archive retention › Keeping no copy on the server).

**Above 45 MiB** the archive is delivered in parts (§ The archive, above). The old
"retained on the server" notice is gone: nothing above the ceiling stays home any more.

## Off-site copy: S3-compatible, write-only, object-locked (Phase 6A D0)

After DELIVER, every run that may leave the host (not a `deliver: false` run, not a cutover
rehearsal) copies the VERIFIED archive to S3-compatible object storage — AWS S3, MinIO,
Cloudflare R2, Backblaze B2, Wasabi. It is OFF until the owner sets all five of endpoint,
region, bucket and the key pair in `/etc/nexa/nexa.env`; one alone is refused at boot.

| Variable                           | Default | Notes                                                                    |
| ---------------------------------- | ------- | ------------------------------------------------------------------------ |
| `BACKUP_OFFSITE_ENDPOINT`          | empty   | An http(s) origin with no path: `https://s3.eu-central-1.amazonaws.com`. |
| `BACKUP_OFFSITE_REGION`            | empty   | `eu-central-1`; `auto` for R2.                                           |
| `BACKUP_OFFSITE_BUCKET`            | empty   |                                                                          |
| `BACKUP_OFFSITE_ACCESS_KEY_ID`     | empty   | A key that can PUT and nothing else (policy below).                      |
| `BACKUP_OFFSITE_SECRET_ACCESS_KEY` | empty   |                                                                          |
| `BACKUP_OFFSITE_PREFIX`            | `nexa/` | Objects land at `<prefix><backup id>/<part file>` and `…/index.json`.    |
| `BACKUP_OFFSITE_RETENTION_DAYS`    | `0`     | > 0: each object under COMPLIANCE object lock for that many days.        |
| `BACKUP_OFFSITE_PATH_STYLE`        | `true`  | `false` for virtual-hosted (`bucket.endpoint`) requests.                 |
| `BACKUP_OFFSITE_TIMEOUT_MS`        | 10 min  | Per object; a part is at most 45 MiB.                                    |

**What is sent.** The same ≤ 45 MiB parts Telegram gets — byte ranges of the one verified,
encrypted archive — each re-read and compared with the SHA-256 recorded after verification,
and sent with that digest as `x-amz-content-sha256` and its `Content-MD5`, so the store
refuses a body that differs. Then `index.json` (backup id, time, format, sizes and digests;
no key, no credential), LAST: an index present means every part before it landed. Nothing
is encrypted again: the archive is already ciphertext under the installation's key (or the
7-Zip password), so the bucket holds nothing readable without that key or that password.

**Write-only.** The client is one hand-written Signature V4 `PutObject` (no SDK: the whole
client is one request shape, pinned to AWS's own test vectors in
`tests/unit/backup-offsite.test.ts`). It never lists, reads or deletes. With a retention set
every PUT carries `x-amz-object-lock-mode: COMPLIANCE` and
`x-amz-object-lock-retain-until-date` (upload time + the days), and both are signed. In
COMPLIANCE mode nobody — not the key, not the account root — can delete the version or
shorten the date before it passes. Create the bucket **with Object Lock enabled** (it also
turns versioning on; a PUT to an existing key adds a version, it never replaces one).

**The policy the owner creates.** Give the installation its own IAM user (or MinIO/R2/B2
key) and attach exactly this, with the bucket name filled in:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "NexaWriteOnly",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:PutObjectRetention"],
      "Resource": "arn:aws:s3:::BUCKET/nexa/*"
    },
    {
      "Sid": "NexaNeverDeletes",
      "Effect": "Deny",
      "Action": [
        "s3:DeleteObject",
        "s3:DeleteObjectVersion",
        "s3:PutLifecycleConfiguration",
        "s3:PutBucketPolicy",
        "s3:PutBucketVersioning",
        "s3:PutObjectLockConfiguration",
        "s3:BypassGovernanceRetention"
      ],
      "Resource": ["arn:aws:s3:::BUCKET", "arn:aws:s3:::BUCKET/*"]
    }
  ]
}
```

No `s3:ListBucket`, no `s3:GetObject`: a stolen key can add objects and nothing else. Old
copies are expired by a lifecycle rule YOU set from your own account (after the lock date),
never by this installation. Restoring from the bucket is the owner's: download the parts with
their own credentials, then `botctl restore` as for parts from Telegram.

**Failure.** An upload that does not complete — refused, unreachable, timed out, a part whose
bytes no longer match — opens ONE installation-wide `backup.offsite_failed` (WARN, the owner's
ops group, BACKUPS topic), with counts and the provider's status code, never a key or URL. The
run stays `SUCCEEDED`, Telegram delivery is unaffected, and **nothing removes the local
archive** because of it (local retention is unchanged). The next run whose copy lands records
`backup.offsite_ok`. Objects already uploaded stay, locked.

**Before relying on it:** `sudo botctl backup offsite test` writes one small object under
`<prefix>offsite-test/` — locked for ONE day when a retention is set, which proves the bucket
accepts the lock headers — and reports in Persian: success with the bucket name and lock
state, or the status and a hint (key or policy refused; Object Lock not enabled on the
bucket; endpoint unreachable). Exit 0 written, 1 refused, 3 not configured. It needs no
database and no lock, and the credentials never leave `nexa.env`.

`deploy/bin/botctl backup` (the pre-update `pg_dump`) is NOT copied off-site: it is plaintext
and local by design (§ Relationship to `botctl backup`).

## The automatic schedule

«بکاپ و بازیابی» → «زمان‌بندی بکاپ خودکار» in the Web Admin: a switch, and an interval
chosen from presets (1, 3, 6, 12, 24 hours) or typed as a number with a unit (minutes,
hours, days). Bounds: 15 minutes to 30 days, the same as `BACKUP_INTERVAL_MS`. Saving
needs `settings.edit`; it is the ordinary settings write — versioned, idempotent and
audited — of two registry keys read on the installation tenant,
`backup.schedule_enabled` and `backup.interval_minutes`.

Each is NULL until somebody sets it, and NULL means the environment value. So:

- an installation configured through `nexa.env` keeps exactly its schedule, with no edit;
- a value set in the Web Admin wins over the environment, half by half;
- «بازگشت به پیش‌فرض نصب» writes NULL back.

The worker reads the schedule on **every tick**, so a change applies within one tick
and needs no restart. That is also why the scheduler is always started now: with the
schedule off, a tick decides nothing is due. `botctl status` reads the configuration,
not the database, so it reports the environment default only, and says so.

### After a failed scheduled run: backoff, not a retry every tick (Round 8)

"Due" is measured from the last **verified** backup, and a failure does not move it. Before
Round 8 the only pause after a failed scheduled run was the tick itself, so every
`BACKUP_TICK_MS` (five minutes) found the backup still due and dumped again — on a full
disk, a failed run every five minutes, each one more debris. Only a memory failure waited
(an hour). Now (`backup-retry-policy.ts`), counting the SCHEDULED runs that failed since the
last verified backup:

| Failures in the chain | Next scheduled attempt                                             |
| --------------------- | ------------------------------------------------------------------ |
| 1                     | 30 minutes after it finished                                       |
| 2                     | 1 hour                                                             |
| 3                     | 2 hours                                                            |
| 4 and more            | the next slot of the schedule, and never sooner than 2 hours after |

A memory failure keeps its hour when that is longer. A run reclaimed as abandoned counts
like any other failure. A manual backup is never held back and does not change the chain;
any verified backup ends it. The failure is ONE `backup.run_failed` condition for the whole
outage (its occurrence count rises; it is announced once, and closed by the next success).

### What a killed run leaves behind

A run that fails removes its whole workspace (in its `catch`, and again in `finally` if the
`catch` could not). A run whose **process** died cannot, so:

- on SIGTERM the process removes its in-flight run's plaintext (never the archive);
- at worker start, and inside every run once it holds the one-backup lock, the orphan sweep
  removes a run directory whose row is terminal, whose lease heartbeat is older than
  `BACKUP_LEASE_STALE_AFTER_MS`, whose files nobody has written for that long, and that no
  unfinished recovery names. The whole directory goes only for a FAILED run its own process
  failed before verification passed; for any other terminal run — a SUCCEEDED one, one that
  had verified, and one reclaimed as abandoned (a restored database always holds such a row,
  for the run whose dump it is) — only the plaintext goes, so a good archive, the newest above
  all, is never this sweep's to remove. A run that fails AFTER verification keeps its archive
  too. A RUNNING row, a live
  lease, a fresh write and a directory with no row in this database are never touched.

### The dump watchdog (2026-11-13)

On the owner's test server a manual backup read stage `DUMP` from 08:32 to 10:22, when it was
closed `FAILED` at the very second the Mirza import's protective (`PRE_RESTORE`) backup started.
What the code says about it:

- **What closed it** was that next run's `reclaimStale` (`backup.lease_expired`), the only thing
  that closed an abandoned run: the owning process had stopped refreshing its lease at least 15
  minutes before. A live process refreshes it every minute whatever its dump is doing (unless
  every heartbeat failed for 15 minutes), so the likeliest story is that the process running the
  backup (the API, for a manual backup from the Web Admin) stopped — restarted or killed —
  taking its `pg_dump` with it (`init: true`), and the row then simply
  stayed `RUNNING`/`DUMP` until somebody took another backup. Two hours in `DUMP` was not two
  hours of dumping.
- **What the code rules out**: a pipe deadlock (`pg_dump` writes `--file`; stdout and stderr are
  always drained; 7-Zip runs after the dump, on the file, never piped to it) and the old
  two-hour timeout (it would have fired at 10:32 with `backup.tool_failed`, not at another run's
  start).
- **What it could not rule out**, and is now bounded: `pg_dump` takes ACCESS SHARE on every table
  first and, without `--lock-wait-timeout`, waits for as long as any session holds one ACCESS
  EXCLUSIVE (a TRUNCATE, DROP, ALTER, VACUUM FULL or migration — the legacy cleanup's VACUUM FULL
  runs with no statement timeout, and the migrator's connection has no lock timeout).

So, now:

- **Every scheduler tick closes abandoned runs** (`BackupService.reclaimAbandoned`), schedule on
  or off, due or not: a run whose process died is `FAILED` (`backup.lease_expired`) and reported
  within one tick of its lease going stale (≤ 15 + 5 minutes), not when the next backup starts.
- **The dump has a deadline sized from the database**:
  `min(BACKUP_DUMP_TIMEOUT_MS, 20 min + 5 min × pg_database_size in GiB)` — 20 minutes for an
  empty database, 25 for 1 GiB, 40 for 4 GiB, the two-hour default ceiling from 20 GiB. 5 min per
  GiB is about 3.4 MB/s, far below what `pg_dump` writes even under the backup's CPU quota, so a
  slow dump is never stopped and a stuck one is stopped in tens of minutes. A size that cannot be
  read gets the ceiling. `BACKUP_DUMP_TIMEOUT_MS` below 20 minutes is used as is, for every size.
- **`pg_dump --lock-wait-timeout=300000`** (5 minutes per table lock): a table held exclusively
  fails the dump as `backup.dump_lock_timeout`, with the table and the session holding it
  (pid, `application_name`, state, the first 300 characters of its query) in the run's failure
  text. The scheduler's backoff retries it like any failure.
- **The dump's session is named** `nexa-backup-dump-<token>` (`PGAPPNAME`). At the deadline the
  watchdog first reads that session from `pg_stat_activity` / `pg_locks` / `pg_blocking_pids` —
  the lock it waited for, on which relation, and who held it, or its wait event when it waited on
  no lock (`ClientWrite` is a client that stopped reading) — and records it; then it kills
  `pg_dump`'s whole **process group** (SIGTERM, SIGKILL five seconds later), so nothing it started
  survives it. The run is `FAILED` with `backup.dump_timeout`, the workspace (the partial dump) is
  removed, and the ops group gets the ordinary `backup.run_failed` line naming the code and, when
  it waited on a table, the table (never the holder's query: that stays in the run's redacted
  failure text and the event's context).

## Scheduler health

The worker's health check includes the backup scheduler. Before this release the
scheduler reported "stalled" from start until its first tick, which arrived one whole
`BACKUP_TICK_MS` (five minutes) later — longer than the container health check waits —
so a fresh deploy with backups on was reported unhealthy, and `BACKUP_TICK_MS=30000`
was used in production to hide it. Now:

- `start()` runs the first check immediately (safe: one tick at a time in a process,
  one backup at a time in the installation by the partial unique index);
- the scheduler is healthy from `start()` for three tick intervals before any tick
  has completed, after which health is purely progress-based (`LoopProgress`, the
  same rule every other worker loop uses);
- a backup this process is running counts as progress for as long as its LEASE
  heartbeat is alive (refreshed every minute; silent for `BACKUP_LEASE_STALE_AFTER_MS`,
  15 minutes, means abandoned) — the same rule another process uses to reclaim it. There
  is no run-length budget, because the checksum, encrypt and decrypt stages stream the
  whole database with no timeout of their own, so a large legitimate run is never
  reported stalled and a run whose heartbeat stops always is.

**`BACKUP_TICK_MS=30000` is no longer needed.** It is harmless if left set; remove it
at your convenience.

**The client tools must be version-compatible with the server.** `pg_restore`
cannot read a dump from a newer `pg_dump`. The manifest records both versions
so a restore years from now can tell which way round it is.

## Commands

```bash
pnpm backup run                                  # take one now, trigger MANUAL
pnpm backup list [--limit N]                     # recent runs and their delivery state
pnpm backup verify --archive PATH                # decrypt and checksum; touches no database
pnpm backup restore --archive PATH --target DB   # restore into an explicit, empty database

# Another installation's archive: a 7z made with a backup password, password on stdin.
read -rs P; printf %s "$P" | pnpm backup verify --archive PATH.7z.001 --password-stdin
```

`backup:dev` is the `tsx` variant for a development checkout. In a deployed
installation the same commands run inside the running **api** container, which
has the backup volume, the keyring and the database configuration. Exactly:

```bash
C='sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml'

$C exec -T api node dist/backup.cli.js run;  echo "exit=$?"
$C exec -T api node dist/backup.cli.js list --limit 10
$C exec -T api node dist/backup.cli.js verify --archive /var/lib/nexa/backups/<id>/archive.nxb

# A restore needs an EMPTY target you created first; never the live database.
$C exec -T postgres createdb -U nexa nexa_restore_test
$C exec -T api node dist/backup.cli.js restore \
    --archive /var/lib/nexa/backups/<id>/archive.nxb --target nexa_restore_test

# Another installation's archive: a 7z made with a backup password. Copy it IN, pipe the
# password on stdin (never an argument), and remove the copy afterwards. (--kit is refused:
# the Recovery Kit is removed.)
$C cp old.7z.001 api:/var/lib/nexa/backups/old.7z.001
$C exec -T -u root api chown node:node /var/lib/nexa/backups/old.7z.001
read -rs P; printf %s "$P" | $C exec -T api node dist/backup.cli.js verify \
    --archive /var/lib/nexa/backups/old.7z.001 --password-stdin; unset P
$C exec -T api rm /var/lib/nexa/backups/old.7z.001
```

`exec` into the RUNNING api container, which already has the backup volume
mounted, the keyring and the database configuration — the same process role
whose Web button runs this pipeline. `nexa` is the installer's
`POSTGRES_USER`/`POSTGRES_DB` (`/etc/nexa/postgres.env`).

`run` exits `0` on success, `1` on a failed run, `2` when another backup already
holds the lock, `3` when the backup succeeded but cleanup did not — which
means plaintext dump bytes or a scratch database are still on the host — and
`4` when a recovery is restoring the installation (QUIESCING through
RESTARTING). The CLI asks the SAME predicate the scheduler and the Web button
ask (`Container.recoveryQuiesced`), before it does anything else, so a refused
`run` writes nothing. A backup taken during a restore would dump a database that
is about to be renamed away; the recovery takes its own pre-restore backup.

`verify` and `restore` decrypt into a private `0700` directory
`BACKUP_WORK_DIR/.cli-<verb>-XXXXXX` and remove it when they finish, success or
not — never `/tmp`, which in the container is outside the backup volume. If the
command is killed before it can clean up, the backup housekeeping removes the
directory once nothing has written it for the plaintext grace window (below).

`verify` deliberately builds no container and opens no database connection. It
is the command for the situation everyone verifies an archive in: the database
is gone.

`restore` has **no default target**. `--target` is required, the live database is
refused even when named explicitly, and a target that already holds tables is
refused — `pg_restore` into a populated database produces a half-merged result
that looks like it nearly worked.

```bash
createdb nexa_restore_test
pnpm backup restore --archive /var/lib/nexa/backups/<id>/archive.nxb \
                    --target nexa_restore_test
```

## Concurrency

One backup runs at a time, per installation, enforced by a partial unique index
in PostgreSQL rather than by any process. Two worker replicas is normal during a
rolling update; the second is told BUSY by the database.

A run that dies takes its lock with it until the lease expires (15 minutes
without a heartbeat), after which the next scheduler tick (every tick, schedule on or
off), or the next run, closes the abandoned one as `FAILED` and reports it. The abandoned run's files are left in place and named on
its row — a process that has stopped reporting may still be writing them.

## Encryption

AES-256-GCM, with a fresh random data key per archive wrapped under a key from
the installation's keyring — the same keyring the rest of the secrets use. One
key encrypts, every held key decrypts, so a rotation is an overlap: an archive
taken before a rotation still opens afterwards, provided the retired key stays
in `SECRETS_KEYS`.

**Do not retire a key while an archive you might need still names it.** The
archive header records which key it needs and the error names it, but a key you
have deleted is not recoverable from that message.

Nothing about the key reaches the Telegram caption, the manifest, the run row,
the log, or an error message.

**A backup made with a backup password is self-contained.** Its bundled keys are wrapped with
the password inside the archive (a distinct label that binds the backup id, key id and
fingerprint, so it can never be confused with a Recovery Kit). On restore the password opens the
archive, the bundled keys are used decrypt-only for that recovery alone (never stored), and
before the cutover every secret in the restored database is rewrapped under the NEW server's
active key; the summary says "rewrapped N secrets under <key id>". This holds even when the
other server's key has the **same id** with different material: ids alone are never trusted,
the secrets are actually decrypted before anything is cut over. Only an **old archive**
(made before this existed, no `keys.json`) or a keyring-only **`.nxb`** (no backup password)
from another server cannot be restored: the Recovery Kit that once opened them is removed.

New installations name their key `install-<YYYYMMDD>-<8 hex>`; existing ids are unchanged.

## What this does NOT do

Stated because ADR-0011 required these and V1 does not have them.

**No off-server copy unless you configure one.** By default the archive lives on the same
server as the database it protects, plus whatever Telegram holds. Phase 6A D0 adds the
write-only, object-locked S3 copy above; it is off until its credentials are set.

**The off-host copy is Telegram, in parts (OQ-E5-OFFHOST, resolved).** Delivery of every
part to the BACKUPS topic is the off-host copy, whatever the archive's size. A partial
delivery is an alert, never a copy. An object-storage destination remains possible later
behind the same router; nothing needs it now. A part can also be downloaded from the run
(`/backups/<id>/archive?part=N`), byte for byte as delivered.

**No retention of the Telegram copies.** The Bot API can delete only messages
younger than 48 hours, so pruning the group's old documents is manual. Archive
FILES on the server do have a retention policy now — see below.

**No unbounded resend of an ambiguous delivery.** A part whose outcome was never observed
is sent again at most twice more in the run (§ Delivering the parts); after that it is
recorded as `OUTCOME_UNKNOWN` and left for «ارسال دوبارهٔ بخش‌های نرسیده» or a person. Check
for them with `pnpm backup list`; the archive is on disk either way.

**No enforcement of who can read the channel.** The archives go to the operations
log group's backups topic (or the fallback chat): review that group's membership and
write down who is in it. Nothing in this codebase can check that, and anyone in that
group holding the KEK has your whole database.

## Archive retention and housekeeping

The worker runs a housekeeping pass every 15 minutes (first pass 90 seconds after
start), beside the scheduler. It does nothing while a recovery holds the
installation — it asks the same quiesce predicate as every backup trigger.

**After every successful run** the same retention runs at once (Round 8), not only on
the 15-minute tick, so the volume holds the policy plus the run in flight. A failure
there is logged and never changes the run's outcome.

**Disk preflight (Round 8).** Before the dump starts the run compares the volume's free
space with the last verified run's dump plus archive, times 1.5. Short of it, the run is
refused as `backup.disk_insufficient` with «فضای دیسک کافی نیست (آزاد: X گیگابایت، لازم:
Y گیگابایت)» and ONE `backup.disk_threshold_exceeded` event (the housekeeping pass's own
condition, key `backup.disk`), not a second `backup.run_failed`. The Web Admin backup card
shows free, total and required space and warns when free is below required.

**CPU quota (Round 8).** `backup.cpu_limit_percent` (default 70, 10–100) is a share of
wall time for 7-Zip and the verification's `pg_restore` together (they run one after the
other). The production container has no systemd, a read-only cgroup tree and no
`cpulimit`, so the limit is the one `cpulimit` implements: a 100 ms duty cycle of
SIGSTOP/SIGCONT on the child (`infrastructure/cpu-quota.ts`), read at each spawn. Since the
2026-11 speed round 7-Zip no longer runs on one thread: it uses the cores the container is
allowed (§ Speed), so the share is `percent` of THOSE cores. The cost is wall time,
about 100/percent times the unlimited time; memory is not reduced.

**The verification's server is capped too (v0.9.7).** The quota above bounds the CLIENT; the
restore's index builds are the SERVER's work, and on the live `postgres` they ran uncapped
(150–200 % CPU on a 4-vCPU server). The verification now restores on the `backup-verify`
compose service (`docs/deployment.md`), which Docker caps at the same percent of ONE core
(`cpus`) and a memory limit from the host's RAM, with `VERIFY_RESTORE_PGOPTIONS` still on its
session. The dump stays on the live server, throttled as before. Without `BACKUP_VERIFY_PGHOST`
(development, tests) the verification restores on the live server as it always did. A
`backup-verify` that does not answer fails the verification — never a fallback.

**Archive files.** Two settings, on the generic settings page under the
operations group:

| Key                         | Default | Range  | Meaning                                                            |
| --------------------------- | ------- | ------ | ------------------------------------------------------------------ |
| `backup.archive_keep_count` | 3       | 1–1000 | the newest N **verified** archives always stay                     |
| `backup.archive_keep_days`  | 3       | 1–3650 | every archive stays at least this many days after its run finished |

A run's directory is removed only when it fails BOTH — outside the newest N
verified AND older than the days. Whatever the settings say, these are never
removed: the newest verified archive (its own clause, independent of the count),
a run still in flight, a run whose delivery outcome is `OUTCOME_UNKNOWN`, and any
backup an unfinished recovery names (its pre-restore backup, or the archive it is
restoring). Verified migration archives have the additional protection below.
FAILED runs' directories (normally already empty) are handled the
same way.

**The two retentions are coherent.** The directory goes first, then the run row
is stamped `archive_pruned_at`; the run-ROW purge (ADR-0027, 365 days) removes
only rows that carry that stamp. So a purged row can never orphan an archive. A
directory that NO row names (for example the pre-restore archive of a recovery
that cut over — its row lives in the displaced database) is never removed
automatically; delete it by hand once you are sure.

Copies elsewhere (Telegram, a laptop) are yours to manage.

### Keeping no copy on the server (owner, 2026-11-11)

«بکاپ و بازیابی» → «زمان‌بندی بکاپ خودکار» → **«نگه داشتن نسخه روی سرور»**, the registry key
`backup.archive_keep_on_host` (boolean, default **on**, read on the installation tenant only;
the ordinary settings write — versioned, idempotent and audited as `settings.set`). The old
comment «There is no zero: "keep nothing" is not a policy» changed ON PURPOSE: the two keys
above still have no zero, and keeping nothing is this switch.

- **On** (default): exactly the rules above and `backup.local_copies_keep`. Nothing changes.
- **Off**: once a run's Telegram delivery is **confirmed** — the run SUCCEEDED and verified,
  its delivery is `SUCCEEDED` and every recorded part carries a Telegram message id
  (`deliveredCopyPruneCandidates` with a keep of 0) — its archive and its whole working
  directory are removed right after the run (`BackupHousekeeping.afterRun`, called by the run's
  `afterSuccess`), then the row is stamped `archive_pruned_at`. Every removal writes ONE
  operations line naming the run, `backup.archive_removed_after_delivery` (BACKUPS topic).
- **Never removed by this rule:** a delivery that FAILED, is partial or `OUTCOME_UNKNOWN`; a
  run still in flight; a run whose verification did not pass; a run an unfinished recovery
  names; and a hosted bot's archive (hosted archives keep their own policy). Those keep the
  keep-count / keep-days pruning. A recovery's emergency `PRE_RESTORE` backup is never removed
  right after its run, because its recovery names it only once the run has returned; the
  housekeeping pass decides it later, while the recovery protects it by id.
- **"The newest verified archive is never pruned" is lifted in this mode only, and only for a
  confirmed-delivered archive** — the group holds that copy. Every other archive keeps the
  clause.
- Switching it back on restores nothing already removed.

Turning it off asks first: «بعد از رسیدن بکاپ به گروه تلگرام، فایل از روی سرور پاک می‌شود.
برای بازیابی باید فایل را از گروه تلگرام دانلود و در صفحهٔ بازیابی بارگذاری کنید.» While it
is off the card draws `keepCount` / `keepDays` greyed, with one line saying they now apply only
to backups whose delivery failed or is unknown. **A restore then starts from the file:** download
it (every part) from the group and upload it on the Recovery page — the same verify, confirm and
restore path as any other upload (§ Restoring from the Web Admin). When the newest page of the
history shows no archive on the host, the Recovery page leads with «بارگذاری فایل بکاپ».

**Plaintext debris.** A run abandoned mid-dump keeps its plaintext by design (its
process may still be writing), and a killed CLI `verify`/`restore` leaves a
`.cli-*` directory (judged by the newest mtime of the directory and its files; a
running CLI command also touches its directory every minute). Both are removed
once nothing has written them for the grace
window: the longer of 24 hours and `BACKUP_DUMP_TIMEOUT_MS +
BACKUP_RESTORE_TIMEOUT_MS + 15 minutes`. The directory of a RUNNING run is never
touched, and an archive is never touched by this sweep. Leaked scratch
DATABASES (`nexa_verify_*`, `nexa_rtest_*`) are still reported and not swept.

## Alerts

Every backup condition goes through the operational-event recorder, so it lands in
the notification centre (category BACKUPS) and the ops group's backups topic (the
`backup.` prefix route). Each is deduped installation-wide onto one open row and
closed by its `_ok` twin only when open — a healthy installation records nothing.

| Opens                            | Severity | When                                                                                                                     | Closes with                                                                                                                   |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `backup.run_failed`              | ERROR    | a run failed (the code in the line; a dump timeout or lock wait names the table), or an abandoned run was reclaimed      | `backup.run_ok`, the next successful run                                                                                      |
| `backup.delivery_failed`         | WARN     | a verified run's archive did not leave the host (`FAILED_DEFINITIVE` or `OUTCOME_UNKNOWN`)                               | `backup.delivery_ok`, a later run that delivered (or had no destination configured)                                           |
| `backup.cleanup_failed`          | ERROR    | a run, the debris sweep, or archive retention left plaintext, a scratch database or a directory behind                   | `backup.cleanup_ok`, when no plaintext is left on disk and EVERY leftover any run recorded (paths, scratch databases) is gone |
| `backup.disk_threshold_exceeded` | WARN     | free space on `BACKUP_WORK_DIR`'s volume is below max(1 GiB, 1.5 × (last dump + last archive))                           | `backup.disk_threshold_ok`                                                                                                    |
| `backup.offsite_failed`          | WARN     | the off-site (S3) copy of a verified archive did not complete; the local archive is kept                                 | `backup.offsite_ok`, a later run whose copy landed                                                                            |
| `backup.interval_exceeded`       | ERROR    | **overdue**: the schedule is on and the last verified backup is older than the interval × 2 (`BACKUP_OVERDUE_TOLERANCE`) | `backup.interval_ok`, when a verified backup lands or the schedule is switched off                                            |

The overdue alert is evaluated in the WORKER, so it catches a scheduler that is
running and not producing verified backups. A worker that is not running at all
is caught by `botctl status` (the worker is a required readiness service), not
by this alert. An installation that has never had a verified backup is measured
from the moment the worker started watching.

## Restore drill

Do this before you need it, and after any change to the keyring:

```bash
pnpm backup run                       # take one; note the id
pnpm backup verify --archive /var/lib/nexa/backups/<id>/archive.nxb
createdb nexa_drill
pnpm backup restore --archive /var/lib/nexa/backups/<id>/archive.nxb --target nexa_drill
psql nexa_drill -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
dropdb nexa_drill
```

Every run already verifies by restoring, so this drill is testing the part the
pipeline cannot test for you: that YOU can do it, with the keys you actually
hold, on the day it matters. On a deployed server, use the `$C exec -T api node
dist/backup.cli.js …` forms from § Commands, and `docs/vps-acceptance.md` § 7b
for the full checklist.

## Operating it honestly: what is on, what leaves the host, what has been measured

Added for FIX-14 (batch 2026-10-10). Every statement below is about what the code
does today; none of it is a measurement from a real installation.

**The schedule is OFF by default.** `BACKUP_SCHEDULE_ENABLED` defaults to `false`, so
a fresh installation takes no automatic backup until somebody switches it on — in the
Web Admin («بکاپ و بازیابی» → «زمان‌بندی بکاپ خودکار», applies within one
`BACKUP_TICK_MS`, no restart), or as the installation default with
`BACKUP_SCHEDULE_ENABLED=true` (and optionally `BACKUP_INTERVAL_MS`) in
`/etc/nexa/nexa.env` followed by `botctl restart`. `botctl status` prints
`scheduled backup   off` for the environment default only; the Web Admin page shows
the value in force.

**Nothing alerts while the schedule is off.** `backup.interval_exceeded` is evaluated
only when the schedule is on, and switching the schedule off CLOSES it. There is no
existing code that means "automatic backups are disabled", and reusing the overdue
code for it would make that condition mean two things, so this batch adds none: the
check is `botctl status` and the Web Admin page. A dedicated condition is a contracts
change for a later batch.

**Off-host is Telegram, in ≤ 45 MiB parts.** A verified archive is delivered to the
operations group's BACKUPS topic (or the fallback chat), split when it is larger. With no
destination configured, the archive is on this server only and copying it off the host is
a manual step.

**Integrity is checked on every run.** SHA-256 checksum, encryption, and a
VERIFY_RESTORE of the encrypted archive into a scratch database before delivery
(ADR-0025). Failures raise `backup.run_failed`, `backup.delivery_failed`,
`backup.cleanup_failed`, `backup.disk_threshold_exceeded` and, with the schedule on,
`backup.interval_exceeded` (§ Alerts).

### Recording RPO and RTO from a drill

No RPO or RTO has been measured for any installation; this repository holds no such
figure, and none should be quoted until a drill on the real host produces one. Run the
§ Restore drill against an ISOLATED database (`nexa_drill`, never the live one, never
staging) and record:

| Measure                          | How to read it                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Worst-case RPO (data you lose)   | the schedule interval plus the observed backup duration below                                                                        |
| Observed backup duration         | wall clock of `time pnpm backup run` (dump, encrypt, verify-by-restore, deliver), for the database size it had                       |
| Restore time (RTO, data part)    | wall clock from `pnpm backup restore … --target nexa_drill` starting to it finishing                                                 |
| Restore time (RTO, service part) | for a real Web Admin recovery: from confirmation to `/health/ready` answering 200 after the cutover (§ Restoring from the Web Admin) |
| Archive size                     | whether it is still under 50 MiB, i.e. whether the off-host copy still happens                                                       |

Write the date, release, database size and the five numbers into the installation's
own runbook, and repeat after a release that changes the schema materially or when the
archive approaches 50 MiB. A drill also proves the keys you actually hold can open the
archive, which no automatic check can.

## Restoring from the Web Admin

The CLI above is one way in. The other is **بکاپ و بازیابی** under **سامانه و
عملیات** in the Web Admin, which exists because the CLI requires a shell on a
host — and the day you need a restore most is the day you may not have one.

Four permissions, and they are four on purpose:

| Permission         | Severity | What it buys                                                   |
| ------------------ | -------- | -------------------------------------------------------------- |
| `backup.view`      | LOW      | the status, the history, a run's detail, the recovery requests |
| `backup.run`       | HIGH     | «تهیه بکاپ جدید» — the same pipeline, `trigger: MANUAL`        |
| `backup.download`  | CRITICAL | the ENCRYPTED archive. Never a plaintext dump                  |
| `recovery.restore` | CRITICAL | the confirmation that begins a destructive restore             |

Which seeded roles hold them: `owner` all four; `operator` and `observer`
`backup.view`; `technical` `backup.view` and `backup.run`. Download and restore
reach the owner alone.

**Upgrading an installation that predates this release.** Seeded roles are
written when a role is CREATED and never reasserted — deliberately, so that a
restart cannot restore a permission an operator withdrew — so these four
permissions do not reach a role that already exists. Migration
`0031_backup_recovery_role_backfill.sql` inserts exactly the eight
(role, permission) pairs above into existing SYSTEM roles, in every tenant,
conflict-free, and touches nothing else: no custom role, no role assignment, no
permission override, no other permission. It runs as part of the ordinary
`botctl update`, and a DENY override still beats what it grants. Without it the
Recovery section renders and every card in it answers access denied — which is
what a deployed installation did, and the defect that migration exists for.

### What a restore actually does

Nothing restores into the database serving the request. The sequence is, in
order, and every step is durable state on a `recovery_requests` row so the
operation survives a closed browser, a refreshed page, an API restart and the
executor's own restart:

1. **Upload.** A raw `application/octet-stream` body, streamed to a 0700
   directory with a random name, counted against `RECOVERY_UPLOAD_MAX_BYTES` as
   it is written. The declared filename is a label; it never becomes a path.
2. **Verify.** The container is parsed, the header validated, the key resolved
   from the server's own keyring, the payload authenticated-decrypted, the
   SHA-256 compared against the manifest, and the payload checked to BE a
   `pg_dump` custom archive. The browser never sees a key.
3. **Restore-test.** A real `pg_restore` into a real, randomly named, freshly
   created EMPTY database, which is then inspected for tables and a readable
   migration state and dropped. The plaintext dump is removed.
4. **Confirm.** `recovery.restore`, plus the phrase `RESTORE NEXA` typed exactly,
   bound to the artifact's SHA-256 and valid for ten minutes. A confirmation for
   one archive cannot restore another, and it cannot be replayed.
5. **Pre-restore backup.** A full backup with `trigger: PRE_RESTORE`, through the
   unmodified pipeline — dump, encrypt, and verify BY RESTORING. If it does not
   reach a verified success the recovery aborts here, before anything
   destructive. There is no break-glass path past this.
6. **Quiesce.** Durable writes across the installation are refused while the
   candidate is built, so the restored database cannot be stale on arrival.
   Reads keep working: an operator supervising a restore is reading.
7. **Restore the candidate, validate, cut over.** The archive is restored into a
   NEW database, validated (tables present, migration state readable and
   compatible, migrated forward if it is merely behind), and only then does
   production change — by two `ALTER DATABASE ... RENAME TO` statements.
8. **Readiness.** The same readiness computation the load balancer gets. A
   recovery is not successful because `pg_restore` exited zero.

### The displaced database, and why nothing drops it

The cutover renames the outgoing database to `nexa_pre_restore_<id>` and renames
the candidate into its place. **Nothing ever drops the displaced database.** It
is the rollback: two more renames put it back, with no restore and no archive
involved, and it is the only copy of the state the restore replaced.

That means disk does not come back by itself. After a recovery you have the
displaced database, the candidate (now live), and the pre-restore backup's
archive, and removing the first is a deliberate act taken once you are satisfied:

```bash
psql -c "SELECT datname FROM pg_database WHERE datname LIKE 'nexa_pre_restore_%'"
dropdb nexa_pre_restore_<id>        # only when you are sure
```

**Rolling back** — the two renames back, the stop/start order, and the
half-renamed state where nothing bears the live name — is
[`docs/recovery-rollback.md`](recovery-rollback.md), with the exact SQL.

### When the recovery container restarts mid-restore

The executor's lease owner is `recovery:<container hostname>`, and `docker
restart` keeps the hostname, so a restarted executor finds its OWN in-flight
recovery at once instead of waiting out the 15-minute stale-lease window:

- **Already cut over, waiting only on readiness** (`RESTARTING` with the cutover
  time and both database names on the row): it asks readiness again — up to six
  times, 5 s doubling to 30 s apart, because after a whole-stack restart Redis or
  the database may still be starting — and records
  `SUCCEEDED` (or `FAILED` with `recovery.readiness_failed`). Nothing destructive
  is left at that point, so finishing it renames, restores and drops nothing; the
  displaced database stays where it is. The audit row for keys that arrived by
  restore may be missing (that list lived in the dead process's memory).
- **Anything before the cutover**: recorded `FAILED`, never continued — a
  half-finished restore is not resumed by a process that did not watch it start.
  The quiesce is released and the candidate database is named on the row.

A container REPLACED (new hostname) or down for more than 15 minutes goes through
the stale-lease path instead: `FAILED` with `recovery.lease_expired`, cutover
facts kept on the row.

### Another installation's archive

**The Recovery Kit is removed (SFR A1, owner decision 2026-11-08): backups are self-contained.**
A 7z archive made with a backup password carries every key its secrets are sealed under,
wrapped by that password: on a fresh install, upload it and enter the password — nothing else.
An archive from another installation that does NOT carry its keys — a keyring-only `.nxb`, or a
7z from before self-contained backups — is refused: `recovery.archive_foreign_key` when the file
itself cannot be opened, `recovery.candidate_secrets_unreadable` when it opens but its secrets
do not. Nothing is restored in either case; the Web Admin says why in Persian.

The restore-test tries to decrypt the secrets INSIDE the backup (bot tokens, panel
credentials, payment-gateway keys, the backup password itself) with every key it can hold.
If any cannot be read it refuses with `recovery.candidate_secrets_unreadable` before anything
is confirmed, listing each kind and how many (the older `recovery.candidate_keys_missing`
only appears on old rows). You then have two choices:

1. Upload a backup made with a backup password instead (it carries its keys). The restore
   test reads secrets with this server's CONFIGURED keys and the archive's own keys only —
   never with a key a Recovery Kit imported before the kit was removed.
2. **«ادامه؛ این‌ها را دوباره وارد می‌کنم»** — continue anyway. You confirm the exact list;
   the unreadable values are cleared in the restored database and listed as items to re-enter
   (bots, panels, payment methods, backup, AI support) on the pages where they live. Nothing
   is cut over into unreadable secrets silently. The executor carries the imported keys into the restored database
   before the cutover, so they survive it. Details: ADR-0032 and
   `docs/recovery-kit-format.md`.

   Three consequences of choosing 2: a payment gateway's **refund card cannot be cleared**
   (clearing it would change a refund), so a backup whose list contains one cannot be restored
   here; a **bot whose token was cleared is stopped** until its token is
   entered again; and until every cleared value is re-entered the Web Admin shows an
   **attention strip** (`GET /secret-reentry`, `backup.view`) above every page, one row per
   value with a link to the page where it is entered. A row disappears as soon as its value
   is set again; the strip hides when none are left. After a restore the row in the history
   reports how many secrets were re-encrypted under this server's key and how many cleared.

### What the Web path does NOT do

**It does not restart anything.** The cutover needs no configuration change —
the connection string resolves to the renamed database — but the worker, the
monitor and the recovery executor are separate processes holding their own
pools, and their own pool error listeners are what let them survive it. A
`botctl` restart afterwards is still the tidier operational choice.

**It does not delete a displaced database, a candidate left by a refusal, or an
uploaded archive's workspace after success.** Debris is reported on the row and
in the operational log rather than cleaned up silently; a recovery that removed
its own evidence would be a recovery nobody could audit.

### Restoring a Mirza backup on the same page

The «عملیات بازیابی» card also takes a Mirza `.nxpkg` from Mirza2Nexa (Phase 7). It is NOT a
`.nxb` and does not replace the database: it is the Fresh Migration importer
(`docs/legacy-migration/nxpkg-importer.md` §10), executed by the deployed `recovery` role
(the standalone `migration` role runs it during rehearsals), into a
NEXA that holds no operational data yet (a non-empty installation is refused; nothing is deleted).
Before it writes anything it takes a verified `PRE_RESTORE` backup through this pipeline
(`preImportBackupRunId`; restoring it here undoes the import), and while it applies the whole
installation is quiesced exactly as during a restore (`recovery.quiesced`, the relay idle). One at
a time: a restore is not confirmed while a Mirza import is approved or applying, and the reverse —
both confirmations take one advisory lock and read the other inside their own transaction, and if
both ever committed the recovery executor claims the restore and fails it at once
(`recovery.confirmation_invalid`) before anything destructive. Both of the import's backups — the
protective one and the one after — run with `deliver: false`: verified and kept on this server,
recorded `NOT_ATTEMPTED`, never sent to Telegram (a restore sends nothing to Telegram, and the
archive holds every imported customer). Download them from the history like any local archive.

**Local retention during migration.** The backup run records its import id before dumping.
Housekeeping reads that association and the migration state in its candidate query. An
`APPROVED` or `APPLYING` import keeps its verified archives across retries and process
restarts. After completion, the final verified pre- and post-import archives stay for at
least 30 days after the import finishes. When a worker verified a post-import archive but
stopped before recording its id, the most recent verified post-import attempt can fill that
role. An unrelated backup that held the pipeline does not count as a post-import archive.
Archives linked by earlier versions receive the same protection. During an active approval
or apply, housekeeping also keeps older unlinked local-only migration archives started
since that approval. The recovery page copies uploaded bytes to its own workspace before
registering a verified backup id, so that recovery does not depend on the original local file.

A failed apply that may have started writing, or an import completed with discrepancies,
keeps its verified rollback point until a recovery succeeds with the same manifest backup id
and verified dump checksum or a subsequent clean import of the same source into the same
tenant succeeds. The recovery can use a separately saved and uploaded copy of that archive.
A failure recorded at `APPLY_PRECHECK` occurred before operational writes. The normal age,
count and local-copy rules apply after protection ends. A manual remediation with neither
durable result leaves the rollback point protected. Download and verify the encrypted archive
when the recovery plan needs another copy or a longer window. Store its password separately.

**A `deliver: false` run announces nothing.** Its `backup.run_ok` / `backup.run_failed` (and a
cleanup condition) are recorded on the operational-event writer WITHOUT the projection to the
operations group, so the run condition opens and closes as for any run but no Telegram message is
queued; and it does not touch the delivery condition at all — "not attempted on purpose" neither
opens `backup.delivery_failed` nor closes one as "not configured".

**Restoring the protective backup closes the import it protected.** That backup is taken while the
import is APPROVED, so the restored database carries the import row. Right after the cutover the
recovery executor closes every unfinished import created before it (`CANCELLED`,
`SUPERSEDED_BY_RESTORE`, key erased, lease released); the Mirza executor does the same on its own
ticks as a backstop. Nothing is re-imported, and later restores and uploads are not blocked.

## The Recovery Kit — removed

Removed in SFR A1 (owner decision 2026-11-08). A backup made with a backup password is
self-contained; keep the password somewhere other than the server and the backups.

An installation that imported a kit before then keeps the imported keys in `installation_keys`,
read-only and decrypt-only: a kit-assisted restore before v0.9.10 could leave live secrets sealed
under one. `sudo botctl secrets verify` lists what reads; `sudo botctl secrets rewrap` moves every
secret onto the active key. Nothing imports, exports or removes a key any more, and
`botctl backup verify|restore --kit` is refused with the reason.

### An imported key cannot be loaded

Each live imported record holds decrypt-only material wrapped under a configured key.
Removing that wrapping key from `SECRETS_KEYS` before rewrapping the record leaves the
record unreadable even when every application secret still decrypts.

1. Run `sudo botctl secrets verify`, then `sudo botctl secrets retire-check --key <imported-id>`
   and `sudo botctl secrets retire-check --key <wrapping-id>`. The first retirement check
   counts live secrets for the imported ID. The second also counts imported records that
   name the wrapping ID. A clean imported-key check does not remove or change the record.
2. Locate the exact historical wrapping key in offline escrow. Keep a verified backup and
   its recovery material. On an isolated recovery installation, verify that the old key can
   open the imported record. Follow the [keyring procedure](deployment.md#secrets-keys-and-rotation)
   to add the old pair to `SECRETS_KEYS` as a decrypt-only configured key and keep
   `SECRETS_ACTIVE_KEY_ID` on the existing active key.
3. Run `sudo botctl secrets rewrap` until it reports no remaining work or unavailable records.
   It moves the imported record's wrap to the existing active key and preserves the imported
   key itself. Run `sudo botctl secrets verify` and the retirement check for the wrapping ID
   again. Remove the old configured pair only when its check passes, then reload the roles
   with `sudo botctl restart`. Keep both historical keys and backup passwords in escrow for
   as long as a retained backup requires them.
4. If the exact wrapping material is missing or fails authentication, retain the wrapped
   record and investigate the historical backups and escrow copies. The supported workflows
   preserve imported records and removal tombstones during restore. Editing the table could
   break that protection. Keep the warning visible while waiting for recovery material.

## Relationship to `botctl backup`

`deploy/bin/botctl backup` is the deployment tool's own dump — a `pg_dump` taken
before an update so `botctl rollback` has something behind it. It is
unencrypted, undelivered, unverified, and local, and that is appropriate for
what it is: an update's safety net, taken and used minutes apart by the same
operator on the same host.

It is not a disaster-recovery backup and this pipeline does not replace it.
`botctl rollback` still never restores the database — the backup predates the
migration, so restoring it would discard every write made since.
