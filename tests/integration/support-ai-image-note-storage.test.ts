import { randomUUID } from 'node:crypto';
import { SUPPORT_AI_SESSION_INACTIVITY_SECONDS } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DrizzleUnitOfWork } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import { UNGATED } from '../../apps/api/src/infrastructure/persistence/write-gate';
import { DrizzleBusinessMessageRepository } from '../../apps/api/src/modules/commerce/business-chats/infrastructure/drizzle-business-conversation.repository';
import {
  reusablePriorImageDescription,
  validateImageNotes,
  type ValidatedImageNote,
} from '../../apps/api/src/modules/control/support-ai/domain/image-notes';
import { DrizzleSupportAiImageNoteRepository } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-image-note.repository';
import { createTestContext, SEED_IDS, tenantA, tenantB, type TestContext } from './harness';

describe('screened Business image note storage', () => {
  let ctx: TestContext;
  let uow: DrizzleUnitOfWork;
  let messages: DrizzleBusinessMessageRepository;
  let conversationId: string;
  let customer: string;
  let messageId: string;
  const repo = new DrizzleSupportAiImageNoteRepository();
  const model = { provider: 'OPENAI', model: 'synthetic-vision-model' } as const;
  const photo = { fileId: 'fake-photo', fileUniqueId: 'fake-photo-unique', fileSize: 123 };
  const content = 'پنجره برنامه v2rayNG خطای 403 را نشان می‌دهد.';
  const now = new Date();

  beforeAll(async () => {
    ctx = await createTestContext();
    const db = ctx.applicationDatabase.db;
    uow = new DrizzleUnitOfWork(db, UNGATED);
    messages = new DrizzleBusinessMessageRepository(db);
  }, 120_000);
  beforeEach(async () => {
    await ctx.reset();
    conversationId = randomUUID();
    messageId = randomUUID();
    customer = randomUUID();
    const connectionId = randomUUID();
    const db = ctx.container.database.db;
    await db.execute(sql`
      INSERT INTO telegram_business_connections
        (id, tenant_id, bot_instance_id, connection_id, owner_telegram_user_id, owner_user_chat_id,
         is_enabled, rights, connected_at, last_confirmed_at)
      VALUES (${connectionId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, ${connectionId},
              '501001', '501001', true, ARRAY['can_reply'], now(), now())
    `);
    await db.execute(sql`
      INSERT INTO customers (id, tenant_id, telegram_user_id, status)
      VALUES (${customer}, ${SEED_IDS.tenantA}, '791001', 'ACTIVE')
    `);
    await db.execute(sql`
      INSERT INTO business_conversations
        (id, tenant_id, bot_instance_id, owner_telegram_user_id, chat_id, connection_row_id,
         peer_telegram_user_id, control_epoch, customer_id)
      VALUES (${conversationId}, ${SEED_IDS.tenantA}, ${SEED_IDS.botA1}, '501001',
              '791001', ${connectionId}, '791001', 1, ${customer})
    `);
    await uow.run(tenantA, (tx) =>
      messages.insertIfAbsent(
        tenantA,
        {
          id: messageId,
          conversationId,
          telegramMessageId: 1,
          origin: 'INBOUND',
          kind: 'PHOTO',
          text: null,
          photo,
          sentAt: now,
          now,
        },
        tx,
      ),
    );
  });
  afterAll(async () => ctx?.close());

  function note(version = 1, controlEpoch = 1) {
    const [validated] = validateImageNotes(
      [{ ref: 'I1', text: content }],
      [
        {
          ref: 'I1',
          messageId,
          contentVersion: version,
          observation: {
            tenantId: SEED_IDS.tenantA,
            conversationId,
            customerId: customer,
            controlEpoch,
          },
        },
      ],
      [],
      ['v2rayNG'],
    );
    if (validated === undefined) throw new Error('Synthetic note did not pass screening.');
    return validated;
  }

  function read(version = 1) {
    return uow.run(tenantA, (tx) =>
      repo.read(tenantA, { conversationId, messageId, contentVersion: version }, now, tx),
    );
  }

  async function count() {
    const result = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM support_ai_image_notes`,
    );
    return result.rows[0]?.['n'];
  }

  it('binds a note to its tenant, conversation and exact inbound photo version', async () => {
    const source = note();
    const unvalidated = {
      messageId,
      contentVersion: 1,
      text: content,
    } as unknown as ValidatedImageNote;
    expect(
      await uow.run(tenantA, (tx) =>
        repo.record(tenantA, conversationId, unvalidated, model, now, tx),
      ),
    ).toBe(false);
    const copy = { ...source, text: 'synthetic data never screened' };
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, copy, model, now, tx)),
    ).toBe(false);
    expect(
      await uow.run(tenantB, (tx) => repo.record(tenantB, conversationId, source, model, now, tx)),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, randomUUID(), source, model, now, tx)),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(2), model, now, tx)),
    ).toBe(false);
    const attempts = await Promise.all(
      Array.from({ length: 2 }, () =>
        uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, source, model, now, tx)),
      ),
    );
    expect(attempts.sort()).toEqual([false, true]);
    expect(await count()).toBe(1);
    expect(await read()).toEqual({ messageId, contentVersion: 1, text: source.text });
    expect(
      await uow.run(tenantB, (tx) =>
        repo.read(tenantB, { conversationId, messageId, contentVersion: 1 }, now, tx),
      ),
    ).toBeNull();
    expect(await read(2)).toBeNull();
  });

  it('reuses only an older live note in the same epoch and re-screens against current protected values', async () => {
    const recorded = note();
    const current = new Date(now.getTime() + 5_000);
    const source = { conversationId, messageId, contentVersion: 1 };
    const db = ctx.container.database.db;
    const epochOne = randomUUID();
    const targetAt = new Date(now.getTime() + 1_000);
    const targetMessageId: string = randomUUID();
    const proof = { episodeId: epochOne, targetMessageId, targetVersion: 1 };
    expect(
      await uow.run(tenantA, (tx) =>
        repo.record(tenantA, conversationId, recorded, model, now, tx),
      ),
    ).toBe(true);
    const openEpisode = (id: string, epoch: number, openedAt: Date) =>
      db.execute(sql`
      INSERT INTO support_troubleshooting_episodes
        (id, tenant_id, customer_id, conversation_id, control_epoch, opened_at, last_activity_at)
      VALUES (${id}, ${SEED_IDS.tenantA}, ${customer}, ${conversationId}, ${epoch}, ${openedAt}, ${targetAt})
    `);
    await openEpisode(epochOne, 1, now);
    const readIn = (selected: typeof proof) =>
      uow.run(tenantA, (tx) => repo.readReusable(tenantA, source, selected, current, tx));
    expect(await readIn(proof)).toBeNull();
    await uow.run(tenantA, (tx) =>
      messages.insertIfAbsent(
        tenantA,
        {
          id: proof.targetMessageId,
          conversationId,
          telegramMessageId: 2,
          origin: 'INBOUND',
          kind: 'TEXT',
          text: 'هنوز اتصال برقرار نیست.',
          photo: null,
          sentAt: targetAt,
          now: targetAt,
        },
        tx,
      ),
    );
    const prior = await readIn(proof);
    expect(prior).toMatchObject({ messageId, contentVersion: 1 });
    expect(reusablePriorImageDescription(prior!, [], ['v2rayNG'])).toMatch(
      /untrusted descriptive data.*403/u,
    );
    expect(reusablePriorImageDescription(prior!, ['v2rayNG'], ['v2rayNG'])).toBeNull();
    expect(reusablePriorImageDescription(prior!, ['ray'], ['v2rayNG'])).toBeNull();
    expect(reusablePriorImageDescription(prior!, [], [])).not.toContain('v2rayNG');
    expect(await readIn({ ...proof, targetMessageId: messageId })).toBeNull();
    expect(await readIn({ ...proof, targetVersion: 2 })).toBeNull();
    const expired = new Date(current.getTime() - SUPPORT_AI_SESSION_INACTIVITY_SECONDS * 1000);
    await db.execute(
      sql`UPDATE support_troubleshooting_episodes SET last_activity_at = ${expired},
          opened_at = ${expired} WHERE id = ${epochOne}`,
    );
    expect(await readIn(proof)).toBeNull();
    await db.execute(
      sql`UPDATE support_troubleshooting_episodes SET last_activity_at = ${targetAt},
          opened_at = ${now} WHERE id = ${epochOne}`,
    );
    expect(await readIn(proof)).toMatchObject({ messageId });
    const otherCustomer = randomUUID();
    await db.execute(sql`
      INSERT INTO customers (id, tenant_id, telegram_user_id, status)
      VALUES (${otherCustomer}, ${SEED_IDS.tenantA}, '791002', 'ACTIVE')
    `);
    await db.execute(
      sql`UPDATE business_conversations SET customer_id = ${otherCustomer}
          WHERE id = ${conversationId}`,
    );
    expect(await readIn(proof)).toBeNull();
    await db.execute(
      sql`UPDATE business_conversations SET customer_id = ${customer}, control_epoch = 2
          WHERE id = ${conversationId}`,
    );
    expect(await readIn(proof)).toBeNull();
    const second = randomUUID();
    await openEpisode(second, 2, now);
    expect(await readIn({ ...proof, episodeId: second })).toBeNull();
    const recordIn = (observed: ValidatedImageNote, time: Date) =>
      uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, observed, model, time, tx));
    const observedAgain = note(1, 2);
    expect(await recordIn(recorded, now)).toBe(false);
    expect(await recordIn(observedAgain, new Date(now.getTime() + 1))).toBe(true);
    expect(await recordIn(observedAgain, new Date(now.getTime() + 2))).toBe(false);
    expect(await readIn({ ...proof, episodeId: second })).toMatchObject({ messageId });
  });

  it('purges old versions and immediately removes the note when the original is deleted', async () => {
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(), model, now, tx)),
    ).toBe(true);
    expect(
      await uow.run(tenantA, (tx) =>
        messages.applyEdit(
          tenantA,
          {
            conversationId,
            telegramMessageId: 1,
            text: null,
            photo,
            editedAt: now,
          },
          tx,
        ),
      ),
    ).toBe(2);
    expect(await count()).toBe(0);
    expect(await read()).toBeNull();
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(), model, now, tx)),
    ).toBe(false);
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(2), model, now, tx)),
    ).toBe(true);
    expect(
      await uow.run(tenantA, (tx) =>
        messages.markDeleted(
          tenantA,
          {
            conversationId,
            telegramMessageIds: [1],
            now,
          },
          tx,
        ),
      ),
    ).toBe(1);
    expect(await count()).toBe(0);
    expect(await read(2)).toBeNull();
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(2), model, now, tx)),
    ).toBe(false);
  });

  it('expires at the retention window and follows the existing media purge', async () => {
    expect(
      await uow.run(tenantA, (tx) => repo.record(tenantA, conversationId, note(), model, now, tx)),
    ).toBe(true);
    const later = new Date(now.getTime() + 31 * 86_400_000);
    expect(
      await uow.run(tenantA, (tx) =>
        repo.read(tenantA, { conversationId, messageId, contentVersion: 1 }, later, tx),
      ),
    ).toBeNull();
    const cutoff = new Date(later.getTime() - 30 * 86_400_000);
    expect(await uow.run(tenantA, (tx) => messages.purgeText(tenantA, cutoff, later, 50, tx))).toBe(
      1,
    );
    expect(await count()).toBe(0);
  });
});
