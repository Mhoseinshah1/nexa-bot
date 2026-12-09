import {
  BUSINESS_MESSAGE_TEXT_RETENTION_DAYS,
  SUPPORT_AI_SESSION_INACTIVITY_SECONDS,
  SUPPORT_AI_VISION_MAX_IMAGES,
  safeProviderToken,
  type SupportAiProvider,
  type TenantContext,
} from '@nexa/contracts';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  businessMessages,
  businessConversations,
  supportAiImageNotes,
  supportAiImageAttempts,
  supportTroubleshootingEpisodes,
  tenants,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  isValidatedImageNote,
  type ImageNoteDescription,
  type ValidatedImageNote,
} from '../domain/image-notes.js';

interface SourceImage {
  readonly conversationId: string;
  readonly messageId: string;
  readonly contentVersion: number;
}

interface ImageReuseProof {
  readonly episodeId?: string;
  readonly targetMessageId: string;
  readonly targetVersion: number;
}

function visiblePhoto(tenantId: string, source: SourceImage, now: Date) {
  return and(
    eq(businessMessages.tenantId, tenantId),
    eq(businessMessages.conversationId, source.conversationId),
    eq(businessMessages.id, source.messageId),
    eq(businessMessages.contentVersion, source.contentVersion),
    eq(businessMessages.kind, 'PHOTO'),
    eq(businessMessages.origin, 'INBOUND'),
    isNull(businessMessages.deletedAt),
    isNull(businessMessages.textPurgedAt),
    isNotNull(businessMessages.photoFileId),
    gte(
      businessMessages.sentAt,
      new Date(now.getTime() - BUSINESS_MESSAGE_TEXT_RETENTION_DAYS * 86_400_000),
    ),
    lte(businessMessages.sentAt, now),
  );
}

function ingressFor(tenantId: string, epoch: number | SQLWrapper, transferred = false) {
  return and(
    eq(supportAiImageAttempts.tenantId, tenantId),
    eq(supportAiImageAttempts.messageId, businessMessages.id),
    eq(supportAiImageAttempts.controlEpoch, epoch),
    transferred ? gt(supportAiImageAttempts.attempts, 0) : undefined,
  );
}

@ScopeBound()
export class DrizzleSupportAiImageNoteRepository {
  async sourceIsCurrent(
    scope: TenantContext,
    source: SourceImage & {
      readonly customerId: string;
      readonly controlEpoch: number;
      readonly transferred?: true;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [photo] = await tx.tx
      .select({ id: businessMessages.id })
      .from(businessMessages)
      .innerJoin(
        businessConversations,
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, businessMessages.conversationId),
          eq(businessConversations.customerId, source.customerId),
          eq(businessConversations.controlEpoch, source.controlEpoch),
          eq(businessConversations.state, 'AI_ACTIVE'),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
        ),
      )
      .innerJoin(
        supportAiImageAttempts,
        ingressFor(tenantId, source.controlEpoch, source.transferred),
      )
      .innerJoin(tenants, eq(tenants.id, supportAiImageAttempts.tenantId))
      .where(
        and(
          visiblePhoto(tenantId, source, now),
          or(ne(tenants.kind, 'HOSTED'), lt(tenants.updatedAt, businessMessages.sentAt)),
        ),
      )
      .for('share', { of: businessMessages });
    return photo !== undefined;
  }

  /** Reserve all selected attachments under the current thread and source locks. */
  async reserveTransfer(
    scope: TenantContext,
    thread: {
      readonly conversationId: string;
      readonly customerId: string;
      readonly controlEpoch: number;
    },
    sources: readonly Pick<SourceImage, 'messageId' | 'contentVersion'>[],
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const ids = sources.map(({ messageId }) => messageId);
    if (
      ids.length === 0 ||
      ids.length > SUPPORT_AI_VISION_MAX_IMAGES ||
      new Set(ids).size !== ids.length
    )
      return false;
    const tenantId = requireTenantId(scope);
    const [active] = await tx.tx
      .select({ id: businessConversations.id })
      .from(businessConversations)
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, thread.conversationId),
          eq(businessConversations.customerId, thread.customerId),
          eq(businessConversations.controlEpoch, thread.controlEpoch),
          eq(businessConversations.state, 'AI_ACTIVE'),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
        ),
      )
      .for('update');
    if (active === undefined) return false;

    const table = supportAiImageAttempts;
    // Lock complete batches in the same order. No counter is created here:
    // predecessor and restored photos have no native ingress evidence.
    const eligible = await tx.tx
      .select({ id: businessMessages.id, attempts: table.attempts })
      .from(businessMessages)
      .innerJoin(
        table,
        and(
          eq(table.tenantId, tenantId),
          eq(table.messageId, businessMessages.id),
          eq(table.controlEpoch, thread.controlEpoch),
        ),
      )
      .innerJoin(tenants, eq(tenants.id, table.tenantId))
      .where(
        and(
          or(ne(tenants.kind, 'HOSTED'), lt(tenants.updatedAt, businessMessages.sentAt)),
          gt(
            businessMessages.sentAt,
            new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
          ),
          or(...sources.map((source) => visiblePhoto(tenantId, { ...thread, ...source }, now))),
        ),
      )
      .orderBy(asc(businessMessages.id))
      .for('update', { of: businessMessages });
    if (eligible.length !== ids.length || eligible.some(({ attempts }) => attempts >= 2))
      return false;
    await tx.tx
      .update(table)
      .set({ attempts: sql`${table.attempts} + 1` })
      .where(and(eq(table.tenantId, tenantId), inArray(table.messageId, ids)));
    return true;
  }

  async record(
    scope: TenantContext,
    conversationId: string,
    note: ValidatedImageNote,
    origin: {
      readonly provider: SupportAiProvider;
      readonly model: string;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const model = safeProviderToken(origin.model);
    const observed = note.observation;
    if (
      model === null ||
      !isValidatedImageNote(note) ||
      observed === undefined ||
      observed.tenantId !== tenantId ||
      observed.conversationId !== conversationId
    )
      return false;
    const [conversation] = await tx.tx
      .select({ id: businessConversations.id })
      .from(businessConversations)
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, conversationId),
          eq(businessConversations.controlEpoch, observed.controlEpoch),
          eq(businessConversations.state, 'AI_ACTIVE'),
          eq(businessConversations.customerId, observed.customerId),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
        ),
      )
      .for('share');
    if (conversation === undefined) return false;
    const source = {
      conversationId,
      messageId: note.messageId,
      contentVersion: note.contentVersion,
    };
    const [photo] = await tx.tx
      .select({ id: businessMessages.id })
      .from(businessMessages)
      .innerJoin(supportAiImageAttempts, ingressFor(tenantId, observed.controlEpoch, true))
      .innerJoin(tenants, eq(tenants.id, supportAiImageAttempts.tenantId))
      .where(
        and(
          visiblePhoto(tenantId, source, now),
          or(ne(tenants.kind, 'HOSTED'), lt(tenants.updatedAt, businessMessages.sentAt)),
        ),
      )
      .for('update', { of: businessMessages });
    if (photo === undefined) return false;
    const table = supportAiImageNotes;
    const description = {
      controlEpoch: observed.controlEpoch,
      note: note.text,
      model,
      provider: origin.provider,
      createdAt: now,
    };
    const stored = await tx.tx
      .insert(table)
      .values({
        tenantId,
        messageId: note.messageId,
        contentVersion: note.contentVersion,
        ...description,
      })
      .onConflictDoUpdate({
        target: [table.tenantId, table.messageId],
        set: description,
        setWhere: sql`${table.contentVersion} = ${note.contentVersion} AND
          (${table.controlEpoch} IS NULL OR ${table.controlEpoch} < ${observed.controlEpoch})`,
      })
      .returning({ messageId: table.messageId });
    return stored.length === 1;
  }

  async read(
    scope: TenantContext,
    source: SourceImage,
    now: Date,
    tx: TransactionScope,
  ): Promise<ImageNoteDescription | null> {
    return this.readVisible(scope, source, now, tx);
  }

  /** A later current input and its episode are read from scoped rows rather than supplied dates. */
  async readReusable(
    scope: TenantContext,
    source: SourceImage,
    proof: ImageReuseProof,
    now: Date,
    tx: TransactionScope,
  ): Promise<ImageNoteDescription | null> {
    const tenantId = requireTenantId(scope);
    const episode = supportTroubleshootingEpisodes;
    const [conversation] = await tx.tx
      .select({
        controlEpoch: businessConversations.controlEpoch,
        customerId: businessConversations.customerId,
      })
      .from(businessConversations)
      .where(
        and(
          eq(businessConversations.tenantId, tenantId),
          eq(businessConversations.id, source.conversationId),
          eq(businessConversations.state, 'AI_ACTIVE'),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
        ),
      )
      .for('share');
    if (conversation?.customerId == null) return null;
    const [current] = await tx.tx
      .select({ openedAt: episode.openedAt, controlEpoch: episode.controlEpoch })
      .from(episode)
      .where(
        and(
          eq(episode.tenantId, tenantId),
          eq(episode.conversationId, source.conversationId),
          proof.episodeId === undefined ? undefined : eq(episode.id, proof.episodeId),
          eq(episode.controlEpoch, conversation.controlEpoch),
          eq(episode.customerId, conversation.customerId),
          gt(
            episode.lastActivityAt,
            new Date(now.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000),
          ),
          lte(episode.lastActivityAt, now),
          isNull(episode.closedAt),
        ),
      )
      .for('share');
    if (current === undefined || proof.targetMessageId === source.messageId) return null;
    const [target] = await tx.tx
      .select({
        id: businessMessages.id,
        version: businessMessages.contentVersion,
        sentAt: businessMessages.sentAt,
        kind: businessMessages.kind,
        text: businessMessages.text,
        deletedAt: businessMessages.deletedAt,
        purgedAt: businessMessages.textPurgedAt,
      })
      .from(businessMessages)
      .where(
        and(
          eq(businessMessages.tenantId, tenantId),
          eq(businessMessages.conversationId, source.conversationId),
          eq(businessMessages.origin, 'INBOUND'),
        ),
      )
      .orderBy(desc(businessMessages.sentAt), desc(businessMessages.telegramMessageId))
      .limit(1)
      .for('share');
    if (
      target === undefined ||
      target.id !== proof.targetMessageId ||
      target.version !== proof.targetVersion ||
      target.kind !== 'TEXT' ||
      target.deletedAt !== null ||
      target.purgedAt !== null ||
      target.sentAt > now ||
      target.sentAt <= current.openedAt ||
      target.text === null ||
      /عکس|اسکرین|تصویر|screenshot|image|photo/iu.test(target.text)
    )
      return null;
    return this.readVisible(scope, source, now, tx, { ...current, targetAt: target.sentAt });
  }

  private async readVisible(
    scope: TenantContext,
    source: SourceImage,
    now: Date,
    tx: TransactionScope,
    reuse?: { readonly controlEpoch: number; readonly openedAt: Date; readonly targetAt: Date },
  ): Promise<ImageNoteDescription | null> {
    const tenantId = requireTenantId(scope);
    const table = supportAiImageNotes;
    const [note] = await tx.tx
      .select({
        messageId: table.messageId,
        contentVersion: table.contentVersion,
        text: table.note,
      })
      .from(table)
      .innerJoin(
        businessMessages,
        and(
          eq(businessMessages.tenantId, table.tenantId),
          eq(businessMessages.id, table.messageId),
          eq(businessMessages.contentVersion, table.contentVersion),
        ),
      )
      .innerJoin(
        businessConversations,
        and(
          eq(businessConversations.tenantId, table.tenantId),
          eq(businessConversations.id, businessMessages.conversationId),
        ),
      )
      .innerJoin(
        supportAiImageAttempts,
        ingressFor(tenantId, businessConversations.controlEpoch, true),
      )
      .innerJoin(tenants, eq(tenants.id, supportAiImageAttempts.tenantId))
      .where(
        and(
          visiblePhoto(tenantId, source, now),
          or(ne(tenants.kind, 'HOSTED'), lt(tenants.updatedAt, businessMessages.sentAt)),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
          reuse === undefined
            ? undefined
            : and(
                eq(businessConversations.controlEpoch, reuse.controlEpoch),
                eq(table.controlEpoch, reuse.controlEpoch),
                gte(businessMessages.sentAt, reuse.openedAt),
                gte(table.createdAt, reuse.openedAt),
                lt(businessMessages.sentAt, reuse.targetAt),
                lt(table.createdAt, reuse.targetAt),
              ),
        ),
      );
    return note ?? null;
  }
}
