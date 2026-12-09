import {
  BUSINESS_MESSAGE_TEXT_RETENTION_DAYS,
  safeProviderToken,
  type SupportAiProvider,
  type TenantContext,
} from '@nexa/contracts';
import { and, eq, gte, isNotNull, isNull, lt, lte } from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  businessMessages,
  businessConversations,
  supportAiImageNotes,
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

interface ImageReuseWindow {
  readonly controlEpoch: number;
  readonly openedAt: Date;
  /** The newest distinct customer turn, which must occur after the note was made. */
  readonly sourceTurnAt: Date;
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

@ScopeBound()
export class DrizzleSupportAiImageNoteRepository {
  async record(
    scope: TenantContext,
    conversationId: string,
    note: ValidatedImageNote,
    origin: { readonly provider: SupportAiProvider; readonly model: string },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const model = safeProviderToken(origin.model);
    if (model === null || !isValidatedImageNote(note)) return false;
    const source = {
      conversationId,
      messageId: note.messageId,
      contentVersion: note.contentVersion,
    };
    const [photo] = await tx.tx
      .select({ id: businessMessages.id })
      .from(businessMessages)
      .where(visiblePhoto(tenantId, source, now))
      .for('update');
    if (photo === undefined) return false;
    const stored = await tx.tx
      .insert(supportAiImageNotes)
      .values({
        tenantId,
        messageId: note.messageId,
        contentVersion: note.contentVersion,
        note: note.text,
        model,
        provider: origin.provider,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ messageId: supportAiImageNotes.messageId });
    return stored.length === 1;
  }

  async read(
    scope: TenantContext,
    source: SourceImage,
    now: Date,
    tx: TransactionScope,
    reuse?: ImageReuseWindow,
  ): Promise<ImageNoteDescription | null> {
    const tenantId = requireTenantId(scope);
    if (reuse !== undefined && !(reuse.openedAt < reuse.sourceTurnAt && reuse.sourceTurnAt <= now))
      return null;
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
      .where(
        and(
          visiblePhoto(tenantId, source, now),
          scope.botInstanceId === null
            ? undefined
            : eq(businessConversations.botInstanceId, scope.botInstanceId),
          reuse === undefined
            ? undefined
            : and(
                eq(businessConversations.controlEpoch, reuse.controlEpoch),
                gte(businessMessages.sentAt, reuse.openedAt),
                lt(businessMessages.sentAt, reuse.sourceTurnAt),
                lt(table.createdAt, reuse.sourceTurnAt),
              ),
        ),
      );
    return note ?? null;
  }
}
