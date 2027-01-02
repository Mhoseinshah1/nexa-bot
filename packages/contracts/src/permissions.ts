/**
 * The permission catalog.
 *
 * Permissions are global and frozen: they are a contract, not tenant data.
 * Roles are tenant-scoped, mutable presets over this catalog — never an enum.
 *
 * The legacy system has four Telegram roles and seven Web roles for the same
 * column, similar names denoting different powers, no way to change a role at
 * all, and no audit of privilege changes. Every one of those follows from
 * modelling a role as an enum instead of as a composition of permissions.
 *
 * Phase 0 ships the catalog and the guard. Enforcement against real admins is
 * Phase 1; there is no authentication yet, by design.
 */

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/**
 * One catalogue entry. Generic so that the catalogue below keeps every key as a
 * LITERAL: `PermissionKey` is the union of those literals, not `string`.
 *
 * It used to be `string`. The helper returned a `PermissionDefinition` whose `key`
 * was `string`, so `as const satisfies` had nothing literal left to keep, and every
 * `Record<PermissionKey, …>` downstream — the Web Admin's Persian labels among them —
 * was a `Record<string, …>` that enforced nothing. Sixteen permissions reached the
 * contract without a label and only a rendering test noticed. With the literal union a
 * missing label, a misspelt guard key or a dependency naming a key that does not exist
 * is a compile error (`tests/web/permission-catalogue.typecheck.ts` pins that).
 */
export interface PermissionDefinition<K extends string = string, R extends string = string> {
  readonly key: K;
  /** The key's first segment: the permission's domain, which the role matrix groups by. */
  readonly resource: R;
  readonly action: string;
  readonly description: string;
  readonly riskLevel: RiskLevel;
}

/** The domain of a key: everything before its first dot. */
export type PermissionResourceOf<K extends string> = K extends `${infer R}.${string}` ? R : never;

/*
 * `const K` keeps the literal; the template-literal bound refuses a key with no
 * `resource.action` shape at compile time, which the unit test also asserts at run time.
 */
function p<const K extends `${string}.${string}`>(
  key: K,
  description: string,
  riskLevel: RiskLevel = 'MEDIUM',
): PermissionDefinition<K, PermissionResourceOf<K>> {
  const [resource = '', ...rest] = key.split('.');
  return {
    key,
    resource: resource as PermissionResourceOf<K>,
    action: rest.join('.'),
    description,
    riskLevel,
  };
}

/**
 * Keys are `resource.action[.qualifier]`, lowercase, dot-separated.
 *
 * Deliberately separate keys exist where the blast radius differs: crediting a
 * wallet is not the same permission as crediting a large amount, and viewing a
 * report is not the same as viewing personal data inside it.
 */
export const PERMISSIONS = [
  // Users
  p('users.view', 'View customer accounts', 'LOW'),
  p('users.search', 'Search customers', 'LOW'),
  /*
   * DECLARED AND CHARGED BY NOTHING, and that is the product's answer rather
   * than an unfinished feature.
   *
   * Every attribute a customer has — username, first name, last name, language
   * — arrives FROM Telegram on the inbound update and is overwritten by the
   * next one (`drizzle-customer.repository.ts`, the `DO UPDATE` set). An
   * operator edit would therefore survive until that customer next opened the
   * bot, which is worse than no edit at all: it looks like a correction and
   * silently is not.
   *
   * What an operator can actually change about a customer is their STATUS, and
   * that is `users.block`. The key stays declared and seeded because removing a
   * permission strands the role rows that grant it; what it must not acquire is
   * a surface that pretends to work. See `docs/wp2-customer-audit.md`.
   *
   * Customer 360 added controls an operator CAN change — an exemption, a verified phone, a
   * location override, a notification preference — and each took its own key below rather
   * than this one, because nothing on Telegram overwrites them and their risks differ.
   */
  p('users.edit', 'Edit customer attributes'),
  p('users.block', 'Block or unblock a customer', 'HIGH'),
  /*
   * A customer's trial limit override (ADR-0015, `docs/wp6-audit.md` B2).
   *
   * Its own key rather than `users.edit`, because that one is uncharged with a reason
   * that does not apply here: a customer's name comes from Telegram and is overwritten
   * on the next update, while a trial limit is a decision the installation makes and
   * nothing overwrites. Reusing the key would hand it an argument it was never given.
   *
   * HIGH, not CRITICAL: an override grants free service, bounded by `TRIAL_LIMIT_MAX`
   * per customer, and moves no money. The TENANT-WIDE reset is `settings.destructive`.
   */
  p('users.trial.edit', "Set or remove a customer's trial limit override", 'HIGH'),
  /*
   * Customer 360 (`docs/customer-account-transfer-audit.md`, spec §11.4–11.5). Each control
   * is a decision the INSTALLATION makes about a customer, which nothing on Telegram
   * overwrites — so none of them is `users.edit`, whose docblock above explains why that key
   * stays uncharged. One key per control, because the blast radii differ:
   *
   * - the channel-membership exemption lets one customer past a gate the tenant made
   *   mandatory for everybody (HIGH);
   * - a phone verification is an operator vouching for a number they checked out of band;
   * - a location-change override replaces the configured cooldown and rolling limit for one
   *   customer's services (HIGH, like the trial override it mirrors);
   * - the notification switch is the promotional opt-out, set on the customer's behalf;
   * - the account transfer moves every movable service and the whole wallet balance from
   *   one Telegram identity to another (CRITICAL: it moves money and ownership at once).
   */
  p(
    'users.channel_membership.exempt',
    'Exempt a customer from mandatory channel membership',
    'HIGH',
  ),
  /*
   * NEXA v095 PR-4 D: exempt one customer from phone verification — the bot-wide
   * phone_verification gate AND every payment route's verified-phone rule (owner decision).
   * HIGH like the channel exemption it is modelled on: it lets one customer past a gate the
   * tenant made mandatory for everybody, and past a payment route's own condition.
   */
  p(
    'users.phone_verification.exempt',
    'Exempt a customer from phone verification (the bot gate and every route rule)',
    'HIGH',
  ),
  p('users.phone.verify', "Record or revoke a customer's manually verified phone number"),
  p('users.location.edit', "Set or remove a customer's location-change limit override", 'HIGH'),
  p('users.notifications.edit', "Change a customer's promotional notification preference"),
  /*
   * R10 D3: a customer's personal discount percent (0–100), applied by the pricing boundary
   * to their purchases and renewals while `personal_discount` is on.
   *
   * Its own key, on the rule above — one key per control, because the blast radii differ —
   * and this one's is MONEY: every other Customer 360 control changes a gate or a
   * preference, this one lowers what a customer pays on every order until it is changed
   * back. Not `catalog.discounts.edit` either: that key writes tenant-wide rules with a
   * window, limits and a place in the trace, and a role that may run a campaign is not
   * thereby a role that may give one customer a standing percentage off. HIGH, like the
   * discount-rule key. Seeded on the owner role only (every key); an owner grants it to
   * another role deliberately.
   */
  p('users.discount.edit', "Set or remove a customer's personal discount percent", 'HIGH'),
  p('users.transfer', "Transfer a customer's account to another Telegram identity", 'CRITICAL'),
  /*
   * Phase A2 (`docs/direct-message-audit.md`): one operator-written message to ONE customer,
   * from Customer 360. Independent of `broadcasts.send` on purpose — a role that may answer a
   * customer need not be a role that may write to thousands — and of `tickets.reply`, which
   * answers inside a conversation the customer opened. The history is its own read: what
   * support wrote to a customer is not implied by being able to read the customer.
   */
  p('users.message.send', 'Send a direct message to one customer'),
  p('users.message.view', 'View the direct messages sent to a customer'),
  /*
   * Customer notes and tags (program §8, `docs/customer-notes-tags.md`). Operator-only CRM
   * metadata, read and written apart:
   *
   * - `users.notes.view` reads the internal notes. MEDIUM, not LOW, deliberately: a note is
   *   what one operator tells the next about a customer — a dispute, a suspicion, a promise
   *   made on the phone — and `observer` (every LOW key) is a role for watching the
   *   installation, not for reading what was written about the people it serves.
   * - `users.notes.write` appends one. Notes are append-only, so there is no edit or delete key.
   * - `users.tags.assign` puts a tag on a customer or takes it off.
   * - `users.tags.manage` defines the tenant's catalogue: create, rename, recolour, archive.
   *
   * READING a customer's tags, and filtering the customer list by one, is `users.view`: a
   * tag is a label on the row an operator is already allowed to read, like its status.
   */
  p('users.notes.view', "Read the operators' internal notes on a customer"),
  p('users.notes.write', 'Add an internal note to a customer'),
  p('users.tags.assign', 'Assign or remove a tag on a customer'),
  p('users.tags.manage', "Create, rename, recolour or archive the tenant's customer tags"),
  /*
   * Phase 7, both of them, and neither is charged by anything here. There is no
   * tier column, no tier type and no tier surface; there is no mass tool at all.
   * `CLAUDE.md` forbids building either without an explicit instruction, and the
   * research calls the mass credit "the single most dangerous control found
   * anywhere in MirzaBot" — no preview, no affected count, no confirmation, no
   * undo. If it is ever built it needs the ADR-0010 shape.
   *
   * Round N built the mass credit with that shape (`bulk-operations.ts`): `users.wallet.mass`
   * is charged by it now. `users.tier.change` is still charged by nothing.
   */
  p('users.tier.change', 'Change a customer tier', 'HIGH'),
  p('users.wallet.credit', 'Credit a customer wallet', 'HIGH'),
  p('users.wallet.credit.large', 'Credit a wallet above the large-amount threshold', 'CRITICAL'),
  p('users.wallet.debit', 'Debit a customer wallet', 'CRITICAL'),
  p('users.wallet.mass', 'Run a mass wallet operation', 'CRITICAL'),

  /*
   * Phase E3 (`docs/incidents.md`). Reading incidents is how anyone on call learns what is
   * going on; managing one records and runs it, and its EFFECTS are still charged their own
   * module's key (`panels.drain`, `catalog.edit`, `payments.gateways.edit`) — so holding
   * this key alone switches nothing off. Telling customers is a separate, louder decision.
   */
  p('incidents.view', 'View incidents and maintenance windows', 'LOW'),
  p('incidents.manage', 'Create, start, edit and resolve incidents and maintenance', 'HIGH'),
  p('incidents.notify', 'Send an incident notice to the affected customers', 'HIGH'),

  // Orders
  p('orders.view', 'View orders', 'LOW'),
  p('orders.cancel', 'Cancel an order', 'HIGH'),
  p('orders.manual.create', 'Create a manual order', 'HIGH'),

  // Payments, receipts, refunds — four separate concepts, four separate keys
  p('payments.view', 'View payments', 'LOW'),
  p('payments.retry', 'Retry a payment settlement'),
  /*
   * Resolving a gateway payment whose outcome is UNKNOWN (`docs/tonpays-telegram-gateway-audit.md`
   * §9.6.4, OQ-TPTG-19): confirm it, fail it, or ask the provider again, each re-decided on
   * the server from the provider's RECORDED inquiry, never from the operator's recollection.
   * Its own key rather than `payments.retry`, which names a different act and has no reader.
   * HIGH: a confirmation settles an order or credits a wallet through the one settlement path.
   */
  p('payments.reconcile', 'Resolve a gateway payment whose outcome is unknown', 'HIGH'),
  /*
   * The destination money arrives at, as its own pair rather than `settings.*`.
   *
   * Reuse was the first idea and it is wrong in both directions. `settings.edit` is
   * CRITICAL and owner-only, so reusing it would mean a finance operator cannot change
   * the card number customers are transferring to — a catalogue promising something the
   * seeded role cannot do, which is the defect migration 0055 exists to repair. And
   * `settings.view` is held by roles with no financial business, so reusing it would
   * widen who reads the destination at the same time.
   *
   * EDIT is CRITICAL and not HIGH. What it changes is where a customer's money goes, and
   * the blast radius of a wrong value is every transfer made until somebody notices —
   * the same reason `users.wallet.debit` sits there.
   */
  p('payments.accounts.view', 'View the configured manual-transfer accounts', 'LOW'),
  p('payments.accounts.edit', 'Add, edit, enable or disable a manual-transfer account', 'CRITICAL'),
  /*
   * The payment ROUTES, as their own pair rather than reusing the accounts pair.
   *
   * They are adjacent and they are not the same authority. `payments.accounts.edit`
   * changes where money goes; this changes WHETHER a route is offered, to whom, and
   * within what bounds — and the two have different blast radii in different directions.
   * A wrong account number misdirects transfers that are made; a wrong eligibility
   * threshold silently stops them being made at all, which nobody notices because
   * nothing fails.
   *
   * EDIT is HIGH rather than CRITICAL, and that is the one place these differ from the
   * accounts pair. Nothing here can send a customer's money somewhere else: the worst a
   * wrong value does is refuse a payment that should have been accepted, which is
   * recoverable by fixing the value. `payments.accounts.edit` is CRITICAL precisely
   * because its worst case is not.
   */
  p('payments.gateways.view', 'View the configured payment routes', 'LOW'),
  p('payments.gateways.edit', 'Configure, enable, disable or reorder a payment route', 'HIGH'),
  p('receipts.view', 'View submitted receipts', 'LOW'),
  p('receipts.review', 'Approve or reject a receipt', 'HIGH'),
  p('refunds.view', 'View refunds', 'LOW'),
  p('refunds.issue', 'Issue a refund', 'CRITICAL'),

  // Digital payment authority is delegated separately from the legacy VPN roles.
  p('digital.payment_settings.view', 'View digital payment route settings and eligibility', 'LOW'),
  p(
    'digital.payment_settings.edit',
    'Manage digital payment activation and eligibility settings',
    'HIGH',
  ),
  p('digital.payments.view', 'View digital payment records', 'LOW'),
  p('digital.receipts.view', 'View digital payment receipt metadata', 'LOW'),
  p('digital.refunds.manage', 'Plan and dispatch authorized digital refunds', 'CRITICAL'),
  p(
    'digital.fulfillment.manage',
    'Claim and execute authorized manual digital fulfillment work',
    'CRITICAL',
  ),
  p(
    'digital.reconcile',
    'Reconcile uncertain digital financial or fulfillment outcomes',
    'CRITICAL',
  ),

  // Services
  p('services.view', 'View provisioned services', 'LOW'),
  p('services.edit', 'Edit a service'),
  p('services.terminate', 'Terminate a service', 'HIGH'),
  /*
   * DECLARED, seeded to nothing, and charged by nothing — and now for a different reason
   * than before.
   *
   * Until Package F this key was uncharged because the product had no rule for a transfer:
   * what becomes of the order, the payment, the link the previous owner holds, the
   * capacity slot and the username reservation. The owner settled all of it (the post-WP20
   * brief, Package F; `docs/package-f-service-transfer-audit.md`):
   *
   *   - the ORDER and its PAYMENT stay the payer's, and so do the wallet entries, cashback,
   *     referral commission and every earlier renewal. History is not rewritten; only
   *     `services.customer_id` moves, through an append-only `service_ownership_transfers`
   *     row the database requires for the change.
   *   - the LINK is not rotated merely because ownership changed. The recipient may rotate
   *     it themselves.
   *   - the CAPACITY SLOT and the USERNAME RESERVATION are keyed to the order, which does
   *     not move, so neither changes.
   *
   * What is BUILT is the CUSTOMER's path: an owner hands their own service to another
   * customer from the bot, charged `maintenance.run` like every customer write through the
   * webhook's `SYSTEM_JOB`. This key is the OPERATOR's, and no operator route transfers a
   * service — none was asked for. So it stays declared and unserved.
   *
   * `web.services_transfer_absent` says so to an operator in words, rather than as a
   * disabled button — a disabled control claims "this exists and you lack permission",
   * which is a different and false statement. Do not wire this key to an endpoint to make
   * a permission matrix look complete: an operator transfer is its own product decision.
   */
  p('services.transfer', 'Transfer a service to another customer', 'HIGH'),

  // Catalog
  p('catalog.view', 'View products and categories', 'LOW'),
  p('catalog.edit', 'Create or edit products and categories'),
  p('digital.orders.view', 'View digital order and fulfillment status', 'LOW'),
  p('digital.catalog.view', 'View the digital catalogue and forms', 'LOW'),
  p('digital.catalog.edit', 'Edit the digital catalogue and forms'),
  p('catalog.pricing.edit', 'Edit pricing rules', 'HIGH'),
  p('catalog.discounts.edit', 'Create or edit discount codes', 'HIGH'),

  // Panels and providers
  p('panels.view', 'View provider panels', 'LOW'),
  p('panels.edit', 'Create or edit provider panels', 'HIGH'),
  p('panels.credentials.rotate', 'Rotate panel credentials', 'CRITICAL'),
  /*
   * Phase C2: drain a panel (no new allocations) or let it sell again. Its own key rather
   * than `panels.edit`, because it is the operational lever a technical operator pulls
   * during an incident — and `panels.edit` also reaches the address, the activation and
   * the cap. HIGH: it decides whether customers can buy on a machine. It touches no
   * existing service and no credential.
   */
  p('panels.drain', 'Drain a panel, or let it take new business again', 'HIGH'),
  /*
   * WP-A8: the read-only technical view of one panel — raw capability keys, the credential
   * shape, the stored activation and policy exactly as stored. For the owner debugging an
   * integration; normal operators read the same facts in Persian through `panels.view`.
   * HIGH because it is the one panel read that shows internal identifiers rather than
   * their meaning. No credential is reachable through it: the credential fields are
   * set-at timestamps, as on every other panel read. ADDITIVE to `panels.view`: the view
   * is a detail of a panel, so the endpoint charges both, and this key alone reaches
   * nothing.
   */
  p('panels.technical.view', "View a panel's raw technical configuration", 'HIGH'),

  // Referral (WP9). Read-only: there is no administrative write to an attribution or a
  // commission, because either would change who is owed money (`docs/wp9-referral-audit.md`
  // F10).
  p('referrals.view', 'View referral attributions and commissions', 'LOW'),

  // Resellers
  p('resellers.view', 'View resellers', 'LOW'),
  p('resellers.edit', 'Edit reseller entitlements', 'HIGH'),

  // Settings
  p('settings.view', 'View settings and their resolved values', 'LOW'),
  p('settings.edit', 'Change settings'),
  /*
   * Bulk mutations that follow ADR-0010: dry run, counted preview, confirmation, audited
   * execution, recorded result. Charged by nothing until WP6-B; the first is the global
   * trial reset (`docs/wp6-audit.md` B3). Seeded to `owner` alone.
   *
   * The second is replacing a bot instance's token (WP13, `docs/wp13-bots-management-audit.md`
   * D4). Not a bulk mutation, and charged here anyway because it is the bot's counterpart of
   * the CRITICAL `panels.credentials.rotate` — a credential write kept apart from the edit
   * permission — and this key is the CRITICAL, owner-only one that exists without a backfill.
   */
  p('settings.destructive', 'Run destructive maintenance settings', 'CRITICAL'),

  /*
   * Phase 6A PR-3 (D1): the creator panel, «میزبانی‌ها» — create, suspend, activate, delete,
   * purge and expire the installation's hosted bots, and edit their capacity limits. CRITICAL
   * and seeded to `owner` only (every tenant's owner holds ALL keys, a hosted bot's owner
   * included): the service ALSO requires the installation tenant's scope and the system
   * owner role, so a hosted bot's own owner holding this key in their tenant reaches nothing.
   */
  p('hosting.manage', 'Manage the installation’s hosted bots (creator panel)', 'CRITICAL'),

  /*
   * Phase 6B PR-3 (ADR-0039, the open data export): «خروجی داده» — request and download a ZIP of
   * CSV files holding the tenant's own customers, wallets and ledger, orders, services,
   * payments, products, resellers, tickets and messages. CRITICAL because the file is the
   * tenant's whole customer base in plain text, the artifact `backup.download` is the
   * encrypted twin of; seeded to `owner` alone (a backfill migration reaches the owner roles
   * that already exist). A hosted bot's owner holds it in their own tenant; the installation
   * owner reaches a hosted bot's export from «میزبانی‌ها» with `hosting.manage` and a fresh
   * code instead, so the key is not drawn in the installation's own Web Admin.
   */
  p(
    'data.export',
    'Request and download the tenant’s data export (CSV files in a ZIP)',
    'CRITICAL',
  ),

  // Customer-facing text
  //
  // Separate from `settings.*` because the blast radii are not comparable: a
  // setting changes how the installation behaves for its operators, while a
  // template changes the words sent to every customer of the tenant. Separating
  // them also lets a role edit copy while holding no configuration access at
  // all. See docs/adr/0016-template-defaults-and-overrides.md, which also
  // records how to reverse this if the split turns out not to earn its keep.
  p('templates.view', 'View message templates and their overrides', 'LOW'),
  p('templates.edit', 'Change or revert a message template', 'HIGH'),

  /*
   * Client apps and connection guides (WP-A10), as their own pair rather than
   * `templates.*` or `settings.*`.
   *
   * What an entry holds is a DOWNLOAD LINK every customer of the tenant is told to open,
   * which is neither a setting about how the installation behaves nor the wording of a
   * message: a wrong one sends customers to somebody else's binary. EDIT is HIGH for that
   * reason, level with `templates.edit` — the same audience, and a worse worst case than a
   * typo. VIEW is LOW and read-only.
   */
  p('client_apps.view', 'View the client apps and connection guides offered to customers', 'LOW'),
  p('client_apps.edit', 'Add, edit, enable, disable or remove a client app entry', 'HIGH'),

  // Administration
  p('admins.view', 'View administrators', 'LOW'),
  p('admins.edit', 'Create, suspend or revoke administrators', 'CRITICAL'),
  p('admins.permissions.edit', 'Grant or deny individual permissions', 'CRITICAL'),

  // Broadcasts
  p('broadcasts.send', 'Send a broadcast to customers', 'HIGH'),
  /*
   * Round N (B1): reading the broadcasts, their frozen audiences and their delivery reports.
   * LOW: it changes nothing, and it is what `broadcasts.send` is exercised FROM
   * (`PERMISSION_REQUIRES`).
   */
  p('broadcasts.view', 'View broadcasts and their delivery reports', 'LOW'),

  /*
   * Round N (B2): safe mass actions. `users.wallet.mass` above is the wallet half and is
   * finally charged; the service half is its own key, CRITICAL like it: a mass grant gives
   * free service to every eligible account in an audience through real provider writes.
   * Both are exercised from the bulk-operation history, which `bulk_operations.view` reads.
   */
  p('services.mass.grant', 'Run a mass traffic or time grant on existing services', 'CRITICAL'),
  /*
   * Program §13 (the Service Operations Center). `services.grant` gives ONE service free
   * traffic or time — free service, so HIGH and the owner's, beside `services.terminate`.
   * `services.mass.status` suspends or resumes many services through the mass-operation
   * lane; it is charged TOGETHER with `services.edit`, so it never lets anybody do in
   * bulk what they could not do to one service.
   */
  p('services.grant', 'Give one service free traffic or time', 'HIGH'),
  p('services.mass.status', 'Suspend or resume many services at once', 'HIGH'),
  p('bulk_operations.view', 'View mass operations and their per-item results', 'LOW'),

  /*
   * Support tickets (WP-A7, `docs/wp-a7-tickets-audit.md`). Five keys, because reading a
   * conversation, speaking in it, deciding who owns it, closing it and editing the
   * categories customers choose from are five different authorities. Each action requires
   * `tickets.view` (`PERMISSION_REQUIRES`): acting on a ticket nobody can open is unusable.
   * MEDIUM, none higher: nothing here moves money or touches a provider.
   */
  p('tickets.view', 'View support tickets and their conversations', 'LOW'),
  p('tickets.reply', 'Reply to a support ticket'),
  p('tickets.assign', 'Assign a support ticket, set its priority and link its context'),
  p('tickets.close', "Change a support ticket's status: close, reopen or mark it waiting"),
  p('tickets.categories.edit', 'Create or edit support ticket categories'),

  /*
   * TB2 — Telegram Business conversations (ADR-0033, `docs/support-agent/tb0-audit.md` §7).
   * Two keys of the seven TB0 planned; the AI keys arrive with the packages that use them.
   * Reading the owner's business chats, and speaking in them AS THE OWNER'S ACCOUNT — which
   * includes taking a conversation from the AI and handing it back — are different
   * authorities. MEDIUM: nothing here moves money, but a reply is the owner's voice.
   */
  p('business_chats.view', 'View Telegram Business conversations and connections', 'LOW'),
  p(
    'business_chats.reply',
    'Reply as the Telegram Business account, take a conversation over or return it to the AI',
  ),

  /*
   * TB4 — the support AI (ADR-0034 §8). Configuring a provider stores a third party's key and
   * spends money: HIGH. Letting the AI answer customers on its own is the owner's call alone:
   * CRITICAL, granted to no role but `owner`, and it requires `configure`. Leaving
   * `AUTO_REPLY_SAFE` needs only `configure` — turning safety on is never harder than turning
   * it off. Usage and cost are read under `configure` (`tb0-audit.md` §7).
   */
  p(
    'support_ai.configure',
    'Configure the support AI: mode (except entering automatic replies), providers, keys, limits; view usage and cost',
    'HIGH',
  ),
  p('support_ai.auto_reply', 'Allow the support AI to answer customers automatically', 'CRITICAL'),
  // TB5: asking the AI for a draft spends provider budget; sending it stays `business_chats.reply`.
  p(
    'support_ai.assist',
    'Ask the support AI for a summary and a suggested reply in a business conversation',
  ),

  /*
   * TB8 — support knowledge and controlled learning (ADR-0035). Reading the knowledge base
   * and the candidate queue is LOW. Proposing one of your own replies as a lesson creates a
   * CANDIDATE, never knowledge, and spends provider budget: MEDIUM. Reviewing — approving,
   * editing then approving, rejecting, and every edit of an article — publishes text the
   * support agent (and AUTO_REPLY_SAFE) repeats to every customer: HIGH, owner only by
   * default, as publishing the terms is.
   */
  p('support_knowledge.view', 'View the support knowledge base and the learning candidates', 'LOW'),
  p(
    'support_knowledge.propose',
    'Propose a reply from a business conversation as a support knowledge candidate',
  ),
  p(
    'support_knowledge.review',
    'Approve, edit or reject learning candidates and edit, publish or retire support knowledge',
    'HIGH',
  ),

  /*
   * Conversational support operations. A temporary instruction changes what customers are
   * told while an incident or a date lasts; a permanent rule outlives both, so approving one
   * is separate and granted to no preset role but `owner`. RickPanel support reads and
   * answers tickets on a remote panel under the operator's own account. An emergency
   * recharge spends a customer's one-time grant.
   */
  p('support_instructions.view', 'View the support instructions and target aliases', 'LOW'),
  p(
    'support_instructions.manage',
    'Create and withdraw temporary support instructions and target aliases',
    'HIGH',
  ),
  p(
    'support_instructions.approve_permanent',
    'Approve a support instruction that has no end',
    'HIGH',
  ),
  p(
    'rickpanel_support.configure',
    'Configure RickPanel ticket synchronisation, replies, connection words and emergency recharge',
    'HIGH',
  ),
  p(
    'services.emergency_recharge',
    "Use a customer's one-time emergency recharge on a verified service",
    'HIGH',
  ),

  /*
   * Campaigns (round N, C1, `docs/round-n-campaigns-audit.md` D10). A campaign composes
   * engines that already have their own permissions, and MANAGE is charged together with
   * each of those — a campaign is never a way to do what its operator could not do
   * directly. MANAGE is HIGH because scheduling one publishes discount and cashback rules
   * and starts sends and credits; VIEW is LOW and read-only.
   */
  p('campaigns.view', 'View campaigns, their preview and their results', 'LOW'),
  p('campaigns.manage', 'Create, schedule, pause, resume or cancel a campaign', 'HIGH'),

  // Inventory counts are a tenant's commercial data. Intake adds custody over redeemable stock.
  p('digital.inventory.view', 'View digital inventory stock counts', 'MEDIUM'),
  p('digital.inventory.ingest', 'Preview and intake digital inventory stock', 'HIGH'),

  /*
   * R10 D4, gift cards (wallet top-up codes). Four keys, because the blast radii differ:
   * VIEW reads the batches, their face value and how many codes were redeemed — MEDIUM, so
   * the read-only `observer` (every LOW key) is not handed the tenant's outstanding gift-card
   * liability by default. CREATE mints codes that each credit a wallet when redeemed: it
   * creates a liability of amount × count in one act, so it is CRITICAL like a large wallet
   * credit. EXPORT hands out the plaintext codes — bearer instruments worth money — and is
   * CRITICAL for the reason `backup.download` is. DISABLE only stops unredeemed codes (no
   * money moves back or forth), HIGH. All three writes require VIEW (`PERMISSION_REQUIRES`).
   */
  p('gift_cards.view', 'View gift card batches and their redemption counts'),
  p('gift_cards.create', 'Create a batch of gift cards (wallet top-up codes)', 'CRITICAL'),
  p('gift_cards.export', 'Download the codes of a gift card batch', 'CRITICAL'),
  p('gift_cards.disable', 'Disable the unredeemed codes of a gift card batch', 'HIGH'),

  /*
   * Terms and rules (program §6, `docs/terms-audit.md`). VIEW reads the versions, the
   * history and the acceptance statistics. EDIT writes the draft, which no customer sees.
   * PUBLISH is its own HIGH key: publishing makes a new version the one every customer is
   * asked to accept, and while enforcement is on it stops every customer who has not, at
   * once. Turning enforcement on or off is the feature flag, under `settings.edit`.
   */
  p('terms.view', 'View the terms and rules, their history and acceptance statistics', 'LOW'),
  p('terms.edit', 'Create or edit the draft of the terms and rules'),
  p('terms.publish', 'Publish the draft as the current terms and rules', 'HIGH'),

  // Reporting and logs
  p('reports.view', 'View reports', 'LOW'),
  p('reports.pii.view', 'View personal data inside reports', 'HIGH'),
  p('reports.export', 'Export report data'),
  p('audit.view', 'View the audit log', 'LOW'),
  /*
   * Phase D1 (`docs/audit-log.md`): taking the audit trail OFF the installation as a file. HIGH,
   * not LOW like reading it: a file outlives the session that produced it and is the shape in
   * which an audit trail leaves the people trusted with it. Requires `audit.view`
   * (`PERMISSION_REQUIRES`) — an export is the filtered list an operator can already see.
   */
  p('audit.export', 'Export the audit log as a file', 'HIGH'),
  p('opslog.view', 'View operational events', 'LOW'),

  // Backup and disaster recovery
  //
  // Four keys, at four risk levels, because the blast radii are not comparable
  // and a single `backup.*` permission would make the most dangerous operation
  // in the product reachable by anybody allowed to look at a list.
  //
  // `backup.download` is CRITICAL and not MEDIUM. The artifact is the whole
  // database — every tenant, every admin hash, every encrypted panel
  // credential — and it is encrypted under a KEK the installation holds, which
  // protects it at rest and not at all from somebody this permission hands it
  // to. Reading the backup LIST is an operational need; walking out with the
  // database is not the same act.
  //
  // `recovery.restore` is CRITICAL and covers the whole destructive chain: it is
  // what a typed confirmation is additionally required on top of, never
  // instead of. It does NOT cover upload-and-verify, which is deliberately
  // reachable with `backup.view` — proving an archive is sound changes nothing
  // about the installation, and an operator who cannot check their backups
  // without holding the power to overwrite production will not check them.
  p('backup.view', 'View backup history and recovery operations', 'LOW'),
  p('backup.run', 'Take a backup now', 'HIGH'),
  p('backup.download', 'Download an encrypted backup archive', 'CRITICAL'),
  p('recovery.restore', 'Restore this installation from a backup', 'CRITICAL'),

  /*
   * Mirza migration PR2 — the legacy product review (`docs/legacy-product-review-design.md`
   * §6). A review row is a legacy `product` row read into NEXA for an operator to decide on:
   * its raw facts, its historical price and its live-invoice count. It carries no Telegram
   * id, username or balance — but it is business data the legacy owner priced, and nothing
   * migration-only is handed to the read-only `observer` role by accident: VIEW is MEDIUM,
   * not LOW, so it is never auto-granted with every LOW key.
   *
   * DECIDE is HIGH: an approval is what `products-export` hands the importer's panel map,
   * and an approved code adopts legacy services as the product it names. Approving AS NEW
   * additionally needs `catalog.edit` — it creates a product (INACTIVE, HIDDEN, unpriced,
   * uncategorised, panel-less). Both owner-only by default.
   */
  p('legacy.products.view', 'View the legacy product review', 'MEDIUM'),
  p(
    'legacy.products.decide',
    'Approve, reject or reopen a legacy product review row (the mapping the importer is given)',
    'HIGH',
  ),
  /*
   * Mirza migration PR3 — the legacy invoice archive (`docs/legacy-migration/importer.md`
   * §Invoice archive). An archive row is one legacy `invoice` row kept as read-only history:
   * never an order, a payment, a ledger entry or revenue. Two keys, because the blast radius
   * differs:
   *
   * - VIEW (MEDIUM, never auto-granted to `observer` with the LOW keys) reads the archive
   *   with its personal cells REDACTED: the invoice id, status, panel and product codes,
   *   the historical price, the classification and the provenance.
   * - PII (HIGH) additionally reveals the legacy owner's Telegram id, the legacy account
   *   username, the referrer id and the free-text note, and is what a search BY those
   *   values needs. Each reveal and each such search is audited (names, never values).
   *
   * Owner-only by default. Neither is a SYSTEM_JOB permission; the CLI ingest stays on
   * maintenance.run.
   */
  p('legacy.invoices.view', 'View the legacy invoice archive (personal data redacted)', 'MEDIUM'),
  p(
    'legacy.invoices.pii.view',
    "View and search the legacy invoice archive's personal data (Telegram ids, usernames)",
    'HIGH',
  ),
  /*
   * Mirza migration PR4 — legacy wallet debts (owner decision 6, 2026-10-07). A negative
   * legacy `user.Balance` is no longer a ledger DEBIT: it is recorded as a debt beside the
   * ledger, the customer's NEXA balance starts at 0, and the debt is NEVER collected. A row
   * names the legacy user (a Telegram id) and an exact amount owed, so:
   *
   * - VIEW (MEDIUM, never auto-granted to `observer` with the LOW keys) lists the debts and
   *   their aggregate.
   * - DECIDE (HIGH) records the owner's per-customer decision: ACKNOWLEDGED, WAIVED, or back
   *   to PENDING_REVIEW. No decision moves money — collecting would need a new ledger reason
   *   and an explicit owner instruction, and neither exists.
   *
   * Owner-only by default. Neither is a SYSTEM_JOB permission; the importer records a debt
   * under maintenance.run, as it posts an opening.
   */
  p('legacy.debts.view', 'View the legacy wallet debts held for review', 'MEDIUM'),
  p(
    'legacy.debts.decide',
    'Record the owner decision on a legacy wallet debt (acknowledge, waive, reopen; never collects)',
    'HIGH',
  ),
  /*
   * Mirza migration PR5 — legacy service candidates (Area D; owner decision 8, 2026-10-07).
   * Every live legacy invoice the importer considered as a service gets exactly one
   * deterministic outcome; one that was not adopted stays archived history. A candidate names
   * a legacy invoice, a panel and product code, and the inventory evidence behind its outcome,
   * so:
   *
   * - VIEW (MEDIUM, never auto-granted to `observer` with the LOW keys) lists the candidates,
   *   their outcomes and evidence. Personal data (the legacy user id and username) is shown
   *   only to a holder of `legacy.invoices.pii.view` as well.
   * - DECIDE (HIGH) records the operator's review decision: ACKNOWLEDGE, KEEP_AS_HISTORY,
   *   reopen, or an explicit ADOPT approval — the only way an invoice with an empty
   *   `code_panel` may ever be adopted (owner decision 8). An approval is executed by the
   *   next import run, which re-runs every adoption check against the inventory it walks
   *   and adopts through the one P6 path. No provider write, ever.
   *
   * Owner-only by default. Neither is a SYSTEM_JOB permission; the importer records outcomes
   * and executes approvals under maintenance.run.
   */
  p(
    'legacy.services.view',
    'View the legacy service candidates and their adoption outcomes',
    'MEDIUM',
  ),
  p(
    'legacy.services.decide',
    'Review a legacy service candidate (acknowledge, keep as history, reopen, approve an adoption)',
    'HIGH',
  ),
  /*
   * Mirza migration PR6 — the final cutover approval (owner constraint 3; `docs/legacy-
   * migration/cutover-runbook.md` §Owner approval). An approval is the owner's record, in
   * the database, that ONE frozen legacy snapshot may be imported into this installation:
   * it names the v1 source fingerprint, the panel-map fingerprint, the inventory, products
   * and invoice-archive read-set fingerprints, the freeze proof file's SHA-256 and the final
   * dump's SHA-256. A production-like import refuses without one matching every value it is
   * given; any changed value voids it. A second kind, RERUN_OVER_PRIOR_IMPORT, is the
   * owner's explicit acknowledgement that a newer snapshot is imported over an earlier
   * import (SOURCE_SUPERSEDED otherwise).
   *
   * - VIEW (MEDIUM, never auto-granted to `observer` with the LOW keys) lists the approvals,
   *   their revocations and the recorded read sets they can bind to. Fingerprints and
   *   digests only — no legacy row.
   * - APPROVE (CRITICAL) records or revokes one. It is what lets real legacy money and
   *   accounts into the installation, the same blast radius as `recovery.restore`, so it is
   *   CRITICAL and owner-only. Made by the authenticated owner in the Web Admin — never by
   *   the CLI, whose SYSTEM_JOB actor could only TYPE a name — and read by the importer.
   *
   * Neither is a SYSTEM_JOB permission; the importer reads approvals under maintenance.run.
   */
  p(
    'legacy.cutover.view',
    'View the legacy cutover approvals and the read sets they bind',
    'MEDIUM',
  ),
  p(
    'legacy.cutover.approve',
    'Record or revoke the owner approval of a legacy import snapshot (the final cutover)',
    'CRITICAL',
  ),
  /*
   * Mirza `.nxpkg` importer — Fresh Migration (`docs/legacy-migration/nxpkg-importer.md`).
   *
   * - VIEW (MEDIUM) lists the package imports, their status and their reports. Counts,
   *   codes and digests — never the key, never package content beyond the report.
   * - MANAGE (HIGH) uploads a package, gives its key, binds its panels, records the
   *   ownership decisions file and requests a dry run. Nothing it does writes a customer,
   *   a balance or a service.
   * - APPLY (CRITICAL) approves ONE dry run's digest and starts the import that writes real
   *   legacy customers, opening balances and adoptions — the blast radius of
   *   `legacy.cutover.approve`, so CRITICAL and owner-only.
   * - HISTORY VIEW (MEDIUM) reads the archived Mirza history of a customer (Customer 360's
   *   read-only card). It is personal data, so never one of the LOW keys.
   *
   * None is a SYSTEM_JOB permission; the `migration` process role acts under maintenance.run.
   */
  p('legacy.migration.view', 'View the Mirza package imports and their reports', 'MEDIUM'),
  p(
    'legacy.migration.manage',
    'Upload a Mirza package, give its key, bind its panels and request a dry run',
    'HIGH',
  ),
  p(
    'legacy.migration.apply',
    'Approve a Mirza package dry run and start the import (writes legacy customers and balances)',
    'CRITICAL',
  ),
  p('legacy.history.view', "View a customer's archived Mirza history (read only)", 'MEDIUM'),

  // Platform
  p('tenant.cross_read', 'Read data across tenants', 'CRITICAL'),
  p('maintenance.run', 'Run maintenance operations', 'CRITICAL'),
] as const satisfies readonly PermissionDefinition[];

/** The literal union of every catalogued key. Never `string` — see `PermissionDefinition`. */
export type PermissionKey = (typeof PERMISSIONS)[number]['key'];

/** The literal union of every catalogued domain (a permission's `resource`). */
export type PermissionDomain = (typeof PERMISSIONS)[number]['resource'];

export const PERMISSION_KEYS: readonly PermissionKey[] = PERMISSIONS.map(
  (definition) => definition.key,
);

const PERMISSION_BY_KEY = new Map<string, PermissionDefinition<PermissionKey, PermissionDomain>>(
  PERMISSIONS.map((definition) => [definition.key, definition]),
);

export function permissionDefinition(
  key: PermissionKey,
): PermissionDefinition<PermissionKey, PermissionDomain> {
  const found = PERMISSION_BY_KEY.get(key);
  if (!found) {
    throw new Error(`Unknown permission key: ${key}. Permissions are a frozen contract.`);
  }
  return found;
}

/**
 * The boundary from `string` to `PermissionKey`. A key read from the database (a role's
 * grant, an override), from a request body or from an audit row is a `string` and stays
 * one until this says otherwise. A stored key the catalogue no longer names — nothing
 * has ever been removed, but a row is not a contract — is answered `false` and the
 * caller skips it: it confers nothing, and it must not take the admin surface down.
 */
export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_BY_KEY.has(value);
}

/**
 * Seeded role presets.
 *
 * These reproduce the operational shape the legacy Web Admin exposed, so day-one
 * operation feels familiar, while the model underneath is a composition of
 * permissions that can actually be edited, suspended and audited.
 */
export interface RoleSeed {
  readonly key: string;
  readonly name: string;
  readonly permissions: readonly PermissionKey[];
}

const ALL: readonly PermissionKey[] = PERMISSION_KEYS;
// Virtual Services permissions must be assigned explicitly outside the owner role.
const READ_ONLY: readonly PermissionKey[] = PERMISSIONS.filter(
  (d) => d.riskLevel === 'LOW' && d.resource !== 'digital',
).map((d) => d.key);

export const ROLE_SEEDS: readonly RoleSeed[] = [
  { key: 'owner', name: 'Owner', permissions: ALL },
  {
    key: 'operator',
    name: 'Operator',
    permissions: [
      'users.view',
      'users.search',
      'users.edit',
      'users.block',
      // A customer's trial allowance is a support question an operator answers daily.
      'users.trial.edit',
      /*
       * Customer 360 (§11.4): the per-customer controls an operator answers support
       * questions with. The account TRANSFER stays with the owner.
       */
      'users.channel_membership.exempt',
      // NEXA v095 PR-4 D: beside the channel exemption it is modelled on.
      'users.phone_verification.exempt',
      'users.phone.verify',
      'users.location.edit',
      'users.notifications.edit',
      // Phase A2: writing to one customer is the support conversation an operator holds.
      'users.message.send',
      'users.message.view',
      // Program §8: the notes and tags an operator keeps on the customers they support.
      'users.notes.view',
      'users.notes.write',
      'users.tags.assign',
      'users.tags.manage',
      'orders.view',
      'services.view',
      'services.edit',
      'catalog.view',
      'panels.view',
      'settings.view',
      'templates.view',
      'templates.edit',
      // WP-A10: the apps and guides customers are sent to are content the operator
      // already maintains beside the message templates.
      'client_apps.view',
      'client_apps.edit',
      // Read only, and that is a narrowing rather than a grant. Until Phase 5 an
      // operator COULD change the card number, by editing the template body it was
      // typed into; the destination is data now, and `templates.edit` no longer
      // reaches it. What is left is the question they actually need answered —
      // which account is a customer being told to pay.
      'payments.accounts.view',
      /*
       * Which routes are offered is the other half of the same question an operator
       * fields all day — "why can this customer not pay" — and the answer is usually
       * an eligibility threshold rather than a broken card. Read only: changing who may
       * pay how is Finance's.
       */
      'payments.gateways.view',
      'reports.view',
      'opslog.view',
      // Phase E3: the operator runs incidents and tells customers about them.
      'incidents.view',
      'incidents.manage',
      'incidents.notify',
      'support_instructions.view',
      'support_instructions.manage',
      'services.emergency_recharge',
      // Whether this installation's backups are working is an operational
      // question, and an operator who cannot see the answer is an operator who
      // finds out during a disaster. Viewing is LOW; nothing else here is.
      'backup.view',
      // WP-A7: the whole ticket desk, categories included.
      'tickets.view',
      'tickets.reply',
      'tickets.assign',
      'tickets.close',
      // TB2: the Telegram Business conversations the support account holds.
      'business_chats.view',
      'business_chats.reply',
      'support_ai.assist',
      // TB8: an operator proposes lessons and reads the queue; approving stays the owner's.
      'support_knowledge.view',
      'support_knowledge.propose',
      'tickets.categories.edit',
      // Program §6: an operator drafts the rules; PUBLISHING them stays the owner's.
      'terms.view',
      'terms.edit',
    ],
  },
  {
    key: 'finance',
    name: 'Finance',
    permissions: [
      'users.view',
      'users.search',
      'users.wallet.credit',
      'orders.view',
      'payments.view',
      'payments.retry',
      // A payment whose outcome is unknown is Finance's to reconcile against the provider.
      'payments.reconcile',
      'receipts.view',
      'receipts.review',
      'refunds.view',
      'refunds.issue',
      // Finance is the role that owns where money arrives. Without the edit key the
      // only account holder able to change a blocked card would be the owner.
      'payments.accounts.view',
      'payments.accounts.edit',
      /*
       * And which routes are offered, on the same argument: Finance owns how money
       * arrives, and a route's amount bounds and eligibility thresholds are that
       * decision as much as the card number is. Without the edit key the only holder
       * able to switch a route off — after a bank blocks an account, say — is the owner.
       */
      'payments.gateways.view',
      'payments.gateways.edit',
      // A referral commission is money the tenant owes, credited and clawed back through
      // the same ledger Finance already reads.
      'referrals.view',
      // Who holds a credit line, and on what terms, is a question about money owed to the
      // tenant: Finance reads it. Changing it stays `resellers.edit` (`docs/wp9-reseller-audit.md` R11).
      'resellers.view',
      'reports.view',
      'reports.export',
      'audit.view',
    ],
  },
  {
    key: 'support',
    name: 'Support',
    permissions: [
      'users.view',
      'users.search',
      'orders.view',
      'services.view',
      'services.edit',
      'receipts.view',
      'reports.view',
      // WP-A10: "which app, and where do I get it" is the question support answers most.
      'client_apps.view',
      // Program §6: "why is the bot asking me to accept the rules" is a support question.
      'terms.view',
      // WP-A7: answering tickets is this role's job. The categories are configuration.
      'tickets.view',
      'tickets.reply',
      'tickets.assign',
      'tickets.close',
      // TB2: the Telegram Business conversations the support account holds.
      'business_chats.view',
      'business_chats.reply',
      'support_ai.assist',
      // TB8: support proposes lessons from its own replies; approving stays the owner's.
      'support_knowledge.view',
      'support_knowledge.propose',
      // Phase A2: a direct message to one customer, from their page.
      'users.message.send',
      'users.message.view',
      // Phase E3: support answers "is something down" from the incident list.
      'incidents.view',
      'support_instructions.view',
    ],
  },
  {
    key: 'sales',
    name: 'Sales',
    permissions: [
      'users.view',
      'users.search',
      'orders.view',
      'orders.manual.create',
      'catalog.view',
      'catalog.discounts.edit',
      // Round N, C1: a campaign's discount is this role's own authority, scheduled.
      'campaigns.view',
      'campaigns.manage',
      'reports.view',
    ],
  },
  {
    key: 'technical',
    name: 'Technical',
    permissions: [
      'panels.view',
      'panels.edit',
      // Phase C2: draining is this role's lever during an incident.
      'panels.drain',
      'services.view',
      'services.edit',
      'settings.view',
      'opslog.view',
      'backup.view',
      // Taking a backup is the one safe thing to do before touching anything,
      // and a technical role that cannot do it will touch things anyway.
      // Download and restore stay with the owner.
      'backup.run',
      // Phase E3: the role that operates panels during an incident.
      'incidents.view',
      'incidents.manage',
    ],
  },
  {
    key: 'receipt_reviewer',
    name: 'Receipt reviewer',
    /*
     * `payments.view` is here because the decision is made ON a payment.
     *
     * The role held `receipts.view` and `receipts.review` and could not open a single
     * payment: `PaymentService.get` charges `payments.view`, and so does the Web Admin
     * route that renders the detail. So the role named for reviewing receipts could
     * reach neither the approve form (since 4C) nor the reject form (4G) — a permission
     * catalogue promising something the seeded role cannot do, which is the legacy
     * defect this catalogue exists to end.
     *
     * `receipts.view` is not a substitute and was not widened into one. When this was
     * written it had no producer at all — `OQ-4C-03` recorded that no receipt file was
     * stored, archived or displayed anywhere — so the thing a reviewer read was the
     * payment, and granting the LOW read that names it was narrower than teaching the
     * payment read a second permission. 5R gives `receipts.view` its producer: the
     * routes that list one payment's receipts and stream one receipt's bytes charge it,
     * and nothing else does. Both keys still mean exactly what they say, and reading a
     * receipt remains separate from deciding on one.
     *
     * Found by the Codex review of PR #29. Migration 0055 carries it to installations
     * whose roles already exist, because `ensureSystemRoles` writes a seed's
     * permissions only when the role is created.
     */
    permissions: [
      'payments.view',
      'receipts.view',
      'receipts.review',
      // Reconciling a claimed transfer against a bank statement means knowing which
      // account it should have arrived in. The payment's own frozen snapshot answers
      // it for one payment; this answers it for the tenant.
      'payments.accounts.view',
    ],
  },
  { key: 'observer', name: 'Observer', permissions: READ_ONLY },
];

/**
 * What background work may do.
 *
 * Jobs used to bypass the permission guard entirely, on the reasoning that they
 * are "our own code". That reasoning does not survive contact with a surface
 * that can construct a `SYSTEM_JOB` actor — and one did. Deny-by-default now
 * applies to every actor type without exception; jobs simply hold an explicit,
 * narrow, auditable set.
 *
 * Adding a key here is a contract change. It should be rare, and it should be
 * obvious in a diff that background work gained a new power.
 */
export const SYSTEM_JOB_PERMISSIONS = [
  'maintenance.run',
] as const satisfies readonly PermissionKey[];

/** The named worker may reconcile an existing refund in a tenant scope. */
export const DIGITAL_REFUND_RECONCILIATION_JOB = 'digital-refund-reconciliation';
export const DIGITAL_REFUND_RECONCILIATION_JOB_PERMISSION =
  'digital.reconcile' satisfies PermissionKey;

/** Only this tenant worker can spend an automatic grant for a verified complaint. */
export const RICKPANEL_EMERGENCY_RECHARGE_JOB = 'rickpanel-emergency-recharge';
export const RICKPANEL_EMERGENCY_RECHARGE_JOB_PERMISSION =
  'services.emergency_recharge' satisfies PermissionKey;

/**
 * ADR-0039 finding F1 (Phase 6B): the keys that act on the WHOLE installation — its backup
 * archive, a backup now, a whole-database restore, the creator panel. The seeded `owner` role
 * is every key in its own tenant, a hosted or reseller bot's owner included, so a role can
 * never be what keeps these from another tenant's administrators: the guard drops them from
 * every scope that is not the installation tenant's (and from every scope while no
 * installation tenant is known). The installation's backup and recovery services also refuse
 * any other scope outright (`backup.installation_only`, not-found).
 */
export const INSTALLATION_ONLY_PERMISSIONS = [
  'backup.run',
  'backup.download',
  'recovery.restore',
  'hosting.manage',
  'legacy.migration.manage',
  'legacy.migration.apply',
] as const satisfies readonly PermissionKey[];

/**
 * Phase 6B «ورود به پنل» (D5, ADR-0039 § 9 refinement 3): what an ENTERED session — the
 * installation owner acting inside a hosted tenant as its HOST principal — never holds,
 * whatever else it does. The owner has full access to every hosted install, except that he
 * cannot change its administrators or their permissions, rotate its panel credentials, or
 * touch backups and restores (installation-only anyway) or the creator panel from inside it.
 * `data.export` is denied too: a hosted bot's bulk customer export is a HOST action behind a
 * fresh code («میزبانی‌ها»), and the tenant owner's own door must not be a way around it.
 *
 * Dropped by `PermissionGuard` for any actor carrying `impersonation`. A permission alone
 * cannot cover every secret (the bot token is under `settings.edit`), so every writer that
 * seals a new secret value also refuses an impersonated actor itself
 * (`identity.impersonation_forbidden`), and the account-security endpoints (password, second
 * factor) refuse the HOST kind.
 */
export const IMPERSONATION_DENIED_PERMISSIONS = [
  'admins.edit',
  'admins.permissions.edit',
  'panels.credentials.rotate',
  ...INSTALLATION_ONLY_PERMISSIONS,
  'data.export',
  'digital.refunds.manage',
  'digital.fulfillment.manage',
  'digital.reconcile',
] as const satisfies readonly PermissionKey[];

/**
 * Resolution: effective = (role permissions ∪ GRANT overrides) − DENY overrides.
 * DENY always wins, and anything not listed is denied.
 */
export const PERMISSION_OVERRIDE_EFFECTS = ['GRANT', 'DENY'] as const;
export type PermissionOverrideEffect = (typeof PERMISSION_OVERRIDE_EFFECTS)[number];

export interface PermissionOverride {
  readonly permissionKey: PermissionKey;
  readonly effect: PermissionOverrideEffect;
  readonly reason: string;
  readonly expiresAt: Date | null;
}

/**
 * Permissions that cannot be held alone, and the permission each one needs.
 *
 * A key here is an ACTION whose holder must also be able to READ the thing the
 * action is performed on. Not a convenience and not a grouping: an action
 * permission without its read is a grant that authorises a request nobody can
 * reach, and the surface that offers it necessarily lies about one of the two.
 *
 * The catalogue has made this mistake once, and the repair it got is why this
 * table exists. The `receipt_reviewer` role held `receipts.review` and could not
 * open a single payment, because the decision is made ON a payment and
 * `payments.view` is what reads one — "a permission catalogue promising something
 * the seeded role cannot do, which is the legacy defect this catalogue exists to
 * end". That was repaired by editing the seed and backfilling it (migration
 * 0055), which repairs exactly the installations whose roles match the seed and
 * no others.
 *
 * The shapes a seed edit CANNOT reach are the ones this table is for: a custom
 * role, a GRANT override handing out the action alone, or a DENY override
 * subtracting the read from a role that has both. Only a rule applied at
 * RESOLUTION sees all three, and the notification lane, the request guard and the
 * Web Admin's rendered chrome all read the resolution.
 *
 * Adding a key here NARROWS what somebody holds; it can never widen it. That
 * direction is the whole design (see `resolveEffectivePermissions`), and it is
 * why this is safe to apply to permission sets that already exist. It also means
 * adding an entry is a real behaviour change for any installation already in the
 * incoherent state, so an entry belongs here only when holding the action without
 * the read is genuinely unusable rather than merely unusual.
 */
export const PERMISSION_REQUIRES: Readonly<Partial<Record<PermissionKey, PermissionKey>>> = {
  'digital.catalog.edit': 'digital.catalog.view',
  'digital.payment_settings.edit': 'digital.payment_settings.view',
  'digital.refunds.manage': 'digital.payments.view',
  'digital.fulfillment.manage': 'digital.payments.view',
  'digital.reconcile': 'digital.payments.view',
  /*
   * Approving or rejecting a receipt is a decision made ON a payment, and the
   * reviewer needs the customer, the amount, the method and the destination it
   * should have arrived in — the payment detail, which is what `payments.view`
   * reads. `receipts.view` is not a substitute: it reads the FILE, and 5R gave it
   * its own producer precisely so that reading a receipt stayed separate from
   * deciding on one. A projection exposing the payment under the review key would
   * be the payment detail under another name, and a second read model for one
   * concept is the failure this codebase measures.
   */
  'receipts.review': 'payments.view',
  /*
   * A reconciliation is decided ON a payment's detail and its recorded gateway evidence,
   * which `payments.view` reads.
   */
  'payments.reconcile': 'payments.view',
  /*
   * An override is set FROM a customer's page and answers with that customer's
   * allowance — limit, used, remaining — which is customer data `users.view` reads.
   * Holding the write without the read would be a second way to read it.
   */
  'users.trial.edit': 'users.view',
  /*
   * Customer 360. Every one of these is set FROM a customer's page and answers with that
   * customer's controls, which `users.view` reads.
   */
  'users.channel_membership.exempt': 'users.view',
  'users.phone_verification.exempt': 'users.view',
  'users.phone.verify': 'users.view',
  'users.location.edit': 'users.view',
  'users.notifications.edit': 'users.view',
  'users.discount.edit': 'users.view',
  'users.transfer': 'users.view',
  /*
   * Phase A2. A direct message is composed on the customer's page and answers with that
   * customer's history; both are customer data `users.view` reads.
   */
  'users.message.send': 'users.view',
  'users.message.view': 'users.view',
  /*
   * Program §8. Notes and tags are read and written FROM a customer's page, which
   * `users.view` reads. `users.notes.write` depends on `users.view` rather than on
   * `users.notes.view` because this table is one level deep (asserted): a writer without
   * the read appends a note and is answered with that note alone, never the others.
   */
  'users.notes.view': 'users.view',
  'users.notes.write': 'users.view',
  'users.tags.assign': 'users.view',
  'users.tags.manage': 'users.view',
  /*
   * WP-A7. Every ticket action is taken FROM a ticket (or, for categories, from the
   * inbox that lists them), which `tickets.view` reads. Holding the action alone would be
   * a button on a page the holder cannot open.
   */
  'tickets.reply': 'tickets.view',
  'tickets.assign': 'tickets.view',
  'tickets.close': 'tickets.view',
  'tickets.categories.edit': 'tickets.view',
  'business_chats.reply': 'business_chats.view',
  'support_ai.auto_reply': 'support_ai.configure',
  'support_ai.assist': 'business_chats.view',
  /*
   * TB8. A proposal is made FROM a business conversation, which `business_chats.view` reads;
   * a review is made FROM the knowledge pages, which `support_knowledge.view` reads.
   */
  'support_knowledge.propose': 'business_chats.view',
  'support_knowledge.review': 'support_knowledge.view',
  /*
   * Mirza PR2. A decision is made FROM a review row — its raw facts and the checksum the
   * decision binds to — which `legacy.products.view` reads.
   */
  'legacy.products.decide': 'legacy.products.view',
  /* Mirza PR3. Personal data is revealed ON the archive rows `legacy.invoices.view` reads. */
  'legacy.invoices.pii.view': 'legacy.invoices.view',
  /* Mirza PR4. A decision is made FROM the debt row `legacy.debts.view` reads. */
  'legacy.debts.decide': 'legacy.debts.view',
  /* Mirza PR5. A decision is made FROM the candidate `legacy.services.view` reads. */
  'legacy.services.decide': 'legacy.services.view',
  /* Mirza PR6. An approval is recorded FROM the read sets `legacy.cutover.view` lists. */
  'legacy.cutover.approve': 'legacy.cutover.view',
  /* Mirza `.nxpkg` importer. Every command is taken FROM an import `legacy.migration.view` reads. */
  'legacy.migration.manage': 'legacy.migration.view',
  'legacy.migration.apply': 'legacy.migration.view',
  /* The Mirza history is a card ON a customer's page, which `users.view` opens. */
  'legacy.history.view': 'users.view',
  /*
   * Round N. A broadcast is composed, launched, paused and cancelled from the broadcast pages,
   * which `broadcasts.view` reads; a mass action is confirmed and followed from the mass
   * operation history, which `bulk_operations.view` reads.
   */
  'broadcasts.send': 'broadcasts.view',
  'users.wallet.mass': 'bulk_operations.view',
  'services.mass.grant': 'bulk_operations.view',
  // Program §13: a mass status change is confirmed and followed from the history.
  'services.mass.status': 'bulk_operations.view',
  // Program §13: a grant is given FROM a service's page, which `services.view` reads.
  'services.grant': 'services.view',
  /*
   * Round N, C1. Every campaign command is taken FROM a campaign page, which
   * `campaigns.view` reads, and each answers with the campaign's preview and results.
   */
  'campaigns.manage': 'campaigns.view',
  /*
   * R10 D4. Every gift-card command is taken FROM the batch list, which `gift_cards.view`
   * reads, and answers with the batch as it now stands.
   */
  'digital.inventory.ingest': 'digital.inventory.view',
  'gift_cards.create': 'gift_cards.view',
  'gift_cards.export': 'gift_cards.view',
  'gift_cards.disable': 'gift_cards.view',
  /*
   * Phase D1. An export is the list an operator filtered on the audit page, written to a
   * file; without `audit.view` there is no list to have filtered.
   */
  'audit.export': 'audit.view',
  /*
   * Program §6. A draft is written, previewed and published FROM the terms page, which
   * `terms.view` reads.
   */
  'terms.edit': 'terms.view',
  'terms.publish': 'terms.view',
  // Phase E3: both are taken from the incident's page, which `incidents.view` reads.
  'incidents.manage': 'incidents.view',
  'incidents.notify': 'incidents.view',
  'support_instructions.manage': 'support_instructions.view',
  'support_instructions.approve_permanent': 'support_instructions.view',
  'rickpanel_support.configure': 'tickets.view',
  'services.emergency_recharge': 'services.view',
};

/**
 * `PERMISSION_REQUIRES` as typed pairs, so the resolver and the role editor iterate it
 * without casting `Object.entries`' `string` back into a key. Derived, never maintained.
 */
export const PERMISSION_DEPENDENCIES: readonly (readonly [
  dependent: PermissionKey,
  prerequisite: PermissionKey,
])[] = PERMISSION_KEYS.flatMap((dependent) => {
  const prerequisite = PERMISSION_REQUIRES[dependent];
  return prerequisite === undefined ? [] : [[dependent, prerequisite] as const];
});

/**
 * Resolution: effective = (role permissions ∪ GRANT overrides) − DENY overrides,
 * then MINUS every dependent permission whose prerequisite did not survive that.
 *
 * DENY always wins, anything not listed is denied, and the dependency pass only
 * ever removes. Those three together are what make this the single place the
 * question is answered: the request guard, the Web Admin's rendered chrome and
 * the notification lane's recipient list all read this function's output, so a
 * permission this drops is one no surface offers, no request accepts and no
 * message advertises. A check added to a role editor instead would bind only the
 * shapes that editor produced — not a DENY override, and not a row already in the
 * table.
 *
 * Dropping rather than refusing is deliberate. This runs on every request; the
 * caller is asking what an actor may do, and there is no answer to that question
 * that is safe to express as an exception. Fail closed, and let the coherence of
 * the GRANT be somebody's problem at the point it is written.
 *
 * One pass, not a fixpoint. `PERMISSION_REQUIRES` is asserted acyclic and only
 * one level deep by a unit test, so a second pass could not remove anything the
 * first did not — and a silent multi-level cascade is a worse thing to own than
 * the assertion.
 */
export function resolveEffectivePermissions(
  rolePermissions: readonly PermissionKey[],
  overrides: readonly PermissionOverride[],
  now: Date,
): ReadonlySet<PermissionKey> {
  const active = overrides.filter(
    (o) => o.expiresAt === null || o.expiresAt.getTime() > now.getTime(),
  );
  const effective = new Set<PermissionKey>(rolePermissions);
  for (const override of active) {
    if (override.effect === 'GRANT') effective.add(override.permissionKey);
  }
  for (const override of active) {
    if (override.effect === 'DENY') effective.delete(override.permissionKey);
  }
  for (const [dependent, prerequisite] of PERMISSION_DEPENDENCIES) {
    if (effective.has(dependent) && !effective.has(prerequisite)) {
      effective.delete(dependent);
    }
  }
  return effective;
}

/**
 * The permissions in `granted` that `PERMISSION_REQUIRES` would drop, and why.
 *
 * Written for whoever composes a permission set — a future role editor, and the
 * seed-coherence test that stops a seed shipping in this state. It answers the
 * question `resolveEffectivePermissions` deliberately refuses to raise, at the
 * point where raising it is useful: BEFORE the grant is stored, where there is
 * still somebody to tell.
 */
export function incoherentPermissionGrants(
  granted: readonly PermissionKey[],
): readonly { readonly permission: PermissionKey; readonly requires: PermissionKey }[] {
  const held = new Set<PermissionKey>(granted);
  const found: { permission: PermissionKey; requires: PermissionKey }[] = [];
  for (const [permission, prerequisite] of PERMISSION_DEPENDENCIES) {
    if (held.has(permission) && !held.has(prerequisite)) {
      found.push({ permission, requires: prerequisite });
    }
  }
  return found;
}
