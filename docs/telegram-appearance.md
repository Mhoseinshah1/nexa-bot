# Telegram appearance

The Web Admin uses the existing tenant settings, permissions, audit trail and revision
history for Telegram appearance. Preview labels and icons approximate the Telegram client.
Use **ظاهر ربات** to verify text and keyboard eligibility for each bot. The test goes to the
signed-in administrator’s linked Telegram chat through the selected bot.

## Editing

- **دکمه‌های ربات** holds the reply-menu draft, layout history and inline registry. Set a
  direct icon with a Telegram ID and an ordinary emoji, or use a built-in button’s semantic
  appearance slot. Paste expressions such as
  `![👋](tg://emoji?id=5343984088493599366)` or choose a saved library emoji. Saving a menu
  draft and publishing its keyboard are separate actions.
- Inline buttons can inherit configured appearance, hide the premium icon, or specify an
  independent icon and fallback. These options preserve callback payloads, links, copy values
  and data-driven text. CAPTCHA answer buttons use their original answer values.
- Category appearance uses the existing category identity. For a decorative edge emoji, choose
  the exact character and its position, then compare both previews. The rendered label changes;
  the stored category name and its associations are preserved.
- The payment method page edits each provider and wallet independently. The payment list
  previews a blue/green preset in configured gateway order with the wallet first. Existing
  styles are preserved by default. Applying the preset updates only button style fields.
- The **متن‌های ربات** editor accepts direct markers in eligible messages and captions.
  Existing semantic markers such as `{icon:payment}` remain supported. Runtime values passed
  through the template renderer cannot create custom emoji entities.
- The Appearance page can switch text and keyboards independently to ordinary mode.
  Saved IDs, styles and explicit hidden choices are retained. Across worker processes the
  appearance cache refreshes within 30 seconds; changes in the saving process apply on its
  next lookup. Bot eligibility still governs premium mode.

Historical reply labels are compared with the shipped defaults and recorded tenant revisions.
The history lookup uses up to eight recent revisions per built-in label and published layout,
and up to eight recent renames for each of the 128 most recently created custom buttons. Older
labels may require a fresh keyboard from `/start`. When older revisions can be missing and a
label otherwise matches, the route checks historical tenant ownership through indexed label
lookups. If old icon configurations are unavailable, it also rejects possible historical matches
that differ only by a decorative edge replacement. A recognized collision executes neither
action. Slash commands and inline callbacks are independent of these labels.

The two historical label lookup indexes build concurrently during migration. The template index
predicate names the registered main-menu labels. When that registry changes, update the index
name and definition together so installations rebuild the predicate for the new keys.

## Library, bulk changes and backups

Keep IDs as decimal strings. The library stores up to 500 unique IDs. It accepts a pasted list
of Telegram expressions or a JSON document with `format: "nexa.emoji-library"`,
`version: 1` and an `entries` array. Each entry has `id`, `name` and `fallback`, with optional
`category` and `tags`. Batch imports preserve existing entries with the same ID. Removing a
library entry preserves IDs already configured in buttons and messages. Open **کاربردهای ایموجی
انتخاب‌شده** to check visible slots, menu heads, settings and messages. Use the bot eligibility
panel to verify IDs with Telegram. Searching the picker makes no sticker requests.
Loading thumbnails requests up to eight visible IDs. The server allows two concurrent
batches and caches up to 64 thumbnails for five minutes. Standalone library imports accept
up to 1 MiB. Portable files reject recognizable links and credentials in library metadata.

The bulk editor previews exact changes for selected items. Choose an exact edge emoji to
remove it from a supported label in premium mode. Inspect both previews and confirm the selected
changes. Items sharing the same settings row are committed together against its reviewed
version. Message changes retain individual template versions and revisions. Use the results
to retry a failed write or refresh the preview after a concurrent edit. Dynamic Telegram
labels are identified as samples. The missing-ID filter
uses the latest explicit Telegram lookup performed on the Appearance page.

The appearance backup format is `format: "nexa.appearance"`, `version: 1`. It includes an
allowlisted `settings` object, `slots`, an optional `main` layout and `messages`. Message items
store a template key, the SHA-256 of the UTF-8 marker-free body and marker positions measured in
UTF-16 code units. Export excludes message bodies, custom actions, credentials and customer
records. A body with a different fingerprint requires review in the template editor.

Appearance backups have a 4 MiB UTF-8 limit at both export and import. A bulk-inserted
leading separator or a supported edge-emoji replacement can be restored against a matching
plain body using its exact fingerprint. Restore previews bind stable menu references and category IDs
against the current tenant. Missing references, edited base text, invalid settings and existing
unpublished menu drafts require review. Selected changes pass through the same save endpoints
used by the individual editors. Main-menu changes save a draft with a separate publication step.
Keep appearance backups private because operator-authored library labels may contain internal
terminology.

## Upgrade and rollback

Phase 2 builds three indexes concurrently during migration. Two support historical reply labels,
and one supports saved broadcast draft usage. Existing layouts, settings, templates and drafts
retain their current behavior until the newer fields are used. Standard deployment and database backup
procedures still apply. Verify a welcome message, a wallet button, a catalog category and a
custom-menu route through an eligible and an ineligible bot.

When temporarily rolling back to v1.3.2, a published menu snapshot with direct icon fields is
unreadable to that version. It uses the legacy `bot.main_menu` projection, where styles and
custom rows are unavailable. Older releases also cannot parse library entries carrying category
or tag metadata, or more than 100 entries, and may show their default empty library. Preserve the newer settings and
revisions during rollback. Rolling forward restores their use. If the older version must keep
the explicit menu, publish a compatible layout without the new fields before rolling back and
retain a Phase 2 appearance export for forward recovery.

## Find usages and test a draft

Open **کاربردهای ایموجی انتخاب‌شده** to find the individual slot, draft or published menu
button, inline button, payment method, category, template, or saved broadcast text,
caption or button. Links open the relevant editor or the published menu view. Broadcasts
require both appearance and broadcast read access. Browse the next page even when the
current one has no matches. Each request examines at most 81 draft rows through a
tenant-and-ID partial index. It reads no audience, recipient, media or customer records.

In the bulk editor, choose up to 60 targets. Assign a shared emoji or give each target
its own ID and fallback. Paste up to 500 Telegram emoji expressions and select one for
each target. Each button can keep its current style or use a Telegram-native style.
Review both rendering modes and confirm the batch. A target that changes two settings
shows each result. A concurrent change can reject one setting even after another has
committed. Review the refreshed settings before retrying a conflict.

Use **آزمون این پیش‌نمایش در تلگرام** in the menu builder, the template editor or a reviewed
bulk target. Choose an active bot of the current tenant. The API resolves your linked
administrator chat, uses synthetic placeholder values and leaves drafts and live
appearance unchanged. A caption uses a synthetic text attachment. Inline test buttons
copy a fixed test label. Native reply buttons must send text back to Telegram, so a
reserved test command makes these taps inert. Use /start to bring back the normal reply
keyboard. The bot applies its independently verified text and keyboard capabilities.
A button or text icon Telegram explicitly refuses can be retried once with ordinary
glyphs. A timeout is reported as uncertain. Telegram clients control the final layout,
animation and available styles.

All three nonunique indexes can remain in place during rollback.
The selected payment method IDs and styles keep their existing storage format. Its new ordinary
fallback lives with Phase 2 appearance settings and applies only while the matching method
and ID are active. v1.3.2 still reads the payment IDs and styles on rollback.
