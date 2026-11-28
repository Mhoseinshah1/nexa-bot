import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { PaymentGatewayProvider, SecretCipher, TenantContext } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  botInstances,
  paymentGatewayCallBudgets,
  paymentGatewayCredentials,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  GatewayCallBudget,
  GatewayCredentialStore,
  PublicOriginReader,
} from '../application/gateway-invoice-ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * A payment route's API key, encrypted at rest (WP11A).
 *
 * The panel-credential store's rules: the AEAD context `(payment_gateway.api_key,
 * tenant, row id)` is rebuilt from the caller's scope on every read, never stored; this
 * file is the only place the key exists in plaintext, for the length of one expression;
 * and nothing here logs. The webhook secret and the verify key (CentralPay) follow the same
 * rules on the same row, each under its own purpose. `setAt` is the only read a response
 * builder can reach, and it selects a timestamp — never the ciphertext.
 */
@ScopeBound()
export class DrizzleGatewayCredentialStore implements GatewayCredentialStore {
  constructor(
    private readonly db: Database,
    private readonly cipher: SecretCipher,
    private readonly newId: () => string,
  ) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async setAt(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ setAt: paymentGatewayCredentials.apiKeySetAt })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    return row?.setAt ?? null;
  }

  async read(scope: TenantContext, provider: PaymentGatewayProvider): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        id: paymentGatewayCredentials.id,
        ciphertext: paymentGatewayCredentials.apiKeyCiphertext,
        keyId: paymentGatewayCredentials.apiKeyKeyId,
      })
      .from(paymentGatewayCredentials)
      // Scoped by tenant AND provider: a key read that trusted either alone would be the
      // worst place in the payment module to omit a predicate.
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    return this.cipher.decrypt(
      { keyId: row.keyId, ciphertext: row.ciphertext },
      { purpose: 'payment_gateway.api_key', tenantId, entityId: row.id },
    );
  }

  async replace(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    apiKey: string,
    now: Date,
    tx: unknown,
  ): Promise<Date> {
    const tenantId = requireTenantId(scope);
    const executor = this.exec(tx);
    /*
     * The row's id is what the ciphertext is bound to, so it is decided BEFORE encrypting:
     * the existing row's when there is one (locked), a fresh one otherwise.
     */
    const [existing] = await executor
      .select({ id: paymentGatewayCredentials.id })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .for('update')
      .limit(1);
    const id = existing?.id ?? this.newId();
    const sealed = this.cipher.encrypt(apiKey, {
      purpose: 'payment_gateway.api_key',
      tenantId,
      entityId: id,
    });
    if (existing === undefined) {
      await executor.insert(paymentGatewayCredentials).values({
        id,
        tenantId,
        provider,
        apiKeyCiphertext: sealed.ciphertext,
        apiKeyKeyId: sealed.keyId,
        apiKeySetAt: now,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await executor
        .update(paymentGatewayCredentials)
        .set({
          apiKeyCiphertext: sealed.ciphertext,
          apiKeyKeyId: sealed.keyId,
          apiKeySetAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(paymentGatewayCredentials.tenantId, tenantId),
            eq(paymentGatewayCredentials.id, id),
          ),
        );
    }
    return now;
  }

  async webhookSecretSetAt(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ setAt: paymentGatewayCredentials.webhookSecretSetAt })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    return row?.setAt ?? null;
  }

  async readWebhookSecret(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        id: paymentGatewayCredentials.id,
        ciphertext: paymentGatewayCredentials.webhookSecretCiphertext,
        keyId: paymentGatewayCredentials.webhookSecretKeyId,
      })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    if (row === undefined || row.ciphertext === null || row.keyId === null) return null;
    return this.cipher.decrypt(
      { keyId: row.keyId, ciphertext: row.ciphertext },
      { purpose: 'payment_gateway.webhook_secret', tenantId, entityId: row.id },
    );
  }

  async replaceWebhookSecret(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    secret: string,
    now: Date,
    tx: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const executor = this.exec(tx);
    const [existing] = await executor
      .select({ id: paymentGatewayCredentials.id })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .for('update')
      .limit(1);
    // The secret lives on the key's row and is bound to its id: no row, no secret.
    if (existing === undefined) return null;
    const sealed = this.cipher.encrypt(secret, {
      purpose: 'payment_gateway.webhook_secret',
      tenantId,
      entityId: existing.id,
    });
    await executor
      .update(paymentGatewayCredentials)
      .set({
        webhookSecretCiphertext: sealed.ciphertext,
        webhookSecretKeyId: sealed.keyId,
        webhookSecretSetAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.id, existing.id),
        ),
      );
    return now;
  }

  async verifyKeySetAt(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ setAt: paymentGatewayCredentials.verifyKeySetAt })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    return row?.setAt ?? null;
  }

  async readVerifyKey(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        id: paymentGatewayCredentials.id,
        ciphertext: paymentGatewayCredentials.verifyKeyCiphertext,
        keyId: paymentGatewayCredentials.verifyKeyKeyId,
      })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    if (row === undefined || row.ciphertext === null || row.keyId === null) return null;
    return this.cipher.decrypt(
      { keyId: row.keyId, ciphertext: row.ciphertext },
      { purpose: 'payment_gateway.verify_key', tenantId, entityId: row.id },
    );
  }

  async replaceVerifyKey(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    verifyKey: string,
    now: Date,
    tx: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const executor = this.exec(tx);
    const [existing] = await executor
      .select({ id: paymentGatewayCredentials.id })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .for('update')
      .limit(1);
    // The verify key lives on the API key's row and is bound to its id: no row, no key.
    if (existing === undefined) return null;
    const sealed = this.cipher.encrypt(verifyKey, {
      purpose: 'payment_gateway.verify_key',
      tenantId,
      entityId: existing.id,
    });
    await executor
      .update(paymentGatewayCredentials)
      .set({
        verifyKeyCiphertext: sealed.ciphertext,
        verifyKeyKeyId: sealed.keyId,
        verifyKeySetAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.id, existing.id),
        ),
      );
    return now;
  }

  async lastCheck(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    tx?: unknown,
  ): Promise<{ readonly at: Date; readonly result: string } | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({
        at: paymentGatewayCredentials.lastCheckAt,
        result: paymentGatewayCredentials.lastCheckResult,
      })
      .from(paymentGatewayCredentials)
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .limit(1);
    if (row === undefined || row.at === null || row.result === null) return null;
    return { at: row.at, result: row.result };
  }

  async recordCheck(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    result: string,
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(paymentGatewayCredentials)
      .set({ lastCheckAt: now, lastCheckResult: result.slice(0, 64), updatedAt: now })
      .where(
        and(
          eq(paymentGatewayCredentials.tenantId, tenantId),
          eq(paymentGatewayCredentials.provider, provider),
        ),
      )
      .returning({ id: paymentGatewayCredentials.id });
    return rows.length > 0;
  }
}

/**
 * The per-minute call budget, one conditional upsert per call (WP11A §5.7).
 *
 * A fresh window resets the counter; an open window grants while `used < limit`. The
 * `WHERE` on the conflict update is the whole decision, so two replicas asking at once
 * are serialised by the row and at most `limit` calls are granted per window.
 */
@ScopeBound()
export class DrizzleGatewayCallBudget implements GatewayCallBudget {
  constructor(private readonly db: Database) {}

  async take(
    scope: TenantContext,
    provider: PaymentGatewayProvider,
    limit: number,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const windowFloor = new Date(now.getTime() - 60_000);
    const stale = sql`${paymentGatewayCallBudgets.windowStartedAt} <= ${windowFloor}::timestamptz`;
    const rows = await ((tx as TransactionScope | undefined)?.tx ?? this.db)
      .insert(paymentGatewayCallBudgets)
      .values({ tenantId, provider, windowStartedAt: now, used: 1 })
      .onConflictDoUpdate({
        target: [paymentGatewayCallBudgets.tenantId, paymentGatewayCallBudgets.provider],
        set: {
          windowStartedAt: sql`CASE WHEN ${stale} THEN ${now}::timestamptz ELSE ${paymentGatewayCallBudgets.windowStartedAt} END`,
          used: sql`CASE WHEN ${stale} THEN 1 ELSE ${paymentGatewayCallBudgets.used} + 1 END`,
        },
        setWhere: sql`${stale} OR ${paymentGatewayCallBudgets.used} < ${limit}`,
      })
      .returning({ used: paymentGatewayCallBudgets.used });
    return rows.length > 0;
  }
}

/**
 * The origin of the tenant's registered Telegram webhook — the one public origin this
 * installation has already proven it serves — for the gateway callback URL. No new
 * configuration, and no URL an operator types (brief §14).
 */
@ScopeBound()
export class DrizzlePublicOriginReader implements PublicOriginReader {
  constructor(private readonly db: Database) {}

  /** The Mini App must launch on the origin registered by the same bot. */
  async originForBot(scope: TenantContext, botId: string, tx?: unknown): Promise<string | null> {
    const db = (tx as TransactionScope | undefined)?.tx ?? this.db;
    const [row] = await db
      .select({ url: botInstances.webhookUrl })
      .from(botInstances)
      .where(
        and(
          eq(botInstances.tenantId, requireTenantId(scope)),
          eq(botInstances.id, botId),
          eq(botInstances.status, 'ACTIVE'),
          isNotNull(botInstances.webhookRegisteredAt),
        ),
      )
      .limit(1);
    if (row?.url == null) return null;
    try {
      const parsed = new URL(row.url);
      return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === ''
        ? parsed.origin
        : null;
    } catch {
      return null;
    }
  }

  async originFor(scope: TenantContext): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({ url: botInstances.webhookUrl })
      .from(botInstances)
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.status, 'ACTIVE'),
          isNotNull(botInstances.webhookUrl),
        ),
      )
      .orderBy(asc(botInstances.createdAt), asc(botInstances.id))
      .limit(1);
    if (row?.url === undefined || row.url === null) return null;
    try {
      const parsed = new URL(row.url);
      return parsed.protocol === 'https:' ? parsed.origin : null;
    } catch {
      return null;
    }
  }

  /**
   * The same bot's link for a browser coming back from a provider's page (CentralPay):
   * `https://t.me/<username>` from the STORED username — no Telegram call on a public GET —
   * and only for a username of Telegram's own shape, so the redirect cannot be steered.
   */
  async botLinkFor(
    scope: TenantContext,
    botInstanceId: string | null = null,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({ username: botInstances.username })
      .from(botInstances)
      .where(
        and(
          eq(botInstances.tenantId, tenantId),
          eq(botInstances.status, 'ACTIVE'),
          botInstanceId === null ? undefined : eq(botInstances.id, botInstanceId),
        ),
      )
      .orderBy(asc(botInstances.createdAt), asc(botInstances.id))
      .limit(1);
    const username = row?.username ?? null;
    return username !== null && /^[A-Za-z][A-Za-z0-9_]{4,31}$/u.test(username)
      ? `https://t.me/${username}`
      : null;
  }
}
