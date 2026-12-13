import type { TenantContext } from '@nexa/contracts';
import { and, eq, gt, isNotNull, lte } from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  supportAiImageReviews,
  supportAiTicketImageNotes,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  sameReviewedImageSource,
  type ReviewedImageSource,
} from '../application/reviewed-support-media.js';
import {
  isValidatedImageNote,
  type ImageNoteDescription,
  type ValidatedImageNote,
} from '../domain/image-notes.js';
import type { DrizzleSupportImageReviewRepository } from './drizzle-support-image-review.repository.js';

const retentionMs = 30 * 86_400_000;

@ScopeBound()
export class DrizzleSupportTicketImageNotes {
  constructor(private readonly reviews: Pick<DrizzleSupportImageReviewRepository, 'source'>) {}

  private async sourceIsCurrent(
    scope: TenantContext,
    source: ReviewedImageSource,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (source.channel !== 'TICKET') return false;
    const current = await this.reviews.source(
      scope,
      {
        channel: 'TICKET',
        threadId: source.threadId,
        messageId: source.messageId,
      },
      now,
      tx,
    );
    return current !== null && sameReviewedImageSource(source, current.source);
  }

  async record(
    scope: TenantContext,
    source: ReviewedImageSource,
    note: ValidatedImageNote,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const observation = note.observation;
    if (
      !isValidatedImageNote(note) ||
      note.messageId !== source.messageId ||
      String(note.contentVersion) !== source.revision ||
      observation?.tenantId !== tenantId ||
      observation.conversationId !== source.threadId ||
      observation.customerId !== source.customerId ||
      observation.controlEpoch !== source.controlEpoch ||
      !(await this.sourceIsCurrent(scope, source, now, tx))
    )
      return false;

    const [review] = await tx.tx
      .select({ id: supportAiImageReviews.reviewId })
      .from(supportAiImageReviews)
      .where(
        and(
          eq(supportAiImageReviews.tenantId, tenantId),
          eq(supportAiImageReviews.channel, 'TICKET'),
          eq(supportAiImageReviews.messageId, source.messageId),
          eq(supportAiImageReviews.threadId, source.threadId),
          eq(supportAiImageReviews.customerId, source.customerId),
          eq(supportAiImageReviews.botInstanceId, source.botInstanceId),
          eq(supportAiImageReviews.revision, source.revision),
          eq(supportAiImageReviews.controlEpoch, source.controlEpoch),
          eq(supportAiImageReviews.attachmentReferenceSha256, source.attachmentReferenceSha256),
          isNotNull(supportAiImageReviews.spentAt),
        ),
      );
    if (review === undefined) return false;

    const table = supportAiTicketImageNotes;
    const description = {
      revision: source.revision,
      controlEpoch: source.controlEpoch,
      attachmentReferenceSha256: source.attachmentReferenceSha256,
      note: note.text,
      createdAt: now,
    };
    await tx.tx
      .insert(table)
      .values({ tenantId, messageId: source.messageId, ...description })
      .onConflictDoUpdate({ target: [table.tenantId, table.messageId], set: description });
    return true;
  }

  async readReusable(
    scope: TenantContext,
    source: ReviewedImageSource,
    now: Date,
    tx: TransactionScope,
  ): Promise<ImageNoteDescription | null> {
    const contentVersion = Number(source.revision);
    if (
      !Number.isSafeInteger(contentVersion) ||
      contentVersion < 1 ||
      !(await this.sourceIsCurrent(scope, source, now, tx))
    )
      return null;
    const table = supportAiTicketImageNotes;
    const [row] = await tx.tx
      .select({ text: table.note })
      .from(table)
      .where(
        and(
          eq(table.tenantId, requireTenantId(scope)),
          eq(table.messageId, source.messageId),
          eq(table.revision, source.revision),
          eq(table.controlEpoch, source.controlEpoch),
          eq(table.attachmentReferenceSha256, source.attachmentReferenceSha256),
          gt(table.createdAt, new Date(now.getTime() - retentionMs)),
          lte(table.createdAt, now),
        ),
      );
    return row === undefined
      ? null
      : { messageId: source.messageId, contentVersion, text: row.text };
  }

  async purge(scope: TenantContext, now: Date, tx: TransactionScope): Promise<number> {
    const table = supportAiTicketImageNotes;
    const rows = await tx.tx
      .delete(table)
      .where(
        and(
          eq(table.tenantId, requireTenantId(scope)),
          lte(table.createdAt, new Date(now.getTime() - retentionMs)),
        ),
      )
      .returning({ id: table.messageId });
    return rows.length;
  }
}
