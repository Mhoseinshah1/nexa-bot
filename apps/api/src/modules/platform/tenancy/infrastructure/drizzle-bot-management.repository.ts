import { and, asc, eq, sql } from 'drizzle-orm';
import {
  asId,
  type BotInstanceId,
  type BotInstanceStatus,
  type BotOperatorStatus,
  type BotTelegramMenu,
  type TelegramMenuButtonMode,
  type ScopeContext,
  type SecretCipher,
  type TenantKind,
  type TenantStatus,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { botInstances, tenants } from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  BotManagementRecord,
  BotManagementRepository,
  ExpectedWebhookSecretDigests,
} from '../application/bot-management-ports.js';
import type { DrizzleBotInstanceRepository } from './drizzle-tenant.repository.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

function executorOf(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

/**
 * The bot-management projection (WP13), and the two writes it makes.
 *
 * Every SELECT here names its columns. `token_ciphertext`, `token_key_id` and the stored
 * `webhook_secret_fingerprint` are never among them: the fingerprint is COMPARED in SQL
 * against the digests the caller hands in (the bot's own, and the installation-wide one
 * for the rotation window — R12 F2 item 7), and only the boolean comes back. So no view
 * built from this repository can carry a credential or a value derived from one — the
 * panel-credential rule (ADR-0023), applied to the other credential this installation
 * holds.
 *
 * Decryption is delegated to `DrizzleBotInstanceRepository`, which already owns the
 * cipher context (`purpose`, tenant, row). A second copy of that context would be a
 * second place where it could disagree with the one that encrypted.
 */
@ScopeBound()
export class DrizzleBotManagementRepository implements BotManagementRepository {
  constructor(
    private readonly db: Database,
    private readonly cipher: SecretCipher,
    private readonly bots: Pick<
      DrizzleBotInstanceRepository,
      'resolveToken' | 'tokenForBotInstance' | 'claimTokenReplacement' | 'releaseTokenReplacement'
    >,
  ) {}

  async listManaged(
    scope: ScopeContext,
    expected: ExpectedWebhookSecretDigests | null,
  ): Promise<BotManagementRecord[]> {
    const tenantId = requireTenantId(scope);
    // Each bot's own expected digest depends on its id, so the ids are read first; the
    // digests then go into the comparison as one id-keyed map. A bot created between the
    // two reads has no entry and compares as NULL-safe `false` against its own digest —
    // it has no registration yet anyway.
    const ids =
      expected === null
        ? []
        : await this.db
            .select({ id: botInstances.id })
            .from(botInstances)
            .where(eq(botInstances.tenantId, tenantId));
    const rows = await this.db
      .select(
        this.columns(
          expected,
          ids.map((row) => asId<'BotInstanceId'>(row.id)),
        ),
      )
      .from(botInstances)
      .innerJoin(tenants, eq(tenants.id, botInstances.tenantId))
      .where(eq(botInstances.tenantId, tenantId))
      .orderBy(asc(botInstances.createdAt), asc(botInstances.id));
    return rows.map(toRecord);
  }

  async findManaged(
    scope: ScopeContext,
    id: BotInstanceId,
    expected: ExpectedWebhookSecretDigests | null,
    tx?: unknown,
  ): Promise<BotManagementRecord | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await executorOf(this.db, tx)
      .select(this.columns(expected, [id]))
      .from(botInstances)
      .innerJoin(tenants, eq(tenants.id, botInstances.tenantId))
      .where(and(eq(botInstances.tenantId, tenantId), eq(botInstances.id, id)))
      .limit(1);
    return row === undefined ? null : toRecord(row);
  }

  async lockManaged(
    scope: ScopeContext,
    id: BotInstanceId,
    tx: unknown,
  ): Promise<{ readonly status: BotInstanceStatus; readonly telegramBotId: string | null } | null> {
    const tenantId = requireTenantId(scope);
    // The BOT row, and only it: `scopeIsActive` has already taken the tenant row FOR SHARE
    // in this transaction, and a stop and a token replacement of one bot are what must
    // serialise with each other.
    const [row] = await executorOf(this.db, tx)
      .select({ status: botInstances.status, telegramBotId: botInstances.telegramBotId })
      .from(botInstances)
      .where(and(eq(botInstances.tenantId, tenantId), eq(botInstances.id, id)))
      .for('update');
    return row === undefined
      ? null
      : { status: row.status as BotInstanceStatus, telegramBotId: row.telegramBotId };
  }

  async telegramMenuFor(
    scope: ScopeContext,
    id: BotInstanceId,
    tx?: unknown,
  ): Promise<BotTelegramMenu | null> {
    const [row] = await executorOf(this.db, tx)
      .select({
        mode: botInstances.telegramMenuButtonMode,
        showMiniAppInMainMenu: botInstances.miniAppInMainMenu,
      })
      .from(botInstances)
      .where(and(eq(botInstances.tenantId, requireTenantId(scope)), eq(botInstances.id, id)));
    return row ?? null;
  }

  async setTelegramMenu(
    scope: ScopeContext,
    id: BotInstanceId,
    menu: BotTelegramMenu,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    await executorOf(this.db, tx)
      .update(botInstances)
      .set({
        telegramMenuButtonMode: menu.mode,
        miniAppInMainMenu: menu.showMiniAppInMainMenu,
        updatedAt: now,
      })
      .where(and(eq(botInstances.tenantId, requireTenantId(scope)), eq(botInstances.id, id)));
  }

  async transitionStatus(
    scope: ScopeContext,
    id: BotInstanceId,
    change: {
      readonly from: BotInstanceStatus;
      readonly to: BotOperatorStatus;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const updated = await executorOf(this.db, tx)
      .update(botInstances)
      .set({ status: change.to, updatedAt: change.now })
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.id, id),
          eq(botInstances.status, change.from),
        ),
      )
      .returning({ id: botInstances.id });
    return updated.length === 1;
  }

  /** The one claim implementation, shared with the installer (`TokenReplacementClaims`). */
  claimTokenReplacement(
    scope: ScopeContext,
    id: BotInstanceId,
    claim: { readonly id: string; readonly now: Date; readonly until: Date },
    tx: unknown,
  ): Promise<boolean> {
    return this.bots.claimTokenReplacement(scope, id, claim, tx);
  }

  releaseTokenReplacement(
    scope: ScopeContext,
    id: BotInstanceId,
    claimId: string,
    tx: unknown,
  ): Promise<void> {
    return this.bots.releaseTokenReplacement(scope, id, claimId, tx);
  }

  async activateTokenReplacement(
    scope: ScopeContext,
    id: BotInstanceId,
    input: {
      readonly claimId: string;
      readonly token: string | null;
      readonly telegramBotId: string;
      readonly username: string;
      readonly webhookUrl: string;
      readonly webhookSecretFingerprint: string;
      readonly now: Date;
    },
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    // Encrypted HERE, bound to this row and tenant — the same context the bootstrap's
    // `createFromBootstrap` binds, so every reader decrypts it exactly as before.
    const secret =
      input.token === null
        ? null
        : this.cipher.encrypt(input.token, {
            purpose: 'bot_instance.token',
            tenantId,
            entityId: id,
          });
    const updated = await executorOf(this.db, tx)
      .update(botInstances)
      .set({
        ...(secret === null
          ? {}
          : { tokenCiphertext: secret.ciphertext, tokenKeyId: secret.keyId }),
        // The name Telegram reported, unless another row holds it: the column is unique
        // installation-wide, and a stale copy elsewhere must not fail a verified change.
        username: sql`CASE WHEN EXISTS (
            SELECT 1 FROM ${botInstances} AS other
             WHERE other.username = ${input.username} AND other.id <> ${id}
          ) THEN ${botInstances.username} ELSE ${input.username} END`,
        webhookRegisteredAt: input.now,
        webhookUrl: input.webhookUrl,
        webhookSecretFingerprint: input.webhookSecretFingerprint,
        tokenReplacementClaim: null,
        tokenReplacementClaimedUntil: null,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.id, id),
          // The identity getMe proved. A row that names another bot is not replaced —
          // a replacement never repoints (ADR-0029).
          eq(botInstances.telegramBotId, input.telegramBotId),
          // Still THIS attempt's claim: one that lapsed and was taken over activates nothing.
          eq(botInstances.tokenReplacementClaim, input.claimId),
        ),
      )
      .returning({ id: botInstances.id });
    return updated.length === 1;
  }

  resolveToken(scope: ScopeContext, id: BotInstanceId): Promise<string> {
    return this.bots.resolveToken(scope, id);
  }

  tokenForBotInstance(scope: ScopeContext, id: BotInstanceId): Promise<string | null> {
    return this.bots.tokenForBotInstance(scope, id);
  }

  /**
   * `ids`: the bots whose OWN expected digest goes into the comparison — every row the
   * query can return. The map is keyed by id, so a row is only ever compared with its own
   * digest: bot A's secret recorded on bot B's row is `false`, never a match.
   */
  private columns(expected: ExpectedWebhookSecretDigests | null, ids: readonly BotInstanceId[]) {
    const perBot = JSON.stringify(
      Object.fromEntries(expected === null ? [] : ids.map((id) => [id, expected.perBot(id)])),
    );
    return {
      id: botInstances.id,
      username: botInstances.username,
      telegramBotId: botInstances.telegramBotId,
      status: botInstances.status,
      webhookRegisteredAt: botInstances.webhookRegisteredAt,
      webhookUrl: botInstances.webhookUrl,
      // The comparison, never the digest. NULL stays NULL (unknown); with no current
      // secret configured the answer is irrelevant and the service reports NOT_CONFIGURED.
      // R12 F2 item 7: this bot's OWN digest, or the installation-wide one (the rotation
      // window). `IS TRUE` keeps a missing map entry a plain `false`.
      webhookSecretMatches: sql<boolean | null>`CASE
          WHEN ${botInstances.webhookSecretFingerprint} IS NULL THEN NULL
          ELSE (${botInstances.webhookSecretFingerprint} = ${expected?.installation ?? ''}
                OR ${botInstances.webhookSecretFingerprint}
                   = (${perBot}::jsonb ->> ${botInstances.id}::text)) IS TRUE
        END`,
      commandsRevision: botInstances.commandsRevision,
      telegramMenuButtonMode: botInstances.telegramMenuButtonMode,
      miniAppInMainMenu: botInstances.miniAppInMainMenu,
      createdAt: botInstances.createdAt,
      updatedAt: botInstances.updatedAt,
      tenantId: tenants.id,
      tenantSlug: tenants.slug,
      tenantDisplayName: tenants.displayName,
      tenantKind: tenants.kind,
      tenantStatus: tenants.status,
    };
  }
}

interface ManagedRow {
  readonly id: string;
  readonly username: string;
  readonly telegramBotId: string | null;
  readonly status: string;
  readonly webhookRegisteredAt: Date | null;
  readonly webhookUrl: string | null;
  readonly webhookSecretMatches: boolean | null;
  readonly commandsRevision: string | null;
  readonly telegramMenuButtonMode: TelegramMenuButtonMode | null;
  readonly miniAppInMainMenu: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly tenantDisplayName: string;
  readonly tenantKind: string;
  readonly tenantStatus: string;
}

function toRecord(row: ManagedRow): BotManagementRecord {
  return {
    id: asId<'BotInstanceId'>(row.id),
    username: row.username,
    telegramBotId: row.telegramBotId,
    status: row.status as BotInstanceStatus,
    webhookRegisteredAt: row.webhookRegisteredAt,
    webhookUrl: row.webhookUrl,
    webhookSecretMatches: row.webhookSecretMatches,
    commandsRevision: row.commandsRevision,
    telegramMenu: {
      mode: row.telegramMenuButtonMode,
      showMiniAppInMainMenu: row.miniAppInMainMenu,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    tenant: {
      id: row.tenantId,
      slug: row.tenantSlug,
      displayName: row.tenantDisplayName,
      kind: row.tenantKind as TenantKind,
      status: row.tenantStatus as TenantStatus,
    },
  };
}
