import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { UNGATED } from '../../apps/api/src/infrastructure/persistence/write-gate';
import type { ReviewedImageSource } from '../../apps/api/src/modules/control/support-ai/application/reviewed-support-media';
import {
  validateImageNotes,
  type ValidatedImageNote,
} from '../../apps/api/src/modules/control/support-ai/domain/image-notes';
import { DrizzleSupportImageReviewRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-image-review.repository';
import { DrizzleSupportTicketImageNotes } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ticket-image-notes.repository';
import { createTestContext, SEED_IDS, tenantA, tenantB, type TestContext } from './harness';

describe('reviewed Ticket image descriptions', () => {
  let ctx: TestContext;
  let uow: DrizzleUnitOfWork;
  let repo: DrizzleSupportTicketImageNotes;
  let photo: ReviewedImageSource;
  let note: ValidatedImageNote;
  let now: Date;

  beforeAll(async () => {
    ctx = await createTestContext();
    const db = ctx.applicationDatabase.db;
    uow = new DrizzleUnitOfWork(db, UNGATED);
    repo = new DrizzleSupportTicketImageNotes(new DrizzleSupportImageReviewRepository(db));
  }, 120_000);
  afterAll(async () => ctx?.close());

  beforeEach(async () => {
    await ctx.reset();
    now = new Date();
    const customer = randomUUID();
    const category = randomUUID();
    const ticket = randomUUID();
    const message = randomUUID();
    const bot = SEED_IDS.botA1;
    const db = ctx.container.database.db;
    await db.execute(sql`INSERT INTO customers (id, tenant_id, telegram_user_id, status)
      VALUES (${customer}, ${tenantA.tenantId}, '715001', 'ACTIVE')`);
    await db.execute(sql`INSERT INTO ticket_categories (id, tenant_id, title)
      VALUES (${category}, ${tenantA.tenantId}, 'تصویر آزمایشی')`);
    await db.execute(sql`INSERT INTO tickets
      (id, tenant_id, customer_id, bot_instance_id, category_id, category_title, opening_key)
      VALUES (${ticket}, ${tenantA.tenantId}, ${customer}, ${bot}, ${category}, 'تصویر آزمایشی', ${randomUUID()})`);
    await db.execute(sql`INSERT INTO ticket_messages
      (id, tenant_id, ticket_id, sender_type, attachment_kind, attachment_bot_instance_id,
       attachment_file_id, attachment_file_unique_id, attachment_file_size, created_at,
       idempotency_key, request_hash)
      VALUES (${message}, ${tenantA.tenantId}, ${ticket}, 'CUSTOMER', 'PHOTO', ${bot},
              'synthetic-file', 'synthetic-unique', 512, ${new Date(now.getTime() - 10_000).toISOString()},
              ${randomUUID()}, 'synthetic-photo-request')`);
    const review = new DrizzleSupportImageReviewRepository(ctx.applicationDatabase.db);
    const source = await uow.run(tenantA, (tx) =>
      review.source(
        tenantA,
        {
          channel: 'TICKET',
          threadId: ticket,
          messageId: message,
        },
        now,
        tx,
      ),
    );
    if (source === null) throw new Error('Expected the synthetic native attachment.');
    photo = source.source;
    const [validated] = validateImageNotes(
      [{ ref: 'I1', text: 'خطای 403' }],
      [
        {
          ref: 'I1',
          messageId: message,
          contentVersion: Number(photo.revision),
          observation: {
            tenantId: tenantA.tenantId,
            conversationId: ticket,
            customerId: customer,
            controlEpoch: photo.controlEpoch,
          },
        },
      ],
      [],
    );
    if (validated === undefined) throw new Error('Expected a screened synthetic error code.');
    note = validated;
  });

  function record() {
    return uow.run(tenantA, (tx) => repo.record(tenantA, photo, note, now, tx));
  }

  function read(scope = tenantA, source = photo) {
    return uow.run(scope, (tx) => repo.readReusable(scope, source, now, tx));
  }

  async function markSpent() {
    const at = (delta: number) => new Date(now.getTime() + delta).toISOString();
    await ctx.container.database.db.execute(sql`INSERT INTO support_ai_image_reviews
      (tenant_id, channel, message_id, review_id, thread_id, customer_id, bot_instance_id,
       revision, control_epoch, attachment_reference_sha256, sha256, byte_size, config_version,
       consent_revision, provider, model, admin_id, session_id, previewed_at, expires_at,
       approved_at, spent_at, attempt_id, price_id, job_id, spend_count)
      VALUES (${tenantA.tenantId}, 'TICKET', ${photo.messageId}, ${randomUUID()}, ${photo.threadId},
              ${photo.customerId}, ${photo.botInstanceId}, ${photo.revision}, ${photo.controlEpoch},
              ${photo.attachmentReferenceSha256}, ${'a'.repeat(64)}, 512, 1, '1', 'OPENAI',
              'gpt-4.1-2025-04-14', ${randomUUID()}, ${randomUUID()}, ${at(-5000)}, ${at(60_000)},
              ${at(-4000)}, ${at(-3000)}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, 1)`);
  }

  it('stores the screened description only after the exact Ticket review is spent', async () => {
    expect(await ctx.applicationDatabase.scopeEnforcement()).toBe('enforcing');
    expect(await record()).toBe(false);
    await markSpent();
    expect(await record()).toBe(true);
    expect(await read()).toEqual({
      messageId: photo.messageId,
      contentVersion: Number(photo.revision),
      text: 'خطای 403',
    });
    expect(await read(tenantB)).toBeNull();
    expect(await read(tenantA, { ...photo, controlEpoch: photo.controlEpoch + 1 })).toBeNull();
    expect(await read(tenantA, { ...photo, attachmentReferenceSha256: 'b'.repeat(64) })).toBeNull();
  });

  it('expires the description and binds it to the native message lifecycle', async () => {
    await markSpent();
    expect(await record()).toBe(true);
    const later = new Date(now.getTime() + 31 * 86_400_000);
    expect(await uow.run(tenantA, (tx) => repo.purge(tenantA, later, tx))).toBe(1);
    expect(await read()).toBeNull();
    const foreignKey = await ctx.container.database.db.execute(sql`
      SELECT confdeltype FROM pg_constraint
      WHERE conname = 'support_ai_ticket_image_notes_message_fk'
        AND conrelid = 'support_ai_ticket_image_notes'::regclass
        AND confrelid = 'ticket_messages'::regclass
    `);
    expect(foreignKey.rows).toEqual([{ confdeltype: 'c' }]);
  });
});
