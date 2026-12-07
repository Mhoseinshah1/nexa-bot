# Production stabilization operator guide

## Compatibility domains

Use the primary DNS name in `NEXA_DOMAIN` in `/etc/nexa/deploy.env`. List additional
installation names on one line in `NEXA_COMPATIBILITY_DOMAINS`, separated by spaces.
Each name must already point to this installation and must be under the operator's control.
Keep hosted reseller domains on the hosted-domain activation and CNAME verification path.

For the installation already serving `bot.platform-nexa.com` and `bot.zedservice-host.ir`:

1. Verify both DNS names and their HTTPS `/health/live` endpoints. Save the working manual
   edge configuration for rollback to v1.2.3.

   ```sh
   sudo install -m 0600 /opt/nexa/deploy/caddy/Caddyfile /etc/nexa/Caddyfile.v1.2.3.dual-domain
   sudoedit /etc/nexa/deploy.env /etc/nexa/nexa.env
   ```

2. Set the following values. The first admin origin is the primary origin. Web Admin sessions
   remain host-specific, so opening the second address can require a separate sign-in.

   ```dotenv
   # /etc/nexa/deploy.env
   NEXA_DOMAIN=bot.platform-nexa.com
   NEXA_COMPATIBILITY_DOMAINS=bot.zedservice-host.ir
   # /etc/nexa/nexa.env
   WEB_ADMIN_ORIGINS=https://bot.platform-nexa.com,https://bot.zedservice-host.ir
   ```

3. Use `sudo botctl update <published-version>`. The update takes its usual database backup
   and replaces the installed edge assets. The two HTTPS names now serve the same public routes,
   security headers and application directly. Later updates and reinstalls that support this
   setting read the configured names again. Preserve both certificate volumes.
4. Verify the running release and both routes, and check Telegram's remote registration.

   ```sh
   sudo botctl version
   sudo botctl status
   curl --fail --silent --show-error https://bot.platform-nexa.com/health/live
   curl --fail --silent --show-error https://bot.zedservice-host.ir/health/live
   sudo botctl telegram status
   sudo botctl secrets verify
   ```

   If the installation bot still points to the old URL and Telegram is reachable, run
   `sudo botctl telegram register` and check `status` again. The existing bot's reconciliation
   preserves pending updates. Check the command menu and Mini App from a test account.
   Hosted bots keep their own registration and activation workflow.

### Payment callbacks and rollback

New callbacks use the tenant's stored active bot webhook origin. For the installation bot,
that is the primary domain after registration. Both HTTPS hosts pass callback POSTs directly
to the same signed or unsigned-hint handler, as each provider requires. Only the provider
inquiry settles a payment. This procedure leaves issued invoice amounts and recorded orders
intact. CentralPay's browser return continues to be a distinct GET route.

Keep both hosts available for the lifetime of issued payments that can still arrive or be
reconciled. If a provider account or a custom gateway bridge restricts allowed callback URLs,
register the exact new HTTPS callback in that account or bridge before issuing payments under
the new domain. Keep the old URL registered while eligible payments use it. If the provider
allows only one URL, coordinate the cutoff with the provider and keep polling/reconciliation
enabled for existing invoices.

`sudo botctl rollback` switches the image and host assets without restoring the database.
Releases before this setting ignore the compatibility list. If rollback to v1.2.3 restores
a single-domain Caddyfile, reinstall the saved dual-domain file and reload through `botctl`.

```sh
sudo install -m 0644 /etc/nexa/Caddyfile.v1.2.3.dual-domain /opt/nexa/deploy/caddy/Caddyfile
sudo botctl restart
```

Repeat both health checks and `sudo botctl telegram status`. Pause broadcasts that use direct
button emoji IDs before rolling back. v1.2.3's Web Admin can reject broadcast lists and detail
responses containing saved direct button IDs, including completed broadcasts. Use appearance
slots during the rollback window if Web Admin access on v1.2.3 is required. If you already
saved direct IDs, upgrade forward again to regain those views. Keep database restores for the
separate [disaster recovery procedure](backup.md).

## Nobitex HTTP 403

Use the FX settings and source health view to confirm the Nobitex failure and the configured
fallbacks. Ask Nobitex whether the server's outbound network is supported, or disable that
source and keep other supported sources in the intended order. Validate that the enabled
sources meet the agreement policy before allowing a new quote. Existing cooldown, failure
backoff and maximum quote age still apply. The currency and amount on an issued invoice are
snapshotted, so continue provider inquiry and pending-payment reconciliation during a quote
outage. See the [FX provider audit](fx-audit.md#8-round-8-2026-10-24-tabdeal-bitpin-ramzinex-wallex-on-hectorwebv1markets).

## Worker watchdog and periodic work

The watchdog's `notification-dispatcher` name refers to operations-group messages.
Customer notification latency comes from a different queue. Its queued duration measures
from row creation through the start of handling, so also check the attempt and any deferral.
Repeated watchdog lines count health samples. Check the restart count and worker uptime
before drawing conclusions about the number or duration of incidents.

The customer queue polls every two seconds. It sends due transactional messages before
loading quiet hours, advancing existing holds or locking the reminder rate window. Each
pass advances at most one batch of holds and skips locked holds for a later pass. It
reserves room within the pass limit for newly due
transactional work and checks for it between groups of up to eight reminder sends while
capacity remains. The per-tenant reminder ceiling still applies. PostgreSQL lock and
query waits and Telegram timeouts can extend the actual time between checks.

The default operations poll interval is 2 seconds, with a 6-second progress window. An
active Telegram HTTP request can legitimately wait up to the configured send timeout
(10 seconds by default). The dispatcher uses the request's deadline while it is on the
wire. A hung request becomes stale when the deadline and ordinary progress window expire.
Claiming, looking up a token, rendering and recording the outcome remain under the ordinary
watchdog. The existing liveness allowance still applies.

Service reminders and backup housekeeping both run on 15-minute cadences. Compare the
UTC timestamps and `elapsedMs` fields of `service reminder sweep completed` and
`backup housekeeping pass finished` with watchdog samples and customer notification
latency. The reminder aggregate also records completed tenants and the number of raised
reminders, including passes that raised none. Scheduled backups can add separate file I/O.

Run [the read-only contention sampler](diagnostics/worker-contention.sh) on the Nexa host
using an account with Docker access. It collects one 16-minute window, grouping active
PostgreSQL waits without including query text. The worker's contention logs show the peak
number of pool waiters and longest checkout observed in each heartbeat window, alongside the
end-to-end database heartbeat probe and event-loop timings. A long checkout includes connection setup when a new
connection is needed. The sampler also captures cgroup reclaim and I/O counters so their deltas
can be aligned with the warning timestamps.
The same window records active backup tool names from the Worker's process table without
arguments, the actual cgroup limit, active and inactive file cache and restart/OOM status.

On the Worker, an installation backup writes a dump, reads it for its checksum and seal,
then scans the sealed archive for part hashes. Verification writes an extracted dump and
reads it through `pg_restore`. The scratch PostgreSQL server has its own memory limit when
`backup-verify` is configured, while the client tools and workspace I/O still run in the
Worker. Hosted archives and exports can also write to the backup volume. Housekeeping
normally scans metadata and unlinks files. Each completed installation backup stage logs
its elapsed time and trigger so its interval can be matched against the sampler.

The compression budget credits clean inactive file cache after reserving dirty and
writeback pages. The original dump is unlinked after sealing, before the archive part
scan. The encrypted archive still has to pass the real restore check before delivery.
If the Worker can read a finite memory limit but cannot read its current usage, the
compression check budgets no additional headroom. It cannot safely size 7-Zip from the
host's available memory in that case.
The first tool-priority capability probes run asynchronously, alongside the Worker's
normal timers. Later tool invocations reuse the probe result.

Capture a short sequence of read-only cgroup v2 samples around a recurrence, using the
worker's actual cgroup. Compare deltas in `memory.events` and the file/anon,
`pgscan_direct` and `workingset_refault_file` fields in `memory.stat`. Compare those
with `memory.current`, `memory.pressure`, `io.stat`, host availability and the timed
worker log lines. A rise in `memory.events:max` records limit encounters. Reclaim counters,
pressure and the workload timeline help establish whether those encounters coincide with
queue delays. Healthy host memory can coexist with reclaim in a capped container.

## Repeated usage-sync failures

The provisioner reports terminal `SYNC_USAGE` refusals or failures under
`provisioning.usage_sync_failed`. Check the reported failure kind and HTTP status.
Repeated terminal failures for the same service update one condition. A successful read
that records fresh usage resolves that service's condition, including live refresh.
An HTTP refusal or a timeout on a read cannot establish that the account is missing or
that a paid operation failed.

Earlier releases could record these reads as `provisioning.stalled`. A fresh result also
closes a legacy row with a single occurrence explicitly attributed to `SYNC_USAGE`.
Rows with several occurrences keep only the latest context. They remain open for
review alongside the associated operations, as do genuine paid conditions. Gather a
redacted breakdown of the provisioner's actual read results when the failure recurs:

```bash
sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  logs --no-log-prefix --since 1h provisioner |
  jq -rR 'fromjson? | select(.operationType == "SYNC_USAGE") |
    [.msg, .outcome, .failureKind, .reason] | @tsv' |
  sort | uniq -c
```

## Telegram recipient and channel failures

Explicit private-chat refusals such as `bot was blocked by the user` remain terminal for
that send and count as recipient failures. They leave the customer account and the bot's
send-health condition alone. Ambiguous Telegram authorization errors and revoked tokens
still appear in the bot's health conditions. Check the sanitized error code and whether an
authorized test recipient can receive a message.

Give the receiving bot administrator access to each required channel and verify its
configured channel ID or handle. An unavailable or malformed membership lookup follows
the existing fail-open policy for that channel. A valid reply from all required channels
or removal of the last required channel can resolve the alert. Cached membership may
still authorize a customer during a transient outage.

## TonPays Telegram timeouts

The default request timeout is 15 seconds. A timeout on invoice creation or cancellation
leaves the outcome unknown. Review the attempt and its provider order reference with the
provider or through the existing reconciliation workflow before taking financial action.
A lost create can be missing a provider invoice ID. A lost cancel brings forward inquiry
on the existing invoice. The worker does not automatically re-send a write whose result it
lost. The call budget is per tenant and provider. Traffic to other providers can proceed
when a provider reaches its cap. A full single-provider batch reserves a turn for a
different provider when one is due. Provider requests within a gateway pass still run
in bounded serial batches, so a series of network timeouts can lengthen the pass.
Use the provider's logs and route health to diagnose the timeout before declaring an
outage.

## Credentials that may have appeared in logs

Limit access to affected Caddy/container logs and exports. Preserve the incident evidence under
restricted access, identify the affected credentials and retention windows, and replace exposed
values in the owning system. Caddy now excludes raw request targets and headers from its error
logs, including the Telegram webhook secret, authorization headers and cookies. Application
logging uses the existing redaction pipeline.

- For an exposed Telegram webhook secret, edit `TELEGRAM_WEBHOOK_SECRET` in the protected
  `nexa.env` file during a maintenance window, run `sudo botctl restart`, then run
  `sudo botctl telegram register` and `sudo botctl telegram status`. If hosted bot webhook
  fingerprints were affected by a master-secret rotation, use the authorized owner workflow
  `sudo botctl telegram register-hosted` for the affected bots. Preserve Telegram's queue.
- For an exposed bot token, use BotFather and the existing Web Admin token replacement flow.
- For gateway or panel credentials, use the provider's rotation flow and the matching Web Admin
  field. Confirm a connection and run provider inquiry for an existing pending payment where
  applicable. Revoke obsolete session cookies through the admin session controls.

## Broadcast custom emoji

The Appearance library stores tenant-level IDs and their Unicode fallbacks. Select a saved ID
or enter a direct ID in the broadcast composer. For body text or captions, use the insert
control to place the ID and fallback at the cursor. Telegram retains native formatting on
forwarded and copied sources. Forwards use the original keyboard, while copies can use the
broadcast's own buttons. Use Appearance to verify the IDs and test text and inline-keyboard
eligibility on each sending bot. A saved library entry is sufficient to run the test.
Use test delivery on the target bot and check the copy in Telegram before launch. The web
preview shows the fallback. The production renderer computes entity offsets in UTF-16.
[Telegram Bot API](https://core.telegram.org/bots/api#formatting-options)
