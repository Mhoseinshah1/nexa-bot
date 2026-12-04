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
