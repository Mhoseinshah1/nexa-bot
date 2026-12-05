# Admin chronology, broadcasts, and support knowledge

## Chronological lists

The Web Admin defaults services, orders, payments, and wallet history to newest first.
The date-order filter starts a fresh page. The server applies the other filters and
search before taking a page. An immutable row ID breaks timestamp ties at PostgreSQL's
microsecond precision. Wallet history also breaks a cross-source tie by row source.

- A native order uses its creation time. A materialized historical order uses its
  stored purchase time. A live MIRZA adoption uses the older preserved settlement
  timestamp when present. A settlement stamped at adoption carries no original date.
- A service uses the original start when preserved. For a live MIRZA adoption without
  that field, the linked order supplies its original purchase time when known.
- An imported payment uses the original occurrence the payment materializer stored.
  The materializer requires a date before creating a payment.
- The wallet timeline uses the native posting time and the recorded MIRZA occurrence.
  Its rows carry their source. Only ledger entries contribute to the wallet balance.

Unknown dates appear last in either direction and are labeled unknown. The ordering
keys never change a purchase timestamp, wallet posting, balance, or financial total.

## Broadcast composition

A pasted Telegram expression such as `![⚡️](tg://emoji?id=4996984691283199142)`
becomes Nexa's existing custom emoji marker. Surrounding text and ordinary links stay
as typed. The same applies to a media caption. The library picker searches the
tenant's saved names, emoji and IDs, and shows their Unicode fallback. Use Appearance
to verify an ID and the sending bot's eligibility before a test delivery. The picker
can request a small batch of thumbnails for its visible results. Nexa serves the
thumbnail bytes, and the fallback stays visible when Telegram has no usable image.

Each button has one colour dropdown and independently saved text, destination, icon
or appearance slot, and optional fallback. Use **ذخیرهٔ پیش‌نویس** to persist the
changes. Test Delivery uses the saved draft and the selected sending bot. Launch
has its own audience confirmation. Telegram draws the default, primary, success,
and danger styles. [Telegram button reference](https://core.telegram.org/bots/api#inlinekeyboardbutton)

## Premium emoji in message templates

The Messages editor accepts the same paste format and direct markers in eligible
customer text and captions. This includes first and returning welcome messages,
help, unknown-command and terms messages, transfer instructions, and connection-file
captions. Open the emoji library to choose a saved tenant entry. The preview shows
its Unicode fallback. Direct emoji in HTML belong in message text, outside tag
attributes and verbatim blocks. Telegram text and keyboard permissions are evaluated
independently.

## Support knowledge packages

The Support Knowledge page accepts UTF-8 JSON files and pasted JSON. The legacy
array accepts `idempotencyKey`, `content`, and an optional `publish` field. The
versioned file uses the shape below. The package limit is 16 MiB and 1,000 entries.
A commit accepts up to 100 selected rows and a tenant can retain up to 1,000 articles.

```json
{
  "version": 1,
  "articles": [
    {
      "externalId": "WIN-01",
      "content": {
        "title": "خطای برنامه در ویندوز",
        "body": "نسخهٔ برنامه و متن خطا را بررسی کنید.",
        "category": "CONNECTION",
        "tags": ["ویندوز"]
      },
      "metadata": {
        "reference": "WIN-01",
        "platform": "WINDOWS",
        "errorSignatures": ["Element not found"],
        "automation": "HUMAN_REVIEW"
      }
    }
  ]
}
```

Metadata can also give an app name, symptom aliases, and related article references.
All imported records enter as drafts, including packages from an approved export
and legacy rows marked `publish: true`. Review the row results before selecting
items. Identical contents are skipped. A changed external ID already in the tenant
can be selected as a replacement draft. Its review names the original version.
If that version changes, refresh and propose the replacement again. Publishing
a replacement adds a revision to the original and keeps its prior revision history.
An exact or near duplicate title with a different reference needs manual review.

The scrubber refuses private links, credentials, personal contact data, and
other recognized sensitive content. It permits credential-free HTTPS links
to selected public documentation origins. Imports do not fetch any links.
Export uses the visible state filter and an optional category filter. Select specific
articles in the export drawer to narrow the package further. The portable
file carries reviewed content and revision state without customer transcripts,
tenant identifiers or reviewer IDs.

Legacy imports default to human review. Reviewers choose whether a draft is
automatic after approval, human-only, or operator-only. A restricted article
stays out of automatic responses even when approved. A selected batch must be
reviewed and explicitly confirmed. Each row has its own version and result.

The test drawer can rank a sample issue and selected drafts without calling an AI
provider. The separate paid action uses the existing test console with a
synthetic, unlinked customer. Eligible selected drafts are available only in that
test. Restricted instructions stay local. The test console does not send Telegram
messages or modify customer, payment or provisioning records. The production
pipeline keeps bounded conversation history and existing human takeover. Its
vision-capable providers can read supported screenshots. Without a usable vision
provider, the assistant asks for the error text or hands off.

## Diagnostics

- The `notification-dispatcher` is the operational-notification lane. It now
  updates progress after an individual delivery outcome and promptly continues
  a fully delivered batch. The customer-notification lane is distinct. Its slow
  warning reports queue, pre-send, and Telegram time. The historical successful
  deliveries do not establish which component caused the queue wait.
- The HTTP failure log now records the route pattern, correlation ID and a
  bounded classification such as `database.deadlock` or
  `database.connections_exhausted`. The historical HTTP 500s have no verified cause.
- Public Wallex and Bitpin catalogues exceeded their prior decoded response bounds.
  Their caps are now 768 KiB and 4 MiB respectively. Nobitex responded from the
  test environment. Ramzinex returned HTTP 403. Confirm your host's access with
  each provider and keep configured, fresh fallbacks. [FX audit](fx-audit.md)
- Treat the host memory, direct reclaim and PostgreSQL counters as cumulative.
  Compare rates over a timed window with queue latency, watermarks and current
  pressure. Existing container and PostgreSQL memory settings apply.

An isolated 200,000-recipient preparation test with mocked 120 ms Telegram sends
recorded idle customer notification p50/p95/p99 of 1.43/2.67/2.79 seconds, and
1.45/2.65/2.77 seconds during preparation, admin requests and webhook requests.
Preparation took 25.14 seconds. A concurrent type-check run also produced one
statement timeout in the preparation query's foreign-key check. The standalone
run passed. These measurements describe the isolated workload, and the production
queue-delay cause remains unverified.

On a synthetic 200,000-row list, PostgreSQL's indexed MIRZA adoption lookup took
0.38 ms versus 18.08 ms before the partial index. In the labeled retrieval fixture
with 1,000 articles, the expected result was first in six of six cases, up from one,
and within five results in six of six cases, up from three. The six baseline
rankings took 74 ms and the revised rankings 80 ms. Both paths returned at most
five articles. These fixtures provide comparative evidence for those queries.

### Optional PostgreSQL observations

First run these read-only checks from the installation's PostgreSQL container
using the local database administrator. [PostgreSQL deployment settings](deployment.md)

```sql
SHOW shared_preload_libraries;
SELECT name, installed_version FROM pg_available_extensions
WHERE name = 'pg_stat_statements';
```

If the library is preloaded and the extension is available, the operator can
create the extension in the Nexa database during an approved diagnostic window.
If preloading is required, plan a database restart with the operator and preserve
the current database settings for rollback. Use aggregate query IDs for exported
evidence. Compare the same counters across two snapshots without resetting
installation-wide statistics.

```sql
SELECT queryid, calls, total_exec_time, mean_exec_time, rows,
       shared_blks_read, temp_blks_written
  FROM pg_stat_statements
 ORDER BY total_exec_time DESC
 LIMIT 20;
```

## Upgrade and rollback

Use the stable version published with this guide. Keep the compatibility-domain
and webhook settings in the [v1.2.4 operator guide](production-stabilization.md).
The upgrade applies two additive migrations to the support article table.

```sh
sudo botctl update v1.3.0
sudo botctl version
sudo botctl status
sudo botctl telegram status
sudo botctl secrets verify
curl -fsS https://bot.platform-nexa.com/health/live
curl -fsS https://bot.zedservice-host.ir/health/live
```

Check Admin sign-in, newest-first pagination and filters, one saved draft's
button appearance in test delivery, and the zero-model knowledge preview.
Confirm the webhook still uses the primary domain and existing invoice callbacks
can reach both HTTPS names.

For the unavailable imported decrypt-only key, retain the wrapped row and
recover the exact historical wrapping key from escrow before rewrapping. Keep
the active production key unchanged. [Key recovery](backup.md#an-imported-key-cannot-be-loaded)

`sudo botctl rollback` switches application and edge assets and leaves the
database in place. The v1.2.4 reader can reject broadcasts containing the new
style or direct fallback fields. Use default styles and omit the direct fallback
during a rollback window where old Admin must read those drafts. If the
fields are already persisted, restore Admin access with a forward upgrade.
The v1.2.4 renderer can read direct emoji markers in saved welcome messages. Its
editor refuses a new save containing them, so use a forward upgrade to edit those
messages with direct emoji.
The additive columns preserve v1.2.4 writes for regular articles. During a rollback,
pause edits, enablement and publication for imported articles and replacement
drafts. The database rejects older commands that would bypass their restrictions.
Resume their review and publication after returning to the newer version. Keep both
HTTPS health checks in the rollback verification.

The [Mini App redesign](roadmap/mini-app-redesign.md) and
[digital-products commerce](roadmap/digital-products.md) remain roadmap items.
