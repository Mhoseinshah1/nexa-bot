import { and, asc, eq, getTableName, gt, isNotNull } from 'drizzle-orm';
import type { SecretPurpose } from '@nexa/contracts';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Database, Executor } from '../persistence/database.js';
import {
  adminTotpFactors,
  hostingTotpFactors,
  gatewayProviderRequests,
  backupArchivePasswords,
  botInstances,
  digitalGatewayCredentials,
  dpInventoryItems,
  dpInventoryDigestKeys,
  dpManualDeliveries,
  dpOrderLines,
  giftCardBatches,
  hostedBotBackupPolicies,
  legacyNxpkgImports,
  panelCredentials,
  paymentGatewayCredentials,
  resellerBotRequests,
  resellerWebTotpFactors,
  supportAiProviderCredentials,
} from '../persistence/schema.js';

/**
 * Every encrypted column in the schema, named once.
 *
 * This is the list `secrets status`, `secrets rewrap` and `secrets retire-check`
 * walk. A column that is not here is invisible to all three: it would never be
 * re-encrypted, it would never appear in a version count, and — worst — key
 * retirement would report that nothing depends on a key while that column still
 * did. The registry IS the coverage claim.
 *
 * So it is not left to memory. `tests/unit/secret-registry.test.ts` reads the
 * Drizzle schema, finds every column whose name ends in `_ciphertext`, and
 * fails when one is missing from here. Adding an encrypted column without
 * adding an entry breaks the build.
 *
 * Each entry carries its own queries as closures rather than exposing raw
 * column handles. A generic walker over heterogeneous tables ends up casting
 * away Drizzle's types at exactly the place where naming the wrong column would
 * be silent — the update. Here each entry is typed against its own table and
 * the callers need no casts at all.
 */

export interface SecretRow {
  readonly id: string;
  readonly tenantId: string;
  readonly ciphertext: string;
  readonly keyId: string;
}

export interface SecretColumn {
  readonly purpose: SecretPurpose;
  /** Storage is registered for maintenance before its first application writer is enabled. */
  readonly reserved?: true;
  /** For operator output. The physical names, as they appear in the database. */
  readonly table: string;
  readonly ciphertextColumn: string;
  readonly keyIdColumn: string;
  /**
   * The physical column holding the ENTITY the AEAD context names (`entityId`) —
   * the row's own `id`, except on `panel_credentials`, where it is the panel's.
   * The tenant is `tenant_id` on every table here. Used by the trial decryption,
   * which reads rows by physical name so it can run against a restored database.
   */
  readonly entityIdColumn: string;

  /** Every stored envelope and its recorded key id. For counting, never decrypting. */
  all(db: Database): Promise<{ ciphertext: string; keyId: string }[]>;
  /** One page of ids after `cursor`, ascending. Keyset, so concurrent updates cannot shift it. */
  page(db: Database, cursor: string | null, limit: number): Promise<string[]>;
  /** The row, locked for the length of the transaction. */
  lock(tx: Executor, id: string): Promise<SecretRow | null>;
  /**
   * Replaces the envelope only if it is still the one that was read.
   *
   * Returns false when a concurrent business write got there first, so a stale
   * re-encryption of a replaced value is never written. `updated_at` is not
   * touched: re-encrypting a stored value is cryptographic maintenance, not a
   * change to the entity, and a timestamp that moved would say otherwise.
   */
  replace(
    tx: Executor,
    id: string,
    expectedCiphertext: string,
    next: { ciphertext: string; keyId: string },
  ): Promise<boolean>;
}

const botInstanceToken: SecretColumn = {
  purpose: 'bot_instance.token',
  table: 'bot_instances',
  ciphertextColumn: 'token_ciphertext',
  keyIdColumn: 'token_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({ ciphertext: botInstances.tokenCiphertext, keyId: botInstances.tokenKeyId })
      .from(botInstances);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: botInstances.id })
      .from(botInstances)
      .where(cursor === null ? undefined : gt(botInstances.id, cursor))
      .orderBy(asc(botInstances.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: botInstances.id,
        tenantId: botInstances.tenantId,
        ciphertext: botInstances.tokenCiphertext,
        keyId: botInstances.tokenKeyId,
      })
      .from(botInstances)
      .where(eq(botInstances.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(botInstances)
      .set({ tokenCiphertext: next.ciphertext, tokenKeyId: next.keyId })
      .where(and(eq(botInstances.id, id), eq(botInstances.tokenCiphertext, expectedCiphertext)))
      .returning({ id: botInstances.id });
    return updated.length > 0;
  },
};

/**
 * The three panel credential columns.
 *
 * They share a table and a row, so `id` is the panel id for all three and the
 * PURPOSE is the only thing separating their AEAD contexts. That is what makes
 * a password ciphertext moved into the username column fail to decrypt, and it
 * is why `panel.username`, `panel.password` and `panel.api_token` are three
 * purposes rather than one.
 *
 * Built by a factory because the three differ only in which column they name —
 * but the UPDATE is passed in as a closure written at each call site rather
 * than assembled from a column name here. That is not style. Drizzle's `.set()`
 * keys on the TypeScript property (`usernameCiphertext`), while a column
 * handle's `.name` is the SQL identifier (`username_ciphertext`); building the
 * update from the latter type-checks, compiles, and silently updates nothing.
 * A rewrap would then report success for every row and re-encrypt none of them,
 * which is the worst available outcome — `secrets status` would keep showing
 * the old key and nobody could explain why. Written per call site, the field
 * names are checked against the table.
 *
 * The read predicates take `AnyPgColumn`, which is the one place a handle is
 * held loosely. A wrong column there produces a wrong COUNT, which `secrets
 * status` shows; a wrong column in the update produces silent data loss.
 */
interface PanelCredentialColumn {
  readonly ciphertext: AnyPgColumn;
  readonly keyId: AnyPgColumn;
  readonly ciphertextName: string;
  readonly keyIdName: string;
  /** Written at the call site, so Drizzle checks the field names against the table. */
  readonly toUpdate: (next: {
    ciphertext: string;
    keyId: string;
  }) => Partial<typeof panelCredentials.$inferInsert>;
}

function panelCredentialColumn(
  purpose: SecretPurpose,
  columns: PanelCredentialColumn,
): SecretColumn {
  return {
    purpose,
    table: 'panel_credentials',
    ciphertextColumn: columns.ciphertextName,
    keyIdColumn: columns.keyIdName,
    entityIdColumn: 'panel_id',

    async all(db) {
      const rows = await db
        .select({ ciphertext: columns.ciphertext, keyId: columns.keyId })
        .from(panelCredentials)
        .where(isNotNull(columns.ciphertext));
      // A row with this credential unset is not a stored secret and must not be
      // counted as one: `secrets status` would report more envelopes than
      // exist, and `retire-check` would count a dependency on a key that
      // nothing is actually using — which is the one direction that error must
      // never go, because it would block a retirement that was safe.
      return rows.flatMap((row) =>
        typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
          ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
          : [],
      );
    },

    async page(db, cursor, limit) {
      const rows = await db
        .select({ id: panelCredentials.panelId })
        .from(panelCredentials)
        .where(
          cursor === null
            ? isNotNull(columns.ciphertext)
            : and(isNotNull(columns.ciphertext), gt(panelCredentials.panelId, cursor)),
        )
        .orderBy(asc(panelCredentials.panelId))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async lock(tx, id) {
      const [row] = await tx
        .select({
          id: panelCredentials.panelId,
          tenantId: panelCredentials.tenantId,
          ciphertext: columns.ciphertext,
          keyId: columns.keyId,
        })
        .from(panelCredentials)
        .where(eq(panelCredentials.panelId, id))
        .for('update')
        .limit(1);
      if (row === undefined) return null;
      // Locked, and this particular credential is not set on it. Not an error:
      // a panel with a password and no API token is ordinary.
      if (typeof row.ciphertext !== 'string' || typeof row.keyId !== 'string') return null;
      return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
    },

    async replace(tx, id, expectedCiphertext, next) {
      const updated = await tx
        .update(panelCredentials)
        .set(columns.toUpdate(next))
        .where(and(eq(panelCredentials.panelId, id), eq(columns.ciphertext, expectedCiphertext)))
        .returning({ id: panelCredentials.panelId });
      return updated.length > 0;
    },
  };
}

const panelUsername = panelCredentialColumn('panel.username', {
  ciphertext: panelCredentials.usernameCiphertext,
  keyId: panelCredentials.usernameKeyId,
  ciphertextName: 'username_ciphertext',
  keyIdName: 'username_key_id',
  toUpdate: (next) => ({ usernameCiphertext: next.ciphertext, usernameKeyId: next.keyId }),
});

const panelPassword = panelCredentialColumn('panel.password', {
  ciphertext: panelCredentials.passwordCiphertext,
  keyId: panelCredentials.passwordKeyId,
  ciphertextName: 'password_ciphertext',
  keyIdName: 'password_key_id',
  toUpdate: (next) => ({ passwordCiphertext: next.ciphertext, passwordKeyId: next.keyId }),
});

const panelApiToken = panelCredentialColumn('panel.api_token', {
  ciphertext: panelCredentials.apiTokenCiphertext,
  keyId: panelCredentials.apiTokenKeyId,
  ciphertextName: 'api_token_ciphertext',
  keyIdName: 'api_token_key_id',
  toUpdate: (next) => ({ apiTokenCiphertext: next.ciphertext, apiTokenKeyId: next.keyId }),
});

/**
 * An external payment gateway's API key (WP11A, TonPays).
 *
 * One row per `(tenant, provider)` with its own surrogate `id`, which is the entity the
 * AEAD context names — so a key copied into another tenant's row, or onto another
 * provider's, recomputes a different context and fails authentication. The column is
 * NOT NULL: a row exists only once a key has been set, and there is no clear path.
 */
const paymentGatewayApiKey: SecretColumn = {
  purpose: 'payment_gateway.api_key',
  table: 'payment_gateway_credentials',
  ciphertextColumn: 'api_key_ciphertext',
  keyIdColumn: 'api_key_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: paymentGatewayCredentials.apiKeyCiphertext,
        keyId: paymentGatewayCredentials.apiKeyKeyId,
      })
      .from(paymentGatewayCredentials);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: paymentGatewayCredentials.id })
      .from(paymentGatewayCredentials)
      .where(cursor === null ? undefined : gt(paymentGatewayCredentials.id, cursor))
      .orderBy(asc(paymentGatewayCredentials.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: paymentGatewayCredentials.id,
        tenantId: paymentGatewayCredentials.tenantId,
        ciphertext: paymentGatewayCredentials.apiKeyCiphertext,
        keyId: paymentGatewayCredentials.apiKeyKeyId,
      })
      .from(paymentGatewayCredentials)
      .where(eq(paymentGatewayCredentials.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(paymentGatewayCredentials)
      .set({ apiKeyCiphertext: next.ciphertext, apiKeyKeyId: next.keyId })
      .where(
        and(
          eq(paymentGatewayCredentials.id, id),
          eq(paymentGatewayCredentials.apiKeyCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: paymentGatewayCredentials.id });
    return updated.length > 0;
  },
};

/**
 * A payment route's webhook signing secret (NOWPayments' IPN secret,
 * `docs/nowpayments-gateway-audit.md` §5.6), on the same row as the key, under its own
 * purpose. NULLABLE: a route that signs nothing never has one, so the panel-credential
 * rule applies — a row without it is not a stored secret and is never counted as one.
 */
function webhookSecretColumn(previousTonPaysV2: boolean): SecretColumn {
  const ciphertext = previousTonPaysV2
    ? paymentGatewayCredentials.tonPaysV2PreviousWebhookSecretCiphertext
    : paymentGatewayCredentials.webhookSecretCiphertext;
  const keyId = previousTonPaysV2
    ? paymentGatewayCredentials.tonPaysV2PreviousWebhookSecretKeyId
    : paymentGatewayCredentials.webhookSecretKeyId;
  return {
    purpose: previousTonPaysV2
      ? 'payment_gateway.tonpays_v2_previous_webhook_secret'
      : 'payment_gateway.webhook_secret',
    table: 'payment_gateway_credentials',
    ciphertextColumn: ciphertext.name,
    keyIdColumn: keyId.name,
    entityIdColumn: 'id',

    async all(db) {
      const rows = await db
        .select({
          ciphertext: ciphertext,
          keyId: keyId,
        })
        .from(paymentGatewayCredentials)
        .where(isNotNull(ciphertext));
      return rows.flatMap((row) =>
        typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
          ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
          : [],
      );
    },

    async page(db, cursor, limit) {
      const rows = await db
        .select({ id: paymentGatewayCredentials.id })
        .from(paymentGatewayCredentials)
        .where(
          cursor === null
            ? isNotNull(ciphertext)
            : and(isNotNull(ciphertext), gt(paymentGatewayCredentials.id, cursor)),
        )
        .orderBy(asc(paymentGatewayCredentials.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async lock(tx, id) {
      const [row] = await tx
        .select({
          id: paymentGatewayCredentials.id,
          tenantId: paymentGatewayCredentials.tenantId,
          ciphertext: ciphertext,
          keyId: keyId,
        })
        .from(paymentGatewayCredentials)
        .where(eq(paymentGatewayCredentials.id, id))
        .for('update')
        .limit(1);
      if (row === undefined) return null;
      if (typeof row.ciphertext !== 'string' || typeof row.keyId !== 'string') return null;
      return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
    },

    async replace(tx, id, expectedCiphertext, next) {
      const updated = await tx
        .update(paymentGatewayCredentials)
        .set(
          previousTonPaysV2
            ? {
                tonPaysV2PreviousWebhookSecretCiphertext: next.ciphertext,
                tonPaysV2PreviousWebhookSecretKeyId: next.keyId,
              }
            : { webhookSecretCiphertext: next.ciphertext, webhookSecretKeyId: next.keyId },
        )
        .where(and(eq(paymentGatewayCredentials.id, id), eq(ciphertext, expectedCiphertext)))
        .returning({ id: paymentGatewayCredentials.id });
      return updated.length > 0;
    },
  };
}

/**
 * A payment route's separate INQUIRY key (CentralPay's verify key,
 * `docs/centralpay-gateway-audit.md` §3), on the same row as the API key, under its own
 * purpose. NULLABLE for the webhook secret's reason: a route with no separate inquiry key
 * never has one, and a row without it is never counted as a stored secret.
 */
const paymentGatewayVerifyKey: SecretColumn = {
  purpose: 'payment_gateway.verify_key',
  table: 'payment_gateway_credentials',
  ciphertextColumn: 'verify_key_ciphertext',
  keyIdColumn: 'verify_key_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({
        ciphertext: paymentGatewayCredentials.verifyKeyCiphertext,
        keyId: paymentGatewayCredentials.verifyKeyKeyId,
      })
      .from(paymentGatewayCredentials)
      .where(isNotNull(paymentGatewayCredentials.verifyKeyCiphertext));
    return rows.flatMap((row) =>
      typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: paymentGatewayCredentials.id })
      .from(paymentGatewayCredentials)
      .where(
        cursor === null
          ? isNotNull(paymentGatewayCredentials.verifyKeyCiphertext)
          : and(
              isNotNull(paymentGatewayCredentials.verifyKeyCiphertext),
              gt(paymentGatewayCredentials.id, cursor),
            ),
      )
      .orderBy(asc(paymentGatewayCredentials.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: paymentGatewayCredentials.id,
        tenantId: paymentGatewayCredentials.tenantId,
        ciphertext: paymentGatewayCredentials.verifyKeyCiphertext,
        keyId: paymentGatewayCredentials.verifyKeyKeyId,
      })
      .from(paymentGatewayCredentials)
      .where(eq(paymentGatewayCredentials.id, id))
      .for('update')
      .limit(1);
    if (row === undefined) return null;
    if (typeof row.ciphertext !== 'string' || typeof row.keyId !== 'string') return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(paymentGatewayCredentials)
      .set({ verifyKeyCiphertext: next.ciphertext, verifyKeyKeyId: next.keyId })
      .where(
        and(
          eq(paymentGatewayCredentials.id, id),
          eq(paymentGatewayCredentials.verifyKeyCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: paymentGatewayCredentials.id });
    return updated.length > 0;
  },
};

/**
 * A refund card sealed for the gateway worker (Round 6, `gateway_provider_requests`). NULLABLE
 * and short-lived: it exists only while a refund request is REQUESTED, and the worker's send
 * stamp wipes it (a CHECK says so), so most rows hold none and a row without it is never
 * counted as a stored secret. The entity in the AEAD context is the request row's own id.
 */
const paymentGatewayRefundCard: SecretColumn = {
  purpose: 'payment_gateway.refund_card',
  table: 'gateway_provider_requests',
  ciphertextColumn: 'refund_card_ciphertext',
  keyIdColumn: 'refund_card_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({
        ciphertext: gatewayProviderRequests.refundCardCiphertext,
        keyId: gatewayProviderRequests.refundCardKeyId,
      })
      .from(gatewayProviderRequests)
      .where(isNotNull(gatewayProviderRequests.refundCardCiphertext));
    return rows.flatMap((row) =>
      typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: gatewayProviderRequests.id })
      .from(gatewayProviderRequests)
      .where(
        cursor === null
          ? isNotNull(gatewayProviderRequests.refundCardCiphertext)
          : and(
              isNotNull(gatewayProviderRequests.refundCardCiphertext),
              gt(gatewayProviderRequests.id, cursor),
            ),
      )
      .orderBy(asc(gatewayProviderRequests.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: gatewayProviderRequests.id,
        tenantId: gatewayProviderRequests.tenantId,
        ciphertext: gatewayProviderRequests.refundCardCiphertext,
        keyId: gatewayProviderRequests.refundCardKeyId,
      })
      .from(gatewayProviderRequests)
      .where(eq(gatewayProviderRequests.id, id))
      .for('update')
      .limit(1);
    if (row === undefined) return null;
    if (typeof row.ciphertext !== 'string' || typeof row.keyId !== 'string') return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(gatewayProviderRequests)
      .set({ refundCardCiphertext: next.ciphertext, refundCardKeyId: next.keyId })
      .where(
        and(
          eq(gatewayProviderRequests.id, id),
          eq(gatewayProviderRequests.refundCardCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: gatewayProviderRequests.id });
    return updated.length > 0;
  },
};

/**
 * An administrator's TOTP shared secret (Phase D2). One row per administrator; the
 * entity in the AEAD context is the factor row's own id. NOT NULL: a row exists only
 * while a factor is pending or active, and disabling deletes it.
 */
const adminTotpSecret: SecretColumn = {
  purpose: 'admin.totp_secret',
  table: 'admin_totp_factors',
  ciphertextColumn: 'totp_secret_ciphertext',
  keyIdColumn: 'totp_secret_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: adminTotpFactors.totpSecretCiphertext,
        keyId: adminTotpFactors.totpSecretKeyId,
      })
      .from(adminTotpFactors);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: adminTotpFactors.id })
      .from(adminTotpFactors)
      .where(cursor === null ? undefined : gt(adminTotpFactors.id, cursor))
      .orderBy(asc(adminTotpFactors.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: adminTotpFactors.id,
        tenantId: adminTotpFactors.tenantId,
        ciphertext: adminTotpFactors.totpSecretCiphertext,
        keyId: adminTotpFactors.totpSecretKeyId,
      })
      .from(adminTotpFactors)
      .where(eq(adminTotpFactors.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(adminTotpFactors)
      .set({ totpSecretCiphertext: next.ciphertext, totpSecretKeyId: next.keyId })
      .where(
        and(
          eq(adminTotpFactors.id, id),
          eq(adminTotpFactors.totpSecretCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: adminTotpFactors.id });
    return updated.length > 0;
  },
};

/**
 * Phase 6A PR-3: the creator panel's own TOTP secret (`hosting_totp_factors`), separate from
 * the sign-in factor's. The entity in the AEAD context is the factor row's own id.
 */
const hostingTotpSecret: SecretColumn = {
  purpose: 'hosting.totp_secret',
  table: 'hosting_totp_factors',
  ciphertextColumn: 'totp_secret_ciphertext',
  keyIdColumn: 'totp_secret_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: hostingTotpFactors.totpSecretCiphertext,
        keyId: hostingTotpFactors.totpSecretKeyId,
      })
      .from(hostingTotpFactors);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: hostingTotpFactors.id })
      .from(hostingTotpFactors)
      .where(cursor === null ? undefined : gt(hostingTotpFactors.id, cursor))
      .orderBy(asc(hostingTotpFactors.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: hostingTotpFactors.id,
        tenantId: hostingTotpFactors.tenantId,
        ciphertext: hostingTotpFactors.totpSecretCiphertext,
        keyId: hostingTotpFactors.totpSecretKeyId,
      })
      .from(hostingTotpFactors)
      .where(eq(hostingTotpFactors.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(hostingTotpFactors)
      .set({ totpSecretCiphertext: next.ciphertext, totpSecretKeyId: next.keyId })
      .where(
        and(
          eq(hostingTotpFactors.id, id),
          eq(hostingTotpFactors.totpSecretCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: hostingTotpFactors.id });
    return updated.length > 0;
  },
};

/**
 * PR-4: a reseller's optional TOTP secret for the reseller web panel
 * (`reseller_web_totp_factors`), separate from both admin factors. The entity in the AEAD
 * context is the factor row's own id.
 */
const resellerWebTotpSecret: SecretColumn = {
  purpose: 'reseller_web.totp_secret',
  table: 'reseller_web_totp_factors',
  ciphertextColumn: 'totp_secret_ciphertext',
  keyIdColumn: 'totp_secret_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: resellerWebTotpFactors.totpSecretCiphertext,
        keyId: resellerWebTotpFactors.totpSecretKeyId,
      })
      .from(resellerWebTotpFactors);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: resellerWebTotpFactors.id })
      .from(resellerWebTotpFactors)
      .where(cursor === null ? undefined : gt(resellerWebTotpFactors.id, cursor))
      .orderBy(asc(resellerWebTotpFactors.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: resellerWebTotpFactors.id,
        tenantId: resellerWebTotpFactors.tenantId,
        ciphertext: resellerWebTotpFactors.totpSecretCiphertext,
        keyId: resellerWebTotpFactors.totpSecretKeyId,
      })
      .from(resellerWebTotpFactors)
      .where(eq(resellerWebTotpFactors.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(resellerWebTotpFactors)
      .set({ totpSecretCiphertext: next.ciphertext, totpSecretKeyId: next.keyId })
      .where(
        and(
          eq(resellerWebTotpFactors.id, id),
          eq(resellerWebTotpFactors.totpSecretCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: resellerWebTotpFactors.id });
    return updated.length > 0;
  },
};

// TB4: a tenant's key for one AI provider (ADR-0034 §8).
const supportAiProviderApiKey: SecretColumn = {
  purpose: 'support_ai_provider.api_key',
  table: 'support_ai_provider_credentials',
  ciphertextColumn: 'api_key_ciphertext',
  keyIdColumn: 'api_key_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: supportAiProviderCredentials.apiKeyCiphertext,
        keyId: supportAiProviderCredentials.apiKeyKeyId,
      })
      .from(supportAiProviderCredentials);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: supportAiProviderCredentials.id })
      .from(supportAiProviderCredentials)
      .where(cursor === null ? undefined : gt(supportAiProviderCredentials.id, cursor))
      .orderBy(asc(supportAiProviderCredentials.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: supportAiProviderCredentials.id,
        tenantId: supportAiProviderCredentials.tenantId,
        ciphertext: supportAiProviderCredentials.apiKeyCiphertext,
        keyId: supportAiProviderCredentials.apiKeyKeyId,
      })
      .from(supportAiProviderCredentials)
      .where(eq(supportAiProviderCredentials.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(supportAiProviderCredentials)
      .set({ apiKeyCiphertext: next.ciphertext, apiKeyKeyId: next.keyId })
      .where(
        and(
          eq(supportAiProviderCredentials.id, id),
          eq(supportAiProviderCredentials.apiKeyCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: supportAiProviderCredentials.id });
    return updated.length > 0;
  },
};

// Mirza `.nxpkg` importer: one package's key, erased (NULL) when its import is terminal.
const legacyNxpkgPackageKey: SecretColumn = {
  purpose: 'legacy_migration.package_key',
  table: 'legacy_nxpkg_imports',
  ciphertextColumn: 'key_ciphertext',
  keyIdColumn: 'key_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({
        ciphertext: legacyNxpkgImports.keyCiphertext,
        keyId: legacyNxpkgImports.keyKeyId,
      })
      .from(legacyNxpkgImports)
      .where(isNotNull(legacyNxpkgImports.keyCiphertext));
    return rows.flatMap((row) =>
      row.ciphertext !== null && row.keyId !== null
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const present = isNotNull(legacyNxpkgImports.keyCiphertext);
    const rows = await db
      .select({ id: legacyNxpkgImports.id })
      .from(legacyNxpkgImports)
      .where(cursor === null ? present : and(present, gt(legacyNxpkgImports.id, cursor)))
      .orderBy(asc(legacyNxpkgImports.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: legacyNxpkgImports.id,
        tenantId: legacyNxpkgImports.tenantId,
        ciphertext: legacyNxpkgImports.keyCiphertext,
        keyId: legacyNxpkgImports.keyKeyId,
      })
      .from(legacyNxpkgImports)
      .where(eq(legacyNxpkgImports.id, id))
      .for('update')
      .limit(1);
    if (!row || row.ciphertext === null || row.keyId === null) return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(legacyNxpkgImports)
      .set({ keyCiphertext: next.ciphertext, keyKeyId: next.keyId })
      .where(
        and(
          eq(legacyNxpkgImports.id, id),
          eq(legacyNxpkgImports.keyCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: legacyNxpkgImports.id });
    return updated.length > 0;
  },
};

// E4: the owner-set backup password; superseded rows stay (their archives still open).
const backupArchivePassword: SecretColumn = {
  purpose: 'backup.archive_password',
  table: 'backup_archive_passwords',
  ciphertextColumn: 'password_ciphertext',
  keyIdColumn: 'password_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: backupArchivePasswords.passwordCiphertext,
        keyId: backupArchivePasswords.passwordKeyId,
      })
      .from(backupArchivePasswords);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: backupArchivePasswords.id })
      .from(backupArchivePasswords)
      .where(cursor === null ? undefined : gt(backupArchivePasswords.id, cursor))
      .orderBy(asc(backupArchivePasswords.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: backupArchivePasswords.id,
        tenantId: backupArchivePasswords.tenantId,
        ciphertext: backupArchivePasswords.passwordCiphertext,
        keyId: backupArchivePasswords.passwordKeyId,
      })
      .from(backupArchivePasswords)
      .where(eq(backupArchivePasswords.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(backupArchivePasswords)
      .set({ passwordCiphertext: next.ciphertext, passwordKeyId: next.keyId })
      .where(
        and(
          eq(backupArchivePasswords.id, id),
          eq(backupArchivePasswords.passwordCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: backupArchivePasswords.id });
    return updated.length > 0;
  },
};

/**
 * R10 D4: a gift card batch's sealed export — the batch's plaintext codes, kept for 24 hours
 * so the operator can download them. NULLABLE and short-lived: the worker's sweep sets both
 * columns to NULL once the window passes (a CHECK keeps them NULL together), so a row without
 * it is never counted as a stored secret. The entity in the AEAD context is the batch row's id.
 */
const giftCardBatchExport: SecretColumn = {
  purpose: 'gift_card.batch_export',
  table: 'gift_card_batches',
  ciphertextColumn: 'export_ciphertext',
  keyIdColumn: 'export_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({ ciphertext: giftCardBatches.exportCiphertext, keyId: giftCardBatches.exportKeyId })
      .from(giftCardBatches)
      .where(isNotNull(giftCardBatches.exportCiphertext));
    return rows.flatMap((row) =>
      typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: giftCardBatches.id })
      .from(giftCardBatches)
      .where(
        cursor === null
          ? isNotNull(giftCardBatches.exportCiphertext)
          : and(isNotNull(giftCardBatches.exportCiphertext), gt(giftCardBatches.id, cursor)),
      )
      .orderBy(asc(giftCardBatches.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: giftCardBatches.id,
        tenantId: giftCardBatches.tenantId,
        ciphertext: giftCardBatches.exportCiphertext,
        keyId: giftCardBatches.exportKeyId,
      })
      .from(giftCardBatches)
      .where(eq(giftCardBatches.id, id))
      .for('update')
      .limit(1);
    if (row === undefined) return null;
    if (typeof row.ciphertext !== 'string' || typeof row.keyId !== 'string') return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(giftCardBatches)
      .set({ exportCiphertext: next.ciphertext, exportKeyId: next.keyId })
      .where(
        and(eq(giftCardBatches.id, id), eq(giftCardBatches.exportCiphertext, expectedCiphertext)),
      )
      .returning({ id: giftCardBatches.id });
    return updated.length > 0;
  },
};

/**
 * Phase 6B PR-2 (ADR-0039 § 7): a hosted bot's archive password, set by the installation owner
 * on its `hosted_bot_backup_policies` row (the INSTALLATION tenant's). NULLABLE: a bot with no
 * password has none, and such a row is not a stored secret. The entity is the policy row's id.
 */
const hostedArchivePassword: SecretColumn = {
  purpose: 'hosting.archive_password',
  table: 'hosted_bot_backup_policies',
  ciphertextColumn: 'password_ciphertext',
  keyIdColumn: 'password_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({
        ciphertext: hostedBotBackupPolicies.passwordCiphertext,
        keyId: hostedBotBackupPolicies.passwordKeyId,
      })
      .from(hostedBotBackupPolicies)
      .where(isNotNull(hostedBotBackupPolicies.passwordCiphertext));
    return rows.flatMap((row) =>
      typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: hostedBotBackupPolicies.id })
      .from(hostedBotBackupPolicies)
      .where(
        cursor === null
          ? isNotNull(hostedBotBackupPolicies.passwordCiphertext)
          : and(
              isNotNull(hostedBotBackupPolicies.passwordCiphertext),
              gt(hostedBotBackupPolicies.id, cursor),
            ),
      )
      .orderBy(asc(hostedBotBackupPolicies.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: hostedBotBackupPolicies.id,
        tenantId: hostedBotBackupPolicies.tenantId,
        ciphertext: hostedBotBackupPolicies.passwordCiphertext,
        keyId: hostedBotBackupPolicies.passwordKeyId,
      })
      .from(hostedBotBackupPolicies)
      .where(eq(hostedBotBackupPolicies.id, id))
      .for('update')
      .limit(1);
    if (row === undefined || row.ciphertext === null || row.keyId === null) return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(hostedBotBackupPolicies)
      .set({ passwordCiphertext: next.ciphertext, passwordKeyId: next.keyId })
      .where(
        and(
          eq(hostedBotBackupPolicies.id, id),
          eq(hostedBotBackupPolicies.passwordCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: hostedBotBackupPolicies.id });
    return updated.length > 0;
  },
};

/**
 * Reseller-phase PR-6: a reseller's dedicated-bot token, sealed on their request row (the
 * INSTALLATION tenant's) until the owner hands it to the hosted bot's activation. NOT NULL.
 */
const resellerBotToken: SecretColumn = {
  purpose: 'hosting.reseller_bot_token',
  table: 'reseller_bot_requests',
  ciphertextColumn: 'token_ciphertext',
  keyIdColumn: 'token_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({
        ciphertext: resellerBotRequests.tokenCiphertext,
        keyId: resellerBotRequests.tokenKeyId,
      })
      .from(resellerBotRequests);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: resellerBotRequests.id })
      .from(resellerBotRequests)
      .where(cursor === null ? undefined : gt(resellerBotRequests.id, cursor))
      .orderBy(asc(resellerBotRequests.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: resellerBotRequests.id,
        tenantId: resellerBotRequests.tenantId,
        ciphertext: resellerBotRequests.tokenCiphertext,
        keyId: resellerBotRequests.tokenKeyId,
      })
      .from(resellerBotRequests)
      .where(eq(resellerBotRequests.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(resellerBotRequests)
      .set({ tokenCiphertext: next.ciphertext, tokenKeyId: next.keyId })
      .where(
        and(
          eq(resellerBotRequests.id, id),
          eq(resellerBotRequests.tokenCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: resellerBotRequests.id });
    return updated.length > 0;
  },
};

/**
 * Reseller-phase PR-6: the newest one-time activation link of a reseller's dedicated bot,
 * sealed on the request row only so the notification lane can send it. NULLABLE.
 */
const resellerActivationLink: SecretColumn = {
  purpose: 'hosting.reseller_activation_link',
  table: 'reseller_bot_requests',
  ciphertextColumn: 'activation_link_ciphertext',
  keyIdColumn: 'activation_link_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({
        ciphertext: resellerBotRequests.activationLinkCiphertext,
        keyId: resellerBotRequests.activationLinkKeyId,
      })
      .from(resellerBotRequests)
      .where(isNotNull(resellerBotRequests.activationLinkCiphertext));
    return rows.flatMap((row) =>
      typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: resellerBotRequests.id })
      .from(resellerBotRequests)
      .where(
        cursor === null
          ? isNotNull(resellerBotRequests.activationLinkCiphertext)
          : and(
              isNotNull(resellerBotRequests.activationLinkCiphertext),
              gt(resellerBotRequests.id, cursor),
            ),
      )
      .orderBy(asc(resellerBotRequests.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: resellerBotRequests.id,
        tenantId: resellerBotRequests.tenantId,
        ciphertext: resellerBotRequests.activationLinkCiphertext,
        keyId: resellerBotRequests.activationLinkKeyId,
      })
      .from(resellerBotRequests)
      .where(eq(resellerBotRequests.id, id))
      .for('update')
      .limit(1);
    if (row === undefined || row.ciphertext === null || row.keyId === null) return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(resellerBotRequests)
      .set({ activationLinkCiphertext: next.ciphertext, activationLinkKeyId: next.keyId })
      .where(
        and(
          eq(resellerBotRequests.id, id),
          eq(resellerBotRequests.activationLinkCiphertext, expectedCiphertext),
        ),
      )
      .returning({ id: resellerBotRequests.id });
    return updated.length > 0;
  },
};

const digitalInventoryCode: SecretColumn = {
  purpose: 'digital_inventory.code',
  table: 'dp_inventory_items',
  ciphertextColumn: 'code_ciphertext',
  keyIdColumn: 'code_key_id',
  entityIdColumn: 'id',

  async all(db) {
    return db
      .select({ ciphertext: dpInventoryItems.codeCiphertext, keyId: dpInventoryItems.codeKeyId })
      .from(dpInventoryItems);
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: dpInventoryItems.id })
      .from(dpInventoryItems)
      .where(cursor === null ? undefined : gt(dpInventoryItems.id, cursor))
      .orderBy(asc(dpInventoryItems.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: dpInventoryItems.id,
        tenantId: dpInventoryItems.tenantId,
        ciphertext: dpInventoryItems.codeCiphertext,
        keyId: dpInventoryItems.codeKeyId,
      })
      .from(dpInventoryItems)
      .where(eq(dpInventoryItems.id, id))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(dpInventoryItems)
      .set({ codeCiphertext: next.ciphertext, codeKeyId: next.keyId })
      .where(
        and(eq(dpInventoryItems.id, id), eq(dpInventoryItems.codeCiphertext, expectedCiphertext)),
      )
      .returning({ id: dpInventoryItems.id });
    return updated.length > 0;
  },
};

const digitalOrderInput: SecretColumn = {
  purpose: 'digital_order.input',
  table: 'dp_order_lines',
  ciphertextColumn: 'inputs_ciphertext',
  keyIdColumn: 'inputs_key_id',
  entityIdColumn: 'id',

  async all(db) {
    const rows = await db
      .select({ ciphertext: dpOrderLines.inputsCiphertext, keyId: dpOrderLines.inputsKeyId })
      .from(dpOrderLines)
      .where(isNotNull(dpOrderLines.inputsCiphertext));
    return rows.flatMap((row) =>
      row.ciphertext !== null && row.keyId !== null
        ? [{ ciphertext: row.ciphertext, keyId: row.keyId }]
        : [],
    );
  },

  async page(db, cursor, limit) {
    const rows = await db
      .select({ id: dpOrderLines.id })
      .from(dpOrderLines)
      .where(
        and(
          isNotNull(dpOrderLines.inputsCiphertext),
          cursor === null ? undefined : gt(dpOrderLines.id, cursor),
        ),
      )
      .orderBy(asc(dpOrderLines.id))
      .limit(limit);
    return rows.map((row) => row.id);
  },

  async lock(tx, id) {
    const [row] = await tx
      .select({
        id: dpOrderLines.id,
        tenantId: dpOrderLines.tenantId,
        ciphertext: dpOrderLines.inputsCiphertext,
        keyId: dpOrderLines.inputsKeyId,
      })
      .from(dpOrderLines)
      .where(eq(dpOrderLines.id, id))
      .for('update')
      .limit(1);
    if (row === undefined || row.ciphertext === null || row.keyId === null) return null;
    return { id: row.id, tenantId: row.tenantId, ciphertext: row.ciphertext, keyId: row.keyId };
  },

  async replace(tx, id, expectedCiphertext, next) {
    const updated = await tx
      .update(dpOrderLines)
      .set({ inputsCiphertext: next.ciphertext, inputsKeyId: next.keyId })
      .where(and(eq(dpOrderLines.id, id), eq(dpOrderLines.inputsCiphertext, expectedCiphertext)))
      .returning({ id: dpOrderLines.id });
    return updated.length > 0;
  },
};

/** A nullable or required envelope on a row of its own table, named by one uuid column. */
function envelope(
  purpose: SecretPurpose,
  source: PgTable,
  columns: {
    readonly id: AnyPgColumn;
    readonly tenantId: AnyPgColumn;
    readonly ciphertext: AnyPgColumn;
    readonly keyId: AnyPgColumn;
  },
  set: (next: { ciphertext: string; keyId: string }) => Record<string, string>,
): SecretColumn {
  const { id: entity, tenantId, ciphertext, keyId } = columns;
  const present = (row: { ciphertext: unknown; keyId: unknown }) =>
    typeof row.ciphertext === 'string' && typeof row.keyId === 'string'
      ? { ciphertext: row.ciphertext, keyId: row.keyId }
      : null;
  return {
    purpose,
    table: getTableName(source),
    ciphertextColumn: ciphertext.name,
    keyIdColumn: keyId.name,
    entityIdColumn: entity.name,
    async all(db) {
      const rows = await db.select({ ciphertext, keyId }).from(source).where(isNotNull(ciphertext));
      return rows.flatMap((row) => present(row) ?? []);
    },
    async page(db, cursor, limit) {
      const rows = await db
        .select({ id: entity })
        .from(source)
        .where(and(isNotNull(ciphertext), cursor === null ? undefined : gt(entity, cursor)))
        .orderBy(asc(entity))
        .limit(limit);
      return rows.map((row) => String(row.id));
    },
    async lock(tx, id) {
      const [row] = await tx
        .select({ id: entity, tenantId, ciphertext, keyId })
        .from(source)
        .where(eq(entity, id))
        .for('update')
        .limit(1);
      const value = row === undefined ? null : present(row);
      return row === undefined || value === null
        ? null
        : { id: String(row.id), tenantId: String(row.tenantId), ...value };
    },
    async replace(tx, id, expectedCiphertext, next) {
      const updated = await tx
        .update(source)
        .set(set(next))
        .where(and(eq(entity, id), eq(ciphertext, expectedCiphertext)))
        .returning({ id: entity });
      return updated.length > 0;
    },
  };
}

const { id: digitalAccountId, tenantId: digitalAccountTenant } = digitalGatewayCredentials;
const digitalAccount = { id: digitalAccountId, tenantId: digitalAccountTenant };

export const SECRET_COLUMNS: readonly SecretColumn[] = [
  botInstanceToken,
  panelUsername,
  panelPassword,
  panelApiToken,
  paymentGatewayApiKey,
  webhookSecretColumn(false),
  webhookSecretColumn(true),
  paymentGatewayVerifyKey,
  paymentGatewayRefundCard,
  adminTotpSecret,
  hostingTotpSecret,
  resellerWebTotpSecret,
  supportAiProviderApiKey,
  legacyNxpkgPackageKey,
  backupArchivePassword,
  giftCardBatchExport,
  hostedArchivePassword,
  resellerBotToken,
  resellerActivationLink,
  digitalInventoryCode,
  envelope(
    'digital_inventory.digest_key',
    dpInventoryDigestKeys,
    {
      id: dpInventoryDigestKeys.tenantId,
      tenantId: dpInventoryDigestKeys.tenantId,
      ciphertext: dpInventoryDigestKeys.digestCiphertext,
      keyId: dpInventoryDigestKeys.digestKeyId,
    },
    (next) => ({ digestCiphertext: next.ciphertext, digestKeyId: next.keyId }),
  ),
  digitalOrderInput,
  envelope(
    'digital_gateway.api_key',
    digitalGatewayCredentials,
    {
      ...digitalAccount,
      ciphertext: digitalGatewayCredentials.apiKeyCiphertext,
      keyId: digitalGatewayCredentials.apiKeyKeyId,
    },
    ({ ciphertext, keyId }) => ({ apiKeyCiphertext: ciphertext, apiKeyKeyId: keyId }),
  ),
  envelope(
    'digital_gateway.webhook_secret',
    digitalGatewayCredentials,
    {
      ...digitalAccount,
      ciphertext: digitalGatewayCredentials.webhookSecretCiphertext,
      keyId: digitalGatewayCredentials.webhookSecretKeyId,
    },
    ({ ciphertext, keyId }) => ({ webhookSecretCiphertext: ciphertext, webhookSecretKeyId: keyId }),
  ),
  envelope(
    'digital_gateway.previous_webhook_secret',
    digitalGatewayCredentials,
    {
      ...digitalAccount,
      ciphertext: digitalGatewayCredentials.tonPaysV2PreviousWebhookSecretCiphertext,
      keyId: digitalGatewayCredentials.tonPaysV2PreviousWebhookSecretKeyId,
    },
    ({ ciphertext, keyId }) => ({
      tonPaysV2PreviousWebhookSecretCiphertext: ciphertext,
      tonPaysV2PreviousWebhookSecretKeyId: keyId,
    }),
  ),
  envelope(
    'digital_gateway.verify_key',
    digitalGatewayCredentials,
    {
      ...digitalAccount,
      ciphertext: digitalGatewayCredentials.verifyKeyCiphertext,
      keyId: digitalGatewayCredentials.verifyKeyKeyId,
    },
    ({ ciphertext, keyId }) => ({ verifyKeyCiphertext: ciphertext, verifyKeyKeyId: keyId }),
  ),
  envelope(
    'digital_order.delivery',
    dpManualDeliveries,
    {
      id: dpManualDeliveries.stepId,
      tenantId: dpManualDeliveries.tenantId,
      ciphertext: dpManualDeliveries.bodyCiphertext,
      keyId: dpManualDeliveries.bodyKeyId,
    },
    ({ ciphertext, keyId }) => ({ bodyCiphertext: ciphertext, bodyKeyId: keyId }),
  ),
];
