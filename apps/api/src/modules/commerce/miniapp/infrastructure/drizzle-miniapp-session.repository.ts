import { and, eq, inArray, lte } from 'drizzle-orm';
import type { BotInstanceId, TenantContext, TenantId, UserId } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  miniAppDownloadGrants as grants,
  miniAppSessions,
} from '../../../../infrastructure/persistence/schema.js';
import type {
  MiniAppDownloadGrant,
  MiniAppSessionRecord,
  MiniAppSessionRepository,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** Mini-app sessions in PostgreSQL. The launch key's uniqueness is the replay rule. */
@ScopeBound()
export class DrizzleMiniAppSessionRepository implements MiniAppSessionRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async issueDownload(
    scope: TenantContext,
    grant: MiniAppDownloadGrant,
    now: Date,
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    await db
      .insert(grants)
      .values({ ...grant, tenantId })
      .onConflictDoUpdate({
        target: [grants.tenantId, grants.sessionId],
        set: {
          serviceId: grant.serviceId,
          ticketHash: grant.ticketHash,
          proof: grant.proof,
          expiresAt: grant.expiresAt,
        },
      });
    // Bounded housekeeping only. The redemption path checks the deadline independently.
    const expired = db
      .select({ sessionId: grants.sessionId })
      .from(grants)
      .where(and(eq(grants.tenantId, tenantId), lte(grants.expiresAt, now)))
      .orderBy(grants.expiresAt)
      .limit(16)
      .for('update', { skipLocked: true });
    await db
      .delete(grants)
      .where(and(eq(grants.tenantId, tenantId), inArray(grants.sessionId, expired)));
  }

  async findDownloadSession(ticketHash: string): Promise<string | null> {
    const [row] = await this.db
      .select({ sessionId: grants.sessionId })
      .from(grants)
      .where(eq(grants.ticketHash, ticketHash))
      .limit(1);
    return row?.sessionId ?? null;
  }

  async takeDownload(
    scope: TenantContext,
    sessionId: string,
    ticketHash: string,
    tx: unknown,
  ): Promise<MiniAppDownloadGrant | null> {
    const [row] = await this.exec(tx)
      .delete(grants)
      .where(
        and(
          eq(grants.tenantId, requireTenantId(scope)),
          eq(grants.sessionId, sessionId),
          eq(grants.ticketHash, ticketHash),
        ),
      )
      .returning();
    return row ?? null;
  }

  async insert(
    scope: TenantContext,
    record: MiniAppSessionRecord,
    tx: unknown,
  ): Promise<'INSERTED' | 'ALREADY_MINTED'> {
    const tenantId = requireTenantId(scope);
    if (tenantId !== record.tenantId)
      throw new Error('A session must be written in its own tenant.');
    const rows = await this.exec(tx)
      .insert(miniAppSessions)
      .values({
        id: record.id,
        tenantId,
        botInstanceId: record.botInstanceId,
        customerId: record.customerId,
        telegramUserId: record.telegramUserId,
        initDataHash: record.initDataHash,
        tokenHash: record.tokenHash,
        authDate: record.authDate,
        outsideTelegram: record.outsideTelegram,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      })
      .onConflictDoNothing({
        target: [
          miniAppSessions.tenantId,
          miniAppSessions.botInstanceId,
          miniAppSessions.initDataHash,
        ],
      })
      .returning({ id: miniAppSessions.id });
    return rows.length > 0 ? 'INSERTED' : 'ALREADY_MINTED';
  }

  async findById(id: string): Promise<MiniAppSessionRecord | null> {
    const [row] = await this.db
      .select()
      .from(miniAppSessions)
      .where(eq(miniAppSessions.id, id))
      .limit(1);
    if (row === undefined) return null;
    return {
      id: row.id,
      tenantId: row.tenantId as TenantId,
      botInstanceId: row.botInstanceId as BotInstanceId,
      customerId: row.customerId as UserId,
      telegramUserId: row.telegramUserId,
      initDataHash: row.initDataHash,
      tokenHash: row.tokenHash,
      authDate: row.authDate,
      outsideTelegram: row.outsideTelegram,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }
}
