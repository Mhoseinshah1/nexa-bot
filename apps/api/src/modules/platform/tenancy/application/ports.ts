import type {
  BotCommandEntry,
  BotInstance,
  BotInstanceId,
  BotInstanceStatus,
  ScopeContext,
  SystemContext,
  Tenant,
  TenantId,
  TenantStatus,
} from '@nexa/contracts';
import type { BotWebhookRead } from './bot-management-ports.js';

/**
 * Ports owned by the tenancy module.
 *
 * The application layer declares what it needs; the persistence layer
 * implements it and depends inward. Nothing here knows about Drizzle.
 */

export interface TenantRepository {
  /** Looked up by id under the system scope — resolving a tenant precedes having one. */
  findById(id: TenantId, tx?: unknown): Promise<Tenant | null>;
  findBySlug(slug: string): Promise<Tenant | null>;
  /**
   * The installation's primary tenant, resolved at boot.
   *
   * A RESELLER_BOT tenant is never it: reseller tenants are children, and the
   * Web Admin authenticates against the installation's own tenant.
   */
  findPrimary(): Promise<Tenant | null>;
  /**
   * Phase 6A PR-6: every ACTIVE tenant's id, on the system path — the tenants the worker's
   * per-tenant loops serve (`infrastructure/lifecycle/tenant-pass.ts`).
   */
  activeTenantIds(): Promise<TenantId[]>;
  /** Every tenant's id, whatever its status, on the system path (delete-only sweeps). */
  allTenantIds(): Promise<TenantId[]>;
  /** Scoped read: returns the tenant only if the scope permits seeing it. */
  findInScope(scope: ScopeContext): Promise<Tenant | null>;
}

export interface BotInstanceRepository {
  /**
   * Resolves a bot by id without a tenant, the way `TenantRepository.findById`
   * does: an inbound Telegram update names the bot, and the tenant is what this
   * lookup PRODUCES. Every call made afterwards is scoped to the tenant it
   * returns.
   */
  findById(id: BotInstance['id']): Promise<BotInstance | null>;
  /** Scoped: a tenant may only list its own bot instances. */
  listForTenant(scope: ScopeContext): Promise<BotInstance[]>;
  findByUsername(scope: ScopeContext, username: string): Promise<BotInstance | null>;
  /** Resolves the bot token for outbound calls. Decrypts; never returned to a surface. */
  resolveToken(scope: ScopeContext, id: BotInstance['id']): Promise<string>;
  /**
   * R4 — whether a token replacement holds a LIVE claim on this bot at `now` (claimed and
   * not lapsed). Unscoped like `findById`, for the same reason: the webhook route asks it
   * before it has a tenant. Selects the two claim columns and nothing else.
   */
  tokenReplacementHeld(id: BotInstance['id'], now: Date): Promise<boolean>;
}

/**
 * R4 — the per-bot token-replacement claim (`bot_instances.token_replacement_claim`), the
 * one lease both writers of a bot's webhook take: the Web Admin's token replacement and
 * the installer's registration. One implementation, in `DrizzleBotInstanceRepository`.
 */
export interface TokenReplacementClaims {
  /** A conditional UPDATE: succeeds when no claim is held or the one held has lapsed. */
  claimTokenReplacement(
    scope: ScopeContext,
    id: BotInstanceId,
    claim: { readonly id: string; readonly now: Date; readonly until: Date },
    tx: unknown,
  ): Promise<boolean>;
  /** Drops the claim WHERE it is still `claimId`; a claim taken over since is left alone. */
  releaseTokenReplacement(
    scope: ScopeContext,
    id: BotInstanceId,
    claimId: string,
    tx: unknown,
  ): Promise<void>;
}

/**
 * What the fresh-install bootstrap needs to see about a tenant's bot.
 *
 * NOT `BotInstance`. That contract type is what a SURFACE may hold, and it
 * deliberately carries a `tokenSecretRef` and nothing else about the credential.
 * This is the installer's view: the three fields that decide what the bootstrap
 * does next, and none of them is a secret.
 *
 * `webhookRegisteredAt` is the whole recovery story in one column — see the
 * docblock on the schema. A row with it NULL is a bootstrap that has not
 * finished, whichever of the two crashes produced it.
 */
/** One bot's registration facts, for the installation-wide secret listing. */
export interface BotWebhookSecretRecord {
  readonly id: BotInstanceId;
  readonly tenantSlug: string;
  readonly username: string;
  readonly status: BotInstanceStatus;
  readonly webhookRegisteredAt: Date | null;
  /** SHA-256 of the secret it was registered with. NULL means unknown. */
  readonly webhookSecretFingerprint: string | null;
}

export interface BotBootstrapView {
  readonly id: BotInstanceId;
  readonly username: string;
  readonly status: BotInstanceStatus;
  readonly telegramBotId: string | null;
  readonly webhookRegisteredAt: Date | null;
  readonly webhookUrl: string | null;
  /** SHA-256 of the secret it was registered with. NULL means unknown. */
  readonly webhookSecretFingerprint: string | null;
  /**
   * A digest of the command menu Telegram was last given. NULL means unknown.
   *
   * Compared against `BotBootstrapTelegram.commandsRevision()` on every
   * reconcile, which is how an installation that UPGRADED into a release
   * carrying a new command gets that command's menu (`OQ-4H-02`). NULL is
   * "register once and find out", never "matches".
   */
  readonly commandsRevision: string | null;
}

/**
 * The writes the fresh-install bootstrap makes, and no others.
 *
 * A narrow port rather than four more methods on `BotInstanceRepository`,
 * because every one of these is reachable only from a provisioning CLI and
 * `scripts/check-boundaries.sh` fails the build if a surface imports the service
 * that uses them. Widening the repository port every surface already holds would
 * put "create a bot instance" one autocomplete away from an HTTP controller.
 *
 * There is deliberately NO method that writes a token to an existing row.
 * ADR-0029 decision 3: the normal installer reconciles and never rotates, and
 * the cheapest way to keep a later convenience refactor from breaking that is
 * for the capability not to exist.
 */
export interface BotBootstrapRepository {
  /**
   * Serialises bot creation within a tenant, by locking the TENANT row.
   *
   * The same row `lockTenantForAdminChange` takes, deliberately: two installers
   * racing on one fresh install are the case this exists for, and they must not
   * be able to create two bot instances between one another's reads. Returns the
   * status read by the same statement that took the lock, so the two cannot
   * disagree.
   */
  lockTenantForBotChange(scope: ScopeContext, tx: unknown): Promise<TenantStatus>;
  /**
   * The tenant's bot, whatever state it is in.
   *
   * Status is NOT filtered. A bot an operator has stopped is still this
   * installation's bot, and creating a second one because the first is not
   * ACTIVE is precisely the repointing ADR-0029 refuses. The service reports the
   * state instead.
   */
  findBootstrapTarget(scope: ScopeContext, tx?: unknown): Promise<BotBootstrapView | null>;
  /**
   * R12 F2 item 7: every bot on the installation, every tenant, with the digest its webhook
   * was registered with — for `botctl telegram status` to say, per bot, whether it is on its
   * own secret or still on the installation-wide one. Read-only and SYSTEM-scoped: the
   * question "may the master be retired yet" is about the whole installation. The digest
   * goes no further than the service's comparison; the answer is a word.
   */
  listWebhookSecretRecords(scope: SystemContext): Promise<BotWebhookSecretRecord[]>;
  /** Encrypts the token here; the plaintext never leaves this call. */
  createFromBootstrap(
    scope: ScopeContext,
    input: {
      readonly id: BotInstanceId;
      readonly username: string;
      readonly telegramBotId: string;
      readonly token: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<void>;
  /** Written AFTER Telegram accepted, which is what makes both crashes converge. */
  /**
   * Records the menu digest Telegram accepted. Its own method, not a flag.
   *
   * Separate from `markWebhookRegistered` because the two calls fail
   * independently and a menu that did not register must not stop the webhook
   * marker being written — the whole point of `registerCommands` returning a
   * boolean rather than throwing.
   */
  markCommandsRegistered(
    scope: ScopeContext,
    id: BotInstanceId,
    input: { readonly revision: string; readonly now: Date },
    tx: unknown,
  ): Promise<void>;

  /**
   * Writes the marker. R4: WHERE the row still holds `claimId` — the installer's claim on
   * the bot — so a registration whose claim lapsed and was taken over by a Web Admin
   * replacement records nothing. False when the predicate missed.
   */
  markWebhookRegistered(
    scope: ScopeContext,
    id: BotInstanceId,
    input: {
      readonly url: string;
      readonly secretFingerprint: string;
      readonly now: Date;
      readonly claimId: string;
    },
    tx: unknown,
  ): Promise<boolean>;
  /**
   * Records the identity `getMe` reported for a row that predates the column.
   *
   * Not a rotation and not a repoint: it fills a NULL with the answer Telegram
   * gave for the token already stored on that row. A row whose
   * `telegram_bot_id` is set is never rewritten here.
   */
  /** Returns whether the row was still blank — see the WHERE clause. */
  recordTelegramIdentity(
    scope: ScopeContext,
    id: BotInstanceId,
    input: { readonly telegramBotId: string; readonly username: string; readonly now: Date },
    tx: unknown,
  ): Promise<boolean>;
  /**
   * D3 (roadmap, Telegram robustness): records the username `getMe` reported for a bot
   * whose identity is ALREADY recorded — a rename in BotFather.
   *
   * Not a repoint: the WHERE names the stored `telegram_bot_id`, so a row bound to another
   * bot is never touched. `username` is unique installation-wide, so a name another row
   * still holds (a stale copy nobody reconciled) is `TAKEN` and nothing changes — deciding
   * which row keeps a name is not this statement's call. `before` is the name the row held,
   * read under the row's lock in the same transaction.
   */
  /**
   * PR #238 review N1: whether a bot row OTHER than `id` holds `username` (installation-wide,
   * as the unique index is). A read, for `status`.
   */
  usernameHeldByAnotherRow(
    scope: ScopeContext,
    id: BotInstanceId,
    username: string,
  ): Promise<boolean>;
  reconcileUsername(
    scope: ScopeContext,
    id: BotInstanceId,
    input: { readonly telegramBotId: string; readonly username: string; readonly now: Date },
    tx: unknown,
  ): Promise<
    | { readonly outcome: 'UPDATED'; readonly before: string }
    | { readonly outcome: 'UNCHANGED' }
    | { readonly outcome: 'TAKEN'; readonly before: string }
  >;
}

/**
 * What Telegram answered when asked who a token belongs to.
 *
 * Three outcomes, because they have three different remedies and the bootstrap
 * turns each into a different error code. The transport's own taxonomy —
 * retryable versus permanent, 429, an unreadable 2xx — is collapsed into them by
 * the adapter, which is where transport vocabulary belongs. This layer asks a
 * question about a bot and gets an answer about a bot.
 */
export type BotIdentityProbe =
  | {
      readonly outcome: 'IDENTIFIED';
      readonly botId: string;
      readonly username: string;
      /**
       * `User.is_bot`, or null when Telegram's answer omitted it. Optional in the type so
       * the bootstrap's stand-ins need not state it; the token replacement (R4) requires
       * `true`, because the real Bot API always sends it for `getMe`.
       */
      readonly isBot?: boolean | null;
    }
  /** Telegram answered, and its answer was no. A new token is the remedy. */
  | { readonly outcome: 'REJECTED'; readonly detail: string }
  /**
   * The configured API base answered, and what came back is not a bot.
   *
   * Its own outcome rather than a `REJECTED` with a different message, because
   * the SERVICE decides the error code from this and the two codes have
   * different remedies. Folding it back in is how the distinction was lost the
   * first time: it exists in the transport, and the adapter discarded it.
   */
  | { readonly outcome: 'NOT_TELEGRAM'; readonly detail: string }
  /** Telegram could not be asked. Waiting and rerunning is the remedy. */
  | { readonly outcome: 'UNREACHABLE'; readonly detail: string };

export type WebhookRegistration =
  | { readonly outcome: 'REGISTERED' }
  /** Telegram looked at the URL and refused it. Waiting does not fix it. */
  | { readonly outcome: 'REFUSED'; readonly detail: string }
  | { readonly outcome: 'UNREACHABLE'; readonly detail: string };

/**
 * The two Telegram calls the fresh-install bootstrap makes.
 *
 * A port rather than a direct import of `infrastructure/telegram/send-message.ts`,
 * for the reason `check-boundaries.sh` gives about every other sink: the
 * application layer declares what it needs and infrastructure implements it, and
 * the adapter is where the no-network-inside-a-transaction assertion lives. It
 * also makes the service testable without a socket, which is what lets the crash
 * and rerun paths be exercised at all.
 */
export interface BotBootstrapTelegram {
  identify(token: string): Promise<BotIdentityProbe>;
  /**
   * R4 — what Telegram holds as the webhook, so a rerun that finds its own marker current
   * can tell whether Telegram still agrees. A read; the bot-management port's own method.
   */
  readWebhook(token: string): Promise<BotWebhookRead>;
  registerWebhook(input: {
    readonly token: string;
    readonly url: string;
    readonly secretToken: string;
    /**
     * Discard whatever Telegram has queued. TRUE only on a first registration.
     *
     * On a fresh install the queue predates the installation and belongs to
     * whatever the token was used for before. On a re-registration it is a
     * running installation's customers, and discarding it is a destructive
     * action with no count and no confirmation.
     */
    readonly dropPendingUpdates: boolean;
    /**
     * R4 — send `allowed_updates: []`, the Bot API's reset to its default set. Omitted,
     * Telegram keeps whatever list the previous registration had.
     */
    readonly resetAllowedUpdates?: boolean;
  }): Promise<WebhookRegistration>;

  /**
   * Registers a command menu with Telegram, and answers what happened.
   *
   * Round P: the COMMANDS are a parameter. Until then the adapter rendered `BOT_COMMANDS`
   * from the shared catalogue itself, and the digest it compared against was its own — so
   * a tenant's `bot.command.*` text could be edited and never reach Telegram, and a second
   * renderer (the sync lane's) would have disagreed with the installer's on what "current"
   * meant. Now `CommandMenu` renders the one list through the tenant's own templates, both
   * the installer and the lane send exactly that, and the stored digest is of that.
   *
   * The outcome is deliberately WEAKER than `registerWebhook`'s: a failed webhook makes an
   * install INCOMPLETE because updates do not arrive, and a failed command menu means a
   * customer types `/help` instead of tapping it. The bootstrap reads only
   * `outcome === 'REGISTERED'`; the lane keeps the code for its back-off and its
   * diagnostics. Nothing here throws.
   */
  registerCommands(input: {
    readonly token: string;
    readonly commands: readonly BotCommandEntry[];
  }): Promise<BotCommandsRegistration>;
}

/** What `setMyCommands` answered, in the bot's vocabulary. `code` is a transport code, never text. */
export type BotCommandsRegistration =
  | { readonly outcome: 'REGISTERED' }
  /** Telegram looked at the list and refused it, or the token; retrying the same list changes nothing. */
  | { readonly outcome: 'REFUSED'; readonly code: string }
  /**
   * No usable answer — unreachable, a 5xx, a 429, an unreadable 2xx. Retry later; a 429's
   * `retry_after` is carried so the lane never retries before Telegram's hold (Codex #2).
   */
  | { readonly outcome: 'UNREACHABLE'; readonly code: string; readonly retryAfterMs?: number };

/** What `getMyCommands` answered (round P's «بررسی وضعیت»). A read. */
export type BotCommandsRead =
  | { readonly outcome: 'READ'; readonly commands: readonly BotCommandEntry[] }
  | { readonly outcome: 'REJECTED' }
  | { readonly outcome: 'UNREACHABLE' };

export const TENANT_REPOSITORY = Symbol('TENANT_REPOSITORY');
export const BOT_INSTANCE_REPOSITORY = Symbol('BOT_INSTANCE_REPOSITORY');
