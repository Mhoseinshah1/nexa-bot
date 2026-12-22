# Deploying Nexa

How an installation is created, operated, updated and rolled back. The
reasoning behind these choices is in
[ADR-0022](adr/0022-deployment-topology.md); this is the operator's document.

## What is supported

|                  |                                                 |
| ---------------- | ----------------------------------------------- |
| Operating system | Ubuntu **22.04 LTS** or **24.04 LTS**           |
| Architecture     | `x86_64` (amd64) or `aarch64` (arm64)           |
| Disk             | at least 8 GB free on `/var`                    |
| Ports            | 80 and 443/tcp, and 443/udp, free and reachable |
| DNS              | a name already pointing at the host             |

The installer checks every one of these before it changes anything, and stops
with the specific problem if one fails. The port check covers **443/udp** as
well as TCP, because the edge publishes it for HTTP/3 and a service holding it
would let Caddy fail to bind after the install had otherwise succeeded. A rerun
on a host where Nexa's own edge already holds a port is not a conflict — but
that is established by asking Docker which containers PUBLISH the port and
whether every one of them carries this installation's own Compose project and
service labels. Not by a container name: a name is the operator's, so
`nexa-caddy-foreign` and a `nexa-caddy-old` left by a rename both satisfied the
prefix match this replaced. A preflight that cannot establish the holder
refuses.

## Architecture

Five containers on one host, behind Compose.

```
                    internet
                       │
                    :80 :443
                       │
                 ┌───────────┐
                 │   caddy   │  TLS, the Web Admin bundle, reverse proxy
                 └─────┬─────┘
                       │  edge network
                 ┌─────┴─────┐
                 │    api    │──────────────┬───────────────┐
                 └─────┬─────┘              │               │
                       │                    │  edge (Telegram, panels)
   data network ┌──────┴──────┐      ┌──────┴──────┐ ┌──────┴──────┐
                │             │      │   worker    │ │   monitor   │
          ┌─────┴─────┐ ┌─────┴────┐ └──────┬──────┘ └──────┬──────┘
          │ postgres  │ │  redis   │◄───────┴───────────────┘
          └───────────┘ └──────────┘
```

- **Caddy** is the only container that publishes a host port. It terminates
  TLS, serves the Web Admin, and proxies `/api/*`, `/health/*`,
  `/telegram/webhook/*`, `/payments/webhook/*` and `/payments/return/*` to the
  API.

  The Telegram webhook route is not optional. Its controller is at
  `/telegram/webhook/:botInstanceId` and is **not** under `/api`, so without its
  own route it falls to the SPA fallback and answers Telegram `index.html` with
  a 200 — which Telegram reads as "update accepted". Every update would be
  acknowledged and discarded, silently.

  The same holds for the two payment-gateway routes. `/payments/return/*` (a
  CentralPay customer's browser coming back from the bank) was missing until
  batch 2026-10-10: the customer was shown the admin login page instead of the
  302 back to the bot, and the verify the return exists to bring forward waited
  for the scheduled inquiry instead. `tests/unit/deployment-compose.test.ts`
  now reads every root controller and fails if any of its paths would reach
  the SPA. The route ships in `routes.caddy`, which `botctl update` moves with
  the image; until a release carrying it is deployed, CentralPay settles on the
  inquiry schedule alone.

- **PostgreSQL and Redis publish nothing.** They are on an internal network
  that Caddy is not attached to, so the internet-facing container has no route
  to the database at all.
- **api**, **worker** and **monitor** are the same image with different
  commands — `dist/main.js`, `dist/main.worker.js`, `dist/main.monitor.js`. All
  three reach the internet through the edge network: the worker because the
  notification dispatcher calls Telegram, the monitor because it probes
  operators' panels.
- **monitor** is a third role rather than a timer inside one of the other two.
  A panel probe is an outbound call to somebody else's machine with a timeout
  measured in seconds; on the API's event loop a fleet of slow panels becomes
  slow Telegram replies, and inside the worker it delays notification delivery.
  Panel health is written by this process and nowhere else, which is why
  readiness requires it: an installation whose monitor is dead serves every
  request correctly and reports every panel's health frozen at whatever it last
  was.
- Redis stores nothing yet (see ADR-0022) and runs without persistence.

## Filesystem layout

Four locations, with four different lifetimes.

| Path                    | Mode     | Contents                                              | Survives an update |
| ----------------------- | -------- | ----------------------------------------------------- | ------------------ |
| `/opt/nexa/deploy`      | 0755     | compose file, Caddy config, the env template          | replaced           |
| `/opt/nexa/lib`         | 0755     | `nexa-lib.sh`, shared by botctl and the installer     | replaced           |
| `/etc/nexa`             | **0700** | `nexa.env`, `postgres.env`, `redis.env`, `deploy.env` | **yes**            |
| `/var/lib/nexa`         | 0750     | release manifests, `current`, `previous`, the lock    | **yes**            |
| `/var/lib/nexa/assets`  | 0750     | each release's host assets, so a rollback has them    | **yes**            |
| `/var/backups/nexa`     | **0700** | database dumps                                        | **yes**            |
| `/usr/local/bin/botctl` | 0755     | the operator CLI                                      | replaced           |

Every file under `/etc/nexa` is mode `0600` and owned by root. Docker reads
them as the daemon, which is also root, so no container needs permission to.

**The application's database role (ADR-0037).** `/etc/nexa` also holds
`app-database.env`: `DATABASE_APP_URL`, the connection every process's pool uses, as
`nexa_app` — a role that owns no table and has no BYPASSRLS, so PostgreSQL row-level
security binds every statement. `DATABASE_URL` in `nexa.env` stays the owner's, for
migrations, dumps and restores. The installer, `botctl update` and `botctl restart` run
`nexa_ensure_app_db_role` after the migrations: it gives `nexa_app` its login and a
generated password (sent to psql on stdin) and only then writes the file, so no process is
pointed at a role that cannot log in; a later run reads the password back and re-asserts
it. Compose reads the file after `nexa.env` and treats it as optional: until it exists the
processes connect as the owner, where the policies are inert. The first `botctl update`
into the release that introduced it runs the previous `botctl`, so the switch happens at
the next `botctl restart` or update.

**Which role mounts which workspace (R12 F2).** The three named volumes the application
writes — `backups` (archives), `recovery` (uploads and restore scratch) and
`legacymigration` (the Mirza package) — are mounted only into `api`, `worker` and
`recovery`, the roles that read or write them. `monitor`, `provisioner` and
`assistant` mount none: a compromise of one of those is not a read of every backup
this installation holds. The environment is NOT split per role: every role reads
`nexa.env`, and the monitor (panel credentials), the provisioner and the assistant (AI
provider credentials) all decrypt with `SECRETS_KEYS`, so none of them can drop the key.

## Installing

On a fresh Ubuntu 22.04 or 24.04 host, with the admin domain's DNS already
pointing at it, download the latest release's installer and its checksum,
verify, then run it:

```bash
curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors --remote-name-all https://github.com/Mhoseinshah1/nexa-bot/releases/latest/download/install.sh{,.sha256} && sha256sum -c install.sh.sha256 && sudo bash install.sh
```

Or pin a release, which is what to do on any host you will want to reproduce:

```bash
curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors --remote-name-all https://github.com/Mhoseinshah1/nexa-bot/releases/download/vX.Y.Z/install.sh{,.sha256} && sha256sum -c install.sh.sha256 && sudo bash install.sh
```

`install.sh{,.sha256}` is **bash brace expansion** for `install.sh
install.sh.sha256`: it works in bash and zsh, not in plain `sh` or `dash`. In
those, name both URLs. The script is downloaded and checked _before_ it runs —
never `curl | sh`. To check its provenance as well as its integrity, with the
GitHub CLI:

```bash
gh attestation verify install.sh --repo Mhoseinshah1/nexa-bot
```

Run that way, with no arguments, the installer **asks** for what it needs:

1. the admin panel's domain (a bare hostname such as `admin.example.com`);
2. the e-mail Let's Encrypt sends expiry notices to;
3. the first owner's Telegram **numeric** id, then what the owner bootstrap
   asks for (the password hidden);
4. the Telegram bot token (hidden).

Each answer is validated the way the matching argument is, and asked again until
it is valid. Without a terminal it asks nothing: every input must then come from
arguments (`--domain`, `--acme-email`, and the rest of
[Non-interactive installs](#non-interactive-installs)), or it stops.

How the standalone `install.sh` works, and what it trusts:

- The release attaches three files: `install.sh`, `install.sh.sha256`, and
  `nexa-deploy-<version>.tar.gz` — the tagged `deploy/` tree, built
  reproducibly from the commit the release gate verified
  (`scripts/release-installer-assets.sh`). A keyless provenance attestation
  covers `install.sh` and the bundle.
- The attached `install.sh` **is** the tagged `deploy/install.sh` with exactly
  three lines filled in: the version, the repository and the bundle's sha256.
  The release refuses to publish a copy that differs anywhere else.
- Run alone, it refuses to continue unless it is root, then downloads that
  release's bundle over HTTPS only, checks it against the stamped sha256,
  refuses an archive with anything but files and directories under `deploy/`,
  unpacks it into a private temporary directory and runs the bundle's
  installer with your arguments. Nothing downloaded is unpacked or run before
  its hash matches. The temporary directory is removed afterwards, and the
  installer's exit status is returned.
- It installs **its own** version only. `--version` with another value is
  refused — download that release's `install.sh` instead. Updating an existing
  installation is `botctl update`, not the installer.
- `NEXA_INSTALL_BUNDLE_BASE_URL` replaces the download location. It exists for
  the test suite and the CI smoke; the stamped hash still decides which bytes
  are accepted, so it can only change where they come from.

From a checkout of the repository, `deploy/install.sh` runs as it always has,
using the files beside it:

```bash
sudo ./install.sh \
  --domain admin.example.com \
  --acme-email ops@example.com \
  --version v1.0.0
```

The installer will:

1. Preflight the OS, architecture, disk, ports and inputs.
2. Install Docker Engine and the Compose plugin from Docker's apt repository,
   verified by a `signed-by` keyring — never `curl | sh`. An existing Docker
   without Compose v2 is reported, not replaced.
3. Check that the release is reachable in the registry.
4. Create the layout and **generate secrets once**.
5. Resolve the version to an immutable digest and pull it.
6. Start PostgreSQL and Redis, migrate, provision the installation.
7. Start the whole stack and wait for readiness.
8. Create the first owner.
9. Configure the Telegram bot: ask for the token, validate it with Telegram, and
   register the webhook.

It is **idempotent**: a run that fails at any step can be repeated. Secrets are
never regenerated — a second run that minted a new database password would lock
the installation out of its own data.

The one exception is a secrets directory that is partly written, which only a
kill between two of the three files can produce. The installer refuses it
instead of filling in the rest, because the missing file's contents depend on
the finished files' secrets and rescuing that state means more code reading
secrets back. Nothing has started at that point: move `/etc/nexa` aside and
rerun.

A rerun is also refused when the version is unchanged but its tag has been
**moved** — the resolved digest no longer matches the installed release's
manifest. That is an update wearing a rerun's name, and it would migrate and
start new bytes with no backup and no rollback target.

### Rerunning after the first owner exists

The first owner is created several steps before the release manifest and the
`current` pointer are written, so an install interrupted in that gap leaves a
healthy installation with a real owner and no recorded release — `botctl
version` reports "no current release is recorded". That happened on a real
Ubuntu 24.04 staging host.

A rerun handles it, and does so without weakening anything. Before prompting,
the installer asks the application which of three states the database is in:

| State          | Meaning                                                                     | What the installer does                                                                                                                 |
| -------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `none`         | No administrator exists                                                     | Creates the first owner, as on a fresh host                                                                                             |
| `bootstrapped` | Administrators exist **and this installation's own bootstrap created them** | Says so and carries on to the release commit. Nobody is asked for a password again                                                      |
| `foreign`      | Administrators exist with no record of this bootstrap                       | **Stops.** This is somebody else's installation, and recording a release for it would attach this host's release identity to their data |

The evidence is the audit record `BootstrapOwnerService` writes inside the same
transaction as the owner, so there is no window in which the owner exists and
the answer is "no" — which a marker file written after the bootstrap CLI
returned would have had, in exactly the interruption it exists to recognise.
`audit_logs` refuses DELETE at the database level and the retention sweeper
touches only sessions and login attempts, so the answer does not expire.

What this does **not** do is make bootstrap idempotent. `BootstrapOwnerService`
still refuses outright whenever any administrator exists, whoever created them;
it creates the first owner and nothing else. Only the installer's next step
changes, never who may create an administrator. An answer the installer cannot
read is refused too: creating an owner would risk a second one, and skipping
would leave an installation nobody can log in to.

### Non-interactive installs

The first owner's password is never a command-line argument, because `argv` is
readable by every user on the machine through `ps`. Either type it at the
prompt, or:

```bash
umask 077
printf '%s' "$OWNER_PASSWORD" > /root/owner-password
sudo ./install.sh --domain … --acme-email … --version v1.0.0 \
  --owner-username owner --owner-display-name 'Owner' \
  --owner-telegram-id 123456789 \
  --owner-password-file /root/owner-password
shred -u /root/owner-password
```

An install with no terminal and no `--owner-password-file` fails rather than
silently skipping the owner. The same holds for `--owner-telegram-id`: the
first owner is created **bound to a Telegram numeric id**, in the same
transaction as the owner row, because `/link` can only be sent by an
administrator who is already bound — so an owner created without one had no
supported way into the bot. On a terminal the installer asks for it; without a
terminal it refuses before creating anything. The id is not a secret and may be
an argument. It is the account's NUMERIC id (digits only), never a username.

A rerun of an installation that has already created its owner does not ask for
the id again and never rewrites the binding; an existing installation whose
owner was created without one connects it under **Web Admin → System →
Administrators**. Either way the owner has to open the bot and send `/start`
once before Telegram will deliver anything to that account.

The bot token follows exactly the same rule, for the same reason, and has the
same escape hatch:

```bash
umask 077
printf '%s' "$BOT_TOKEN" > /root/bot-token
sudo ./install.sh --domain … --acme-email … --version v1.0.0 \
  --owner-password-file /root/owner-password \
  --bot-token-file /root/bot-token
shred -u /root/bot-token
```

The file is **streamed on stdin** into the container, exactly as the owner's
password is, and is never copied anywhere. It is deliberately not bind-mounted:
the release image runs as `node` (uid 1000) and a file created under `umask 077`
is root-owned and mode 0600, so a mount is unreadable inside the container and
this whole path fails with `EACCES`.

A rerun that supplies a token file for a **different** bot is refused rather than
ignored — the file is read on every state so the bot id can be compared, and only
the id half is ever used. The secret half never replaces a stored credential.

### The Telegram bot

The installer's last step asks for the bot token:

```
==> configuring Telegram bot
Telegram Bot Token:
```

Nothing is echoed, and the token is never an argument, never an environment
variable, and never written to disk in plaintext. It is validated against
Telegram with `getMe` **before** it is stored, so a token Telegram refuses never
becomes a row — a stored credential that has never worked is indistinguishable
from one that stopped working, and an operator debugging the second would be
looking in the wrong place. The bot's identity comes from Telegram's answer, not
from anything typed.

The webhook is then registered at
`https://<your domain>/telegram/webhook/<bot instance id>`, authenticated by
**that bot's own secret**, derived from the `TELEGRAM_WEBHOOK_SECRET` the
installer mints (R12: HMAC-SHA256 of the bot id under it). A secret that leaks
from one bot's registration therefore authenticates that bot and no other.
Nothing new is stored or rotated: rotating `TELEGRAM_WEBHOOK_SECRET` rotates
every bot's secret.

**The rotation window.** A webhook registered before R12 was registered with
`TELEGRAM_WEBHOOK_SECRET` itself, and the receiver keeps accepting that value
for every bot in this release, so an update never 401s a live webhook. Such a
bot is `ready` (it receives); the status command below names it as on the
installation-wide secret, and the next `botctl update`, `botctl telegram
register` or installer rerun re-registers it with its own secret, keeping its
queued updates. A later release stops accepting the installation-wide value
once `status` shows no bot left on it. A rollback to a release that accepts only
the installation-wide value is re-registered by that release's own reconcile
(`botctl rollback` runs it), for the installation's bot.

**A rerun reconciles; it never rotates.** If a bot is already configured the
installer does not ask for the token again, does not replace it, and does not
repoint the installation at another bot — a token for a different bot supplied
on a rerun is refused with a message saying so, rather than silently ignored.
Changing which bot an installation serves is a deliberate, separate act, because
every stored Telegram user and chat belongs to the bot it already has.

**A failed registration is not a failed install, and is not a successful one
either.** If Telegram cannot be reached — DNS not yet propagated, a certificate
not yet issued — the tenant, the owner, the encrypted token and the bot row all
survive, the release is recorded, and the installer reports the Telegram
bootstrap as INCOMPLETE and **exits non-zero**. Nothing needs undoing and
nothing needs typing again:

```bash
botctl telegram status     # none | incomplete | ready | unavailable
botctl telegram register   # resumes from the stored token; never asks for one
```

`status` writes **one of those four words to stdout and nothing else**, so a
script can compare it without parsing prose. `unavailable` is the fourth and this
section used to document only three, which meant automation written from it
rejected a legitimate answer exactly when something had been disabled.

For hosted bots after a move, run `botctl telegram register-hosted` in a terminal. It uses the
installation owner's normal sign-in and hosting-section proof, asks for counted confirmation,
and rechecks eligible bots from their stored credentials without changing the primary bot.
See [server move](server-move.md#5-verify-and-webhooks) for summaries, retries and exit codes.

#### What `botctl telegram status` decides from: both halves

Since the 2026-10-07 hardening the word is decided from **two** facts, and both
are printed on stderr beside it:

- **local** — what this installation recorded: a registration marker for the
  expected URL, made with the webhook secret it holds now;
- **remote** — what Telegram itself reports, asked with the **stored** token:
  `getMe` (is the token accepted, and is it this bot) and `getWebhookInfo` (the
  URL Telegram delivers to, the update types, `pending_update_count`, and the last
  delivery error). Two read-only calls, outside any transaction, each bounded by
  `NOTIFICATION_SEND_TIMEOUT_MS`. Nothing is written.

```
$ botctl telegram status
incomplete
Telegram holds NO webhook URL for this bot, so updates are queued at Telegram and reach nothing. Telegram is holding 22 queued update(s); registering keeps them. Run `botctl telegram register`: ...
bot instance           0190…
expected webhook URL   https://bot.example.com/telegram/webhook/0190…
local registration     current (registered 2026-09-01T10:00:00.000Z)
webhook secret         own (per-bot secret)
remote (Telegram)      READ
remote webhook URL     (none set)
remote matches         no
update types narrowed  no
pending updates        22
problems               WEBHOOK_NOT_SET
secret per bot         @acme_bot (tenant acme): own (per-bot secret)
secret per bot         @acme_reseller_bot (tenant reseller): installation-wide (the rotation window: still accepted; re-registering moves it to its own)
installation secret    still registered for 1 bot(s); it stays accepted until each is re-registered
```

The `secret per bot` lines cover **every** bot on the installation, every
tenant, so they answer "may the installation-wide secret be retired yet": only
when the last line says no bot is registered with it.

| word          | when                                                                                                                                                                                                                                                                                                                                                                                                                                                     | remedy                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `none`        | no bot instance                                                                                                                                                                                                                                                                                                                                                                                                                                          | rerun the installer with a token |
| `ready`       | the marker is current **and** Telegram reports exactly the expected URL, its full update set, for this bot                                                                                                                                                                                                                                                                                                                                               | nothing                          |
| `incomplete`  | the marker is not current, **or** Telegram holds no URL, another URL, or a narrowed update set                                                                                                                                                                                                                                                                                                                                                           | `botctl telegram register`       |
| `unavailable` | something registering cannot fix: the route disabled, the tenant stopped, the bot not ACTIVE — **or** Telegram rejected the stored token (`TOKEN_REJECTED`), the API base is not Telegram, the token names another bot, the token cannot be decrypted, `getMe` accepted the token but `getWebhookInfo` failed permanently (`WEBHOOK_READ_REFUSED` — check `TELEGRAM_API_BASE_URL`, not the token), or Telegram could not be asked at all (`UNREACHABLE`) | the reason on stderr names it    |

`ready` is **never** answered from the local marker alone. That is the incident
this exists for: after a server move `status` printed `ready` from the marker
while Telegram's own `getWebhookInfo` showed `url: ""` and 22 queued updates.
An unknown remote state (`UNREACHABLE`) is not `ready` either.

Nothing on stderr carries a credential: no token, no webhook secret and no
fingerprint value. A webhook URL that is not this installation's own is shown as
its origin only (`https://host/…`), because foreign URLs often carry a token in
their path; Telegram's error text is redacted.

The installer and `botctl update` read the same word. `botctl update` (and
`rollback`) now also **warn** when it is `unavailable`, pointing at `botctl
telegram status`, rather than finishing silently over a bot that answers nobody.

#### `botctl telegram register` is the safe reconcile

It never asks for a token and never replaces one. It:

1. asks Telegram with the stored token (`getMe`); a token Telegram rejects stops
   here with a message naming the Web Admin replacement — rerunning cannot help;
2. if the local marker is current, **reads** `getWebhookInfo` first: exactly the
   expected URL → nothing is registered (`ALREADY_COMPLETE`); a read that cannot
   be made → it fails with nothing changed, rather than claiming success;
3. otherwise `setWebhook` at the expected URL with the current secret,
   `allowed_updates: []` (Telegram's default set) and
   **`drop_pending_updates: false`** — a reconcile never discards queued updates,
   and it never calls `deleteWebhook` (the port it uses has no such method);
4. **reads it back** with `getWebhookInfo`, and records the registration only if
   Telegram shows exactly that URL; anything else fails with the marker unwritten,
   so `status` keeps saying `incomplete`.

A bot **renamed in BotFather** keeps its id, so `getMe` in step 1 still names the
same bot — under a new username. `register` (and an installer rerun) records that
name on the bot row, audited as `bot_instance.username_reconciled`; nothing about
the webhook changes for it, and the run says "the stored username is now …". If
another bot row still holds the new name, nothing is changed, the audit row is
`FAILED` with the reason, and the run prints a WARNING naming the name it kept —
rerunning will not help until that other row lets the name go. `status` only
**shows** the drift, as a `username` line on stderr naming both names (and, in that
case, saying `register` cannot record it); it never writes it.

Both outcomes leave an audit row `bot_instance.webhook_registered`: `SUCCESS`
with the URL, `verifiedBy`, the pending count and `dropPendingUpdates` (`false` on
every reconcile, `true` only on the first registration of a brand-new bot row), or
`FAILED` with the stage (`SET_WEBHOOK` / `VERIFY_WEBHOOK`), Telegram's outcome and
its redacted reason. It is idempotent and takes the installation lock.

Only the **first** registration of a brand-new bot row drops queued updates
(ADR-0029: those predate the installation and belong to whatever the token served
before). A restored or migrated installation already has its row, so it is
always a reconcile.

#### Operator notes

- `botctl telegram register`, and an installer rerun on a configured bot, now
  **fail with nothing changed** when Telegram's webhook cannot be read (before,
  they reported "already configured"). Rerun later; nothing needs undoing.
- If `setWebhook` succeeded but the read-back could not be made, the run fails and
  the marker stays unwritten — yet the webhook **may already be live** at Telegram.
  That is safe: because the marker is unwritten, a rerun registers the same URL
  again (a replacing `setWebhook`, so nothing duplicates), keeps the queue
  (`drop_pending_updates: false`), and reads it back.
- With Telegram unreachable, `botctl update` and `rollback` spend up to about
  2 × `NOTIFICATION_SEND_TIMEOUT_MS` in the status check (one `getMe`, one
  `getWebhookInfo`, each bounded by it), then only **warn**; the release itself is
  not failed.

#### Recovering a bot that stopped answering (preserving queued updates)

Do **not** call `deleteWebhook` or `setWebhook` by hand: a manual call puts the
token in your shell history, is one typo away from `drop_pending_updates=true`
(which discards every queued customer message), and leaves NEXA's marker
describing something Telegram no longer holds. `deleteWebhook` is never needed
before `setWebhook` — a registration replaces the previous one. The two NEXA paths below each do the read, the change and the read-back.

1. `botctl telegram status` and read both halves.
2. `unavailable` with `remote (Telegram) TOKEN_REJECTED` — the stored token was
   revoked or reissued. Get the bot's current token from BotFather and replace it
   on the bot's page in the **Web Admin**. The replacement checks it is the same
   bot (`getMe`), reads the current registration, `setWebhook` with
   `drop_pending_updates: false`, reads it back, and only then stores the token.
   It fixes an empty webhook and a stale token in **one** step; forcing the webhook
   first is not needed.
3. `incomplete` (Telegram holds no URL, another URL, or a narrowed set) with the
   token accepted — run `botctl telegram register`.
4. `unavailable` with `UNREACHABLE` — the host cannot reach the Telegram API.
   Nothing is wrong with the token or the registration as far as anyone can
   tell; fix egress (or `TELEGRAM_API_BASE_URL`) and ask again.
5. `botctl telegram status` again: `ready`, with `pending updates` still showing
   what Telegram had queued — it delivers them now.

If a Web Admin replacement fails, it says which step and what was undone at
Telegram, and **every** failed attempt now leaves an audit row
`bot_instance.token_replace` with `result = FAILED` and `after.stage`
(`VALIDATE`, `CLAIM`, `GET_ME`, `READ_WEBHOOK`, `SET_WEBHOOK`,
`VERIFY_WEBHOOK`, `ACTIVATE`), the error code, the compensation and Telegram's
redacted reason. One thing to know when reading them: a replacement that failed
**after** asking Telegram to register, on a bot that had no webhook before,
**removes** the webhook it set (`compensation: RESTORED`, queue kept) — so a run
of failed attempts leaves Telegram at `url: ""`, by design. The fix is the next
attempt that succeeds, not a manual `setWebhook`.

`--skip-telegram` leaves the bot unconfigured in this run and says what to run
later. It does not report an already-configured bot as unconfigured, and it is
not defeated by a Telegram state the installer cannot read — skipping is a
decision you already made.

A rerun asks Telegram whether the stored token still works **every time**,
including when nothing else is outstanding. That is the only way a revoked token
can be reported rather than assumed away.

**Changing the bot** an installation serves (a different bot) is still not
supported: every stored Telegram user and chat belongs to the bot it has. Replacing
the token of the **same** bot — after a revocation or a suspected leak — is the Web
Admin replacement above; the installer and `botctl telegram register` never do it.

Rotating the **webhook secret** is supported. Change it in `nexa.env`, restart,
and run `botctl telegram register`: the registration records a digest of the
secret it used, so a changed value reads as outstanding rather than as done.

An installation created before this release has no Telegram keys in its
`nexa.env`. A rerun of the installer adds `TELEGRAM_WEBHOOK_ENABLED` and a fresh
`TELEGRAM_WEBHOOK_SECRET`, and **never regenerates a secret that is already
there**: Telegram holds the value it was given at registration, so minting a new
one would make the API reject every update from a working bot.

### A private release package

If the GHCR package is private, authenticate before installing. The installer
deliberately embeds no token of its own:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-username> --password-stdin
```

The token needs `read:packages` and nothing else. If the package is later made
public, remove the credential — nothing in the installer depends on it.

## Operating

```
botctl status              what is running, and whether it is ready
botctl version             installed version, source commit, image digest
botctl backup              a verified, timestamped PostgreSQL dump
botctl update <version>    update to a version
botctl rollback            return to the previous release
botctl logs [service]      follow logs
botctl restart             restart the stack (gives up after NEXA_READY_TIMEOUT, default 180 s, and names the role that is not healthy)
botctl restart background  restart worker, monitor and provisioner (after an import or a restore)
botctl cutover preflight   the MirzaBot cutover's read-only checklist (docs/cutover/): PASS/FAIL per check
botctl cutover rehearse PACKAGE --key-file FILE --owner-telegram-id N
                           the whole cutover runbook against a NEW, disposable database (test server)
botctl admin check-2fa --username NAME
                           whether an administrator has two-step sign-in on
botctl admin reset-2fa --username NAME --reason TEXT
                           owner recovery: remove two-step sign-in (audited)
botctl admin reset-hosting-2fa --username NAME --reason TEXT
                           owner recovery: remove the «میزبانی‌ها» section's own factor (audited)
botctl admin reset-password USERNAME [--tenant SLUG]
                           owner recovery: set a new password, typed twice and hidden (audited)
botctl customers prune-empty [--tenant SLUG]
                           list the customers nothing refers to (changes nothing)
botctl customers prune-empty --apply [--tenant SLUG]
                           back up, confirm on the terminal, delete only those (audited)
```

### `botctl customers prune-empty`: removing the customers a group join created

Before the group-join fix, a user joining a GROUP created a customer row. Those rows own nothing,
and they make the Mirza import's fresh-target check (zero customers) fail. This is the clean-up.
Nothing else in the system deletes a customer (`schema.ts`: there is no delete path), so the rule
is narrow, and every part of it is a test (`tests/integration/customers-prune.test.ts`).

**The listing** (the default) takes no lock and asks nothing. It prints, in Persian, a count and
one tab-separated line per customer (id, Telegram id, name, created at, UTC).

**What counts as a dependent.** A customer is listed only if NO row refers to it, found at run
time and not from a list in the code:

- every foreign key whose referenced table is `customers` (`pg_constraint`; composite keys join
  on all their columns), about 70 tables today: orders, payments, services, wallet entries (the
  ledger), tickets, referrals, gift cards, notifications, captures, resellers and so on;
- every column in the `public` schema named `customer_id` or ending in `_customer_id` that NO
  foreign key covers (`cashback_reversals`, `order_cashback`, `refunds`, `reseller_minimum_notices`,
  `service_username_reservations` and others today). A reference nobody declared is still a
  reference, and a table added later is covered without anyone editing a list;
- two fixed references that have neither: `telegram_wizards.subject_id` and
  `legacy_import_map.entity_id` where `entity_type = 'CUSTOMER'`.

It lists only a customer the bot itself registered (`source = 'NEXA'`), not blocked (deleting the
row would lift the block), with no phone and no personal discount. The listing counts the others
that have no dependents and says they stay.

**What is deliberately NOT a dependent**, and stays as history: the `customer.registered` audit
row (append-only, no foreign key), the `CustomerRegistered` outbox event (its consumer returns
when the customer no longer exists) and the aggregate sequence. The update's idempotency row
(`request_idempotency`, namespace TELEGRAM, whose result names the customer) is deleted WITH the
customer: left behind, a redelivery of that update would find no customer, resolve again and
then collide with its own old key.

**Why deletion is safe here.** No trigger refuses `DELETE` on `customers`; the append-only
triggers are on the ledger and audit tables, which a customer with no dependents has no rows in;
no foreign key into `customers` is `ON DELETE CASCADE` or `SET NULL`, so a delete can only be
refused, never silently remove history; and a row that appears under a lock is caught below.

**`--apply`**, in this order, all under the update lock and (on an interactive terminal) inside
tmux like any long command:

1. prints the listing and the count; with zero it stops;
2. takes a backup with the same function `botctl backup` and `botctl update` use, and stops if
   it fails;
3. asks you to type «حذف» or the count on the TERMINAL (not stdin); anything else stops it;
4. deletes, in ONE transaction: it locks the apparently-empty customers `FOR UPDATE`, checks
   again with a fresh statement (so a dependent committed while it waited is seen), refuses if
   more are empty than you confirmed, deletes exactly those, and writes one audit row
   (`customers.prune_empty`, actor `SYSTEM_JOB`, with the ids). A customer that gained a
   dependent after the listing is simply not deleted. It also refuses when the installation has
   stopped accepting work.

The one gap is a dependent in a table with NO foreign key written between the second check and the
commit; the `FOR UPDATE` lock stops every table that has one. If you are ever in doubt, restoring
the backup it took (or a clean one from before the customers arrived) is the other way back.

### Long commands run inside tmux

`backup`, `restore`, `update`, `rollback`, `cutover rehearse` and `secrets rewrap` can take
minutes to hours, and an SSH connection that drops part-way used to end them: the hang-up
killed botctl, and its EXIT trap deleted the scratch directory a still-running one-off
container was reading (the first `cutover rehearse` on the test server failed on `ENOENT` in
the reconciliation exactly so). Now:

- **Refused outside a multiplexer.** On an interactive terminal (stdin is a TTY) that is not
  inside tmux, screen or mosh, a long command refuses before it changes anything and prints the
  line to run instead, e.g.
  `tmux new -s nexa-cutover-rehearse 'sudo botctl cutover rehearse PACKAGE --key-file KEY --owner-telegram-id N'`.
  Detach with Ctrl-b d; after a dropped connection `tmux attach -t nexa-cutover-rehearse`.
  tmux is detected from `TMUX`/`STY` and, because sudo's `env_reset` strips both, from the
  process that owns the terminal. A non-interactive caller (script, cron, CI, a pipe on stdin)
  is never refused.
- **`--allow-foreground`** runs it on the bare terminal anyway. botctl ignores SIGHUP for the
  whole command and copies its output to `/var/log/nexa/botctl-COMMAND-UTC-PID.log` (0600 in a
  0700 directory), because after a hang-up the terminal is gone.
- **The long step runs in its own process group** — the rehearsal and migration containers, the
  restore's join and restore, `pg_dump`, the re-encryption — so the kernel's hang-up, which goes
  to the terminal's foreground group, does not reach it. Ctrl-C and TERM still work: botctl
  stops the step (TERM to its group), **waits for it to exit**, and only then removes its
  scratch directory; a second Ctrl-C kills it outright. Any other signal that ends botctl runs
  the same stop-and-wait before the cleanup.

Not covered: the shorter compose steps of `update` and `rollback` (pull, `up -d`, readiness)
stay in botctl's own process group; they inherit the ignored hang-up, but tmux, not
`--allow-foreground`, is the supported way to run an update over SSH.

`botctl restart background` is the step after a one-time import from the previous bot
(and after a restore): it restarts only the background roles — worker, monitor and, when the
release has one, provisioner — with `docker compose restart`, so the containers that are
running start again from the image they already run, and then waits for readiness. The api,
the recovery role and the edge are not touched. Nothing else restarts these processes after
an import, and the import's completion screen in the Web Admin shows the command to copy.

None of these print a secret. `botctl status` reports container state and the
resolved configuration by key and by presence, never a secret's value, so its
output can be pasted into a ticket.

`botctl status` reports a `capabilities:` section, because several settings
default OFF and that is correct — an upgrade must not start taking and delivering
backups, or start dialling an operator's panels, because a new release learned
how to. The cost of that correctness is that an installation which never added
the line is in the disabled state, and until this section existed no command
would say so. It applies the same defaults and the same PER-KEY vocabulary the
application applies — `PANEL_MONITOR_ENABLED`
is a `true`/`false` enum while the others also take `1`/`0`/`yes`/`no`, and a value
outside its own key's vocabulary reads as `invalid` rather than being guessed at.
Values come from `docker compose config`, not from reading the file. Compose resolves
`env_file` semantics — quoting, inline comments, trimming, values spanning lines, and
**interpolation**, so `${UNSET:-true}` arrives as `true` and `${HOME}` comes from the
ambient environment — and reproducing that in a shell script means reproducing
Compose's variable precedence. So `status` asks Compose what a container started now
would receive, and applies only the part that is the application's own: the per-key
vocabulary the schema accepts. It also surfaces the one answer that matters more than
any value, because Compose reports it directly: a configuration Compose REFUSES, from
which no container can be created or recreated — repeating Compose's own reason, cut
before any value Compose echoed back, and saying nothing about a container already
running, which keeps the environment it was created with. The backup delivery destination is
reported by PRESENCE only, because one of its two keys is a bot token. Neither
section's values reach a `bash -x` trace either: both run with tracing off, because a
trace of the resolved listing would carry the keyring, the database password and the
backup bot token into output an operator pastes into a ticket. `botctl secrets
migrate-config` and the `nexa.env` rewriter do the same, for the same reason.

Each line names the process that READS the value, which is the operator's next
question. The section claims nothing about what those processes are currently
running: a container keeps the configuration it was created with, so a value
changed since that container was CREATED is not yet in force in it, and the section
says so as a standing caveat rather than pretending to detect it. The caveat names
CREATION, and then names the four subcommands that recreate: `restart`, `update`,
`rollback` and `secrets disable-v1`. A recreation loads the edited file, because `up -d`
resolves `env_file` into the service environment before hashing it and that hash is what
decides recreation — established from the Compose binary in `UNK-DEPLOY-001`, which
records it after two rounds of claiming the opposite on the strength of
`docker compose config --hash`, a probe that does not resolve `env_file` and so answers a
different question.

But a successful command is NOT a recreation. Two of those four return 0 having recreated
nothing — `update` on the release already installed, and `secrets disable-v1` when the
setting is already false — so "a successful one of those has loaded the edited file", which
this paragraph said for two rounds, is false in exactly the states the rest of this document
describes. Each of those commands says what it did in its own output, which is why the
section points an operator at that output rather than guessing: naming the commands that CAN
recreate is a true statement `status` can make, and claiming one of them DID is not.

The one thing still unobserved is any of it against a real daemon; `docs/vps-acceptance.md`
step 12c is three numbered steps that settle it. The delivery
destination names three processes because three deliver — the worker schedules,
the API serves the Web Admin's manual run, and the recovery executor takes the
pre-restore backup.

So `scheduled backup   off` is not a fault report. It means no automatic backup
is taken, `botctl backup` still works, and a backup somebody remembers to run is
not a backup policy. `backup delivery    not configured` means a run still dumps,
verifies against a real scratch restore and retains locally, with its delivery
outcome recorded as `NOT_ATTEMPTED`.

`docs/config-upgrade-audit.md` classifies every configuration variable an
installation runs on: whether it must be set deliberately, whether a missing line
is a safe schema default, whether its absence is a real disabled state, and which
old spellings still map to the current model. It exists because `botctl update`
does not rewrite `nexa.env` — deliberately, so it cannot overwrite an operator's
choice — which makes "a missing line is safe" a claim about every variable added
after the first install.

`botctl update` does remove the three keys that audit classifies as obsolete:
`BUILD_VERSION`, `BUILD_COMMIT` and `BUILD_TIME`. The first production template
wrote them into `nexa.env`, `env_file` beats an image's own ENV, and nothing ever
took them out again — so `/health/info` reported what the installer substituted
rather than what was built. The removal is one atomic rewrite and is non-fatal: a
stale build label is not worth failing an update over.

Because that removal happens before the image is pulled, `botctl status` also asks
the running API whether its build identity is its own IMAGE's. Not whether it HAS
one — the release image stamps all three keys on every build, so that question
answers yes on every healthy installation — but whether the values agree with the
image they came from. A difference is a container created while the file still set
them, and the remedy is `botctl restart`.

`botctl status` also reports the installation's position on v1 ciphertext,
because an operator should not have to know that `botctl secrets status` exists
to learn they are still carrying the envelope this project is retiring. Two
facts, kept apart because they have different remedies:

- **whether v1 is accepted** — configuration, read from `/etc/nexa/nexa.env` by
  key presence only, with the same default rule the application applies
  (legacy `SECRETS_KEK` means on, canonical `SECRETS_KEYS` means off, an
  explicit `SECRETS_ACCEPT_V1` wins);
- **whether v1 rows remain** — data, asked of the application. When the stack
  cannot answer, the line says `unable to determine`, which is a different fact
  from `0`.

The section names the exact next commands for its state — `migrate-config`,
`rewrap`, `shutdown-check`, `disable-v1` — and prints no key, ciphertext or
token. When the shutdown is complete it repeats the caveat that matters then:
backups taken before the re-encryption still hold v1 ciphertext.

Readiness, for `status`, for `update` and for `rollback`, means **all three**
application containers healthy. The API's check is its own `/health/ready`.
Neither the worker nor the monitor serves HTTP, so each writes a heartbeat file
its container check reads — the worker's every ten seconds and only after a
round trip to the database succeeds; the monitor's under the same rule plus one
more, that its scheduling loop has made PROGRESS recently. A process whose timer
still fires while every tick throws is not monitoring anything, and a heartbeat
that only proved the process existed would report it healthy for ever — so
there is no startup grace either: before the first successful discovery the
monitor is not healthy, because it has not yet done the thing it exists to do.
Progress is marked as each panel in a sweep is finished with rather than only at
the end of one, so a bounded batch of slow provider calls stays healthy while it
works. A deliberately disabled monitor (`PANEL_MONITOR_ENABLED=false`) stays
healthy: it is a process doing nothing on purpose, not a broken one.

Any of the three in a crash loop, alive with a blocked event loop, or alive and
cut off from PostgreSQL goes unhealthy within a check or two, and a release in
that state is backed out exactly as one whose API never answered.

### A hung role is restarted, not only reported (R12 F2)

Unhealthy is not enough on its own: Docker's `restart: unless-stopped` restarts a
container whose process EXITS and never one that is merely unhealthy. So every
application role now leaves by itself when it stops working:

- `worker`, `monitor`, `provisioner`, `assistant` and the legacy-migration role exit
  with status 1 after `HEARTBEAT_EXIT_AFTER_MISSED` (default **3**) consecutive
  heartbeat intervals (`WORKER_HEARTBEAT_INTERVAL_MS`, default 10 s) without a
  successful beat — the same beat the container check reads, so "missed" means
  exactly what the health column shows.
- `api`, which has no heartbeat file, has its EVENT LOOP watched with the same count.
  Not its database: an API that cannot reach PostgreSQL reports not ready and keeps
  answering, and restarting it would fix nothing.
- The watching runs on a separate thread, because the hang that matters most is a
  blocked event loop that can run no timer of its own. A role that is still
  responsive is asked to exit and logs why; one that cannot act on the request within
  one more interval is killed (SIGKILL) after one line to stderr.
- **Not before the first healthy beat.** A role that has never been healthy is
  failing to start, which `botctl update`'s readiness gate already reports, and a
  restart loop would not fix it.
- **Never the `recovery` role.** A restore's cutover has no safe point between its two
  renames, and its own database connection is the one being swapped; a hung executor
  is reported by its stalled loop and its stale health column instead.

Each such exit is a crash to the restart watch below, so a role that keeps hanging is
still announced once as `process.restart_storm:<role>`, and the loop that stopped has
already been reported as `job.loop_stalled` before the exit. `HEARTBEAT_EXIT_AFTER_MISSED=0`
in nexa.env turns the exits off (the file only goes stale, as before).

### `/health/ready` is private to the host (R12 F2)

Every `/health/ready` runs the readiness probes, and three of them check connections out
of the API's database pool — the pool the operators and the bot use. It used to be
public through the edge, so a loop of anonymous requests could hold that pool. Now:

- **Caddy answers `/health/ready` only from its own loopback and the edge network**
  (`NEXA_EDGE_SUBNET`, whose gateway is this host); from anywhere else it is a `404`.
  `/health/live` stays public. Nothing in the installation needs readiness through the
  edge: the api container's own check calls the API directly, and `botctl status`,
  `update` and `rollback` read Docker's health state. To read it by hand on the host:
  `sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml exec api node -e "fetch('http://127.0.0.1:3000/health/ready').then(async r=>console.log(r.status, await r.text()))"`.
- **One computation at a time, reused for `READINESS_CACHE_MS` (default 3000 ms).**
  Callers that arrive while the probes run share their answer; callers inside the
  window read the stored one. The authenticated readiness page in the Web Admin still
  asks fresh.
- **Every database checkout waits at most 5 s** (`connectionTimeoutMillis`), for a new
  connection and for a free slot alike. It used to wait for ever, so an exhausted pool
  queued every later request behind it.
- **A per-address budget for the anonymous routes** — `/health/*`, `/payments/return/*`
  and sign-in: `ANONYMOUS_RATE_LIMIT_PER_MINUTE` (default 120) per client address per
  minute, answered `429 platform.request_rate_limited` with `Retry-After` above it.
  Loopback is never limited (the container check). It is in the application because the
  stock Caddy image has no rate-limit module; the client address is the one
  `TRUSTED_PROXY_IPS` resolves, never Caddy's. The Telegram and gateway webhooks and the
  mini app are not covered: their senders are a few provider addresses, and the mini app
  has its own budget.

### Hosted bots' own domains: on-demand TLS (phase 6A PR-4)

A hosted owner points a domain at this server (a CNAME at the owner's hostname, or an A/AAAA at
its address); the creator panel then walks the activation steps (`docs/adr/0038-hosted-bots.md`).
The edge issues the certificate by itself, and the **Caddyfile change** that makes it possible is
exactly this, in `deploy/caddy/Caddyfile` (not in `routes.caddy`, and not in the CI file):

```
{
	on_demand_tls {
		ask http://api:3000/internal/hosting/domain-check
	}
}

https:// {
	tls {
		on_demand
	}
	header Strict-Transport-Security "max-age=31536000"
	import nexa_routes
}
```

- **`ask` is the gate.** Caddy calls it (`?domain=<name>` appended) before requesting any
  certificate; only a 2xx lets issuance proceed. The API answers `200` for a DNS-verified domain
  of an `ACTIVE` hosted bot whose tenant is `ACTIVE`, and `404` for everything else (unknown,
  unverified, suspended, the owner's own name, an address, garbage), so a stranger pointing a
  name here gets no certificate and costs no ACME order.
- **The endpoint is internal.** `routes.caddy` has no handler for `/internal/*` (a public request
  for it falls to the SPA), the API answers it only to a socket peer in `TRUSTED_PROXY_IPS` or
  loopback, refuses any request carrying `X-Forwarded-*`, `Forwarded`, `Via` or `X-Real-IP` (a
  proxied request always has them, Caddy's own `ask` call has none), and has a global budget of
  120 questions a minute. It reveals one bit about a name the caller already named.
- **The owner's own site** keeps its managed certificate: its block is more specific than
  `https://`. HSTS on a hosted domain omits `includeSubDomains` (its subdomains are not ours).
- Caddy 2.10 renames `ask` to `permission http { endpoint ... }`; the old spelling still works.
  The image is pinned in `compose.yml`.
- **DNS target.** `HOSTED_BOTS_CNAME_TARGET` (default: the hostname of the first
  `WEB_ADMIN_ORIGINS` entry) and, optionally, `HOSTED_BOTS_SERVER_IPS` (comma-separated). A domain
  is verified when its CNAME names the target, or when every address it resolves to is the
  target's own or listed. The creator panel shows the hosted owner's instructions.
- **Host → tenant.** The API resolves a request's host (`request.hostname`: `X-Forwarded-Host` is
  believed only from a peer in `TRUSTED_PROXY_IPS`, so the topology must be set right) to a
  DNS-verified hosted domain for sign-in, sessions and the `/activate` page; any other host,
  including every name in `WEB_ADMIN_ORIGINS`, is the installation. A hosted domain's own
  `https://<domain>` is an allowed Origin on that domain only.

### Who reports a stalled role, and the one that cannot report itself

Every background role now turns a loop that has stopped making progress into an
operational condition — `job.loop_stalled`, closed by `job.loop_recovered` — in the
operations log group's SYSTEM topic. The worker has done this since FIX-05; the
provisioner, the monitor and the recovery executor since FIX-03 of batch 2026-10-10.
The report names the loop (`kind`) and the process role (`processRole`), so the
group says which container to look at:

| Role          | Loops reported (`job.loop_stalled:<name>`)                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `worker`      | every loop in its heartbeat (`relay`, `gateway-payments`, `notification-dispatcher`, …)                                |
| `provisioner` | `provisioner` (the provisioning drain), `provisioner-cashback`, `provisioner-referrals`, `provisioner-service-refunds` |
| `monitor`     | `panel-monitor`                                                                                                        |
| `recovery`    | `recovery-executor` (fresh during a CLAIMED run, so a long restore is not a stall; a hang before a claim is)           |
| `assistant`   | none here — the worker's `support-assistant-watch` raises `support.assistant.stalled` when AI work goes unclaimed      |

A role whose readiness has no startup grace still waits one staleness window after it
starts before it REPORTS a stall, so a restart does not post a false alarm. Inside that
window a loop that has not yet succeeded is UNKNOWN, not fresh: it opens nothing and
closes nothing, so a stall the previous life left open is resolved only by a pass that
actually succeeds here. A provisioner tick in flight is held to the staleness window
plus the longest provider exchange the configuration allows (`PANEL_HTTP_TIMEOUT_MS` ×
the most requests one exchange makes), so a slow panel call within its own deadline is
not a stall. A role switched off (`PROVISIONER_ENABLED=false`,
`PANEL_MONITOR_ENABLED=false`) reports nothing stalled, which closes a condition a
previous life opened.

**A role that keeps restarting (R11 A3).** The grace above means a role that dies in
seconds is never in a position to report a stall, and `restart: unless-stopped` brings
it straight back, so no health check stays red either. Every supervised role (`api`,
`worker`, `monitor`, `provisioner`, `assistant`, `recovery`) therefore records its own
life in `process_runs` at boot and reads how the previous one ended: stopped on purpose
(a handled SIGTERM) or alive for a full minute is not a crash, anything else is. The
third restart after crashed lives inside five minutes opens
`process.restart_storm:<role>` — one message, «سرویس … پی‌درپی ری‌استارت می‌شود» — in the
SYSTEM topic, and every further restart only counts on that row. The first life that
stays up a minute records `process.restart_storm_ended`; a later storm is a new message.
The state lives in the database, so it survives each crash; a PostgreSQL that is down at
boot hides that boot from the count, and a role that cannot reach it is down anyway.
The message is SENT by the worker's dispatcher: when the worker is the role that is
crash-looping it goes out the first time a life lives long enough to dispatch, and the
row is in the Web Admin's alerts at once.

**What none of this can do: report a dead worker.** Every message to the operations
log group is SENT by the notification dispatcher, and the dispatcher runs in the
worker. The other roles still record their stalls while the worker is down — the rows
are durable and are sent when it returns — but nobody is told in the meantime, and a
worker whose dispatcher is stalled cannot announce its own stall either. A HUNG worker
now exits and is restarted (above), but a worker that cannot start — or keeps dying —
is still not one that can send anything.

So an installation needs one check that does not run inside it. Two that work with
what exists today:

- **An off-host uptime check on `https://<domain>/health/live`**, alerting on any
  non-200 for more than a couple of minutes. It covers the edge and a live API
  process. It used to be `/health/ready`, which also covered PostgreSQL, the
  migrations and the outbox lag; since R12 F2 that route answers `404` from outside
  the host (see above), so **an existing off-host check on `/health/ready` must be
  moved** — to `/health/live` here, with readiness left to the host-side check below.
- **A host-side cron that runs `botctl status`** and alerts through a channel that is
  not this installation (mail, a separate bot, the hosting provider's monitor) when
  the exit status is non-zero. `status` reads every container's own health check —
  the API's is `/health/ready`, so PostgreSQL, the migrations and the outbox lag are
  covered here — including the worker's heartbeat, which goes stale when ANY of its
  loops — the dispatcher included — stops making progress.

Neither is configured by the installer, and neither is a substitute for the other.

The required set is intersected with what the ACTIVE compose file defines, and
that is what keeps rolling back to an older release valid. Host assets are
release-versioned: a rollback activates the target's `compose.yml` and then
waits for readiness while the new library is still in memory. A release that
predates the monitor defines no such service, and demanding one would time out
every rollback to it — after the assets had already moved. The relaxation is
exactly one service wide; a monitor-less topology still requires its API and its
worker.

### PostgreSQL and Redis are sized for the host (R12 F2)

The `postgres` service used the image's defaults whatever the host had. Now:

| Setting (deploy.env key)                                | Value                                         |
| ------------------------------------------------------- | --------------------------------------------- |
| `shared_buffers` (`NEXA_PG_SHARED_BUFFERS`)             | 25 % of RAM, at least 128 MB, at most 8 GB    |
| `effective_cache_size` (`NEXA_PG_EFFECTIVE_CACHE_SIZE`) | 60 % of RAM, at least 256 MB                  |
| `work_mem` (`NEXA_PG_WORK_MEM`)                         | 16 MB                                         |
| `max_connections` (`NEXA_PG_MAX_CONNECTIONS`)           | 150                                           |
| `max_wal_size` (`NEXA_PG_MAX_WAL_SIZE`)                 | 50 % of RAM, at least 1 GB, at most 8 GB      |
| `checkpoint_timeout` (`NEXA_PG_CHECKPOINT_TIMEOUT`)     | 15min                                         |
| `maintenance_work_mem` (`NEXA_PG_MAINTENANCE_WORK_MEM`) | 1/32 of RAM, at least 64 MB, at most 1 GB     |
| `wal_compression` (`NEXA_PG_WAL_COMPRESSION`)           | lz4                                           |
| `shared_preload_libraries`                              | `pg_stat_statements`                          |
| `/dev/shm` (`shm_size`)                                 | 512 MB (Docker's 64 MB breaks parallel query) |
| Redis                                                   | `maxmemory 64mb`, `allkeys-lru`               |

The installer, every `botctl update` and every `botctl restart` compute the eight
`NEXA_PG_*` values from `/proc/meminfo` and write them into `/etc/nexa/deploy.env`,
so a host that grew is resized by its next update. **The first update INTO this
release is run by the outgoing release's botctl, which does not size anything: run
`sudo botctl restart` once after it** (the new botctl then records and applies the
sizing). compose passes them as `-c` flags; a deploy.env without
them gets PostgreSQL's own defaults, so an installation that has not updated yet runs
exactly as before. These are memory settings only — nothing in the data directory
changes — and a rollback to a release whose compose file does not name them ignores
them. The first update that carries them recreates the `postgres` container (a few
seconds without the database, inside the update's own window). `botctl status` prints
the recorded values under `database tuning`. A host whose memory cannot be read keeps
whatever deploy.env already says. To read the statistics:
`sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml exec postgres psql -U nexa -d nexa -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements'`
once, then query `pg_stat_statements`. Redis holds only short-lived counters (the
anti-spam and mini-app windows), so evicting the least recently used at 64 MB loses
nothing durable.

The last four (NEXA v096 PR-2) are for the one-time `.nxpkg` import's bulk load. A
rehearsal on the real server logged `checkpoint starting: wal` again and again with
`write=269 s`: at the default 1 GB of WAL between checkpoints the import forced a
checkpoint every gigabyte, and each one rewrote the same hot pages as full-page images.
A larger `max_wal_size`, a 15-minute `checkpoint_timeout` and `wal_compression=lz4` space
those checkpoints out and shrink the full pages; `maintenance_work_mem` helps index builds
and the vacuum after the load. **Crash safety is unchanged:** `fsync`, `full_page_writes` and
`synchronous_commit` are never set by NEXA (the test suite refuses a compose file that sets
them), and the only cost of the longer interval is a longer replay after a crash — at most
`max_wal_size` of WAL. `pg_wal` can now grow to about `max_wal_size` on disk, which is why
it is bounded by the host's memory and capped at 8 GB.

### The backup's verification server: `backup-verify` (v0.9.7)

A backup is proven by restoring it, and the restore's index builds are the server's work, not
the client's: the SIGSTOP/SIGCONT quota (`backup.cpu_limit_percent`) throttled 7-Zip, `pg_dump`
and `pg_restore`, and the owner still saw 150–200 % CPU on a 4-vCPU server while the live
`postgres` rebuilt the scratch copy's indexes. The verification now restores into its own
compose service, `backup-verify`:

- the same `postgres:16-alpine` image digest as `postgres`, on the internal `data` network only,
  no published port, the same five capabilities;
- **Docker limits** from deploy.env: `cpus: ${NEXA_BACKUP_VERIFY_CPUS}` — the backup CPU setting
  divided by 100, of ONE core (70 → `0.70`) — and `mem_limit`/`memswap_limit:
${NEXA_BACKUP_VERIFY_MEMORY}` — 1/8 of the host's RAM, at least 512 MB, at most 2 GB;
- **ephemeral**: its data directory (volume `backupverify`) is removed and initialised afresh at
  every start; it holds only the scratch database of a verification in flight, which the
  pipeline drops when the check ends;
- reached with postgres.env's credentials by `BACKUP_VERIFY_PGHOST=backup-verify`, which the
  compose file pins for every application role. The dump still runs against `postgres`,
  throttled as before; the operator's restore and a recovery's candidate stay there too.
  Verification is still mandatory: a `backup-verify` that does not answer fails the run, and
  nothing falls back to the live server.

The installer, `botctl update` and `botctl restart` write both values into deploy.env (the
percent read from the database's stored `backup.cpu_limit_percent`, the default 70 before
there is one). Docker applies a container's limits when it is created, so a change of the
setting in the Web Admin reaches the client tools at once and `backup-verify` at the next
`botctl restart`. `botctl status` prints, under `backup verification`, the recorded values,
the setting, and the limits the running container was created with, and warns when the setting
and the record disagree. `botctl logs backup-verify` follows it.

### Fixing a role's memory limit: `NEXA_OVERRIDE_*`

`NEXA_MEM_*` and `NEXA_BACKUP_VERIFY_MEMORY` are **generated**: the installer, `botctl update` and
`botctl restart` rewrite them from the host's RAM, so a limit written there by hand is lost at the
next one. Three roles take a limit of the operator's own, in `/etc/nexa/deploy.env`:

| Key                                  | Role            | Smallest accepted | Accepted on the ARM64 host (8 GiB) |
| ------------------------------------ | --------------- | ----------------- | ---------------------------------- |
| `NEXA_OVERRIDE_MEM_PROVISIONER`      | `provisioner`   | 256m              | `512m`                             |
| `NEXA_OVERRIDE_MEM_ASSISTANT`        | `assistant`     | 256m              | `512m`                             |
| `NEXA_OVERRIDE_BACKUP_VERIFY_MEMORY` | `backup-verify` | 512m              | `1280m`                            |

Write a size with its unit (`512m`, `1g`); a bare number is refused, because Docker reads it as
bytes. Then run `sudo botctl restart`. No command writes or removes these keys. A rerun of the
installer keeps them, and a fresh install takes them from its environment. An unusable value is
refused by `update`, `restart` and `rollback` before anything changes. Without them nothing differs
from before.

The compose file reads the override itself, so the limit holds even for the update into this
release, which the outgoing botctl runs. `botctl restart` and `botctl update` also record it in the
generated key, so a rollback to a release that does not know the overrides still starts with it;
that older release's own `botctl restart` would then compute its value again.

`NEXA_PILOT_ASSISTANT_MEMORY` still wins for the assistant. Do not raise `NEXA_HOST_MEMORY_MB` to
get a bigger role: it raises every share, PostgreSQL's 40 % first. `botctl status` prints the limit
in force, where it came from and what the running container was created with, under `memory limits
with operator overrides`.

## What one installation can keep fresh

Panel health carries a freshness window (`PANEL_HEALTH_FRESH_FOR_MS`, fifteen
minutes), and meeting it takes more than a cadence that fits. The cadence check
at boot proves a panel that IS probed is refreshed in time; it says nothing
about whether every panel gets probed. That is throughput, and it has two
ceilings that live at different levels.

**Per tenant — the probe bucket.** Background probes spend the same bucket as an
operator's manual tests, so the long-run background rate cannot exceed its
refill rate:

    (PANEL_PROBE_TENANT_LIMIT / PANEL_PROBE_TENANT_WINDOW_MS)
      x PANEL_MONITOR_HEALTHY_INTERVAL_MS

Defaults: 100 tokens per 5 minutes over a 3-minute interval = **60 panels per
tenant**.

**Installation-wide — the scheduler.** A tick discovers at most
`PANEL_MONITOR_BATCH_SIZE` candidates IN TOTAL, shared out among the tenants
claimed that tick, so across one interval the loop can start at most

    PANEL_MONITOR_BATCH_SIZE x (PANEL_MONITOR_HEALTHY_INTERVAL_MS / PANEL_MONITOR_TICK_MS)

Defaults: 150 x 6 = **900 panels for the whole installation**.

These are different questions and the second is not a per-tenant number. A
hundred tenants of twenty panels each is comfortably inside every per-tenant
bound and asks the scheduler for two thousand starts an interval when it can
manage nine hundred — an overload no per-tenant check can see. What share of the
global ceiling any one tenant gets is decided by the fairness rotation against
whoever is due at that moment, so it changes minute to minute and is
deliberately not modelled as a constant.

**How many TENANTS get a turn — the fairness rotation.** A third ceiling,
independent of both panel counts above, and the one that was invisible. A tick
claims at most `PANEL_MONITOR_TENANTS_PER_TICK` tenants, so inside one interval
the rotation reaches

    PANEL_MONITOR_TENANTS_PER_TICK x (PANEL_MONITOR_HEALTHY_INTERVAL_MS / PANEL_MONITOR_TICK_MS)

Defaults: 10 x 6 = **60 tenants**. A tenant beyond that waits longer than the
healthy interval for its first probe of the cycle and its panels go stale no
matter how few it has — and because a hundred single-panel tenants is a hundred
panels, far under the 900-panel scheduler ceiling, neither of the panel bounds
above says anything about it. `GET /system/monitor` reports it as
`tenantTurnCeiling` beside the other two. Raising `PANEL_MONITOR_TENANTS_PER_TICK`
raises it, bounded by `PANEL_MONITOR_BATCH_SIZE`; shortening the tick raises it
too, at the cost of more discovery queries.

Neither number is a guarantee:

- **Latency is not modelled.** Throughput also depends on how long a probe
  takes, and that is a round trip to somebody else's server: a fleet answering
  in 40ms and one answering in 9s have identical configuration and very
  different capacity. `slowProbeLatencyModelFigure` exists to make that point
  and is explicitly not a completion count — the real loop does not overlap
  ticks and spends time on discovery, claims, budget and writes between probes.
- **The operator is not assumed idle.** Manual "Test connection" probes come out
  of the same bucket one for one, so sustained manual traffic lowers what is
  left for the monitor.

A population ABOVE either bound certainly cannot be kept fresh, which is what
makes it worth reporting; one below is not thereby guaranteed. The monitor
re-assesses on `PANEL_MONITOR_CAPACITY_INTERVAL_MS` (ten minutes by default) —
not once at startup, because the population an operator grows into is exactly
the one that matters — and records operational conditions rather than log
lines, so repeated unchanged overload collapses onto one row with an occurrence
count and the condition resolves when the population comes back under:

| condition                                   | scope                        | resolved by                           |
| ------------------------------------------- | ---------------------------- | ------------------------------------- |
| `panel.monitor.tenant_budget_exceeded`      | the tenant                   | `panel.monitor.tenant_budget_ok`      |
| `panel.monitor.scheduler_capacity_exceeded` | the installation (no tenant) | `panel.monitor.scheduler_capacity_ok` |

The pair is mutually exclusive: each closes the other, so a population that
crosses a bound twice produces two overloads and two recoveries rather than one
of each with a stale row left open beside it. Which of the four is open is read
from the rows on every assessment, so a monitor that restarts between the
overload and the recovery still resolves what the process before it opened.

Raising either bound is a deliberate act whose cost lands on somebody else's
server: `PANEL_PROBE_TENANT_LIMIT` is an outbound rate against a customer's
panels. `docs/vps-acceptance.md` is where a measured figure for a real
installation belongs. The monitor will not widen it on the installation's
behalf.

## Moving the server to another data centre

`botctl move export --out FILE` (old server, freezes it), `botctl move import FILE` (new
server, after `install.sh` of the same or a newer release), `botctl move verify` and
`botctl move abort`: the step-by-step guide, in Persian and English, is `docs/server-move.md`
(ADR-0039 § 8).

## Backups

`botctl backup` runs `pg_dump` inside the database container and writes
`/var/backups/nexa/nexa-<version>-<timestamp>.sql.gz`, mode `0600`.

It is written to a temporary name first and only renamed after three checks:
gzip integrity, at least 1 KB of **uncompressed** SQL, and `pg_dump`'s own
completion marker. A truncated dump is the one failure that produces a file
looking entirely normal until it is needed.

Copying the PostgreSQL data directory of a running server is **not** a backup
and nothing here does it.

Backups are not rotated automatically. Retention is an operator decision;
`/var/backups/nexa` is on the disk-space checklist.

This pre-update dump is plaintext and stays on the host. The encrypted, verified archive of
the backup pipeline is the one that leaves it — to Telegram, and (Phase 6A D0) to a
write-only, object-locked S3 bucket once its keys are in `nexa.env`; `sudo botctl backup
offsite test` writes one test object and reports in Persian (`docs/backup.md` § Off-site copy).

## Host hardening: `botctl harden check` (Phase 6A D0)

`sudo botctl harden check` is a read-only review of the host, in Persian, one line per item
(`PASS`/`WARN`, a stable ASCII id in the second column). It reads files and asks
`ufw status` and `ss -Hltn`; it never changes, restarts or installs anything, takes no lock,
and exits 0 whatever it finds — a WARN is advice, not a failure.

| Id              | PASS when                                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssh-password`  | `PasswordAuthentication no` and `KbdInteractiveAuthentication no`, read as sshd does: `Include`d drop-ins in place (Ubuntu's `50-cloud-init.conf` often sets `yes` first, and the first value wins), no `Match` |
| `ssh-root`      | `PermitRootLogin no` (`prohibit-password`, the OpenSSH default, is a WARN)                                                                                                                                      |
| `firewall`      | ufw is active and allows nothing but 80, 443 and the SSH port                                                                                                                                                   |
| `open-ports`    | nothing but 80, 443 and SSH listens outside loopback — Docker publishes ports around ufw, so this is checked apart from it                                                                                      |
| `docker-socket` | the socket is not world-accessible, its group has no members, the daemon is not on TCP (daemon.json, a unit or drop-in, 2375/2376) and no compose file mounts it                                                |
| `config-modes`  | `/etc/nexa` is `0700` and every file in it gives the group and others nothing (it names files, never contents)                                                                                                  |
| `upgrades`      | unattended-upgrades is installed and `APT::Periodic::Unattended-Upgrade "1"`                                                                                                                                    |

Tests: `tests/deploy/harden-check.test.sh`, against fixture files under `NEXA_HOST_ROOT`.

## Updating

For installations that serve additional hostnames, see the
[compatibility domain upgrade procedure](production-stabilization.md#compatibility-domains).

```bash
sudo botctl update v1.1.0
```

The algorithm, in order. An exclusive `flock` is held for the whole run, so a
second update, an install or a rollback is **refused** — it does not queue. A
command that silently waits out a long migration tells the operator nothing;
"another install, update or rollback is already running" tells them everything.

1. **Resolve** the version to an image digest. The tag is read exactly once.
2. **Pull** by that digest. A tag repointed a second later cannot change what
   is installed.
3. **Back up** the database.
4. **Install the target's host assets** — `botctl`, `nexa-lib.sh`,
   `compose.yml`, `nexa.env.template` and the Caddy configuration — read out of
   the target's own image. See below.
5. **Migrate**, using the _target_ release's own compiled migrator — so the
   schema change is the one the incoming code expects, by construction.
6. **Start** the target release.
7. **Wait** for the API's readiness probe.
8. **Commit**: write the release manifest, then the image pointer, then
   `previous`, then `current`.

Step 8 is the only durable moment. Everything before it leaves the previous
release current and running.

The order inside step 7 is deliberate. The image pointer — what a restart or a
reboot would actually start — is written before `current`, which is what every
command reports. So an interruption partway through leaves an installation that
still reports the previous release and is fixed by re-running the update, rather
than one that reports the new release while quietly starting the old one.
`botctl version` and `botctl status` compare the two and report a divergence
loudly if they ever disagree.

### Migration preflight

Between the backup and the migration, the update runs the **target** release's
migrator in check-only mode:

```
node dist/infrastructure/persistence/migrate.js --preflight
```

It reads the database with the connection string alone — no application secret
— and refuses conditions a migration would not survive. The one it exists for:
migration `0015_single_primary_tenant` creates a partial unique index that
requires at most one tenant with `kind = 'PRIMARY'`. A database seeded by an
early development build can hold more, and against it 0015 failed inside
PostgreSQL with a raw `23505`, after the backup, with a stack trace as the only
explanation. 0015 is applied everywhere and is therefore immutable, and no
later migration can help, because execution never reaches it.

When the check refuses, the update stops **before** migrating: the current
release is still current, the database was not changed, the host assets were
not touched, and the backup just taken is where the message says. The check
never repairs anything — which tenant is the real one is not a decision a
script may take on production data. Decide, remove or re-kind the others, and
run the update again. For a legacy **development** database whose extra
PRIMARY rows came from an old seed, resetting the database is the honest
remedy.

A tenants table without a `kind` column, or no tenants table at all, passes:
the check is about one condition and says nothing about anything older or
newer. `runMigrations` itself runs the same check first, so the installer, CI
and a developer's shell are under the same rule.

**A migration history the release cannot account for is refused too** (final
review of PR #248). drizzle's migrator compares one number — the greatest
`created_at` in `drizzle.__drizzle_migrations` — with each journal entry's
`when`, and never a tag or a hash. A database migrated from a branch this
release does not descend from is therefore migrated wrong in silence: it
skips migrations it believes applied and fails later on a relation one of
them would have created. The preflight compares the recorded history with the
release's journal by the same rule readiness and the restore validation use
(`compareMigrations`) and refuses an applied row whose `created_at` the
journal does not name, a known `created_at` with different content, or a
gap. Rows newer than the whole journal — the shape a rollback leaves — still
pass.

**Databases migrated from the pre-sync roadmap branch must be rebuilt.** That
branch shipped its support-AI migrations as `0219`–`0221`; the sync with main
put main's `0219`–`0235` before them and renumbered them `0236`–`0238` with
new stamps. A development or test database that applied the old three is
refused with `not in this release's journal`; drop it and migrate it from
scratch. Production and every database migrated from main are a prefix of
the journal and are unaffected — `tests/integration/migration-preflight.test.ts`
migrates one to main's head and then to this release, and one to the
pre-sync roadmap journal and expects the refusal.

### R0 maintenance window for migration 0414

Before invoking `botctl update` for the release that applies `0414_r0_business_domains`, close ingress independently at every edge. Let admitted work finish and verify that no Recovery or legacy import is active. Stop all replicas of API, Worker, Provisioner, Monitor, Assistant, and Recovery gracefully. Close other application and operator connections to the installation database. Keep PostgreSQL and Redis running.

On the standard Compose installation, stop the roles and run the already installed updater. Set `target_version` to the approved release version.

```bash
sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  stop api worker provisioner monitor assistant recovery
sudo botctl update "$target_version"
```

Keep ingress closed through the update, readiness checks, and reconciliation.

The target image runs maintenance admission during preflight and again before migration. It reads the shared `RECOVERY_WORK_DIR` volume, checks the active operations and PostgreSQL sessions, and takes the same advisory lock as Recovery confirmation and legacy import approval. The migration and its online completion steps use the session holding that lock. A retry after partial completion requires the same drained window. A pending cutover journal, active operation, busy lock, unreadable recovery workspace, or an undrained connection stops admission.

A refusal before migration leaves the previous version current. If the maintenance procedure already stopped its processes, restart them only after checking Recovery state, then verify readiness before reopening ingress. If migration began or the session was interrupted, first verify the applied journal and the validity of the R0 constraints and indexes. Keep any cutover journal for the Recovery procedure.

### R1 digital service schema and rollback

Migration `0415_r1_digital_products_schema` expands the schema while the VPN
application continues to use its existing order and payment shape. New
catalogue and order storage does not add a checkout or activate any digital
payment method. The occupied-table DDL uses a short statement timeout and
NOWAIT locks. An occupied lock causes a clean migration refusal. The migration
runner validates the new checks after the DDL transaction commits. If validation
fails after commit, keep the application on the approved version, diagnose the
failure, and rerun the target migration before promoting it.

For rollback during the schema-only window, return the application to v1.10.0
and keep the expanded database. Check that the v1.10.0 migration journal is
still an exact prefix, then verify VPN order reads and writes. The v1.10.0 tenant
archive code has no classification for the R1 tables. Pause tenant archive
export and restore while rolled back. Also pause full database Recovery restore
and cutover, migration runs that reapply database grants, and secret key rewrap
and retirement. R0 can accept a newer migration journal during Recovery, then
reapply broader application grants. Its secret registry omits the R1 ciphertext
fields. Resume those operations with the R1-aware version. Preserve existing
backups and the R1 tables.

### The host assets move with the release

Most of a release lives in the immutable image. Six files do not:

| File                                  | What a stale copy costs                                 |
| ------------------------------------- | ------------------------------------------------------- |
| `/usr/local/bin/botctl`               | the operator CLI is the previous release's              |
| `/opt/nexa/lib/nexa-lib.sh`           | botctl calls functions that do not mean what it expects |
| `/opt/nexa/deploy/compose.yml`        | the new image runs under the old topology               |
| `/opt/nexa/deploy/nexa.env.template`  | a rerun of the installer generates the old key set      |
| `/opt/nexa/deploy/caddy/Caddyfile`    | the edge serves the previous release's configuration    |
| `/opt/nexa/deploy/caddy/routes.caddy` | new surfaces are not routed                             |

These are release-versioned behaviour, so `botctl update` moves them with the
image. It reads them out of the **target image**, addressed by digest — never
from a git checkout, which is mutable, may be a different commit, and is not
required to exist on a production host at all.

Three steps, in this order:

1. **Stage** the target's set into `/var/lib/nexa/assets/<digest>`, extracted
   from its image. A pure read: a release that does not carry them fails here,
   before anything on the host has changed. The extraction writes to a
   `.partial` directory and renames it only once every file is present, so an
   interrupted one leaves nothing for a later activation to install from.
2. **Record** what is live now, under the digest that is running, so a failed
   update has something to put back.
3. **Activate** the target's set, before the migration and the start, so the
   target runs under its own compose file and Caddy routes. Each file is
   written beside its destination and renamed over it — atomic, so an
   interruption leaves either the old file or the new one and never a truncated
   `botctl`; and safe for a `botctl` that is replacing itself while bash is
   still reading it, because a rename swaps the directory entry and leaves the
   running process's inode alone.

**Sets are keyed by digest, never by version.** A version is a tag, and a tag
can be moved. Keyed by version, a set staged from one digest was silently
reused by a later attempt that had resolved the same tag to a different digest,
and the image ran one release's code under another's compose file and `botctl`.
The digest is the identity every other part of an installation already uses (a
release _is_ a digest), so a moved tag stages a new set rather than finding an
old one. Each directory carries a `release` marker naming the version, for a
human reading `/var/lib/nexa`; nothing reads it back.

**Activation is one unit.** Before the first file moves, the live copy of every
destination is saved under `/var/lib/nexa/assets/.activating/` and a journal
is opened; as each file is replaced, one line is appended; on any failure the
journal is replayed backwards and every saved copy goes back; on success the
directory is removed. An installation therefore never holds three files from
one release and three from another. If that directory exists when an update or
rollback begins — the previous activation was interrupted by a power cut or a
kill — the restore is replayed first, before anything else changes, and
`botctl status` says so until it has been.

Every failure path from step 3 onwards puts the outgoing release's set back
before restarting it, so a failed update leaves an installation whose tooling
matches what is actually running.

A rollback does the same in reverse: it activates the previous release's
recorded set before starting its image. The alternative — leaving the newer
tooling to operate the older image — would be a compatibility contract, and
nothing here proves one.

A rollback that does not work out backs out in full, exactly as a failed update
does: the current release's assets go back **and its containers are started
again**, and the message says whether that worked. Restoring only the assets was
not enough. On the readiness path `compose up -d` has already succeeded, so the
containers are running the previous release — while the recorded release and
`deploy.env` both still name the current one and agree with each other, which is
what the divergence check compares. It saw nothing wrong, and `botctl status`
named a release that was not running.

Neither back-out can be aborted by its own failure. The two helpers involved
report through `nexa_die`, which exits, so a restore that could not finish used
to replace the message telling the operator which release had started; they are
now called so that the caller survives them. For the same reason, recording the
outgoing release's assets is best effort on a rollback: a rollback whose target
is sound is never refused for the sake of its own undo, and the operator is
warned instead.

### A set that was never recorded is recovered from the image, by digest

An installation whose last update was performed by a `botctl` that keyed
host assets by **version** — every host that ran staging.7 or earlier when it
took staging.8 — has manifests and digests for both releases but no set under
either digest: only `/var/lib/nexa/assets/<version>` directories written by the
old tooling. That is exactly the state the first `botctl rollback` on the
staging host found, and it refused.

It no longer refuses; it recovers, and it does so from the only source it can
trust. A version-named directory is **not** identity: nothing records which
digest it was extracted from, a tag can be moved, and a directory on disk can be
edited. So the recovery reads the previous release's **manifest**, takes the
**digest recorded there**, pulls `IMAGE_REPO@<digest>` — the previous **version
tag is never resolved**, because a moved tag would install a different release
under the old name — and stages the set from that immutable image under
`/var/lib/nexa/assets/<digest>` through the same extraction, `.partial` rename
and completeness check an update uses. Where the image carries a source-commit
label and the manifest records a commit, the two must agree. Only a set that
came through all of that is activated.

If any of it fails — the image can no longer be pulled, it carries no complete
host-asset set, or its commit disagrees with the manifest — the rollback refuses
**before anything on the host has changed**, names the reason, and leaves the
current release exactly as it was. The version-named directories are left where
they are, inert: they are neither trusted nor deleted, and pruning them is the
operator's decision.

The current release gets the same treatment on the way out. If its own set is
not recorded under its digest, it is recovered from its image by digest — the
one that is live, read from the manifest — so a rollback whose activation fails
part-way has a set to put back. The `assets/<version>` directory that the old
`botctl` wrote for it is not used for that either, even though it is probably
right: "probably" is the property this mechanism exists to remove.

### Installations made before this mechanism existed

An update is performed by the `botctl` that is **already installed**, so a host
whose `botctl` predates this mechanism cannot be repaired by an update: the
script that would move the host assets is the one that is missing. That is not
a gap in the mechanism, it is what "the tool updates itself" means, and no
amount of work in a later release can reach backwards into a script already on
disk.

Rollback needs no repair on such a host: the section above recovers what it
needs from the image, by digest. An update does not, because an update is the
thing the missing script would have performed. Such a host needs one repair,
once, and then never again:

```bash
# On the host, for the version it is ALREADY running. The installer is
# idempotent: it recognises an existing installation, does not regenerate
# secrets, and reports that the first owner already exists.
sudo ./install.sh --domain <the same domain> --acme-email <the same address> \
  --version <the version botctl currently reports>
```

That reinstalls the host assets from the release's own installer and records
them, after which `botctl update` carries them forward on its own. Confirm with
`botctl version` and then update normally.

The mechanism itself needs no such repair on a host that already has it: an
installation with nothing recorded in `/var/lib/nexa/assets` has whatever is
live captured by the first update that runs, so there is always something to
roll back to.

### What happens when it fails

| Failure                             | Result                                                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| The version cannot be resolved      | Current release untouched. Nothing pulled.                                                                                              |
| The image cannot be pulled          | Current release untouched. No backup, no migration.                                                                                     |
| The backup fails                    | **The update does not proceed.** Nothing is migrated.                                                                                   |
| The pre-migration check fails       | **The update stops before migrating.** Host assets untouched; the check's own message says what to fix.                                 |
| The image carries no host assets    | Refused before anything on the host changes.                                                                                            |
| The outgoing set cannot be recorded | Refused: a failed update would have nothing to put back.                                                                                |
| The migration fails                 | Host assets restored. The target does not become current. The pre-migration backup is named in the error.                               |
| The target does not start           | Host assets restored, then the previous release is restarted; it remains current.                                                       |
| The target is never ready           | Host assets restored, then the previous release is restarted; it remains current.                                                       |
| The target's worker is not healthy  | Treated as "never ready": a healthy API beside a dead or crash-looping worker is not a working release.                                 |
| The target's monitor is not healthy | Treated as "never ready" too: panel health has one writer, and a release that stops writing it looks perfectly well from every request. |
| Activation fails part-way           | Every file already replaced is put back from the saved copy; nothing else has changed.                                                  |
| The rollback is not healthy         | Reported loudly. **Neither release is deleted.**                                                                                        |
| The previous set was never recorded | Recovered from the previous release's image, by the digest in its manifest; the version tag is not read.                                |
| The previous image cannot be pulled | Rollback refused before anything changes. The current release is untouched.                                                             |
| The previous image has no assets    | Rollback refused before anything changes. No partial set is left under its digest.                                                      |
| The image's commit disagrees        | Rollback refused: the image was built from a commit the manifest does not record.                                                       |

The previous release is never deleted by the update that replaced it. Manifests
are pruned to the five most recent by an update — a rollback prunes nothing —
and the current release and the rollback target are never pruned, so an
installation keeps at most seven.

## Rolling back

```bash
sudo botctl rollback
```

Rollback returns the **application** to the previous release's image. It does
**not** restore the database.

That is deliberate and it is the most important sentence in this document. The
backup was taken before the migration, so restoring it would discard every
write made since — an outage turned into data loss by the tool meant to fix it.
Restoring a backup is a separate, explicitly destructive operation:

```bash
# Only when you have decided that losing everything written since the backup
# is the correct outcome. Stop the application first.
gzip -dc /var/backups/nexa/nexa-<version>-<stamp>.sql.gz \
  | docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
      exec -T postgres psql -U nexa -d nexa
```

Rollback is itself undoable: the release you just left becomes the new rollback
target.

### What a rollback can strand: a customer notification kind the old release cannot read

A release that adds a value to an enum a CHECK constraint pins makes the database
accept it immediately and does **not** make the previous release able to read it.
`botctl rollback` never restores the database, so rows the newer release wrote
outlive it.

There is one instance of this today, and it is bounded. The release that follows
`v0.2.0` adds the customer notification kinds `PAYMENT_TRANSFER_RECORDED` and
`ORDER_CANCELLED`, which are queued only when Telegram rate-limits one of two
interactive replies — a recorded transfer claim or a withdrawn order. Roll back
to `v0.2.0` with such a row still `PENDING` and that release's dispatcher cannot
render it: it logs `customer notification send failed` once per sweep and the
stranded-send reaper resolves the row `UNCONFIRMED`. The customer is never told,
and nothing tells them afterwards either.

**How to see whether it happened**, on the rolled-back installation:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT state, count(*) FROM customer_notifications
    WHERE kind IN ('PAYMENT_TRANSFER_RECORDED','ORDER_CANCELLED') GROUP BY state"
```

**The remedy is to roll forward, then requeue.** Update to the release that knows
the kinds — it defers rather than strands anything it cannot render — and then
reset the rows the old release resolved:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "UPDATE customer_notifications
      SET state = 'PENDING', resolved_at = NULL, next_attempt_at = NULL,
          send_started_at = NULL
    WHERE kind IN ('PAYMENT_TRANSFER_RECORDED','ORDER_CANCELLED')
      AND state = 'UNCONFIRMED'"
```

Do this ONLY for these two kinds and only after rolling forward. `UNCONFIRMED`
normally means "Telegram may have it", and requeueing one of those is how a
customer comes to read two contradictory messages; here it means the send was
never attempted, which is why this narrow case is safe and no other is.

Releases after that one carry a guard: a dispatcher that meets a kind it has no
template for defers the row, spending no attempt and writing no stamp, so a
replica that knows the kind delivers it. That covers every rollback to that
release or later. It cannot cover a rollback below it, because that code is
already published — see `docs/conventions.md`, "A widened enum is
write-compatible, not reader-compatible", for the staging rule that avoids
repeating this.

### What a rollback can misquote: a gateway attempt that carries a customer fee

WP18 lets a gateway route charge the customer a fee. The fee is snapshotted on the
attempt: `payments.amount` stays the principal, and `customer_fee_amount` and
`payable_amount` sit beside it. The provider is asked for the payable. The release
before WP18 knows nothing of those two columns. If an attempt that carries a fee is
still open when you roll back, that release shows the customer the principal as the
amount to pay, while the provider's invoice asks for the payable. The customer is told
one figure and asked for another.

It cannot happen unless an operator set a non-zero fee on a route, and an attempt lives
at most 70 minutes. So it is avoided, not repaired.

**Before rolling back past WP18**, set every route's fee to 0 in the Web Admin (Payment
Gateways). New attempts then carry no fee. Wait until no open attempt carries one:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT count(*) FROM payments
    WHERE method = 'GATEWAY' AND state = 'PENDING' AND customer_fee_amount > 0"
```

Roll back when that count is 0. It reaches 0 within the attempt deadline, 70 minutes.

**If you already rolled back** with such an attempt open, roll forward. The release
that knows the fee shows the three figures again. An approval is still decided only by
the provider's own inquiry, and the wallet or the order receives the principal, so no
money is credited wrongly in either release. Only the figure shown is wrong.

The financial log's own rows are `OPERATIONAL_EVENT` notifications with templates
under `ops.financial.*`. They have no kind of their own on purpose: that release's Web
Admin reads the kind as a strict list, and one unknown value would refuse its whole
notifications page. It lists these rows by their template key. Its dispatcher has no
template for them, so a pending one is abandoned rather than delivered. The payment and
refund rows remain the record.

### What a rollback delays or drops: customer refund requests (WP19)

WP19 lets a customer ask for a refund of a service. An administrator approves an
amount; the provider account is deleted; a sweep then credits the wallet. The release
before WP19 has none of this. Nothing in it crashes on WP19's rows, but four things
happen differently while it runs:

- **An executing request is not credited.** Its `TERMINATE` is an ordinary operation,
  so the old provisioner still deletes the account, but it has no sweep to credit the
  reservation. The customer has no service and no money until you roll forward. The
  reservation still counts against the payment, so nothing can be refunded twice. The
  first tick after the roll-forward credits it.
- **A new request's review cards are not sent.** A `ServiceRefundRequested` event the
  old relay meets has no consumer there and is marked published. The request itself
  stays in the Web Admin (Services) and is decided from there.
- **A reason being typed goes to the service note.** The old bot treats a text capture
  it does not know as a service note. A customer who opened the refund form in the ten
  minutes before the rollback, and sends the reason after it, has that text saved as
  the service's note and no request filed.
- **An operator can close a reservation by hand.** The old release's refund `complete`
  and `fail` accept a reserved refund. Its Web Admin offers neither for one, but a
  hand-made API call does. After the roll-forward the sweep refuses such a request
  rather than announce a credit that was never written. It stays EXECUTING, in front of
  an operator, and every other request is still decided.

Financial facts that happen while the old release runs are not written to the
financial log (WP18). Its relay has no consumer for them either.

**Before rolling back past WP19**, switch the `customer_refund_requests` flag off
in the Web Admin's feature flags, so no new request is filed. Wait until nothing is executing:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT count(*) FROM service_refund_requests WHERE state = 'EXECUTING'"
```

An OPEN request can wait through a rollback; it is decided after the roll-forward.

### What a rollback strands: extra-users rates (WP-A5)

WP-A5 adds a third service add-on kind, `ADD_DEVICES`: the per-user rate an operator
sets on the Web Admin's «افزایش کاربر / دستگاه» page. The release before WP-A5 maps every
add-on row it reads as either `ADD_TRAFFIC` or `ADD_TIME`
(`DrizzleServiceAddonRepository.specificationOf`), and an `ADD_DEVICES` row has neither a
traffic amount nor a duration, so it throws. That release has no add-on screen in its Web
Admin; what fails is its add-on API:

- `GET /service-addons` answers **500** whenever the page it reads holds an
  `ADD_DEVICES` row — with no `kind` filter, or with `status` alone. Filtered to
  `kind=ADD_TRAFFIC` or `kind=ADD_TIME` it is unaffected. Filtered to
  `kind=ADD_DEVICES` it answers **400**: its contract does not know the kind.
- `GET` and `POST /service-addons/:id`, `/activate` and `/deactivate` answer **500** for
  an `ADD_DEVICES` id.
- The price preview (Web Admin, Discounts) answers **500** for an `ADD_DEVICES` add-on id.

Nothing a customer sees is affected. The old bot lists add-ons filtered to its own two
kinds, so extra traffic and extra time are offered as before. A `dv:` or `dq:` button tap
reaches no handler there and gets the ordinary "unsupported" answer. Orders, operations
and commercial actions of kind `ADD_DEVICES` cannot exist yet: no provider declares
`DEVICE_LIMIT_ADJUSTMENT`, so nothing of that kind can be drafted, let alone paid for. The
release that first declares the capability must add its own note here. The old
provisioner abandons an operation type it does not know, and it does not refund it.

**During the update itself** the same failures can meet the new Web Admin page, if one
of its requests reaches an old API replica. They last only as long as old and new
replicas both run, and a reload after the update answers them.

**Before rolling back past WP-A5**, delete the extra-users rates. Withdrawing a rate is
not enough, because the old release reads inactive rows too. Nothing references a rate
yet, so the delete removes nothing else. If the database refuses it with a
foreign-key error, something does reference a rate; stop and do not roll back. First
save the rates so you can re-enter them after the roll-forward:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT id, title, status, price_amount, price_currency, max_quantity, panel_id, product_id
     FROM service_addons WHERE kind = 'ADD_DEVICES'"
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "DELETE FROM service_addons WHERE kind = 'ADD_DEVICES'"
```

Roll back when this count is 0:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT count(*) FROM service_addons WHERE kind = 'ADD_DEVICES'"
```

**If you already rolled back** with such a row present, roll forward. The release that
knows the kind reads it again, and nothing was written wrongly in between: every failure
above is a refused read.

### What a rollback strands: service location change (WP-A6)

WP-A6 adds the `CHANGE_LOCATION` order purpose, operation type and commercial-action kind,
two tables (`service_locations`, `service_location_changes`) and two service columns
(`location_key`, `location_label`). None of those can hold anything the release before
WP-A6 must read:

- The two tables are read by nothing in the older release. Locations an operator saved on
  the Web Admin's «تغییر لوکیشن» page simply stop being shown, and come back on the
  roll-forward.
- No `CHANGE_LOCATION` order, operation, commercial action or change request can exist
  yet, and no service can have a recorded location: no provider declares
  `LOCATION_CHANGE`, so a move is refused before anything is written. The release that
  first declares the capability must add its own note here — the older provisioner
  abandons an operation type it does not know, and does not refund it.

What CAN exist is the purpose's name in three operator-edited lists, because
`CHANGE_LOCATION` is discountable and reseller-grantable like every other commercial
action:

- a discount rule or a cashback rule whose «applies to» includes «تغییر لوکیشن»;
- a reseller tier grant whose operation is «تغییر لوکیشن».

The older release's pricing engine and entitlement check read those rows correctly — a
purpose they do not know simply never matches. But its **Web Admin** parses the list
responses with its own purpose vocabulary, so the Discounts, Cashback and reseller Tiers
pages fail to load while any such row exists. Nothing a customer sees is affected: the
older bot never offers a location change, and an `lc:`, `lt:` or `lf:` tap gets the
ordinary "unsupported" answer.

**Before rolling back past WP-A6**, untick «تغییر لوکیشن» on every discount and cashback
rule that names it, and remove it from every reseller tier's grants, in the Web Admin. No
sale of that purpose can have been made, so nothing a rule already priced changes. Roll
back when all three counts are 0:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT (SELECT count(*) FROM discounts WHERE 'CHANGE_LOCATION' = ANY(applies_to)) AS discounts,
          (SELECT count(*) FROM cashback_rules WHERE 'CHANGE_LOCATION' = ANY(applies_to)) AS cashback,
          (SELECT count(*) FROM reseller_tier_grants
            WHERE kind = 'OPERATION' AND subject = 'CHANGE_LOCATION') AS grants"
```

**If you already rolled back** with such a row present, roll forward: the release that
knows the purpose shows those pages again, and nothing was written wrongly in between.

### What a rollback strands: panel policies (WP-A8)

WP-A8 adds `panel_policies`: one row per panel an operator configured on the panel's
«قابلیت‌ها» tab — which customer actions that panel offers, the extra cooldowns and
per-purchase caps it adds, and whether its services are delivered with or without the QR
image. The release before WP-A8 neither reads nor writes the table, so nothing fails
there: every restriction simply stops applying.

- Every customer action switched off on a panel is offered again, wherever the adapter
  supports it and the tenant's own switches allow it: renewal, extra traffic, extra time,
  a customer's own suspend and resume, link rotation, subscription files and the usage
  refresh.
- A panel's longer cooldown for rotation or refresh falls back to the tenant's
  `services.link_rotation_cooldown_hours` and the built-in one-minute refresh interval.
- The per-purchase traffic and time caps and the device-limit ceiling vanish: every
  package the catalogue offers is offered on every panel again.
- A panel set to deliver the card as text sends the QR card again.

Nothing else is affected. The `panels.technical.view` rows the migration added to the
`owner` roles are skipped by the old release, which ignores a permission key it does not
know (`DrizzleRoleRepository`). `panel.policy_update` audit rows are ordinary audit rows.
Operator actions and the provisioner never read a policy, so no paid order changes course.

**During the update itself** the new Web Admin can meet an old API replica: its
Capabilities tab and the diagnostics card on the Health tab answer an error, and the
provider catalogue and the new-panel form refuse the old `/providers` answer, which has no
capability registry. They last only as long as old and new replicas both run, and a reload
after the update answers them.

**Before rolling back past WP-A8**, read the policies you would lose:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT p.name, pp.revision, pp.policy FROM panel_policies pp
     JOIN panels p ON p.tenant_id = pp.tenant_id AND p.id = pp.panel_id"
```

For any restriction that must hold while the old release runs, use the old release's own
tenant-wide control: switch the `customer_link_rotation` flag off, or deactivate the
add-on packages that must not be sold. Renewal, a customer's suspend and resume,
subscription files and the refresh have no tenant-wide switch there, and are offered
again until the roll-forward.

**If you already rolled back**, roll forward. The rows were never touched by the old
release, and every policy applies again as soon as the new release reads it.

### What a rollback delays or drops: support tickets (WP-A7)

WP-A7 adds support tickets: a customer opens and answers them in the bot, and support
answers in the Web Admin (Tickets). The release before WP-A7 has none of this. Its schema
checks already accept every new value, because the migration stays, and nothing in it
crashes on WP-A7's rows. Five things behave differently while it runs:

- **A message typed into an open ticket prompt is lost.** A ticket prompt is a text
  capture with purpose `TICKET_NEW_MESSAGE` or `TICKET_REPLY`. The old bot does not know
  either purpose, so it treats the capture as a service note: it closes the capture as read
  and passes the category's or the ticket's id to the note write as a service id. No service
  has that id, so nothing is written, and the customer is told «این سرویس در دسترس شما
  نیست.». No ticket message is filed and no service note changes. The customer has to send
  the message again after the roll-forward. A photo or document sent to a ticket prompt
  goes to the old bot's receipt path, as any file did before WP-A7. A prompt lasts ten
  minutes (`CUSTOMER_TEXT_CAPTURE_TTL_MS`), so only a prompt opened in the ten minutes
  before the rollback is affected.
- **The desk's buttons do nothing useful.** The old bot has no «🎫 پشتیبانی / تیکت‌ها»
  row and no `/tickets` command. A ticket button on an older message (`tkl:`, `tkn:`,
  `tkc:`, `tkv:`, `tkr:`, `tkq:`, `tkx:`) is a callback it does not know, and it answers
  `bot.unknown_command`.
- **A reply support wrote and the bot has not delivered yet waits.** The old dispatcher
  has no template for the `TICKET_REPLY` kind. It puts such a row back on the ordinary
  back-off, without spending an attempt or stamping it, and the first pass after the
  roll-forward delivers it. The reply itself is on the ticket either way.
- **Support is not told about a ticket or reply that is still in the outbox.** A
  `TicketOpened` or `TicketMessagePosted` event that the old relay reaches has no
  consumer there, so it is marked published. A support alert already queued has an
  `ops.support.*` template the old dispatcher does not declare. It is failed permanently
  (`notification.render_failed`) and not delivered, the same as the financial log's rows
  above. Its kind is `OPERATIONAL_EVENT`, so the old notifications page still lists it.
  The ticket is still in the Web Admin after the roll-forward.
- **Existing tickets are kept but out of reach.** The old release never reads or writes
  the ticket tables, and its Web Admin has no Tickets page. It skips the five `tickets.*`
  permissions granted to roles, so no role or permission page breaks. Everything comes
  back with the roll-forward.

No flag switches the ticket desk off. **Before rolling back past WP-A7**, hide every
ticket category in the Web Admin (Tickets → categories). New tickets can no longer be
started, although a customer can still open a reply prompt on an open ticket. Then wait
until no ticket prompt is open:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT count(*) FROM customer_text_captures
    WHERE purpose IN ('TICKET_NEW_MESSAGE', 'TICKET_REPLY')
      AND closed_at IS NULL AND expires_at > now()"
```

Roll back when that count is 0. Every open prompt has expired ten minutes after the last
one was opened. Show the categories again after the roll-forward.

**If you already rolled back** with a prompt open, roll forward. At worst each open prompt
cost the customer one message, answered with the sentence above. Nothing was written
wrongly in either release. Replies still waiting are delivered by the release that knows
their kind.

### What a rollback stops: the operations log group (WP-A4)

WP-A4 connects the operations log group by a one-time code, keeps the group and the
topics Nexa created in `ops_log_groups` and `ops_log_topics`, and routes every
operational event to a topic instead of filtering by severity. The release before WP-A4
has none of this. The migration stays and its tables are untouched; the old release never
reads them. While it runs:

- **New reports stop unless the manual chat id is set.** The old lane finds its
  destination in `ops.notifications.telegram_chat_id` only. On an installation that
  connected a group and never set that key, nothing new is queued. The operational events
  are still recorded, and the Web Admin's alerts page still shows them.
- **Severity filtering returns.** The old projector reads `ops.notifications.min_severity`
  again (default `ERROR`), so INFO and WARN events are no longer queued.
- **Reports already queued go to where the group was when they were queued.** The old
  dispatcher ignores the stored `opsTopic` and posts to the chat and topic snapshot on the
  row, from the tenant's active bot. A topic deleted since, or a group whose bot is not the
  tenant's first active bot, fails the message permanently. Nothing is deleted: after the
  roll-forward, «ارسال مجدد گزارش‌های ارسال‌نشده» on the ops group page queues it again.
- **The group cannot be connected or checked.** The old bot treats `/start ops-…` in a
  group as an ordinary contact and `/connect_ops` as an unknown command, and it ignores
  `my_chat_member`. A code issued before the rollback may expire unused; issue a new one
  after the roll-forward.
- **The old Web Admin shows the manual keys again** on the settings page, and has no ops
  group page. An `OpsLogGroupChanged` event still in the outbox has no consumer there and
  is marked published.

**Before rolling back past WP-A4**, if reports must keep reaching the group, put its chat
id in the manual setting. The chat id is not shown in the Web Admin; read it from the
database:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT chat_id FROM ops_log_groups WHERE status = 'CONNECTED'"
```

Then save that value as the group's chat id under «پیشرفته: مقصد دستی» on the ops group
page. It is used only while no group is connected, so leaving it set after the
roll-forward changes nothing. Topics are not carried over: the manual destination posts
to the group itself unless you also set a topic id.

### What a rollback delays or drops: reminders (WP-A9)

WP-A9 adds two expiry reminder slots (the week-out warning and the day of expiry), a
wallet low-balance alert, one reminder before a card-to-card payment or an unpaid order
lapses, and a send-time re-check of every reminder. The release before WP-A9 has none of
this. The migration stays: its new table (`wallet_threshold_alerts`) is never read by the
old release, and the widened CHECK constraints accept everything either release writes.
While it runs:

- **The five new kinds wait.** A `SERVICE_EXPIRY_EARLY`, `SERVICE_EXPIRY_DAY`,
  `WALLET_LOW_BALANCE`, `PAYMENT_PENDING_REMINDER` or `ORDER_PENDING_REMINDER` row still
  `PENDING` has no template in the old dispatcher, which defers it without spending an
  attempt. After the roll-forward it is re-checked before it is sent, so a payment that
  closed or a wallet that was topped up in the meantime is superseded, not announced late.
- **No new reminder of those kinds is raised**, and the reminders page is gone from the
  Web Admin. The old release's own expiry and usage reminders keep running.
- **The old defaults return** for a tenant that never stored a value: usage warnings at
  80/95/100 percent used instead of 80/90/95. A service already warned at 95 percent by
  WP-A9 has its final slot recorded for that period, so it is not told again at 100.
- **The old dispatcher does not re-check the six older reminder kinds**, so a reminder
  queued before a renewal can be sent after it, as it could before WP-A9.
- **The new settings and flags are kept but ignored.** The old release resolves only the
  keys it declares, so `reminders.expiry_early_days`, `reminders.payment_pending_minutes`,
  `wallet.low_balance.threshold` and the three new flags are untouched and come back with
  the roll-forward.

Nothing needs doing before rolling back past WP-A9. After the roll-forward, a wallet that
fell below its threshold during the rollback is told on the first low-balance pass, once.

### What a rollback can make unreadable: the location-change switch (HF-A6A8)

HF-A6A8 adds one entry to a panel's policy, `LOCATION_CHANGE` — the «تغییر لوکیشن سرویس»
switch on the panel's «قابلیت‌ها» tab. No migration: it lives in the existing
`panel_policies.policy` JSON. The release before it parses that JSON with a strict schema
that has no such entry, so a stored policy naming it reads there as UNREADABLE, and an
unreadable policy refuses every customer action on its panel until it is saved again.

In this release that row cannot be written through the product. The write path accepts the
entry only for a panel whose adapter implements AND declares `LOCATION_CHANGE`, and no
provider declares it (`docs/provider-capability-audit.md`). So nothing is expected to need
doing. **Before rolling back past HF-A6A8**, confirm it:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT panel_id, revision FROM panel_policies WHERE policy->'actions' ? 'LOCATION_CHANGE'"
```

If a row is listed, save that panel's policy without the switch before rolling back, or,
after the rollback, save the policy once from the old Web Admin, which writes it without
the entry.

### What a rollback hides: client app pictures (HF-A10)

HF-A10 lets an operator attach a PNG or JPEG picture to a client app entry. The bot
sends it ahead of that app's screen. The migration adds seven nullable `image_*`
columns and one CHECK to `client_apps`. The release before HF-A10 names its columns
explicitly and never reads or writes these, and its inserts leave them NULL, which
the CHECK accepts. While it runs:

- **No picture is sent.** Every app screen is the emoji-and-text screen it was
  before HF-A10.
- **The old Web Admin cannot show, upload or remove a picture.** An edit, a switch
  on or off, or a delete there leaves a stored picture as it was. A delete removes
  the picture with its row, as it does on either release.

Nothing needs doing before rolling back past HF-A10. After the roll-forward, every
picture that was not deleted with its entry is sent again.

### What a rollback keeps waiting: the durable operations log (HF-A4)

HF-A4 makes every event routed to the operations log durable: it is queued even while no
group is connected (with no chat on its destination, only its topic), a refusal that is
about the group rather than the message is retried rather than failed, a Telegram 429 is
not counted against the ten attempts, and a message that spends its attempts against a
healthy group asks for the group to be checked again, which requeues it once the check
passes. There is no migration. The release before it, while it runs:

- **Drops what is raised while no group and no manual chat exist**, as it did before, and
  counts every 429 as a failed attempt.
- **Files a queued message with no chat as FAILED** on its first claim ("The stored
  destination is not valid"), without sending anything. That keeps it: nothing deletes a
  notification. After the roll-forward, the next check that finds the group healthy, or
  «ارسال مجدد گزارش‌های ارسال‌نشده», queues it again.
- **Reads a raised `max_attempts`** on a message that met 429s as an ordinary larger
  allowance, which it honours.

Nothing needs doing before rolling back past HF-A4.

### What a rollback delays: support's files on ticket replies (HF-A7)

HF-A7 lets support attach an image or an allowed document to a ticket reply in the Web
Admin. The file is kept in `ticket_reply_files` until Telegram accepts it and is sent as its
own `TICKET_REPLY_ATTACHMENT` notification beside the reply's text. The release before HF-A7
has none of this. The migration stays: the old release never reads the new table, and the
widened notification CHECK accepts everything either release writes. While it runs:

- **A file not yet delivered waits.** The old dispatcher has no template for
  `TICKET_REPLY_ATTACHMENT`. It defers the row without spending an attempt or stamping it,
  and the first pass after the roll-forward sends it. The reply's TEXT is an ordinary
  `TICKET_REPLY` and is delivered by the old release as before.
- **Support cannot attach a file.** The old Web Admin has no file picker, and the old API
  does not read the `attachment` field of a reply. A reply sent through the old Web Admin is
  text only.
- **The old Web Admin does not show support's files** on the conversation. The reply's text
  is shown; the file row is kept and appears again after the roll-forward.
- **Undelivered bytes are not cleared.** The old worker has no retention sweep for the new
  table. Nothing new can be staged while the old release runs, so what is held stays at or
  below the 100 MB per-tenant bound, and the new release's sweep clears it after the
  roll-forward.

Nothing needs doing before rolling back past HF-A7.

### What a rollback delays or loses: edit-in-place wizards and the renewal result (R2)

R2 edits the customer's purchase and top-up wizard in place, edits an administrator's
receipt-review message into its decision, has the gateway worker edit the invoice message
the moment the invoice is ready, and ends a renewal with its own `SERVICE_RENEWED` result.
Its migration adds two tables (`telegram_wizards`, `telegram_review_messages`) and widens the
notification kind CHECK. The migration stays: the old release never reads the new tables,
and the widened CHECK accepts everything either release writes. While it runs:

- **Every step is a new message again**, as before R2. A wizard message the new release left
  on screen still works: its buttons are ordinary callbacks the old release answers with a
  new message. Nothing is edited; nothing is refused as stale.
- **A ready gateway invoice waits for «🔄 بررسی وضعیت پرداخت».** The old worker does not
  edit the loading screen; the invoice itself is created and settled exactly as before.
- **A renewal result not yet sent waits.** The old dispatcher has no template for
  `SERVICE_RENEWED`: it defers the row without spending an attempt or stamping it, and the
  first pass after the roll-forward sends it. A renewal that succeeds DURING the rollback is
  announced by the old release with the generic `SERVICE_ACTION_SUCCEEDED`, as before.
- **A receipt decision taken in the old release does not edit the review message**; the
  decision itself is unchanged. The rows the new release recorded are kept and ignored.

Nothing needs doing before rolling back past R2.

Three notes on R2 itself, for whoever operates or extends it:

- **`SERVICE_RENEWED` carries no payload** (ADR 0030 §1). The announcer enqueues the kind and
  the RENEW operation's id; `DrizzleRenewalFactsReader` reads the account name, the duration,
  the new expiry and the tracking code at send time from that operation, its order, its
  service and the confirmed payment — the shape `TICKET_REPLY` and `TICKET_REPLY_ATTACHMENT`
  already use (`docs/wp-a7-tickets-audit.md` §2). A read that finds no succeeded renewal
  sends nothing.
- **`telegram_wizards` and `telegram_review_messages` were not pruned in R2.** A worker
  retention lane now removes the rows nothing live names any more
  (`docs/telegram-retention.md`); see "Telegram message-state retention" below for what a
  rollback past it does.
- **The state writes take no idempotency key of their own.** Each is one conditional
  statement naming what it moves from: a claim names the step, the lease and, for a
  redelivery, the update's key; a landing names the claim's version; a review stamp names
  an unstamped row. So a replayed update either passes the gate again by its own key and
  repeats writes that are idempotent by that key, or matches nothing. That is safe because
  the rows are presentation only: the order, payment and capture writes behind a tap keep
  their own idempotency keys, and the worst a replay can do here is answer a tap as stale
  or show the same screen again.

### What a rollback delays or drops: reminder quiet hours (HF-A9)

HF-A9 holds a reminder that falls due inside the tenant's quiet window until the window
ends, by moving its queued row's `next_attempt_at` there. It has no migration: the flag
and the two settings are ordinary rows, and a held reminder is an ordinary `PENDING` row.
While the release before it runs:

- **A reminder already held still waits for the window's end.** The old dispatcher claims
  nothing before `next_attempt_at`, so it sends the held row then, re-checked as it always
  is — once, not early.
- **A reminder that falls due during the rollback is not held**: the old release has no
  quiet hours, so it is sent when it is due, night or not.
- **The flag and the two times are kept but ignored**, and come back with the roll-forward.

Nothing needs doing before rolling back past HF-A9.

### What a rollback changes back: the service card and connection files (R3)

R3's migration `0141_r3_operation_card_messages` adds one table, `operation_card_messages`
(the chat and message a customer's disable or enable was tapped from, and a 429's wait),
and one nullable column, `services.usage_refresh_started_at` (the refresh button's
reservation). The release before it reads neither: a reservation left set by a rollback
mid-read is taken over as dead after three panel timeouts. While that release runs:

- **A disable or enable planned by R3 and performed by the old release** is answered the
  old way — the lane's «درخواست شما با موفقیت روی سرور اعمال شد» — and the card is not
  edited. Its row stays unanswered; nothing reads it until the roll-forward, whose sweep
  may then edit that card to the state it is in by then (the card shows the truth either
  way).
- **The refresh button queues a `SYNC_USAGE` again** and answers «request registered»,
  and link changes and disables send their old intermediate messages.
- **A purchase's connection files are no longer sent automatically**, and a link change
  is announced with the purchase card again. The manual «📁 دریافت فایل‌های اتصال» still
  works, with the panel's own caption.

Nothing needs doing before rolling back past R3.

### What a rollback changes: per-panel trials and the bot's buttons (R1)

R1 configures the free trial per panel (`panel_trial_configs`) and issues it from no
product; it marks trial services `is_trial`; and it lets an operator arrange and relabel
the main-menu keyboard on «دکمه‌های ربات» (`bot.main_menu` and the `bot.menu.*` texts).
Migration `0142_r1_trial_per_panel_and_main_menu` only adds: a table, two nullable columns, a widened CHECK, a
`trial_grants.product_id` that may be null, and trigger bodies that accept everything
the previous release writes. While the release before R1 runs:

- **Its trial reads `trial.product_id` again.** The migration copied that product's panel,
  traffic and duration onto the panel's trial once and left the setting stored, so a
  tenant that had a trial product is offered it again from the product, as before R1; a
  tenant whose trial was set up only on a panel is offered none. Nothing is lost: the
  per-panel rows come back into force with the roll-forward.
- **A trial issued by R1 and not yet provisioned** is provisioned from its day count —
  its hours rounded UP to whole days — because the old provisioner does not know
  `line_duration_hours`. A 72-hour trial is exactly 3 days; a 12-hour one gets a day.
- **Services are still marked**: the trigger sets `is_trial` from the creating order on
  every insert, the old release's included.
- **The keyboard reverts to the shared default of that release** — its six buttons, in
  their fixed order and labels. The arrangement and the relabelled `bot.menu.*` texts are
  kept and come back with the roll-forward. A customer tapping, on a keyboard R1 drew, a
  relabelled button or the trial or referral button (which that release does not have) is
  answered as unknown text until then; the next reply redraws the old keyboard.
- **The panel trial tab and «دکمه‌های ربات» are gone from the old Web Admin**; the
  configuration they wrote is kept.

Nothing needs doing before rolling back past R1.

### What a rollback changes back: albums, panel captions and the same-card answers (round N, F2 + F4)

Round N's service UX (`docs/n-service-ux-audit.md`) has **no migration**: it reuses R3's
`operation_card_messages` and adds only code and template keys. While the release before it
runs:

- **Connection files go one document each again**, with the username caption R3 wrote,
  instead of an album with the panel's own captions.
- **A card a round-N tap turned «working»** stays «working» until it is answered or drawn
  again. The old release answers a SUCCEEDED disable or enable on it as before; a FAILED one
  it tells by message (the card stays «working» until the customer taps «♻️ بروزرسانی
  اطلاعات» or opens the service again, which draws it as it is); a link change is announced
  as a new message, as in R3. A failure round N had already stamped as answered on the card
  is not told again by the old release.
- **«🔗 لینک اشتراک» sends the delivery card again**, and the renew, add-traffic, note,
  refund, transfer and location screens arrive as new messages; their «back» buttons (`sv:`)
  are understood by that release and draw the card in place.

Nothing needs doing before rolling back past round N's service UX.

### What a rollback changes: reseller overrides and the monthly minimum (round N, package D)

Package D lets an operator override a tier's entitlements for one reseller, set a monthly
minimum sales figure on a tier or a reseller, and tell a reseller about it
(`docs/round-n-reseller-audit.md`). Migration `0145_round_n_reseller_controls` only adds:
three tables, two nullable column pairs and a widened notification-kind CHECK. While the
release before package D runs:

- **Every reseller is judged by their tier's grants again.** The old release does not read
  `reseller_entitlement_overrides`, so a reseller an override NARROWED can again buy what
  the tier allows, and one it WIDENED is refused what only the override allowed — at the
  catalogue and at confirmation alike, since both read the same grants. If a narrowing
  override exists for a reason that must hold during the rollback (a Product a reseller must
  not sell), put it in the tier or suspend the reseller before rolling back. The overrides
  are kept and come back into force with the roll-forward.
- **The two monthly-minimum kinds wait.** A `RESELLER_MINIMUM_REMINDER` or
  `RESELLER_MINIMUM_ACHIEVED` row still `PENDING` has no template in the old dispatcher,
  which defers it without spending an attempt; after the roll-forward the reminder is
  re-checked before it is sent, so a reseller who reached the minimum meanwhile is not
  told they are behind.
- **No notice is raised and the progress page is gone.** The minimums, the flags and
  `reminders.reseller_minimum_days` are kept but ignored. The minimum never had a
  consequence, so nothing about money, status or tiers differs.

Nothing needs doing before rolling back past package D unless a narrowing override must
keep holding (above).

### What an update and a rollback change: reseller credit removed (owner decision, 2026-10-01)

The owner removed reseller credit: no reseller debt, no negative balance from a purchase
and no credit purchase (`docs/reseller-phase3-closure.md` §5, §6). Migration
`0155_reseller_credit_removed` changes data once and adds nothing:

- **It sets limits to zero.** Every `reseller_tiers.credit_limit_amount` becomes 0, and
  every `resellers` own limit becomes NULL, which inherits the tier's 0.
- **It records the old values first.** Each non-zero value is written as an audit row on
  its tier or customer (correlation `migration-0155-reseller-credit-removed`), so the Web
  Admin's change history shows what it was. The pre-update backup holds it too.
- **Nothing restores a limit; that is deliberate.**

Why the migration and not only the code:

- An update migrates **before** the new release starts.
- While a replica of the previous release is still serving, it computes the allowance
  from the stored limits. After the migration it reads zero, so no purchase it settles can
  go below zero.
- One residual case remains. An operator typing a positive limit into the OLD form during
  that window would store one, which the new release ignores. The next tier save writes
  zero over it, and the next reseller save writes null.

While the previous release runs after a rollback:

- **Still no credit.** The rolled-back code reads the zeroed limits, so it extends no
  credit.
- **Its forms show a limit field again.** Leave it at zero. A positive value typed there
  would be credit again for as long as the rollback lasts, and the roll-forward refuses to
  keep it (the next tier save writes zero, the next reseller save writes null).
- **Balances are untouched.** A balance already below zero (a debt from before the
  decision) stays exactly as it is. Neither release collects it.

Nothing needs doing before rolling back past this change, except not re-entering a limit.

### What a rollback changes: the trial switch, the catalogue and the wallet (F5)

F5 retires the tenant-wide `trials` feature flag: a trial is offered exactly when a panel
has its own trial enabled (the panel's «سرویس تست» tab), and the Features page no longer
shows a trial switch. The catalogue no longer draws a trial button — the trial is its own
main-menu button, drawn only while at least one panel offers a trial — and the wallet no
longer draws the referral button, which stays on its own main-menu button.

Migration `0144_f5_trial_flag_retired` changes data once and adds nothing: every panel
trial of a tenant whose `trials` switch was OFF (or never set, which was off) is switched
off, with its revision moved on. A tenant whose switch was on keeps every panel as it was.
So no tenant starts offering a trial it was not offering before the upgrade. Traffic, hours
and the label are kept; re-enabling a panel offers what it was configured with. The
`feature_flag_states` rows for `trials` are left in place, unread by F5.

While the release before F5 runs:

- **The switch is read again, from where it was left.** A tenant whose switch was on
  behaves exactly as under F5. A tenant whose switch was off offers no trial even on a
  panel an operator enabled after the upgrade; to offer it during the rollback, turn
  «سرویس آزمایشی رایگان» on on that release's Features page — the panels decide the rest,
  as they do under F5.
- **A trial withdrawn during the rollback must be withdrawn on the panel.** F5 does not read
  the switch, so a trial switched off with it on the old release comes back with the
  roll-forward. Switch the panel's trial off on its «سرویس تست» tab — that release has
  the tab — and it stays off in both.
- **The catalogue's trial button and the wallet's referral button come back**; both callbacks
  are still answered by F5, so a message the old release drew keeps working after the
  roll-forward.

Nothing needs doing before rolling back past F5.

### What a rollback changes back: the review record and the gateway invoice ends (round N, F1 + F3)

Neither package has a migration: nothing new is stored but machine codes in columns that
already held free text, and nothing is removed. While the release before them runs:

- **A receipt decided then is finalised into the one-line outcome again** (✅ پرداخت تأیید
  شد …), not the complete record, and a tap on a finalised review message is acknowledged
  without its notice. Messages finalised by the newer release keep the record they show.
- **A gateway create's `creation_error_code` keeps the longer codes** the newer adapter
  wrote (`http.403.unreadable.html`, `http.network.ENOTFOUND`, …); the older Web Admin shows
  them as text, and the older adapter writes its shorter ones again.
- **A created invoice without a payable link** (`creation_error_code =
nexa.no_payment_link`) is shown by the older release as «پاسخ درگاه … دریافت نشد», and
  its retry hands the same attempt back until the attempt's deadline, as before this round.
- **A create answered with metadata in an undocumented shape** (a numeric invoice id, a
  null or decimal amount) is UNKNOWN again under the older adapter. An invoice the newer
  release already recorded as CREATED stays CREATED and is asked about as before.

Nothing needs doing before rolling back past round N's payments package.

### What a rollback delays: broadcasts and mass operations (round N, B1/B2)

Round N adds «ارسال همگانی» (broadcasts), «عملیات گروهی» (mass wallet credit and mass
traffic/time grants) and the shared audience they are selected by
(`docs/round-n-broadcast-audit.md`). Migration `0146_round_n_broadcast` only adds: new tables, an index on `trial_grants`, a widened
notification-kind CHECK, and role rows for three new permissions. The release before them
never reads the new tables. While it runs:

- **A broadcast that is sending stops, and nothing is lost.** The old worker has no
  broadcast dispatcher, so every recipient still `PENDING` waits. A send stamped at the
  moment the new worker stopped was either recorded (the worker's shutdown waits for the pass
  in flight) or is resolved `UNCONFIRMED` by the reaper after the roll-forward and is never
  sent twice. A `SCHEDULED` broadcast whose time passes during the rollback starts, late,
  on the roll-forward; cancel it first if late is wrong.
- **A mass operation stops between items, never inside one.** Each item is one
  transaction, so an item is either wholly credited (or planned) or untouched. Items still
  `PENDING` wait. Traffic/time operations already planned are ordinary `ADD_TRAFFIC` /
  `ADD_TIME` provisioning operations with no order, which the previous provisioner executes
  and reconciles as it does a free location change; their bulk items are settled from the
  operation's state after the roll-forward. This was exercised against this release's
  provisioner only.
- **The two new notices wait.** `WALLET_MASS_CREDITED` and `SERVICE_GIFT_APPLIED` have no
  template in the old dispatcher, which defers them without spending an attempt; they are
  delivered after the roll-forward.
- **Staged broadcast media is kept.** The old worker has no retention sweep for it; nothing
  new can be staged while it runs, so what is held stays within the 200 MB per-tenant bound
  and is cleared by the new sweep after the roll-forward.
- **The pages are gone from the old Web Admin** and the new permissions are charged by
  nothing; the role rows stay and apply again with the roll-forward.

Nothing needs doing before rolling back past round N. Pausing a broadcast that is sending is
the courteous step, so its report says «متوقف‌شده» rather than «در حال ارسال» while the old
release runs.

### What a rollback leaves running: campaigns (round N, C1)

Round N's campaigns (`docs/round-n-campaigns-audit.md`) add two tables, `campaigns` and
`campaign_actions` (migration `0147_round_n_campaigns`), and backfill `campaigns.view` and
`campaigns.manage` into the owner, observer and sales roles (`0148`). Both only add. A
campaign owns no price, credit or send of its own: what it made lives in the engines it
composed. So while a release without campaigns runs:

- **A campaign's discount and cashback keep applying on their own window.** They are
  ordinary rows in `discounts` and `cashback_rules`, windowed to the campaign, and the old
  pricing engine reads them like any other rule. To stop one during the rollback,
  deactivate it on the discounts page; the campaign page resumes managing it after the
  roll-forward (a resume re-activates it).
- **Its gifts and its announcement are the Broadcast and mass-operation rows** the
  round-N release created; what a rollback does to those is the section above.
- **No campaign changes state.** The worker lane that marks a campaign ACTIVE at its start
  and COMPLETED at its end is not in the old release, so the Web Admin shows a stale state
  after the roll-forward until the first tick (a minute) catches up — one tick moves a
  campaign whose whole window passed straight to COMPLETED. Nothing financial depends on
  that lane.
- **The Campaigns page is gone from the old Web Admin**; the old release skips the two
  permission keys, so no role page breaks.

Nothing needs doing before rolling back past C1.

### What a rollback sends, leaves paused and cannot list: round N close

Round N close (`docs/round-n-close-audit.md`) adds frozen audiences, a PAUSED state on
mass operations, FORWARD/COPY broadcasts with a per-recipient pin, a broadcast purpose and
the customers' promotional opt-out (migration `0152_round_n_close`, expand-only: two tables
— `frozen_audiences` with its `grant_kind` — and new nullable or defaulted columns; the
CHECKs on `content_kind` and `state` are widened, never narrowed). While the release before it runs on this schema:

- **Opted-out customers receive MARKETING broadcasts again.** The old dispatcher reads
  neither `purpose` nor `marketing_opt_out_at`; a broadcast it materialises or sends goes to
  the whole audience, and `/stop` is answered as an unknown command. Recipients already
  written SKIPPED stay skipped. If that is not acceptable, pause every SENDING broadcast
  before rolling back and leave scheduled ones cancelled.
- **A FORWARD or COPY broadcast that is sending FAILS its remaining recipients**, one by
  one: the old transport has no method for those kinds and records
  `broadcast.media_unavailable` after the stamp. Nothing is sent twice and nothing wrong is
  sent; after the roll-forward «تلاش دوباره برای ناموفق‌ها» re-queues them. Pause such a
  broadcast first. **The old Web Admin's broadcasts list refuses to render while a
  FORWARD or COPY broadcast is among the rows on the page** — its response schema does not
  know the kinds — so an operator who must roll back with one present reads the list through
  the API or after it has paged past.
- **A PAUSED mass operation stays paused** — the old claim query names RUNNING — and cannot
  be resumed from the old release, whose page also refuses to render an operation in a state
  its schema does not know. Resume, or cancel, every paused operation before rolling back.
- **Pins are not attempted** by the old dispatcher; a pin stamped PENDING by the new one is
  reaped UNCONFIRMED after the roll-forward. No pin is ever attempted twice.
- **Frozen audiences are ignored**: the old hand-over evaluates the definition live and
  refuses `audience.changed` on a moved set, as before; the old mass-action create ignores
  `frozenAudienceId`. Nothing releases member rows while the old release runs; the sweep
  resumes after the roll-forward. Header rows are never deleted by any release.

Before rolling back past round N close: pause sending FORWARD/COPY broadcasts, resume or
cancel paused mass operations, and know that opted-out customers are not excluded until the
roll-forward.

### What an update and a rollback change: broadcast operator UX (roadmap C1/C2)

There is no migration. These are reads and a page:

- delivery per bot (`GET /broadcasts/:id/bots`);
- the broadcast's own history (`GET /broadcasts/:id/history`);
- a waiting recipient's `nextAttemptAt`.

**During the update itself**, the new Web Admin can meet an old API replica.

- The delivery-per-bot and history cards answer an error, because the old replica has neither
  route.
- The recipients card keeps working. `nextAttemptAt` is optional in the contract, so a row from
  the old replica parses and shows no next attempt.
- A reload after the update answers both cards.

**A rollback** removes the two cards and the next-attempt time. Nothing is stored by them, so
nothing is stranded.

### Before rolling back past the audience by bot (roadmap C3)

There is no migration. The audience definition gains one key, `botInstanceIds`. It is stored
only when an operator ticked a bot.

**Before rolling back**, clear the bot criterion on every draft broadcast and every draft
campaign that has one. The previous release's audience schema is strict:

- it refuses such a definition;
- its broadcast LIST reads every row through that schema, so one bot-filtered broadcast makes
  the list answer an error for the whole tenant;
- a campaign hand-over on it refuses as well (`audience.definition_invalid`). That refusal is
  fail-closed, and nothing is sent.

Find the rows:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT 'broadcast' AS kind, id, state FROM broadcasts WHERE audience_definition ? 'botInstanceIds'
   UNION ALL
   SELECT 'campaign', id, state FROM campaigns WHERE audience ? 'botInstanceIds'"
```

Launched broadcasts and scheduled campaigns that name a bot cannot be edited. Each is
cancelled, or left to finish, before the rollback.

**During the update itself**, this bundle can meet the previous API. It sends the key only
when a bot is ticked, and drops tags and active service at their default the same way
(PR #245 review m3), so previews and saves keep working there. Mass operations send the same
wire form for their preview and their create (review of PR #248, CX3); before that fix they sent
every key, and the previous API refused every mass-operation preview. A bot filter is the one
thing the previous API refuses.

### During an update: the handoff notice, handoff reasons and outcomes (roadmap A3, A4)

Roadmap A4 adds an outbound origin, `HANDOFF_NOTICE` — the one templated message a handoff
sends the customer. The Web Admin bundle before A4 parses a conversation's outbound rows with
a strict three-value origin (`OPERATOR`, `ASSIST`, `AUTO`), and one row outside it fails the
parse of the WHOLE conversation detail. During a rolling update that bundle reads from new
replicas, so (review of PR #248, CX1):

- **`origin` on the wire never leaves the old three values.** A notice is sent as `AUTO`,
  through one documented mapping (`businessOutboundWireOrigin` in
  `packages/contracts/src/business-chats.ts`). The old bundle shows it as an automatic message
  with no text (no body is stored for a notice) and, as for any automatic reply, offers no
  knowledge proposal. `AUTO` is the nearest truth: no person wrote it, and `OPERATOR` would
  show one.
- **The real origin travels beside it**, in an optional `laneOrigin`. The old bundle strips the
  unknown key; this bundle reads it (`businessOutboundOriginOf`) and labels the notice as a
  notice. An older replica sends no `laneOrigin`, and this bundle falls back to `origin`.
- The mapping is permanent, not a migration step: a bundle that predates A4 can be served at
  any time a rollback or a mixed fleet allows. `tests/unit/business-chat-wire.test.ts` and the
  HTTP case in `tests/integration/support-tb10.test.ts` parse the server's answer with a frozen
  copy of the pre-A4 schema (`tests/support/frozen-business-chat-outbound.ts`).

**Handoff reasons and automatic outcomes take the same route** (review of PR #248, the
follow-up to CX1). A3 added three handoff reasons — `NO_PROGRESS`, `REPEATED_ADVICE`,
`INBOUND_FLOOD` — and A3/A6 four automatic outcomes. The pre-A3 bundle reads a reason with a
strict enum in the inbox (`handoffReason`), a conversation's escalations (`reason`), a ticket's
escalations (`reason`) and the support analytics (`handoffsByReason`), and an outcome in the
analytics (`auto.byOutcome`); one value outside it failed the whole read — for the inbox, the
inbox of the whole tenant. So:

- **On the wire, a reason never leaves the pre-A3 set.** The three progress guards go as
  `LOOP_GUARD` through one function, `businessHandoffWireReason`: each is the AI going round
  without progress, which is what the old «loop» label says. The real reason travels beside it
  in an optional, tolerant `handoffReasonDetail` / `reasonDetail`, which this bundle reads
  (`businessHandoffReasonOf`); an older replica sends none, and a value this bundle does not know
  reads as absent.
- **The analytics fold.** `handoffsByReason` is keyed by the pre-A3 reasons only, the three
  guards summed into `LOOP_GUARD`; `auto.byOutcome` likewise, the three guard outcomes summed into
  `guard_consecutive` (the loop guard's) and `no_action` left out of the folded list, because no
  pre-A3 outcome means "ended silently" (the `dropped` total still counts it). The true counts
  travel in `handoffsByReasonDetail` and `auto.byOutcomeDetail`, which this bundle draws
  (`supportHandoffCountsOf`, `supportAutoOutcomeCountsOf`). The old bundle shows `LOOP_GUARD` and
  `guard_consecutive` larger than they were; nothing is lost, and a reload once every replica runs
  this release shows the detail.
- Like the outbound origin, the projection is permanent. `tests/support/frozen-pre-a3-schemas.ts`
  freezes main's parsers for all four reads; `tests/integration/support-tb10.test.ts` serves each
  over HTTP with a real row for every new reason and parses the answers with them.

**A rollback** past A4 is not covered by this mapping: it lives in this release's server, and the
previous release's server sends a stored origin as it is. Its own bundle then fails the detail of
any conversation holding a notice row, and its inbox, tickets and analytics fail on a stored A3
handoff reason or outcome in the same way.

### What a rollback leaves as text: appearance markers (round P, Premium UI)

The Premium UI release puts `{icon:…}` markers into the DEFAULT bodies of about forty
customer templates and renders them at send time into an emoji (or a custom emoji
entity) through the messenger. The default bodies ship with the code, so a rollback
takes the markers away with the release that reads them; nothing in the database holds
one — except a tenant's own override, if an operator copied a marker into it.

- **An override carrying `{icon:…}` is sent literally by the old release.** The old
  renderer leaves an undeclared braced expression as written, so a customer reads
  `{icon:payment}`. Before rolling back, list them:

  ```bash
  docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
    exec -T postgres psql -U nexa -d nexa -c \
    "SELECT tenant_id, template_key FROM template_overrides WHERE body LIKE '%{icon:%'"
  ```

  and either revert those keys to the default from the texts page, or edit the marker
  into the emoji you want, before the rollback. The old release's editor refuses nothing
  here (it does not know the marker), so this is the operator's check.

- **The two new columns and the new table are ignored** by the old release:
  `bot_appearance_slots` and `bot_instances.custom_emoji_*` are additive, and nothing in
  it reads them. A later roll-forward finds every slot and every bot's verdict as they
  were.
- **Nothing was ever decorated by the old release**, so the customer-facing effect of a
  rollback is only the emoji returning to the literal ones the old bodies carried — and
  the literal marker in an override, above.

### What a rollback leaves queued: the command-menu sync (round P)

Round P (`docs/command-menu-audit.md`) adds one table, `bot_command_syncs` (migration
`0149_command_menu_sync`), and widens the `bot.main_menu` setting's entries with an optional
`target` and `appearanceSlot`. The Telegram command menu is now registered per bot by a
worker lane — after a description is reworded, a token replaced or a bot started — and
`bot_instances.commands_revision` keeps meaning what it meant: the digest of what Telegram
was last given. While the release before round P runs:

- **Telegram keeps whatever menu was last registered.** The old release registers the
  SHARED default descriptions again only when its own digest differs from the stored one,
  which it does exactly when a tenant had reworded a `bot.command.*` text under round P:
  `botctl update` / `rollback` then reconcile the menu back to the defaults. Nothing is
  lost — the override is a template row, and the lane re-registers it on the roll-forward.
- **The sync rows are left alone.** The old release neither reads nor writes
  `bot_command_syncs`; a row queued before the rollback is picked up by the lane after the
  roll-forward, with its back-off where it stood.
- **A `bot.main_menu` value saved by round P still parses** on the old release: the
  schema's `.strict()` refuses unknown keys, so an entry carrying `target` or
  `appearanceSlot` is REFUSED by the old schema and the setting resolver reports the stored
  value invalid — the keyboard falls back to the default arrangement (every button, its
  declared order) until the roll-forward, exactly as R1's rollback note describes for an
  unreadable value. The stored value is kept and comes back with the roll-forward. To keep
  an operator's order during the rollback, save the arrangement once on the old release's
  «دکمه‌های ربات» page.
- **The token replacement answers without `commandSync`**, and the bots page's STALE hint
  names `botctl telegram register` again.

Nothing needs doing before rolling back past round P.

### What a rollback leaves running: the central exchange rate (round P, package FX)

Package FX (`docs/fx-audit.md`) adds two tables, `fx_quotes` and `fx_source_states`, and
snapshot columns on `gateway_invoices` (migration `0150_round_p_fx`): a NOT NULL
`conversion_policy` with a default, backfilled from the rows the previous release wrote,
and nullable `fx_*` columns. It only adds, and the snapshot-guard trigger it widens still
freezes every column the previous release froze. So while a release without the package
runs:

- **Every invoice already issued keeps its snapshot.** The old release reads
  `conversion_rate_minor` and `sent_amount`, both unchanged, and never touches the new
  columns; a Stars attempt opened under the central rate carries `conversion_rate_minor
= NULL`, which the old code treats as a same-unit invoice for display only — the Star
  figure it asks Telegram for is `sent_amount`, already frozen, and pre-checkout compares
  against that.
- **New Stars attempts are priced by the fixed rate**, whatever `stars.pricing_mode`
  says: the old release does not read the mode, and every enabled Stars route has a rate
  because enabling has required one since Package A. The central rate is not consulted
  and cannot be. This is the one behaviour that silently changes across the rollback, and
  it is the conservative direction — the operator's own figure. The old release's INSERT
  carries the rate and no policy, so it arrives with the column's default beside a rate —
  the combination the snapshot CHECK refuses; a BEFORE INSERT trigger in 0150 infers
  `FIXED_RATE` for it, exactly as the backfill did for the rows already there. Without
  that trigger every Stars attempt on the old replica failed, during the rolling deploy
  as well as after a rollback (Codex review of #122, P1).
- **The refresh lane stops**, and `fx_quotes` goes stale. Nothing reads it in the old
  release. After the roll-forward the worker's first pass refreshes it within the TTL,
  and until then a central-rate attempt is refused, not priced by a stale quote past the
  limit.
- **The `central_fx` flag and the six `fx.*` / `stars.*` settings are stored rows the old
  release skips** (unknown keys are not read); the FX section is gone from the old Web
  Admin, and the old settings page draws no group for them.

Nothing needs doing before rolling back past package FX. Before rolling FORWARD again,
nothing either: the mode an operator set is still stored, and the first attempt after
the roll-forward prices by it — so an operator who switched to the central mode should
expect the fixed rate to have applied in between, and can read which policy each attempt
used on its invoice row.

### What a rollback leaves behind: Telegram message-state retention

Migration `0153_telegram_message_retention` adds one table, `telegram_message_horizons` (a
per-chat purge horizon), and two ONLINE indexes on the R2 tables are built after the
migrator (`telegram_wizards_retention_idx`, `telegram_review_messages_updated_idx`);
`0154_telegram_review_message_updated_at` adds a defaulted `updated_at` to
`telegram_review_messages`. Both only add. A release without the lane inserts review rows
with the column's default and does not bump it when it finalises or clears a stamp, so
after a roll-forward such a row ages from its recording — at worst a cleared stamp the old
release wrote is retired 30 days after it was recorded rather than after it was cleared.
While a release without the retention lane runs:

- **Nothing is swept**, and the two tables grow again as they did in R2. The horizon table
  is never read or written by the old release.
- **A tap on a message whose row the sweep already removed is ADOPTED again by the old
  release's gate** — the R2 behaviour for an untracked message — because the old release
  does not read the horizon. The services behind every button still re-decide under their
  own locks (a paid order is not paid twice, a terminal payment is not decided again), but
  an old keyboard of a still-`DRAFT` order could act on it. Only rows untouched for 30 days
  were ever removed, so this concerns old messages only; rolling forward restores the
  horizon check with every horizon intact.

Nothing needs doing before rolling back or forward.

### What a rollback keeps and degrades: the button builder (round T)

Migration `0156_round_t_button_builder` adds two tables, `main_menu_layouts` (each tenant's
draft and published head) and `main_menu_revisions` (one append-only row per publish). It
changes nothing in an existing table, widens no CHECK, adds no event type, and leaves the
`bot.main_menu` schema exactly as it was — that schema is pinned by a test against a frozen
copy of the previous release's parser. A publish rewrites `bot.main_menu` in the same
transaction as its **compatibility projection**: the placed buttons in row order with their
own switch, then the unplaced ones switched off, each with its target and slot. While the
release before round T runs:

- **The keyboard keeps the operator's order and visibility.** The old release reads the
  projection, which its strict parser accepts — no `settings.stored_value_invalid`, no
  fallback to the default arrangement. It packs the buttons two to a row (a wide one
  alone) as it always did: the operator's rows, styles and icons are not drawn until the
  roll-forward. That is a degradation, not a reset.
- **The builder's tables are left alone.** The old release neither reads nor writes them;
  drafts and revisions come back with the roll-forward.
- **A save on the old release's «دکمه‌های ربات» page wins.** It writes `bot.main_menu`
  directly, moving its version past the one the last publish recorded. After the
  roll-forward the runtime follows that setting (the operator's latest act) and the
  builder reports the published layout **superseded**. The existing draft does **not**
  publish over it — its legacy baseline is behind the setting, so Publish is refused
  (`control.version_conflict`) until the operator reseeds the draft from the live keyboard
  («ساختن دوباره از منوی زنده»); to bring the published layout back, they then restore its
  revision from History into the draft, and publish. Nothing is silently overwritten in
  either direction. Unlike round P's workaround, there is no need to save the arrangement
  on the old release to keep it. (Migration `0156`'s header comment says the keyboard
  follows the setting "until somebody publishes again" — true of the keyboard, but the
  publish needs the reseed above first. The migration is merged and immutable, so the
  correction lives here; T4 review, F-3.)
- **On the new release, `bot.main_menu` has one writer once a tenant has published**: the
  settings endpoint refuses a change to it (`MainMenuSettingGuard`) and the builder's
  publish rewrites it. A tenant that never published keeps the legacy path, unchanged.

Nothing needs doing before rolling back or forward.

### Before rolling back past TonPays Telegram (`0157`)

Migration `0157_tonpays_telegram` adds the `TONPAYS_TELEGRAM` route (`docs/tonpays-telegram-gateway-audit.md`):

- the card and receipt tables;
- `provider_review_started_at` and `provider_review_until` on `payments`, with their CHECK;
- the guard that freezes them;
- the `payments.reconcile` permission.

It is additive. The release before it reads a `TONPAYS_TELEGRAM` row as a provider it has no
adapter for and offers nothing new. What it does NOT know is the provider review, or that an
`UNKNOWN` payment is money in flight. While it runs:

- **It expires a payment in review at its 70-minute deadline.** Its `expireDue` does not read
  `provider_review_until`. The customer is told `PAYMENT_EXPIRED` about a receipt TonPays is
  reviewing. A later approval is `LATE_COMPLETION`: recorded, with nothing moved.
- **It ignores an in-flight payment on the order.** Its customer cancellation and wallet
  purchase cancel or bypass an in-review payment, so the order can be paid twice. Its order
  sweep counts only `PENDING` as live, so an order whose payment is `UNKNOWN` expires and
  releases its capacity slot.
- **It renders those payments as closed.** In-review and `UNKNOWN` payments show as
  `gateway_closed`. Its Web Admin cannot reconcile an `UNKNOWN` payment.

**Before rolling back past 0157**, count what would be affected:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT state, count(*) FROM payments
    WHERE gateway_provider = 'TONPAYS_TELEGRAM'
      AND ((state = 'PENDING' AND provider_review_until IS NOT NULL) OR state = 'UNKNOWN')
    GROUP BY state"
```

If both counts are zero, nothing needs doing. Otherwise:

1. Switch the `TONPAYS_TELEGRAM` route to DISABLED on the Payment Gateways page. No new
   attempt can then start.
2. Wait for the counts to drain. A review ends within 24 hours, and each `UNKNOWN` payment
   is then reconciled from the payment's page. Only after that, roll back.

If you cannot wait, roll back anyway and accept the consequences listed above for the rows
counted. After the roll-forward:

- a review that had not lapsed is honoured again, from the stored deadline;
- `UNKNOWN` rows wait for reconciliation as before.

`botctl rollback` never restores the database.

### Before rolling back past NOWPayments (`0158`)

Migration `0158_nowpayments_gateway` adds the `NOWPAYMENTS` route
(`docs/nowpayments-gateway-audit.md`). It is additive, and on its first boot the release
seeds a `NOWPAYMENTS` route row for every tenant (`DISABLED`). The release before it (the
`0157` binary) has no `NOWPAYMENTS` entry in `PAYMENT_GATEWAY_DESCRIPTORS`, and it indexes
that map by the provider of every row it reads:

- **Its Web Admin gateway list fails.** `PaymentGatewayService.list` calls `factsFor` for
  every row, and `factsFor` reads `PAYMENT_GATEWAY_DESCRIPTORS[provider].requiresCredentials`
  — a `TypeError` for the `NOWPAYMENTS` row, so the whole Payment Gateways page errors,
  whether or not NOWPayments was ever enabled.
- **Its customer route evaluator fails once the row is `ACTIVE`.** `evaluateRoutes` tests
  `status === 'ACTIVE'` first and then reads `.settlesVia`, so a `DISABLED` row is skipped and
  an `ACTIVE` one throws on every payment-method screen and top-up.
- **Its gateway worker stalls on an open NOWPayments attempt.** Its `claimInquiries` and
  `claimCreating` take rows of any provider; `processInquiry` reads
  `PAYMENT_GATEWAY_DESCRIPTORS[invoice.provider].approval` and its adapter switch returns
  `undefined` for an unknown provider, so the pass throws on that row — and the row, due
  first, keeps every TonPays row behind it waiting.
- **A NOWPayments payment's detail page fails** (`cardFactsFor` reads the descriptor). The
  payments list and every other payment are unaffected.

This release lists and claims only providers it knows, so a later release's rows cannot do
the same to it; the `0157` binary cannot be changed. **Before rolling back past 0158:**

1. Switch the `NOWPAYMENTS` route to DISABLED on the Payment Gateways page.
2. Wait until nothing is in flight — attempts end at their 70-minute deadline, a review
   within 24 hours, and each `UNKNOWN` payment is reconciled from its page — and read:

   ```bash
   docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
     exec -T postgres psql -U nexa -d nexa -c \
     "SELECT 'payments' AS what, count(*) FROM payments
       WHERE gateway_provider = 'NOWPAYMENTS' AND state IN ('PENDING', 'UNKNOWN')
      UNION ALL
      SELECT 'scheduled', count(*) FROM gateway_invoices
       WHERE provider = 'NOWPAYMENTS' AND (next_inquiry_at IS NOT NULL OR creation_state = 'CREATING')"
   ```

   Both must be zero. A `scheduled` count left over for a payment that is already closed is
   only a diagnostic read; clear it with
   `UPDATE gateway_invoices SET next_inquiry_at = NULL, inquiry_claimed_until = NULL WHERE provider = 'NOWPAYMENTS' AND creation_state <> 'CREATING';`

3. Remove the route rows the old binary cannot read (the credential row first: it references
   the route). The key and IPN secret are lost and must be entered again after the
   roll-forward, which re-seeds the route `DISABLED`:

   ```sql
   BEGIN;
   DELETE FROM payment_gateway_call_budgets WHERE provider = 'NOWPAYMENTS';
   DELETE FROM payment_gateway_credentials WHERE provider = 'NOWPAYMENTS';
   DELETE FROM payment_gateways WHERE provider = 'NOWPAYMENTS';
   COMMIT;
   ```

4. Roll back. Closed NOWPayments payments and their invoice rows stay as history; only their
   detail pages are unreadable until the roll-forward.

The same descriptor indexing applies to every earlier provider added the same way
(`TELEGRAM_STARS` in 0127, `TONPAYS_TELEGRAM` in 0157): their rollback notes' "offers nothing"
holds for the customer path only while the route is `DISABLED`. `botctl rollback` never
restores the database.

### Before rolling back past CentralPay (`0164`)

Migration `0164_centralpay_gateway` adds the `CENTRALPAY` route
(`docs/centralpay-gateway-audit.md`), the verify-key columns on
`payment_gateway_credentials`, `gateway_invoices.provider_user_id` and the
`gateway_customer_numbers` table. It is additive, and the release seeds a `CENTRALPAY` route
row for every tenant (`DISABLED`).

The release before it (the `0163` binary) already lists routes and claims gateway rows only
for providers it knows, and resolves no adapter for an unknown one, so a `CENTRALPAY` row does
not break its gateway page or its worker. What it cannot do is **verify** a CentralPay
payment: an attempt still open when it takes over is never asked, and expires at its deadline
even if the customer paid — a payment an operator then has to find by hand. A payment's
detail page for a CentralPay payment also fails on that binary (it reads the descriptor).
**Before rolling back past 0164:**

1. Switch the `CENTRALPAY` route to DISABLED on the Payment Gateways page.
2. Wait until nothing is in flight — attempts end at their 70-minute deadline, and each
   `UNKNOWN` payment (a verify that did not match) is reconciled from its page — and read:

   ```bash
   docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
     exec -T postgres psql -U nexa -d nexa -c \
     "SELECT 'payments' AS what, count(*) FROM payments
       WHERE gateway_provider = 'CENTRALPAY' AND state IN ('PENDING', 'UNKNOWN')
      UNION ALL
      SELECT 'scheduled', count(*) FROM gateway_invoices
       WHERE provider = 'CENTRALPAY' AND (next_inquiry_at IS NOT NULL OR creation_state = 'CREATING')"
   ```

   Both must be zero (a leftover `scheduled` row for a closed payment is only a diagnostic
   read; clear it as for NOWPayments above).

3. Optionally remove the route rows (credential row first). The `0163` binary ignores them,
   but its secret-key rotation does not know the verify-key column: a rotation run on it that
   retires the old key would leave the verify key undecryptable after the roll-forward. If
   you rotate keys while rolled back, delete them and re-enter both keys after the
   roll-forward, which re-seeds the route `DISABLED`:

   ```sql
   BEGIN;
   DELETE FROM payment_gateway_call_budgets WHERE provider = 'CENTRALPAY';
   DELETE FROM payment_gateway_credentials WHERE provider = 'CENTRALPAY';
   DELETE FROM payment_gateways WHERE provider = 'CENTRALPAY';
   COMMIT;
   ```

4. Roll back. Closed CentralPay payments, their invoice rows and `gateway_customer_numbers`
   stay as history (keep the numbers: a customer's CentralPay `userId` must not change across
   a roll-forward). `botctl rollback` never restores the database.

### Roadmap B5/B6: Customer 360 workspace and the attention queue

No migration and no write path. This release adds `GET /users/:id/workspace`, a seventh
sidebar counter, `businessHandoffs`, to `GET /nav-counters`, and a read-only `awaiting=support`
facet to `GET /tickets` (`docs/web-redesign/dashboard.md` §7, `docs/web-redesign/commerce-a.md`
§15). One ONLINE index, `business_conversations_tenant_customer_handoff_idx` — `(tenant_id,
customer_id) WHERE state = 'HANDOFF_REQUIRED'`, so one customer's handoff count reads that
customer's conversations — is built concurrently by `runMigrations` after the migrator (see
"Indexes that must not lock the table they are built on" below); the table is never locked
against writes. A rollback leaves it in place, unused and harmless.

**During the update itself** the new Web Admin can meet an old API replica:

- Its `/nav-counters` answer has six counters. The contract reads the missing
  `businessHandoffs` as `null` ("not counted"), so the sidebar badges and the dashboard's
  «صف رسیدگی» keep polling and simply draw no handoff row. The key is optional on the wire
  precisely so this answer is not a parse failure — `polling.ts` treats a parse failure as
  final, and a required key froze every badge until a reload (review B1, PR #240).
- `/users/:id/workspace` answers 404. Customer 360's «نیازمند رسیدگی» and «آخرین سفارش‌ها و
  پرداخت‌ها» cards show their error state and do not poll; every other card on the page,
  the support card included (it reads `/tickets`), works. A reload after the update answers
  them.
- `/tickets?awaiting=support` reaching an old replica: the old query schema strips the
  unknown key, so the inbox lists every status for that request (a wider list, never a
  narrower one) until the next request lands on a new replica.

All three last only as long as old and new replicas run side by side.

**Rolling back** to the release before it: the old Web Admin asks for none of the three, and
the online index stays behind unused. Nothing to do.

### What an update and a rollback degrade: a QR template with a white margin under 4 (FIX-06)

FIX-06 widens the subscription QR template's white margin («حاشیهٔ سفید» on «🎨 ظاهر ربات» →
«پس‌زمینهٔ QR») from 4–16 to 0–16 modules, and migration `0239` adds
`setting_values_qr_template_quiet_zone_check`, which holds the stored value to whole numbers
0–16. The release before FIX-06 reads `delivery.qr_template` with a STRICT schema whose
minimum is 4, so a template stored with a margin of 0–3 does not parse there. A strict schema
also refuses any extra key, so there is no representation both releases read; the
degradation below is the fail-safe one, pinned by `tests/unit/qr-margin-rollback.test.ts`.

**During the update**, while old and new replicas run side by side:

- A template saved with a margin of 0–3 on a new replica is, on an OLD replica, a stored value
  that does not match its declaration. The old replica records the WARN operational event
  `settings.stored_value_invalid` (deduplicated per key), uses the default — no template —
  and sends the **plain QR**: the black-on-white code of the exact link, scannable, never an
  error. So two replicas can send two different-looking QRs of the same link until the update
  finishes. A margin of 4–16 is read identically by both.
- An old replica refuses to SAVE a margin under 4, and the old Web Admin bundle shows such a
  stored template as no template: the «پیش‌فرض» badge and the starting fields (0, 0, 400, 4).
  Save margins under 4 after the update has finished.

**After rolling back** past FIX-06, every template with a margin of 0–3 stays disabled — the
plain QR is sent — until it is saved again; nothing repairs it on its own. Migration `0239`'s
CHECK stays and admits everything the old release writes (4–16). To find the affected tenants:

```bash
docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres psql -U nexa -d nexa -c \
  "SELECT tenant_id, value FROM setting_values
    WHERE setting_key = 'delivery.qr_template' AND jsonb_typeof(value) = 'object'
      AND (value->>'quietZoneModules')::numeric < 4"
```

Either, **before rolling back**, set those templates' margin to 4 or more, or, **after it**,
open «پس‌زمینهٔ QR» in the old Web Admin, enter the template again (x, y, size from the query
above) with a margin of 4–16 and save it (the old release reports the stored row's version,
so the save is accepted). After a
roll-forward, a template that was not re-saved is read again exactly as stored.

### What an update and a rollback leave as text: the payment tracking code (FIX-02, FIX-04)

FIX-02 shows one suffix-free tracking code («کد پیگیری پرداخت: 7d433a363380f69e») on every
payment invoice. It needs no migration and changes no stored reference: the code is derived
from `payments.reference` at render time. What it changes is the template contract: 27
`bot.payment.*` keys that did not declare `{reference}` before now do. Nine of them — the
invoices, `TRACKING_CODE_LINE_KEYS` in `packages/contracts/src/payment-tracking.ts` — REQUIRE
it; the other eighteen (the gateway status and review messages, `receipt_prompt`,
`cancel_confirm`) declare it as optional.

- **An override carrying `{reference}` in one of those 27 keys is sent literally by the old
  release.** The new editor refuses to save an invoice key without `{reference}`, so every
  override of the nine saved after the update carries it. During the update an OLD replica,
  and after a rollback every replica, leaves the undeclared placeholder as written, and a
  customer reads `کد پیگیری پرداخت: {reference}`. Before rolling back, list them:

  ```bash
  docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
    exec -T postgres psql -U nexa -d nexa -c \
    "SELECT tenant_id, template_key FROM template_overrides
      WHERE body LIKE '%{reference}%' AND template_key IN (
        'bot.payment.cancel_confirm', 'bot.payment.centralpay_review_unresolved', 'bot.payment.gateway_card_changing',
        'bot.payment.gateway_card_invoice', 'bot.payment.gateway_card_missing', 'bot.payment.gateway_card_receipt_refused',
        'bot.payment.gateway_card_receipt_sent', 'bot.payment.gateway_card_unconfirmed', 'bot.payment.gateway_closed',
        'bot.payment.gateway_confirmed', 'bot.payment.gateway_failed', 'bot.payment.gateway_in_review',
        'bot.payment.gateway_invoice', 'bot.payment.gateway_invoice_order_fee', 'bot.payment.gateway_invoice_topup_fee',
        'bot.payment.gateway_no_link', 'bot.payment.gateway_preparing', 'bot.payment.gateway_review_unresolved',
        'bot.payment.gateway_unavailable', 'bot.payment.gateway_unknown', 'bot.payment.nowpayments_in_review',
        'bot.payment.nowpayments_review_unresolved', 'bot.payment.receipt_prompt', 'bot.payment.stars_invoice_order',
        'bot.payment.stars_invoice_order_fee', 'bot.payment.stars_invoice_topup', 'bot.payment.stars_invoice_topup_fee')"
  ```

  and either revert those keys to the default from the texts page, or remove the placeholder
  from the override, before the rollback. Keys outside this list (the receipt, manual-transfer
  and reminder keys) declared `{reference}` before FIX-02 and are read the same by both
  releases. To keep the update window clean, save overrides of these keys only after every
  replica runs the new release.

- **An override saved BEFORE FIX-02 keeps working** on the new release:
  `TemplateResolver.withTrackingCodeLine` appends the code line to a tenant override of the
  nine invoice keys that lacks `{reference}`, so the customer still sees the code. The
  editor's preview of such an override is refused (`MISSING_REQUIRED_PLACEHOLDER`) until
  `{reference}` is added — add it, then preview and save.
- **A link-failure message queued for the operations group** (FIX-04,
  `ops.notification.payment_link_failed`) uses a template the old release does not know. An
  old dispatcher that claims one ends it `FAILED_PERMANENT` (`notification.render_failed`)
  rather than sending it; the operational event itself stays in the log and in «مرکز
  اعلان‌ها».

### What an update changes: NODE_ENV is pinned to production, and the development endpoint is opt-in (FIX-04 S2)

`deploy/compose.yml` now sets `NODE_ENV: production` in the `environment` of the
shared application anchor, so **every role** (api, worker, monitor, provisioner,
assistant, recovery) runs as production whatever `/etc/nexa/nexa.env` says —
`environment` beats `env_file`. Before, a host whose `nexa.env` said
`NODE_ENV=development` served, on its public domain behind Caddy's `/api/*`
route:

- the **unauthenticated** `POST /api/admin/v1/system/ping`, a write into
  append-only tables registered on `NODE_ENV=development` alone;
- an admin session cookie without `Secure` and without the `__Host-` prefix;
- no CSRF Origin check when `WEB_ADMIN_ORIGINS` was empty, weak password hashing
  and loopback panel addresses allowed.

Independently of the pin, the system endpoint is now registered only when
`DEV_SYSTEM_ENDPOINT_ENABLED=true` **and** `NODE_ENV` is `development` or `test`;
the config schema refuses that flag in production and beside a public
`WEB_ADMIN_ORIGINS` or `DEPLOYMENT_TOPOLOGY=reverse-proxy`. A development process
whose configuration looks public (a public admin origin, a reverse proxy, the
Telegram webhook) still starts, and logs a `warn` line naming what it found at
every start. `botctl status` shows a `node environment` row and explains a
non-production value.

**Before updating a host that ran on development settings:** the update makes
it a production process, and production refuses to start without what it
requires — a canonical `https` `WEB_ADMIN_ORIGINS`, `DEPLOYMENT_TOPOLOGY=reverse-proxy`
with `TRUSTED_PROXY_IPS`, `PASSWORD_HASH_PROFILE` not `fast`, an `https`
`TELEGRAM_API_BASE_URL`, no `AUTH_MODE=none`, no `NOTIFICATION_TRANSPORT=recording`,
no `PANEL_HTTP_ALLOW_LOOPBACK`. The installer has always written those
production values; a hand-edited `nexa.env` may not have them. Remove the
`NODE_ENV=development` line from `nexa.env` (it is ignored now) and fix what
`botctl logs api` reports. Existing sessions issued as non-`__Host-` cookies stop
being read, so administrators sign in again once.

**Rollback** restores the previous compose file, and with it whatever
`nexa.env` says about `NODE_ENV`. A development process for a test machine
belongs to the root `docker-compose.yml` and `.env`, never to `deploy/`.

### What an update and a rollback leave as text: the bot copy of batch 2026-10-10 (FIX-07)

FIX-07 rewrites Persian DEFAULTS (`docs/text-audit-2026-10-10.md`). It needs no migration and
rewrites no stored row. A default ships inside the image, so during the update an old replica
sends its old default and a new one the new default, and after a rollback every replica sends
the old default again; a tenant's override of a changed key keeps the tenant's wording on
both releases. Two things are not defaults only:

- **`bot.admin.app_video_prompt` declares a new optional `{minutes}`** (the video request's
  window, from `CLIENT_APP_VIDEO_CAPTURE_TTL_MS`). An override saved on the new release that
  uses it is shown with `{minutes}` literal by an OLD replica during the update and by every
  replica after a rollback. Administrators read it, not customers. Before rolling back, list
  them:

  ```bash
  docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
    exec -T postgres psql -U nexa -d nexa -c \
    "SELECT tenant_id, template_key FROM template_overrides
      WHERE template_key = 'bot.admin.app_video_prompt' AND body LIKE '%{minutes}%'"
  ```

  and either revert the key to the default from the texts page or remove the placeholder.

- **The service status markers** for an expired, an exhausted and a switched-off service
  are now three slots (`date`, `traffic`, `inactive`) instead of one (`inactive`), chosen in
  code (`SERVICE_STATUS_PRESENTATION`). No slot is new, so nothing renders literally on
  either release. A tenant override of `bot.service.state_expired` or `state_exhausted`
  that still begins with `{icon:inactive}` shows 🔴 on the card while the list button shows
  the new marker; revert the override to the default to match them. After a rollback the
  old code draws `inactive` again for all three.

### How far back you can roll

**One release**, safely. Migrations are expand-only within a release
(see below), so release N's schema runs release N−1's code. Rolling back
across more than one release is not promised and `botctl` does not pretend
otherwise.

## Migration compatibility

The rule that makes application rollback sound:

> **expand → deploy → contract**

- **Expand** — release N adds the column, table, index or constraint, nullable
  or defaulted.
- **Deploy** — release N's code writes both shapes and reads the new one.
- **Contract** — release N+1 or later removes the old shape, once no supported
  rollback target reads it.

A migration may add. It may not, in the same release, remove or narrow anything
the previous release still reads.

**This is now checked, for the current transition.**
`tests/integration/migration-compatibility.test.ts` migrates a scratch database
to the PREVIOUS release, runs the operations that release performs, applies this
release's migrations underneath it, and runs those operations again. A migration
that broke the previous release fails there rather than during somebody's
rollback. A second, cheaper check refuses `DROP COLUMN`, `DROP TABLE`,
`SET NOT NULL`, `DROP CONSTRAINT`, `DROP DEFAULT` and renames in the incoming
migrations.

Neither is a general proof for all future migrations — the replay exercises the
operations named in it, not every operation the previous release could perform.
It is evidence for this transition and a gate for the next one, which is more
than a documented rule and less than a mechanical guarantee.

**And a new migration may not block a large table (R12 F2).** `pnpm check:boundaries`
runs `scripts/check-migration-ddl.mjs`: in a migration numbered above `0295`, a
`CREATE [UNIQUE] INDEX` without `CONCURRENTLY`, or an `ADD CONSTRAINT … CHECK / FOREIGN
KEY` without `NOT VALID`, on a table listed in `scripts/large-tables.txt` fails CI. The
index goes to `online-indexes.ts` (below); the constraint is added `NOT VALID` and
validated separately. A statement that must block anyway carries
`-- nexa:blocking-ddl-ok <reason>` directly above it, so the exception is written down
where a reviewer reads it.

**Indexes that must not lock the table they are built on are not migrations.**
Drizzle runs every pending migration inside one transaction, and PostgreSQL
refuses `CREATE INDEX CONCURRENTLY` there; an ordinary `CREATE INDEX` takes a
SHARE lock for the whole build, and a DDL statement waiting for that lock sits
at the head of the queue, so every operator write arriving behind it waits too.
Migrations run while the OUTGOING release is still serving, so that queue is an
operator's panel edits.

Such indexes are declared in
`apps/api/src/infrastructure/persistence/online-indexes.ts` and applied by
`runMigrations` after the migrator, on their own connection. The step is
idempotent — an index that is already valid costs one catalogue lookup — and it
recovers the state a cancelled build leaves behind: an index whose
`indisvalid` is false is dropped concurrently and rebuilt, rather than being
left to look healthy while the planner ignores it.

(One exception is stated rather than hidden: `0210_tb10_support_indexes` is a
plain migration because every table it indexes is created, empty, by a migration
in the same unreleased set, `0196`–`0209`, and is indexed in the same migrator
transaction. It must ship in the release that carries them; see
`docs/support-agent/tb10-polish-analytics.md`, decision 9.)

They are deliberately absent from `schema.ts`, so `pnpm db:check` cannot see
them. `tests/integration/online-indexes.test.ts` is what does: it asserts each
one exists and is valid after migrating, that a repeat run rebuilds nothing,
that an invalid one is repaired to the right definition, and that an operator
write is not queued behind the build.

There is no automated destructive schema rollback and there will not be one: a
down-migration that drops a column is a data-loss button beside a panic button.

One migration in this release can fail on an existing database rather than on
its own code. `0015_single_primary_tenant` adds a unique index that permits one
`PRIMARY` tenant, and it will not build on a database that already holds two —
a state provisioning cannot produce, but a hand-written `INSERT` can. It fails
loudly at migrate time with the index name, which is the correct outcome: the
operator decides which tenant is primary, not the migration. A development
database seeded before this release is the one place it will actually happen —
the old seed made both of its tenants `PRIMARY` — and there the answer is to
reseed, not to reconcile.

## Keeping a background role switched off

`docker stop nexa-provisioner-1` does not last: every `botctl update`, `restart` and `rollback`
(and the update back-out, and an installer rerun) runs `compose up -d`, which starts it again.
The decision belongs in `/etc/nexa/nexa.env`:

```bash
sudo botctl roles disable provisioner monitor   # writes NEXA_DISABLED_ROLES=monitor,provisioner, stops both
sudo botctl roles enable provisioner            # removes it from the setting, starts it
sudo botctl roles status                        # each switchable role, enabled or disabled
```

- **Only `monitor`, `provisioner` and `assistant` can be disabled.** The api, edge, PostgreSQL,
  Redis, the worker (outbox, notifications, scheduled backup) and the recovery role are never
  switchable; `botctl roles disable api` and a hand-edited `NEXA_DISABLED_ROLES=worker` are both
  refused, and an update or restart refuses to start while the file says so.
- A disabled role is excluded from the services `compose up -d` is given, stopped after it, and not
  waited for by the readiness check of `update` and `rollback`. `botctl restart background` skips it
  (`compose restart` would start it).
- `botctl status` prints `نقش‌های خاموش‌شده: monitor, provisioner` when any is disabled, and nothing
  when none is. A fresh installation disables nothing.
- The edit is one atomic rewrite of `nexa.env` (mode and owner kept, every other line kept) and is
  idempotent. With the provisioner off nothing creates accounts for paid orders, so enable it again before
  taking orders.

## Rehearsing the MirzaBot cutover

On the **test server**, before GO-1 ([`cutover/12-rehearsal.md`](cutover/12-rehearsal.md)):

```bash
sudo botctl cutover rehearse ~/cutover/nexa-restore-mirza-<date>.nxpkg \
  --key-file ~/cutover/<key>.nxkey --owner-telegram-id <owner-numeric-id> \
  | tee rehearsal.txt; echo "exit ${PIPESTATUS[0]}"
```

It runs `dist/cutover-rehearse.cli.js` in a one-off `api` container (`compose run --rm
--no-deps`), with the package copied into a private directory mounted read-only and the key in
that one call's environment (or `--passphrase`, typed on the terminal) — never on a command
line. Inside, it:

- refuses the database `DATABASE_URL` names (whatever word its name carries), any
  production-like name and any database that already exists (exit 65, nothing created);
- creates `nexa_cutover_rehearsal_<UTC>` (or `--database NAME`) on the installation's PostgreSQL
  server, migrates it, provisions one PRIMARY tenant and the rehearsing owner in it;
- imports the package through the restore page's own service and executor — read-only RickPanel
  stand-ins in that container instead of any real panel, the real protective and post-import
  backups into its own private directory;
- reconciles balances, services and reseller credit against the package, checks that nothing
  was sent (no customer notification, no outbox publication, no fetch, no panel write), and
  prints the report and `go/no-go: GO | GO_WITH_HELD | NO_GO`;
- drops the database it created (`--keep-database` keeps it; drop it yourself afterwards).

Its own configuration has notification dispatch, the webhook, backup delivery to Telegram, the
backup schedule, the provisioner and the monitor forced off, and every outbound `fetch` of the
process is refused. It takes no lock and changes nothing on the installation: no `up`, `stop`,
`restart` or `exec`, no migration of the live database, no Telegram command, no edit of
`nexa.env`. Exit 0 GO, 2 GO_WITH_HELD (sign each held class off by name), 3 NO_GO, 64 usage,
65 refused target, 1 anything else. It needs room on Docker's data root for one more imported
database, the decrypted package and two backups of it, for the length of the run.

## Reboots

Every long-running service has `restart: unless-stopped`, so Docker brings the
installation back after a host reboot with no operator action and no systemd
unit. The one-shot that publishes the Web Admin bundle does **not** restart —
the volume it wrote still holds the activated release.

## The Web Admin bundle in the volume

Caddy is reading the asset volume while the incoming release writes into it, so
publishing is an activation rather than a copy. `deploy/bin/publish-web-assets.mjs`
runs once per `up`, from the release's own image, and leaves the volume in this
shape:

```
/srv/web/releases/<bundle-id>/     a complete published release
/srv/web/current -> releases/<id>  what Caddy serves index.html from
/srv/web/pool/assets/<file>        the union of the retained releases' assets
```

Four rules, and each closes a failure an operator would meet on a routine
update:

- **A release is written off to one side and activated by one `rename(2)`.**
  The shell one-shot this replaced cleared the served directory and then copied
  into it: every request in that window got a 404 for `index.html`, or an
  `index.html` naming assets that were not there yet. Nothing is ever activated
  half written, and a publication that fails leaves the previous release
  activated and untouched.
- **A release is named after its bundle's content.** Publishing the same bundle
  twice copies nothing — and a rollback IS publishing the same bundle twice, so
  `botctl rollback` re-activates a directory that is already on disk and
  complete.
- **`/assets/*` is served from the pool, not from the activated release.** A
  browser that fetched `index.html` a millisecond before a swap asks for its
  scripts a millisecond after it. The pool spans the retained releases, so both
  sides of a swap load. Two deployments later the older release is pruned along
  with its assets; `index.html` is `no-store`, so a reload resolves it.
- **One publisher mutates the volume at a time.** Publication is a sequence —
  read what is current, stage, fill the pool, swap, prune what the two retained
  releases do not own — and two publishers interleaving through it can each
  read the same previous release and have the loser's prune delete the winner's
  just-activated one. `current` then names a directory that is not there, which
  is a 404 for the whole Web Admin rather than a stale page. `.publish.lock` is
  a `mkdir(2)` lock over the whole sequence. A holder in this container that is
  no longer running is taken over at once; one in a container that is gone is
  waited out to two minutes, so a publisher killed by a host that went down
  costs an update that starts slowly rather than an installation that can never
  publish again.

Rolling back to a release older than this layout is safe in both directions:
that release's compose file and its publisher travel with its image, and its
own one-shot rewrites the volume flat. The reverse — the update that introduces
the layout — deliberately leaves the flat tree in place, because the Caddy
still running at that moment is the outgoing release's and is still serving out
of it. The publication after that removes it.

## Releases

A release is three facts that travel together:

- a **version** — the label humans use, `v1.2.3`
- a **source commit** — what it was built from
- an **image digest** — what actually runs

All three are stamped into the image at build time and are read **from the
image**. The installer does not write them into `/etc/nexa/nexa.env`: `env_file`
beats an image's own `ENV`, so anything written there would replace the
immutable values permanently. An earlier version wrote `pending` for the commit
and the build time, and `/health/info` then reported `pending` for the life of
the installation.

### What must be true before a release exists

Publication is gated. `release.yml` will not build until:

- the tag resolves to a commit, once, and every later job uses that **SHA**
  rather than re-resolving a mutable tag;
- a `push` or `workflow_dispatch` run of `.github/workflows/ci.yml` for **that
  exact SHA** completed with conclusion `success` — on any attempt, so a run
  re-run to green counts; cancelled, failed, skipped, stale, timed-out and
  still-running runs are not a pass;
- the version has **never been published**. A published version is immutable and
  there is no force-republish switch; the way to publish different bytes is a
  new version.

For a GitHub-immutable release, a repository administrator must confirm
**Enable release immutability** in the repository's settings before pushing
the release tag. The workflow token cannot read this administration setting.
Release notes can be prepared in a GitHub draft for the version. Leave that draft
unpublished and without attachments. The installer job compares the three draft
asset digests with its local files before publication. After GitHub freezes the
release, the job verifies `immutable: true`, those three digests and the exact
tag commit again. It refuses to modify an existing published release.

A `pull_request` run does **not** satisfy the gate, even a green one for the same
SHA: it tested `refs/pull/N/merge`, the commit merged into its base, not the
commit itself. Every main commit has its own push run, which is never cancelled,
and a commit on any other branch gets an acceptable run from **Actions → CI →
Run workflow** on that branch. The decision is `scripts/release-ci-gate.mjs`;
`docs/ci.md` has the full table and what to do when the gate refuses — and, under
"When the release failed before the gate decided", how to continue a version
whose release run broke before anything was built (v0.4.4): re-running a tag
push reuses the broken workflow, a dispatch from main does not.

The image is built for `linux/amd64` and `linux/arm64`. The release workflow
signs the OCI index by digest with GitHub artifact attestations. Each native
runner verifies that signature and runs the checks, including the packaged JPEG
decoder, against its platform digest from the signed index. The workflow verifies
the installer and deployment bundle signatures before attaching either asset.
To check the same artifacts, use these commands with the index digest recorded
in the release workflow summary and the installer version shown on GitHub.

```bash
repo=Mhoseinshah1/nexa-bot
signer="$repo/.github/workflows/release.yml"
gh attestation verify "oci://ghcr.io/mhoseinshah1/nexa-bot@$index_digest" --bundle-from-oci --repo "$repo" --signer-workflow "$signer"
gh attestation verify install.sh --repo "$repo" --signer-workflow "$signer"
gh attestation verify "nexa-deploy-${version}.tar.gz" --repo "$repo" --signer-workflow "$signer"
sha256sum -c install.sh.sha256
```

**A failed verification burns the version.** That read-back runs after the tag
is public, so a release that fails it is already installable, and the
immutability rule then makes that version unpublishable for ever. The recovery
is a version bump.

The digest is the identity. `latest` is never the installed identity, and
`botctl version` reports all three so an installation can be tied back to
source without trusting any single one of them.

Manifests live in `/var/lib/nexa/releases/<version>.json`. `current` and
`previous` name the active release and the rollback target.

## Secrets, keys and rotation

Stored secrets are envelope-encrypted: a fresh 256-bit data key per secret,
AES-256-GCM, and the data key wrapped by a key-encryption key from the keyring.

**The keyring.** One key encrypts, all configured keys decrypt.

```
SECRETS_KEYS=install-20260903:<base64>,rotate-20261101:<base64>
SECRETS_ACTIVE_KEY_ID=rotate-20261101
SECRETS_ACCEPT_V1=false
```

An installation made before the keyring has `SECRETS_KEK` and `SECRETS_KEK_ID`
instead. Those still work — they alias to a one-entry keyring — so adopting the
v2 envelope needs no reinstall and no hand-edit. They are the **legacy**
spelling, and converting them is `botctl secrets migrate-config`.

**Which spelling a host uses is load-bearing.** `botctl secrets status` prints
it, because it decides the default for `SECRETS_ACCEPT_V1` when nothing in
`nexa.env` sets it:

| Configuration              | Default v1 acceptance | Why                                                            |
| -------------------------- | --------------------- | -------------------------------------------------------------- |
| `SECRETS_KEYS` (canonical) | **off**               | only a keyring-era installer or `migrate-config` writes it     |
| `SECRETS_KEK` (legacy)     | on                    | only a pre-v2 installer writes it, and those hosts may hold v1 |

An explicit `SECRETS_ACCEPT_V1` always wins, in both directions. The default is
keyed this way rather than being a flat `true` because no host installed before
the setting existed has a line deciding it — so a flat default meant acceptance
was what happened when nobody chose, across the entire installed base.

**Converting a pre-keyring host.**

```bash
sudo botctl secrets migrate-config   # SECRETS_KEK -> SECRETS_KEYS, in place
sudo botctl restart                  # load it
sudo botctl secrets status           # confirm: configuration canonical
```

It moves the same key bytes under the same key id, atomically (written beside
the file and renamed over it, at the file's own mode and owner). It generates
nothing, re-encrypts nothing, touches no database row, restarts nothing, and
never prints, logs or passes key material through a command line. Rerunning it
on an already-converted host reports that and changes nothing.

**Turning v1 off.**

```bash
sudo botctl secrets shutdown-check   # may this installation stop reading v1?
sudo botctl secrets disable-v1       # only if the check passes
```

`shutdown-check` fails closed and names every blocker at once: any v1 row, any
envelope that is neither v1 nor v2, any row whose recorded key id disagrees with
its envelope, a legacy-spelled configuration, or an active key that is not in
the keyring. Each blocker names the command that clears it.

`disable-v1` runs that check first and refuses without it, then writes
`SECRETS_ACCEPT_V1=false` and **restarts**, because a setting the running
process has not loaded is an operator believing v1 is off while it is on. If the
stack does not come back ready, it restores the previous setting and restarts
again rather than leaving the installation down.

**Rotating a key.**

1. Append a second `id:key` pair to `SECRETS_KEYS`. Do not remove the first.
2. Point `SECRETS_ACTIVE_KEY_ID` at the new id, then `botctl restart`. New
   secrets are now written under the new key; old rows still read.
3. `botctl secrets rewrap` until it reports nothing left to re-encrypt. It is
   bounded (`--batch`, `--max`), safe to interrupt, and a converged run writes
   nothing at all.
4. `botctl secrets status` — every row should show `v2` and the new key id.
5. `botctl secrets retire-check --key <old id>` before removing the old pair.

**What retirement does and does not mean.** `retire-check` never edits
configuration; it reports whether removing a key would strand live ciphertext.
It refuses while any row still names the key, refuses for the active key, and
refuses while any row records a key id its envelope does not name — that last
one because the dependency count reads the recorded column, so a row that
disagrees with itself could hide a dependency.

A pass means the key may leave `SECRETS_KEYS`. It does **not** mean the key
material may be destroyed:

- every retained backup taken before the rewrap still contains ciphertext under
  that key, and taking a fresh backup afterwards does not make those readable;
- so the key must remain available offline for as long as any retained backup
  may contain ciphertext encrypted under it;
- only once the last such backup has passed its retention window is destroying
  the key material safe.

**What v1 acceptance costs while it is on.** The v1 envelope carries no
associated data, so a v1 ciphertext can be copied between rows and still
decrypt. v2 binds each value to its purpose, tenant and row and refuses a
transplant — but it does not protect values written under v1. Only re-encrypting
every row and then refusing v1 does that, and turning it off before the rows are
ready makes an installation unable to read its own secrets — which is what
`shutdown-check` exists to prevent.

**Restoring a backup after v1 is off.** A dump taken before the rewrap contains
v1 ciphertext, and nothing about disabling v1 changes what is inside a file
already written. Restoring such a dump into an installation that refuses v1
leaves those rows unreadable. To restore one you need both halves back: the key
material that was live when the dump was taken, and `SECRETS_ACCEPT_V1=true` for
the duration of the restore — after which `botctl secrets rewrap` and
`botctl secrets disable-v1` return the installation to the final state. This is
the same rule as key retirement, stated for the other direction: **the live
keyring is not the whole story, and a retained backup keeps its own
requirements until it expires.**

## Owner recovery: two-step sign-in

Phase D2 gives every Web Admin administrator an optional second factor — a TOTP
authenticator app (RFC 6238, SHA-1, six digits, thirty seconds, the parameters every
mainstream app assumes) plus ten one-time backup codes. It is turned on from the
administrator's own account page (user menu → «حساب من» → «امنیت»), with the password
to start and a code from the device to finish, and from then on a correct password
opens a five-minute challenge rather than a session; only a valid code turns the
challenge into one. The secret is stored encrypted under the installation's keyring
(purpose `admin.totp_secret`, so `botctl secrets status|rewrap|retire-check` cover it),
displayed exactly once, and never readable again; backup codes are stored as hashes.

A second factor can lock somebody out, so there are two documented ways back, and
neither one signs anybody in:

1. **Another administrator.** An owner (or anybody holding `admins.edit` and at least
   the target's privileges; an owner target also needs `admins.permissions.edit`, and
   the OPERATOR must re-enter their own password, plus their own code when their two-step
   sign-in is on) opens
   System → Administrators → the person → «برداشتن ورود دومرحله‌ای», with a reason. The
   factor and its backup codes are removed and every session the target holds ends.
   Their password is unchanged.
2. **The server, when the only owner is locked out.** Nobody else can sign in to do (1),
   so it is done from the host:

   ```
   botctl admin check-2fa --username owner          # prints on, pending or off
   botctl admin reset-2fa --username owner --reason "lost phone, identity checked in person"
   ```

   The «میزبانی‌ها» section has its OWN authenticator and recovery codes (not the sign-in
   factor above). When the owner lost both, from the host:

   ```
   botctl admin reset-hosting-2fa --username owner --reason "lost phone, identity checked in person"
   ```

   It takes the update lock and removes the section's factor (pending or active), its
   recovery codes and the section sessions, and records `hosting.totp_reset` in the
   INSTALLATION owner's audit log as `SYSTEM_JOB` (`via: SERVER_CLI`, with your reason). It
   touches nothing else: the password, the sign-in factor and the Web Admin sessions stay, so
   the owner opens «میزبانی‌ها» and enrols a new device. Only the installation owner (the
   primary tenant's `owner` role) can be named. Outside an installed host:
   `pnpm admin:hosting-2fa-reset --username NAME --reason TEXT` (`:dev` from source).

   A forgotten PASSWORD (as opposed to a lost authenticator) is the same kind of recovery:

   ```
   botctl admin reset-password owner
   ```

   It asks for the new password twice on the terminal with echo off, passes it to the
   container on standard input (never as an argument), and in one transaction stores the
   hash (the application's own hasher and its 12-character minimum), clears that
   administrator's sign-in lockout counter, ends their sessions and records
   `admin.password_reset` as `SYSTEM_JOB` (`via: SERVER_CLI`). Two-step sign-in is untouched.
   It takes the update lock. Outside an installed host: `pnpm admin:password-reset
--username NAME [--tenant SLUG]` with the password piped on standard input.

   Outside an installed host the same CLI is `pnpm admin:2fa-reset --username NAME
--reason TEXT [--tenant SLUG] [--check]` (`admin:2fa-reset:dev` from source). It takes
   the update lock, removes the factor and the backup codes, ends every session of that
   administrator, and records `admin.totp_reset` in the audit log as `SYSTEM_JOB` with
   your reason, plus a WARN `admin.second_factor_reset` on the alerts page. It never
   sets a password, never creates a session and reads no secret: the administrator
   still signs in with their password, and should enrol a new device straight away.

   It is a CLI and never an endpoint — like `admin:bootstrap`, it has no caller to
   authorise, so over HTTP it would be an unauthenticated way to strip a factor.
   `scripts/check-boundaries.sh` fails the build if any surface reaches it. Whoever can
   run it already holds the database credentials, which is strictly more.

A lost PASSWORD is unchanged by this: another administrator with `admins.edit` resets
it (System → Administrators). An installation whose only owner has lost both their
password and their factor needs both paths — and if no other administrator exists,
the password still has no server-side reset (`OQ-D2-01` in
`docs/open-questions.md`).

What the second factor does NOT cover yet: the Telegram admin surface, which is
authenticated by the account binding rather than the password (`OQ-D2-02`). The Recovery
Kit export and import take the step-up — the password, plus a code when the
administrator's factor is on (ADR-0032 §7, amended). Nothing REQUIRES an administrator to
turn it on (`OQ-D2-03`).

## Security properties

Checked by tests, not just intended:

- PostgreSQL and Redis publish no host port — asserted structurally in
  `tests/unit/deployment-compose.test.ts` and behaviourally in the smoke test,
  which opens a socket to both and requires a refusal.
- No container mounts the Docker socket, runs privileged, or uses host
  networking.
- The application containers run as a non-root user with all capabilities
  dropped. Exactly one container runs as root: the one-shot that copies the
  Web Admin bundle into a volume, which has no network and no configuration.
- Every third-party image is pinned by digest.
- Secrets live in `0600` files inside a `0700` directory and are never printed;
  the smoke test greps normal `botctl` output for each generated value.
- The installer never opens a firewall port.
- The updater never runs `git`.
- `botctl` refuses every `NEXA_*` variable from the caller's environment when
  it is invoked through `sudo`, and resets `PATH` — otherwise a delegated
  invocation could choose the library it loads, the registry it pulls from, and
  the `docker` binary it runs.

### Delegating botctl

A sudoers rule for `botctl` **must keep `env_reset`**, which is the default:

```
%ops ALL=(root) NOPASSWD: /usr/local/bin/botctl
```

The refusal described above is a backstop, not the defence. `BASH_ENV` and
similar are read by bash _before_ the script's first line runs, so an
`env_keep` that passes them through cannot be defended against from inside the
script they hijack.

### What is still visible, and to whom

Two things, both written down rather than left to be discovered. Both are
bounded by the same fact: everything that can see them is already root on this
host.

`env_file` values appear in a container's inspected environment, so anything
that can talk to the Docker socket can read `DATABASE_URL`. Socket access is
root-equivalent, so this is not a mitigable gap.

`docker compose config` prints the contents of every `env_file` — the compose
CLIENT reads them, not the daemon. So that command's output is not safe to paste
into a ticket, and `botctl status` exists partly so there is an output that is.

### Changing the edge subnet

`NEXA_EDGE_SUBNET` in `/etc/nexa/deploy.env` and `TRUSTED_PROXY_IPS` in
`/etc/nexa/nexa.env` are two halves of one decision. The installer derives the
second from the first once, and nothing keeps them in step afterwards.

**If you change the edge subnet, change the trusted proxy set to match, and
restart.** Otherwise the API stops believing Caddy's `X-Forwarded-For`, every
request appears to originate from the proxy, and a single failed-login burst
locks out every administrator. Nothing errors — the deployment just starts
attributing all traffic to one address.

```bash
sudo sed -i 's|^NEXA_EDGE_SUBNET=.*|NEXA_EDGE_SUBNET=10.42.0.0/24|' /etc/nexa/deploy.env
sudo sed -i 's|^TRUSTED_PROXY_IPS=.*|TRUSTED_PROXY_IPS=10.42.0.0/24|' /etc/nexa/nexa.env
sudo botctl restart
```

### Changing the data subnet

`NEXA_DATA_SUBNET` in `/etc/nexa/deploy.env` is the **one** place this
installation's own data network is named. PostgreSQL and Redis sit on that
bridge, and the panel HTTP client must refuse to call it — private addresses are
otherwise deliberately reachable so a self-hosted panel on a LAN works. Compose
passes the same value into the API's environment, and the runtime always denies
it. There is no second copy to keep in step: the denial follows the subnet
because it is read from the same variable that creates the network, and it is
not something `nexa.env` can turn off or leave out.

```bash
sudo sed -i 's|^NEXA_DATA_SUBNET=.*|NEXA_DATA_SUBNET=10.42.1.0/24|' /etc/nexa/deploy.env
sudo botctl restart
```

`PANEL_HTTP_DENIED_SUBNETS` in `/etc/nexa/nexa.env` is for **additional**
networks — a second bridge, a management VLAN — as a comma-separated list. It is
merged after the installation's own subnet and never replaces it. An empty or
absent value means "nothing extra", which is the ordinary case, and a
`nexa.env` written by an earlier release that never had the key is exactly as
protected as a fresh one. A panel on any other private address is unaffected.

Before staging.8 was accepted, the installer copied the subnet into
`PANEL_HTTP_DENIED_SUBNETS` once and nothing kept the two in step, so an
installation upgraded from a `nexa.env` that predated the key was protected only
because its subnet happened to be the default. That is the arrangement this
replaces.

### Docker's own networks are refused too, unless the owner allows a target (R12 F2)

Every application container also sits on the **edge** network beside Caddy, and
that network's gateway — like `172.17.0.1` on Docker's default bridge — is the
**host**. "Private is reachable" therefore let a panel, payment-gateway or
custom-bridge URL reach the host's own services. Since R12 F2 the outbound URL
policy (one policy for panels, the custom gateway bridge and the FX sources)
refuses, by default:

- the installation's edge network, `NEXA_EDGE_SUBNET` (compose passes it to every
  application role from `/etc/nexa/deploy.env`, by the expression that creates the
  network — no second copy), and
- Docker's default bridge `172.17.0.0/16`.

A refused panel URL answers as the data network does (`panel.target_blocked`, «این
نشانی برای پنل مجاز نیست.»). Every other private address — a LAN or VPN
panel — is unaffected. **An installation whose panel runs on this same host and was
added by a Docker address** (`http://172.17.0.1:…`, an address in the edge network)
stops reaching it after the update: monitor probes and provisioning to that panel
are refused until the owner allows the address.

The owner allows such a target in the Web Admin: **تنظیمات → «گزارش‌های مدیریتی» → «نشانی‌های
داخلی مجاز برای پنل و درگاه (فقط مالک)»** (`security.outbound_private_targets`): a
comma-separated list of addresses or CIDRs, for example `172.17.0.1`. The form shows
the security warning beside it. Writing it requires `settings.destructive` as well as
`settings.edit` (the owner role holds both), and the change is recorded in the audit
log. Every role re-reads it within a minute. It can never re-open the data network,
the database or Redis — those stay refused whatever it lists. A network another
compose project created on this host can be added to `PANEL_HTTP_DENIED_SUBNETS`.

## Still outstanding

**Images are digest-pinned but not signature-verified.** A release is addressed
by digest everywhere after the tag is resolved once, and the release workflow
records provenance and an SBOM. Provenance is not the same thing as
verification: nothing at install or update time checks that the bytes were
produced by this repository's release workflow, so the guarantee is only as
strong as the registry account.

Future hardening signs at publication and verifies before activation — the
installer and `botctl update` would check the signature between resolving the
digest and pulling it. Whether that is keyless (OIDC, tied to the workflow
identity) or a managed key is unresolved, and picking wrongly is expensive to
undo, so it is deliberately not decided here.

**Release provenance is trust-on-first-use.** A release is pinned by digest, so
the tag cannot be repointed under an installation and `botctl` addresses the
image by digest everywhere after resolving it once. But nothing verifies who
BUILT that digest. `nexa_resolve_digest` trusts whatever the registry answers
with the first time a version is named, and an attacker who can publish to the
package — a leaked `packages: write` token, a compromised Actions runner — can
publish a digest that every installation will then faithfully pin.

Closing it means signing releases at publish time and verifying the signature
before `botctl update` pulls: cosign with GitHub's OIDC identity, checked
against the repository and workflow that is allowed to produce releases. That is
a key-management decision of its own and it is not in this checkpoint. What is
here — one resolution, a digest everywhere after it, and `botctl version`
reporting the digest so it can be compared against the release job's summary —
is what makes the verification step addable later without changing the model.

**Migration compatibility is checked for one transition, not proved in
general.** The expand → deploy → contract rule is what makes application
rollback sound. `tests/integration/migration-compatibility.test.ts` now replays
the previous release's operations against this release's schema and refuses
`DROP COLUMN`, `SET NOT NULL`, `DROP TABLE`, `DROP CONSTRAINT`, `DROP DEFAULT`,
`TRUNCATE` and renames in the incoming migrations. What it does not do is prove
the rule for operations the replay does not name, and its boundary is a tag in
the file that a release has to move. A migration whose incompatibility lies
outside both still surfaces only as the previous release crash-looping AFTER
`botctl rollback` has stopped the working one.

**A failed release verification burns the version.** `publish` pushes the
version tag and `verify` reads the manifest back afterwards, so a release that
fails verification is already installable and the gate's immutability rule then
makes that version unpublishable for ever. Fixing it properly means pushing by
digest, verifying, and assigning the tag from the verified digest — a change
whose correctness turns on how the registry treats a re-pushed manifest, which
nothing in this repository can exercise. It belongs with the first real
registry acceptance, not with a static round. Until then the recovery is a
version bump, and it is a version bump for a release nobody had installed yet,
because the workflow fails loudly.

**`BLOCKER-SECRETS-V2`** (historical note for this checkpoint; **now partly closed** —
the account in `docs/open-questions.md` is authoritative). At this checkpoint the v1
secret envelope bound no context to its ciphertext, and a single configured KEK meant
rotation could not read what the previous key wrote. The checkpoint was arranged so the
migration stayed possible — the key is a value in an operator-owned file, not baked
into an image. The v2 envelope, the keyring, `secrets rewrap` and `secrets retire-check`
have since landed (§ "Secrets, keys and rotation"); what remains open is dropping the
legacy `SECRETS_KEK` alias and refusing v1 everywhere.
