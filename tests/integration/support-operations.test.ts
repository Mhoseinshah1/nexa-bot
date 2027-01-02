import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRODUCT_DISPLAY,
  money,
  systemJobActor,
  type ActorContext,
  type BotInstanceId,
  type BusinessBotRight,
  type CorrelationId,
  type OpsReply,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContainer,
  createTestContext,
  makePanelSellable,
  tenantA,
  tenantB,
  testConfig,
  type TestContext,
} from './harness';

/**
 * Conversational support operations, end to end: an administrator's sentence, its preview and
 * confirmation, the customer's reply through the real pipelines and lanes, the restart, the
 * resolution from Telegram, and the separately approved follow-up. PostgreSQL, the services,
 * the assistant loop and the delivery lanes are real. Telegram is a local socket. No provider
 * is configured or called anywhere in this file.
 */
const BOT = SEED_IDS.botA1 as BotInstanceId;
const CONNECTION_OWNER = '700001';

describe('support operations: administrator to customer', () => {
  let ctx: TestContext;
  let telegram: Server;
  let sent: { url: string; body: Record<string, unknown> }[];
  let owner: ActorContext;
  let onTelegram: ActorContext;
  let support: ActorContext;
  let panelId: string;
  let multi: string;
  let single: string;
  let seq = 0;
  const key = (label = 'ops') => `${label}-${String((seq += 1))}-key`;
  const c = () => ctx.container;
  const db = () => c().database.db;
  const system = () => systemJobActor('ops-test', 'c' as CorrelationId);

  beforeAll(async () => {
    telegram = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        } catch {
          /* a multipart body is not read here */
        }
        sent.push({ url: request.url ?? '', body });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: { message_id: 5000 + sent.length } }));
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    ctx = await createTestContext({
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    telegram.closeAllConnections();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  async function setting(name: string, value: unknown) {
    const current = await c().settingsService.get(tenantA, owner, name as never);
    await c().settingsService.set(tenantA, owner, {
      key: name,
      value,
      expectedVersion: current.version,
      idempotencyKey: key('setting'),
    } as never);
  }
  async function product(title: string, days: number): Promise<string> {
    const products = new DrizzleProductRepository(db());
    const created = await products.create(tenantA, {
      id: c().ids.uuid() as ProductId,
      draft: {
        title,
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: days, trafficBytes: 0n, deviceLimit: 1 },
        price: money(100_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: c().clock.now(),
    });
    await products.setStatus(tenantA, created.id, 'INACTIVE', 'ACTIVE', c().clock.now());
    return created.id;
  }
  /** A linked customer with one live service. */
  async function customer(telegramUserId: string, productId: string): Promise<string> {
    const { customer: row } = await c().customers.resolveFromUpdate(tenantA, system(), {
      intake: 'INTERNAL',
      idempotencyKey: `resolve-${telegramUserId}`,
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'مریم' },
      botInstanceId: BOT,
    });
    const k = key('order');
    const order = await c().orders.createDraft(tenantA, system(), {
      idempotencyKey: k,
      customerId: row.id as UserId,
      productId: productId as ProductId,
    });
    const id = c().ids.uuid();
    await db().execute(sql`
      INSERT INTO services (id, tenant_id, customer_id, order_id, panel_id, product_id, provider_username,
                            subscription_ref, provider_client_id, traffic_limit_bytes, state, provisioned_at)
      VALUES (${id}, ${tenantA.tenantId}, ${row.id}, ${order.id}, ${panelId}, ${productId},
              ${'u' + id.replace(/-/g, '').slice(0, 12)}, ${id.replace(/-/g, '').slice(0, 32)},
              ${c().ids.uuid()}, 0, 'ACTIVE', now())`);
    return row.id;
  }
  let messageId = 100;
  /** The customer writes in the Business chat and every due pass runs. */
  async function writes(telegramUserId: string, text: string, pass = true) {
    messageId += 1;
    await c().businessConversations.recordMessage(tenantA as never, system(), {
      idempotencyKey: key('update'),
      botInstanceId: BOT,
      edited: false,
      message: {
        connectionId: 'conn-ops',
        chatId: telegramUserId,
        chatType: 'private',
        messageId,
        fromUserId: telegramUserId,
        senderBusinessBotId: null,
        isFromOffline: false,
        sentAt: new Date(),
        editedAt: null,
        kind: 'TEXT',
        text,
        photo: null,
      },
    } as never);
    if (pass) await settle();
  }
  async function settle(container = c()) {
    await db().execute(
      sql`UPDATE support_ai_jobs SET due_at=now()-interval '5 seconds' WHERE state='QUEUED'`,
    );
    await db().execute(
      sql`UPDATE support_ai_ticket_jobs SET due_at=now()-interval '5 seconds' WHERE state='QUEUED'`,
    );
    await container.assistantLoop.tick();
    await container.businessOutboundLoop.tick();
    await container.customerNotificationLoop.tick();
  }
  const told = (telegramUserId: string) =>
    sent
      .filter((m) => m.url.includes('sendMessage') && String(m.body['chat_id']) === telegramUserId)
      .map((m) => String(m.body['text']));
  const ask = (text: string, actor = owner, choice?: string) =>
    c().operationsAssistant.turn(tenantA, actor, {
      kind: 'ASK',
      text,
      ...(choice ? { choice } : {}),
    });
  const confirm = (reply: OpsReply, actor = owner) => {
    expect(reply.proposal, reply.text).toBeDefined();
    return c().operationsAssistant.turn(tenantA, actor, {
      kind: 'CONFIRM',
      token: reply.proposal!.token,
    });
  };
  const incidents = async () => (await c().incidents.list(tenantA, owner)).incidents;
  const rows = async <T>(query: ReturnType<typeof sql>) =>
    (await db().execute(query)).rows as unknown as T[];

  beforeEach(async () => {
    await ctx.reset();
    sent = [];
    c().setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-owner', roleKeys: ['owner'] }),
    );
    support = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-support', roleKeys: ['support'] }),
    );
    onTelegram = { ...owner, type: 'TELEGRAM_ADMIN', surface: 'TELEGRAM' };
    await setting('support.ai.admin_chat_enabled', true);
    const created = await c().panels.create(tenantA, owner, {
      name: 'Paris',
      providerType: 'marzban',
      baseUrl: 'https://paris.example.test',
      idempotencyKey: key('panel'),
    });
    panelId = created.view.panel.id;
    await makePanelSellable(c(), tenantA, panelId);
    multi = await product('مولتی لوکیشن', 30);
    single = await product('آلمان ویژه', 30);
    await db().execute(sql`UPDATE bot_instances SET telegram_bot_id='600001' WHERE id=${BOT}`);
    await c().businessConnections.applyReport(tenantA as never, system(), {
      idempotencyKey: key('conn'),
      botInstanceId: BOT,
      report: {
        connectionId: 'conn-ops',
        ownerTelegramUserId: CONNECTION_OWNER,
        ownerUserChatId: CONNECTION_OWNER,
        isEnabled: true,
        rights: ['can_reply'] as BusinessBotRight[],
        connectedAt: new Date('2026-10-01T00:00:00Z'),
      },
    });
    const view = await c().supportAiConfig.view(tenantA as never, owner);
    await c().supportAiConfig.update(tenantA as never, owner, {
      idempotencyKey: key('config'),
      expectedVersion: view.version === 0 ? null : view.version,
      config: {
        ...view.config,
        mode: 'AUTO_REPLY_SAFE',
        primary: { provider: 'OPENAI', model: 'gpt-5.4-mini-2026-03-17' },
        autoTopics: ['CONNECTION_TROUBLESHOOTING', 'GREETING', 'SERVICE_INFO'],
      },
    } as never);
  });

  const REPORT =
    'الان مولتی لوکیشن فقط روی همراه اول مشکل داره، ایرانسل سالمه، فعلاً به مشتری‌ها بگو تنظیمات رو تغییر ندن';
  const NOTICE =
    'برای این سرویس اختلال اتصال گزارش شده است. زمان قطعی رفع مشخص نیست. لطفاً تنظیمات را تغییر ندهید.';

  it('J1: previews, tells only the right customer, survives a restart, resolves from Telegram and follows up only after a second approval', async () => {
    await setting('support.ops.incident_followup_enabled', true);
    await customer('780001', multi);
    await customer('780002', multi);
    await customer('780003', single);

    const preview = await ask(REPORT);
    expect(preview.text).toContain('مولتی لوکیشن');
    expect(preview.preview?.[0]).toMatchObject({
      excluded: ['ایرانسل'],
      customerText: NOTICE,
      services: 2,
    });
    expect(preview.preview?.[0]?.included).toEqual(
      expect.arrayContaining([expect.stringContaining('مولتی لوکیشن'), 'همراه اول']),
    );
    expect(preview.unused ?? []).toEqual([]);
    expect(await incidents()).toHaveLength(0);
    await confirm(preview);
    const { incident } = (await incidents())[0]!;
    expect(
      await rows(sql`SELECT lifetime, incident_id AS id, kind, state FROM support_instructions`),
    ).toEqual([{ lifetime: 'INCIDENT', id: incident.id, kind: 'SAY', state: 'ACTIVE' }]);

    await writes('780001', 'سلام با همراه اول وصل نمی‌شم');
    expect(told('780001').at(-1)).toContain(NOTICE);
    await writes('780002', 'با ایرانسل وصل نمی‌شم');
    expect(told('780002').join()).not.toContain('اختلال اتصال گزارش شده');
    await writes('780003', 'با همراه اول وصل نمی‌شم');
    expect(told('780003').join()).not.toContain('اختلال اتصال گزارش شده');

    // An hour later, in a process that shares nothing but the database.
    await db().execute(
      sql`UPDATE incidents SET started_at=started_at-interval '1 hour', created_at=created_at-interval '1 hour'`,
    );
    const address = telegram.address() as { port: number };
    const fresh = createTestContainer(
      testConfig({ TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}` }),
      'worker',
    );
    try {
      fresh.setInstallationTenant(tenantA.tenantId);
      const turn = (text: string) =>
        fresh.operationsAssistant.turn(tenantA, onTelegram, { kind: 'ASK', text });
      const before = sent.length;
      const resolve = await turn('خب همون مشکل قبلی حل شد، به اونایی که منتظر بودن خبر بده');
      expect(resolve.text).toContain('ثبت رفع');
      expect(resolve.text).toContain('لطفاً تنظیمات را تغییر ندهید');
      const followup = await fresh.operationsAssistant.turn(tenantA, onTelegram, {
        kind: 'CONFIRM',
        token: resolve.proposal!.token,
      });
      expect((await incidents())[0]!.incident.status).toBe('RESOLVED');
      await fresh.incidentFollowups.pass(tenantA);
      await settle();
      // Resolving sent nothing. The list and the exact words are a separate decision.
      expect(sent).toHaveLength(before);
      expect(followup.preview?.[0]).toMatchObject({ included: ['تلگرام بیزنس: 1 نفر'] });
      expect(followup.proposal).toBeDefined();
      await fresh.operationsAssistant.turn(tenantA, onTelegram, {
        kind: 'CONFIRM',
        token: followup.proposal!.token,
      });
      await fresh.incidentFollowups.pass(tenantA);
      await settle();
      expect(told('780001').at(-1)).toContain('اختلالی که دربارهٔ آن پیام داده بودید رفع شده است');
      expect(sent.slice(before).map((m) => String(m.body['chat_id']))).toEqual(['780001']);
      // The same confirmation again, and another pass, send nothing more.
      await fresh.operationsAssistant.turn(tenantA, onTelegram, {
        kind: 'CONFIRM',
        token: followup.proposal!.token,
      });
      await fresh.incidentFollowups.pass(tenantA);
      await settle();
      expect(sent).toHaveLength(before + 1);
      const [batch] = await fresh.incidentFollowups.history(tenantA, owner, incident.id);
      expect(batch).toMatchObject({
        state: 'COMPLETED',
        results: { sent: 1, failed: 0, unknown: 0 },
      });
    } finally {
      await fresh.shutdown();
    }
    expect(
      (await c().supportOpsRepository.instructions(tenantA, { activeAt: new Date() })).length,
    ).toBe(0);
  });

  const overdue = () =>
    db().execute(
      sql`UPDATE incidents SET support_audience=jsonb_set(support_audience,'{reviewAt}',to_jsonb(to_char((now()-interval '5 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS".000Z"'))), started_at=started_at-interval '2 hours'`,
    );
  const conversation = async (telegramUserId: string) =>
    (
      await rows<{ id: string; state: string; kind: string | null; epoch: number }>(
        sql`SELECT id, state, handoff_kind AS kind, control_epoch AS epoch FROM business_conversations WHERE chat_id=${telegramUserId}`,
      )
    )[0]!;
  const CAUTIOUS =
    'برای این سرویس قبلاً اختلال گزارش شده، اما وضعیت فعلی هنوز تأیید نشده. لطفاً فعلاً تنظیمات رو تغییر ندید.';

  it('J2: an overdue incident queues the conversation for a person once, with one cautious notice and only the missing questions', async () => {
    await customer('780011', multi);
    await customer('780012', multi);
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    await overdue();
    await writes('780011', 'سلام وصل نمی‌شم');
    expect(told('780011')).toEqual([expect.stringContaining(CAUTIOUS)]);
    expect(told('780011')[0]).toContain('با چه برنامه‌ای وصل می‌شید و چه خطایی می‌بینید؟');
    const queued = await conversation('780011');
    expect(queued).toMatchObject({ state: 'HANDOFF_REQUIRED', kind: 'HARD' });
    expect(
      await rows(
        sql`SELECT count(*)::int AS n FROM business_conversation_escalations WHERE conversation_id=${queued.id}`,
      ),
    ).toEqual([{ n: 1 }]);
    // The answer, and silence, are for staff: no advice, no nudge, no second ticket.
    await writes('780011', 'با هیدیفای، خطای timeout');
    await settle();
    expect(told('780011')).toHaveLength(1);
    expect((await conversation('780011')).epoch).toBe(queued.epoch);
    // What the customer already said is not asked again.
    await writes('780012', 'با هیدیفای وصل نمی‌شم خطای timeout میده');
    expect(told('780012')).toEqual([expect.stringContaining(CAUTIOUS)]);
    expect(told('780012')[0]).not.toContain('؟');
    // The notice is never recorded as an informed customer who is waiting for automation.
    const affected = await c().incidentFollowups.affected(
      tenantA,
      owner,
      (await incidents())[0]!.incident.id,
    );
    expect(affected.counts).toEqual({ HUMAN_OWNED: 2 });
  });

  it('J2b: a person who takes over between composing and sending stops the overdue notice', async () => {
    await customer('780013', multi);
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    await overdue();
    await writes('780013', 'وصل نمی‌شم', false);
    await db().execute(sql`UPDATE support_ai_jobs SET due_at=now()-interval '5 seconds'`);
    await c().assistantLoop.tick();
    const { id } = await conversation('780013');
    await c().businessConversations.takeOver(tenantA as never, support, {
      conversationId: id,
      idempotencyKey: key('take'),
    } as never);
    await c().businessOutboundLoop.tick();
    expect(told('780013')).toEqual([]);
  });

  it('J2c: two workers racing on one overdue request queue and answer it once', async () => {
    await customer('780014', multi);
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    await overdue();
    await writes('780014', 'وصل نمی‌شم', false);
    await db().execute(sql`UPDATE support_ai_jobs SET due_at=now()-interval '5 seconds'`);
    const other = createTestContainer(
      testConfig({
        TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String((telegram.address() as { port: number }).port)}`,
      }),
      'worker',
    );
    try {
      other.setInstallationTenant(tenantA.tenantId);
      await Promise.all([c().assistantLoop.tick(), other.assistantLoop.tick()]);
      await Promise.all([c().businessOutboundLoop.tick(), other.businessOutboundLoop.tick()]);
    } finally {
      await other.shutdown();
    }
    expect(told('780014')).toHaveLength(1);
  });

  it('J3: explains an expired or used-up subscription before any outage, with troubleshooting off, and never from stale usage', async () => {
    const expired = await customer('780021', multi);
    const used = await customer('780022', multi);
    const stale = await customer('780023', multi);
    const both = await customer('780024', multi);
    await customer('780024', multi);
    await db().execute(
      sql`UPDATE services SET expires_at=now()-interval '1 day' WHERE customer_id=${expired}`,
    );
    await db().execute(
      sql`UPDATE services SET traffic_limit_bytes=1000, traffic_used_bytes=1000, usage_synced_at=now() WHERE customer_id=${used}`,
    );
    await db().execute(
      sql`UPDATE services SET traffic_limit_bytes=1000, traffic_used_bytes=1000, usage_synced_at=now()-interval '3 days' WHERE customer_id=${stale}`,
    );
    await db().execute(
      sql`UPDATE services SET expires_at=now()-interval '1 day' WHERE id=(SELECT id FROM services WHERE customer_id=${both} ORDER BY id LIMIT 1)`,
    );
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    for (const id of ['780021', '780022', '780023', '780024']) await writes(id, 'وصل نمی‌شم');
    expect(told('780021').join()).toContain('به پایان رسیده');
    expect(told('780021').join()).not.toContain('اختلال');
    expect(told('780022').join()).toContain('تمام شده');
    expect(told('780023').join()).not.toContain('تمام شده');
    expect(told('780023').join()).toContain('اختلال اتصال گزارش شده');
    expect(told('780024').join()).not.toContain('اختلال اتصال گزارش شده');
    // An outage that reached nobody through their own expired account counts nobody as told.
    await overdue();
    const affected = await c().incidentFollowups.affected(
      tenantA,
      owner,
      (await incidents())[0]!.incident.id,
    );
    expect(affected.customers.map((a) => a.customerId)).toEqual([stale]);
  });

  it('J4: asks instead of guessing, offers real records, remembers a chosen name only on request and corrects a draft', async () => {
    const quarter = await product('مولتی لوکیشن سه ماهه', 90);
    await customer('780031', multi);
    const unclear = await ask('سرویس مالتی لوکیشن مشکل داره');
    expect(unclear.proposal).toBeUndefined();
    const labels = unclear.choices!.map((o) => o.label);
    expect(labels.some((l) => l.includes('«مولتی لوکیشن»'))).toBe(true);
    expect(labels.some((l) => l.includes('آلمان'))).toBe(false);
    await expect(ask('-', support, unclear.choices![0]!.id)).rejects.toThrow();
    const exact = unclear.choices!.find((o) => o.label.includes('«مولتی لوکیشن»'))!;
    const draft = await ask('-', owner, exact.id);
    expect(draft.preview?.[0]?.included.join()).toContain('مولتی لوکیشن');
    const saved = await confirm(draft);
    expect(saved.choices?.[0]?.label).toContain('مالتی لوکیشن');
    expect((await c().supportOpsRepository.aliases(tenantA)).length).toBe(0);
    await confirm(await ask('-', owner, saved.choices![0]!.id));
    expect((await c().supportOpsRepository.aliases(tenantA))[0]).toMatchObject({
      name: 'مالتی لوکیشن',
    });
    await confirm(await ask('حل شد'));
    const known = await ask('سرویس مالتی لوکیشن مشکل داره');
    expect(known.proposal, known.text).toBeDefined();
    // A correction before approval changes the draft and supersedes the first proposal.
    const wide = await ask('مولتی لوکیشن و مولتی لوکیشن سه ماهه قطعه');
    const narrow = await ask('فقط سرویس‌های سه‌ماهه بود');
    expect(narrow.preview?.[0]?.included).toEqual([expect.stringContaining('سه ماهه')]);
    await expect(confirm(wide)).rejects.toMatchObject({ code: 'support_ai.proposal_stale' });
    await confirm(narrow);
    const open = (await incidents()).filter((i) => i.incident.status === 'ACTIVE');
    expect(open.map((i) => i.incident.targets)).toEqual([[{ kind: 'PRODUCT', ref: quarter }]]);
    // The same correction again changes nothing and is never offered.
    const again = await ask('فقط سرویس‌های سه‌ماهه بود');
    expect(again.proposal).toBeUndefined();
    expect(again.text).toContain('تغییر نمی‌دهد');
    const missing = await ask('سرویس زرافه مشکل داره');
    expect(missing.proposal).toBeUndefined();
    expect(missing.text).toContain('زرافه');
  });

  it('J4b: one outage under two categories is one incident, at the preview and in a race', async () => {
    await customer('780041', multi);
    const peer = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-peer', roleKeys: ['owner'] }),
    );
    const [byProduct, byPanel] = await Promise.all([
      ask('مولتی لوکیشن مشکل داره'),
      ask('پنل Paris مشکل داره', peer),
    ]);
    const settled = await Promise.allSettled([confirm(byProduct), confirm(byPanel, peer)]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await incidents()).toHaveLength(1);
    const duplicate = await ask('پنل Paris مشکل داره', peer);
    expect(duplicate.proposal).toBeUndefined();
    expect(duplicate.choices!.map((o) => o.label).join()).toContain('به‌روزرسانی');
    const separate = duplicate.choices!.find((o) => o.label.includes('جداگانه'))!;
    await confirm(await ask('-', peer, separate.id), peer);
    expect(await incidents()).toHaveLength(2);
  });

  it('J5: instructions ask for a lifetime, need their own permission to be permanent, and bind retrieval and replies', async () => {
    const unclear = await ask('بگو صبر کنن');
    expect(unclear.text).toContain('تا کی');
    expect(unclear.proposal).toBeUndefined();
    const dated = await ask('تا فردا');
    expect(dated.preview?.[0]).toMatchObject({ customerText: 'لطفاً صبر کنید.' });
    expect(dated.preview?.[0]?.title).toContain('موقت');
    await confirm(dated);
    const operator = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-operator', roleKeys: ['operator'] }),
    );
    const refused = await ask('دیگه برای ویندوز هیدیفای پیشنهاد نده', operator);
    expect(refused.proposal).toBeUndefined();
    expect(refused.text).toContain('دائمی');
    const plain = async (title: string, body: string) =>
      c().supportKnowledge.createArticle(tenantA, owner, {
        idempotencyKey: key('article'),
        publish: true,
        content: { title, body, category: 'APPS', tags: [] },
      });
    await plain(
      'نصب در ویندوز',
      'برای اتصال در ویندوز برنامه Hiddify را نصب کنید و لینک را وارد کنید.',
    );
    await plain(
      'نصب در اندروید',
      'برای اتصال در اندروید برنامه هیدیفای را نصب کنید و لینک را وارد کنید.',
    );
    const titles = async (query: string) =>
      (await c().supportContext.build(tenantA, null, { query })).payload.knowledge.map(
        (k) => k.question,
      );
    expect(await titles('نصب هیدیفای در ویندوز')).toContain('نصب در ویندوز');
    await confirm(await ask('دیگه برای ویندوز هیدیفای پیشنهاد نده'));
    expect(await titles('نصب هیدیفای در ویندوز')).not.toContain('نصب در ویندوز');
    expect(await titles('نصب هیدیفای در اندروید')).toContain('نصب در اندروید');
    const built = await c().supportContext.build(tenantA, null, { query: 'ویندوز دارم' });
    expect(built.care?.violates('برای ویندوز برنامه‌ی هیدی‌فای را نصب کنید')).toBe(true);
    expect(built.care?.violates('برای اندروید هیدیفای خوب است')).toBe(false);
    // The opposite request is a contradiction: the valid rule stays until somebody chooses.
    const opposite = await ask('برای ویندوز همیشه اول هیدیفای پیشنهاد بده');
    expect(opposite.proposal).toBeUndefined();
    expect(opposite.text).toContain('تضاد');
    const list = await ask('چه دستورهایی هنوز فعاله؟');
    expect(list.text).toContain('هیدیفای');
    expect(list.text).toContain('لطفاً صبر کنید');
  });

  it('J5b: a confirmed first question is asked once and never hides the customer question', async () => {
    await customer('780051', multi);
    await confirm(await ask('اگر کسی مشکل ساب داشت اول بپرس با چه برنامه‌ای کار می‌کنه'));
    await writes('780051', 'سلام ساب من کار نمی‌کنه');
    expect(told('780051').at(-1)).toContain('با چه برنامه‌ای کار می‌کنید؟');
    await writes('780051', 'ساب من هنوز مشکل داره با هیدیفای');
    expect(told('780051').filter((t) => t.includes('با چه برنامه‌ای کار می‌کنید؟'))).toHaveLength(
      1,
    );
    // No provider is configured here, so the open question reaches a person instead of silence.
    expect((await conversation('780051')).state).toBe('HANDOFF_REQUIRED');
  });

  it('J6: a confirmation belongs to one person, store, channel and version, and a lost permission stops it', async () => {
    await customer('780061', multi);
    const preview = await ask('مولتی لوکیشن مشکل داره');
    const token = preview.proposal!.token;
    const as = (actor: ActorContext, scope = tenantA) =>
      c().operationsAssistant.turn(scope, actor, { kind: 'CONFIRM', token });
    await expect(as(support)).rejects.toThrow();
    await expect(as(onTelegram)).rejects.toThrow();
    await expect(as(owner, tenantB)).rejects.toThrow();
    await db().execute(
      sql`UPDATE products SET status='INACTIVE', deleted_at=now() WHERE id=${multi}`,
    );
    await expect(as(owner)).rejects.toMatchObject({ code: 'support_ai.proposal_stale' });
    expect(await incidents()).toHaveLength(0);
    await db().execute(sql`UPDATE products SET status='ACTIVE', deleted_at=NULL WHERE id=${multi}`);
    const late = await ask('مولتی لوکیشن مشکل داره');
    await db().execute(sql`UPDATE support_proposals SET expires_at=now()-interval '1 second'`);
    await expect(confirm(late)).rejects.toMatchObject({ code: 'support_ai.proposal_stale' });
    const revoked = await ask('مولتی لوکیشن مشکل داره');
    await db().execute(sql`
      INSERT INTO admin_permission_overrides (tenant_id, admin_id, permission_key, effect, reason, created_by_admin_id)
      VALUES (${tenantA.tenantId}, ${owner.id}, 'incidents.manage', 'DENY', 'test', ${owner.id})`);
    await expect(confirm(revoked)).rejects.toThrow();
    expect(await incidents()).toHaveLength(0);
    const cancelled = await c().operationsAssistant.turn(tenantA, owner, {
      kind: 'ASK',
      text: 'چه دستورهایی فعاله؟',
    });
    expect(cancelled.proposal).toBeUndefined();
  });

  it('J6b: private sessions stay private, secrets are refused before storage, and unused words are shown', async () => {
    await ask('چه دستورهایی هنوز فعاله؟');
    const peer = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-peer2', roleKeys: ['owner'] }),
    );
    expect((await c().operationsAssistant.overview(tenantA, owner)).turns.length).toBe(2);
    expect((await c().operationsAssistant.overview(tenantA, peer)).turns).toEqual([]);
    const secret = await ask('رمز عبور مشتری abc123 است و لینک https://panel.test/sub/xyz');
    expect(secret.proposal).toBeUndefined();
    expect(JSON.stringify(await rows(sql`SELECT body FROM support_admin_turns`))).not.toContain(
      'abc123',
    );
    const mixed = await ask('مولتی لوکیشن مشکل داره، هوا هم خیلی گرمه');
    expect(mixed.unused).toEqual(['هوا هم خیلی گرمه']);
    expect(mixed.text).toContain('استفاده نشد');
  });

  // --- follow-up -------------------------------------------------------------------------------

  /** A resolved incident that reached these customers, each through a delivered reply. */
  async function resolvedFor(ids: readonly string[]) {
    await setting('support.ops.incident_followup_enabled', true);
    for (const id of ids) await customer(id, multi);
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    for (const id of ids) await writes(id, 'وصل نمی‌شم');
    await confirm(await ask('حل شد'));
    return (await incidents())[0]!.incident.id;
  }
  const pass = async () => {
    await c().incidentFollowups.pass(tenantA);
    await settle();
    await c().incidentFollowups.pass(tenantA);
  };
  const FOLLOWUP = 'اختلالی که دربارهٔ آن پیام داده بودید رفع شده است';
  const heard = (id: string) => told(id).filter((t) => t.includes(FOLLOWUP)).length;

  it('scope guard: a scoped follow-up never freezes all recipients', async () => {
    await resolvedFor(['782015']);
    for (const sentence of [
      'فقط به منتظرهای ایرانسل خبر بده',
      'به منتظرها به جز ایرانسل خبر بده',
      'به منتظرهای مولتی لوکیشن خبر بده',
      'به منتظرها خبر بده، فقط ایرانسل',
    ]) {
      const reply = await ask(sentence);
      expect(reply.proposal, sentence).toBeUndefined();
      expect(reply.text).toContain('محدود کردن فهرست');
    }
    expect(await rows(sql`SELECT id FROM incident_followups`)).toEqual([]);
    expect((await ask('به منتظرها خبر بده')).proposal).toBeDefined();
  });

  it('scope guard: a restricted follow-up stays restricted beside a resolution', async () => {
    await confirm(await ask(REPORT));
    const reply = await ask('حل شد، به منتظرها به جز ایرانسل خبر بده');
    expect(reply.proposal).toBeUndefined();
    expect(reply.text).toContain('محدود کردن فهرست');
    expect((await incidents())[0]?.incident.status).toBe('ACTIVE');
  });

  it('scope guard: a disjoint recovery cannot close the only incident or end its rules', async () => {
    await confirm(await ask(REPORT));
    const reply = await ask('ایرانسل حل شد');
    expect(reply.proposal).toBeUndefined();
    expect(reply.text).toContain('کدام بخش');
    expect((await incidents())[0]?.incident).toMatchObject({
      status: 'ACTIVE',
      supportAudience: { networks: ['MCI'] },
    });
    expect(await rows(sql`SELECT state FROM support_instructions`)).toEqual([{ state: 'ACTIVE' }]);
    await confirm(await ask('همراه اول حل شد'));
    expect((await incidents())[0]?.incident.status).toBe('RESOLVED');
  });

  it('scope guard: a partial recovery on one product cannot remove a network from another', async () => {
    const second = await product('طلایی', 30);
    await confirm(await ask('مولتی لوکیشن و طلایی روی همراه اول و ایرانسل قطعه'));
    const partial = await ask('مولتی لوکیشن روی ایرانسل حل شد');
    expect(partial.proposal).toBeUndefined();
    expect(partial.text).toContain('کدام بخش');
    await confirm(await ask('ایرانسل حل شد'));
    expect((await incidents())[0]?.incident).toMatchObject({
      status: 'ACTIVE',
      targets: expect.arrayContaining([
        { kind: 'PRODUCT', ref: multi },
        { kind: 'PRODUCT', ref: second },
      ]),
      supportAudience: { networks: ['MCI'] },
    });
    await confirm(await ask('مولتی لوکیشن حل شد'));
    expect((await incidents())[0]?.incident).toMatchObject({
      status: 'ACTIVE',
      targets: [{ kind: 'PRODUCT', ref: second }],
      supportAudience: { networks: ['MCI'] },
    });
  });

  it('scope guard: excluding the only remaining operator cannot make an incident global', async () => {
    await customer('782011', multi);
    await confirm(await ask(REPORT));
    const reply = await ask('همراه اول سالمه');
    expect(reply.proposal).toBeUndefined();
    expect(reply.text).toContain('دامنه');
    expect((await incidents())[0]?.incident).toMatchObject({
      status: 'ACTIVE',
      supportAudience: { networks: ['MCI'] },
    });
  });

  it('scope guard: a platform exception requires an explicit remaining choice', async () => {
    const reply = await ask('مولتی لوکیشن قطعه به جز اندروید');
    expect(reply.proposal).toBeUndefined();
    expect(reply.text).toContain('سیستم‌عامل');
    expect(reply.choices?.length).toBeGreaterThan(0);
    expect(reply.choices?.some((c) => c.label === 'اندروید')).toBe(false);
  });

  it('scope guard: a temporary request cannot end a permanent rule', async () => {
    await confirm(await ask('دیگه برای ویندوز هیدیفای پیشنهاد نده'));
    const operator = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'temp-rule-admin', roleKeys: ['operator'] }),
    );
    const blocked = await ask('تا فردا برای ویندوز هیدیفای پیشنهاد نده', operator);
    expect(blocked.proposal).toBeUndefined();
    expect(blocked.text).toContain('دائمی');
    expect(await rows(sql`SELECT lifetime, state FROM support_instructions`)).toEqual([
      { lifetime: 'PERMANENT', state: 'ACTIVE' },
    ]);
  });

  it.each(['WEB', 'TELEGRAM'])(
    'scope guard: %s needs the typed count at the exact threshold',
    async (channel) => {
      await setting('support.ops.incident_followup_second_count', 1);
      await setting('support.ops.incident_followup_enabled', true);
      await customer('782012', multi);
      const actor = channel === 'WEB' ? owner : onTelegram;
      await confirm(await ask('مولتی لوکیشن مشکل داره', actor), actor);
      await writes('782012', 'وصل نمی‌شم');
      const preview = await confirm(
        await ask('مشکل قبلی حل شد، به کسایی که منتظر بودن خبر بده', actor),
        actor,
      );
      const prompt = await confirm(preview, actor);
      expect(prompt.proposal?.needsCount).toBe(1);
      const token = prompt.proposal!.token;
      const counted = (count: number) =>
        c().operationsAssistant.turn(tenantA, actor, { kind: 'CONFIRM', token, count });
      expect((await ask('تایید', actor)).proposal?.token).toBe(token);
      expect((await counted(7)).proposal?.needsCount).toBe(1);
      await pass();
      expect(heard('782012')).toBe(0);
      if (channel === 'WEB') await counted(1);
      else await ask('تأیید ۱', actor);
      await pass();
      expect(heard('782012')).toBe(1);
      await counted(1);
      await pass();
      expect(heard('782012')).toBe(1);
    },
  );

  it('J7: follow-up is off by default, needs its own permission and never adds or swaps a recipient', async () => {
    const id = await resolvedFor(['780071', '780072']);
    await setting('support.ops.incident_followup_enabled', false);
    await expect(c().incidentFollowups.preview(tenantA, owner, id, null)).rejects.toMatchObject({
      code: 'support_ops.followup_disabled',
    });
    await setting('support.ops.incident_followup_enabled', true);
    await expect(c().incidentFollowups.preview(tenantA, support, id, null)).rejects.toThrow();
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    expect(view).toMatchObject({ recipients: 2, byChannel: { BUSINESS: 2 } });
    // One recipient recovers and another person is linked: the count is the same, the list is not.
    await writes('780071', 'ممنون وصل شدم', false);
    await customer('780073', multi);
    await writes('780073', 'سلام', false);
    const other = await conversation('780073');
    await c().incidentFollowups.link(tenantA, owner, id, {
      channel: 'BUSINESS',
      threadId: other.id,
    });
    await c().incidentFollowups.approve(tenantA, owner, view.id, {
      idempotencyKey: key('approve'),
    });
    await pass();
    expect([heard('780071'), heard('780072'), heard('780073')]).toEqual([0, 1, 0]);
    const done = await c().incidentFollowups.get(tenantA, owner, view.id);
    expect(done.results).toMatchObject({ sent: 1, suppressed: 1 });
    expect(done.excluded).toContainEqual({ reason: 'NEW_MESSAGE', count: 1 });
  });

  it('J7b: a large list needs its count twice, and only the person who previewed may approve', async () => {
    await setting('support.ops.incident_followup_second_count', 1);
    const id = await resolvedFor(['780074', '780075']);
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    const peer = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'ops-peer3', roleKeys: ['owner'] }),
    );
    await expect(
      c().incidentFollowups.approve(tenantA, peer, view.id, { idempotencyKey: key() }),
    ).rejects.toThrow();
    const first = await c().incidentFollowups.approve(tenantA, owner, view.id, {
      idempotencyKey: key(),
    });
    expect(first.needsCount).toBe(true);
    await pass();
    expect(heard('780074') + heard('780075')).toBe(0);
    await expect(
      c().incidentFollowups.approve(tenantA, owner, view.id, { idempotencyKey: key(), count: 3 }),
    ).resolves.toMatchObject({ needsCount: true });
    await c().incidentFollowups.approve(tenantA, owner, view.id, {
      idempotencyKey: key(),
      count: 2,
    });
    await pass();
    expect(heard('780074') + heard('780075')).toBe(2);
  });

  it.each([
    [
      'an overlapping incident opens',
      'INCIDENT_CHANGED',
      async () => {
        await confirm(await ask('پنل Paris مشکل داره'));
      },
    ],
    [
      'the approver loses the permission',
      'PERMISSION_LOST',
      async () => {
        await db().execute(sql`
        INSERT INTO admin_permission_overrides (tenant_id, admin_id, permission_key, effect, reason, created_by_admin_id)
        VALUES (${tenantA.tenantId}, ${owner.id}, 'incidents.notify', 'DENY', 'test', ${owner.id})`);
      },
    ],
    [
      'automation is paused',
      'AUTOMATION_OFF',
      async () => {
        await setting('support.ops.automation_paused', true);
      },
    ],
    [
      'a person takes the chat',
      'HUMAN_OWNED',
      async () => {
        await c().businessConversations.takeOver(tenantA as never, support, {
          conversationId: (await conversation('780076')).id,
          idempotencyKey: key('take'),
        } as never);
      },
    ],
    [
      'the customer opted out',
      'OPTED_OUT',
      async () => {
        await db().execute(sql`
        INSERT INTO support_contact_preferences (tenant_id, customer_id, followup_opted_out_at, updated_at)
        SELECT tenant_id, id, now(), now() FROM customers WHERE telegram_user_id='780076'`);
      },
    ],
    [
      'the reply window closed',
      'WINDOW_CLOSED',
      async () => {
        await db().execute(
          sql`UPDATE business_conversations SET last_inbound_at=now()-interval '25 hours', last_ai_at=now()-interval '24 hours'`,
        );
      },
    ],
  ] as const)('J7c: after approval, sends nothing when %s', async (_name, reason, happen) => {
    const id = await resolvedFor(['780076']);
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    await c().incidentFollowups.approve(tenantA, owner, view.id, { idempotencyKey: key() });
    await happen();
    await pass();
    expect(heard('780076')).toBe(0);
    const [row] = await rows<{ state: string; reason: string }>(
      sql`SELECT state, reason FROM incident_followup_recipients`,
    );
    expect(row).toEqual({ state: 'SUPPRESSED', reason });
  });

  it('J7d: a message already queued is withdrawn when the customer writes before it leaves, and cancellation is final', async () => {
    const id = await resolvedFor(['780077', '780078']);
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    await c().incidentFollowups.approve(tenantA, owner, view.id, { idempotencyKey: key() });
    await c().incidentFollowups.pass(tenantA);
    await writes('780077', 'هنوز وصل نمی‌شم', false);
    await c().businessOutboundLoop.tick();
    await c().incidentFollowups.pass(tenantA);
    expect(heard('780077')).toBe(0);
    expect(heard('780078')).toBe(1);
    // Withdrawing a follow-up is not a failed reply: nobody is handed over because of it.
    expect((await conversation('780077')).state).toBe('AI_ACTIVE');
    const second = await c().incidentFollowups.preview(tenantA, owner, id, null);
    expect(second.excluded).toContainEqual({ reason: 'ALREADY_TOLD', count: 1 });
    await c().incidentFollowups.cancel(tenantA, owner, second.id);
    await expect(
      c().incidentFollowups.approve(tenantA, owner, second.id, { idempotencyKey: key() }),
    ).rejects.toThrow();
  });

  it('intake opt-out persists when another Business message supersedes the trigger', async () => {
    const id = await resolvedFor(['780179']);
    await writes('780179', 'خبر نده', false);
    await writes('780179', 'ممنون', false);
    expect((await c().incidentFollowups.affected(tenantA, owner, id)).counts).toEqual({
      OPTED_OUT: 1,
    });
  });

  it('intake opt-out persists on a ticket even with ticket automation disabled', async () => {
    await setting('support.ai.tickets_enabled', false);
    const customerId = await customer('780180', multi);
    const categoryId = (await c().ticketCategories.activeForCustomer(tenantA))[0]!.id;
    await c().tickets.openByCustomer(tenantA, system(), {
      customerId,
      botInstanceId: BOT,
      categoryId,
      text: 'لطفاً خبر ندید',
      file: null,
      idempotencyKey: key('ticket-optout'),
    } as never);
    expect(
      (
        await db().execute(
          sql`SELECT 1 FROM support_contact_preferences WHERE customer_id=${customerId} AND followup_opted_out_at IS NOT NULL`,
        )
      ).rows,
    ).toHaveLength(1);
  });

  it('J7e: the customer stops follow-up in words, and only an explicit recovery counts as one', async () => {
    const id = await resolvedFor(['780079']);
    await writes('780079', 'خبر نده');
    expect(told('780079').at(-1)).toContain('دیگر پیام پیگیری اختلال');
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    expect(view.recipients).toBe(0);
    expect((await c().incidentFollowups.affected(tenantA, owner, id)).counts).toEqual({
      OPTED_OUT: 1,
    });
  });

  it('J7f: seeks past 2,000 opted-out people before freezing a single eligible customer', async () => {
    const id = await resolvedFor(['780083']);
    // Sort before the actual customer using both the old creation order and the primary key.
    await db().execute(sql`
      WITH added AS (
        INSERT INTO customers (id, tenant_id, telegram_user_id)
        SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
               ${tenantA.tenantId}, (83000000 + g)::text FROM generate_series(1, 2000) AS g
        RETURNING id, tenant_id
      ), opted_out AS (
        INSERT INTO support_contact_preferences (tenant_id, customer_id, followup_opted_out_at, updated_at)
        SELECT tenant_id, id, now(), now() FROM added
      )
      INSERT INTO incident_customers (tenant_id, incident_id, customer_id, channel, thread_id,
        source, state, incident_version, created_at, updated_at)
      SELECT tenant_id, ${id}, id, 'BUSINESS', id, 'OPERATOR', 'WAITING', 1,
             now()-interval '1 hour', now() FROM added`);
    const service = c().incidentFollowups;
    const view = await service.preview(tenantA, owner, id, null);
    expect(view.recipients).toBe(1);
    expect(view.excluded).toContainEqual({ reason: 'OPTED_OUT', count: 2000 });
    const affected = await service.affected(tenantA, owner, id);
    expect(affected.customers).toHaveLength(2001);
    expect(affected.counts).toEqual({ OPTED_OUT: 2000, WAITING: 1 });
    await service.approve(tenantA, owner, view.id, { idempotencyKey: key('tail') });
    await pass();
    await pass();
    expect(heard('780083')).toBe(1);
  });

  it('J7g: recovery follows the exact reply receipt, not the queue timestamp', async () => {
    const id = await resolvedFor(['780084']);
    await writes('780084', 'هنوز وصل نمی‌شم');
    const notices = await rows<{ id: string }>(sql`
      SELECT a.message_id AS id FROM incident_recovery_notices a
        JOIN incident_customers w USING (tenant_id, incident_id, customer_id)
      WHERE a.incident_id=${id} AND a.channel='BUSINESS' AND w.recovery_told_at IS NULL
        AND a.message_id<>w.outbound_id`);
    expect(notices).toHaveLength(1);
    const counts = async () => (await c().incidentFollowups.affected(tenantA, owner, id)).counts;
    expect(await counts()).toEqual({ NOTIFIED: 1 });
    expect((await c().incidentFollowups.waiting(tenantA, [id])).get(id)).toBe(0);
    const preview = () => c().incidentFollowups.preview(tenantA, owner, id, null);
    expect((await preview()).excluded).toContainEqual({ reason: 'ALREADY_TOLD', count: 1 });
    for (const state of ['PENDING', 'UNCONFIRMED', 'FAILED']) {
      await db().execute(sql`
        UPDATE business_outbound_messages SET state=${state},
          resolved_at=CASE WHEN ${state}::text='PENDING' THEN NULL ELSE now() END
        WHERE id=${notices[0]!.id}`);
      const result = await preview();
      expect(await counts()).toEqual({ [state === 'UNCONFIRMED' ? 'UNKNOWN' : state]: 1 });
      expect(result.recipients, state).toBe(state === 'FAILED' ? 1 : 0);
      expect(result.excluded, state).not.toContainEqual({ reason: 'ALREADY_TOLD', count: 1 });
    }
  });

  // --- reminders ---------------------------------------------------------------------------------

  it('J8: one reminder per due time, daily after that, and a snooze moves only the next one', async () => {
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    await overdue();
    const events = async () =>
      (
        await rows<{ n: number }>(
          sql`SELECT coalesce(sum(occurrence_count),0)::int AS n FROM operational_events WHERE code='incident.review_due'`,
        )
      )[0]!.n;
    const before = (await incidents())[0]!.incident;
    await c().incidentReminders.remindDue(tenantA);
    await c().incidentReminders.remindDue(tenantA);
    expect(await events()).toBe(1);
    expect((await incidents())[0]!.incident).toEqual(before);
    await db().execute(sql`UPDATE incident_review_reminders SET next_at=now()-interval '1 second'`);
    await Promise.all([
      c().incidentReminders.remindDue(tenantA),
      c().incidentReminders.remindDue(tenantA),
    ]);
    expect(await events()).toBe(2);
    await c().incidentReminders.review(tenantA, owner, before.id, {
      idempotencyKey: key(),
      expectedVersion: before.version,
      action: 'SNOOZE',
      minutes: 30,
    });
    const after = (await incidents())[0]!.incident;
    expect(after.version).toBe(before.version);
    expect(after.supportAudience).toEqual(before.supportAudience);
    const [row] = await rows<{ minutes: number }>(
      sql`SELECT round(extract(epoch FROM next_at-now())/60)::int AS minutes FROM incident_review_reminders`,
    );
    expect(row!.minutes).toBe(30);
    const still = await confirm(await ask('هنوز برقراره'));
    expect(still.text).toContain('تأیید شد');
    const confirmed = (await incidents())[0]!.incident;
    expect(Date.parse(confirmed.supportAudience!.reviewAt)).toBeGreaterThan(Date.now());
  });

  it('J8b: an older incident without a deadline keeps the 24-hour rule, which a reminder never restarts', async () => {
    await confirm(await ask('مولتی لوکیشن مشکل داره'));
    await db().execute(
      sql`UPDATE incidents SET support_audience=NULL, updated_at=now()-interval '23 hours'`,
    );
    expect(await c().incidentReminders.remindDue(tenantA)).toBe(0);
    await db().execute(sql`UPDATE incidents SET updated_at=now()-interval '25 hours'`);
    const [old] = await rows(sql`SELECT updated_at FROM incidents`);
    expect(await c().incidentReminders.remindDue(tenantA)).toBe(1);
    expect(await rows(sql`SELECT updated_at FROM incidents`)).toEqual([old]);
    await customer('780081', multi);
    await writes('780081', 'وصل نمی‌شم');
    expect((await conversation('780081')).state).toBe('HANDOFF_REQUIRED');
  });

  // --- tickets ------------------------------------------------------------------------------------

  it('J9: NEXA tickets share the same decisions: notice, overdue handoff and follow-up', async () => {
    await setting('support.ai.tickets_enabled', true);
    await setting('support.ops.incident_followup_enabled', true);
    const first = await customer('780091', multi);
    const category = (await c().ticketCategories.activeForCustomer(tenantA))[0]!.id;
    const open = (customerId: string, text: string) =>
      c().tickets.openByCustomer(tenantA, system(), {
        customerId: customerId as never,
        botInstanceId: BOT as never,
        categoryId: category,
        text,
        file: null,
        idempotencyKey: key('ticket'),
      } as never);
    await confirm(await ask(REPORT));
    await open(first, 'با همراه اول وصل نمی‌شم');
    await settle();
    expect(told('780091').join()).toContain(NOTICE);
    await overdue();
    const second = await customer('780092', multi);
    const { ticket } = await open(second, 'با همراه اول وصل نمی‌شم');
    await settle();
    await settle();
    const cautious = told('780092').filter((t) => t.includes(CAUTIOUS));
    expect(cautious).toHaveLength(1);
    expect(
      await rows(
        sql`SELECT state, handoff_kind AS kind FROM support_ai_ticket_holds WHERE ticket_id=${ticket.id}`,
      ),
    ).toEqual([{ state: 'HANDOFF_REQUIRED', kind: 'HARD' }]);
    await confirm(await ask('حل شد'));
    const view = await c().incidentFollowups.preview(
      tenantA,
      owner,
      (await incidents())[0]!.incident.id,
      null,
    );
    expect(view.byChannel).toEqual({ TICKET: 1 });
    expect(view.excluded).toContainEqual({
      reason: expect.stringMatching(/HUMAN_OWNED|NOT_INFORMED/),
      count: 1,
    });
    await c().incidentFollowups.approve(tenantA, owner, view.id, { idempotencyKey: key() });
    await pass();
    expect(heard('780091')).toBe(1);
    expect(heard('780092')).toBe(0);
  });

  // --- found by the independent review ------------------------------------------------------

  async function location(label: string): Promise<string> {
    const id = c().ids.uuid();
    await db().execute(sql`
      INSERT INTO service_locations (id, tenant_id, panel_id, location_key, label, is_initial, enabled)
      VALUES (${id}, ${tenantA.tenantId}, ${panelId}, ${'loc-' + id.slice(-6)}, ${label}, false, false)`);
    return id;
  }

  it('J10: an exclusion is applied or asked about, and never only printed', async () => {
    await location('آلمان');
    const panel = await ask('پنل Paris قطعه به جز مولتی لوکیشن');
    expect(panel.proposal).toBeUndefined();
    expect(panel.text).toContain('مولتی لوکیشن');
    const country = await ask('مولتی لوکیشن قطعه به جز آلمان');
    expect(country.proposal).toBeUndefined();
    const unknown = await ask('مولتی لوکیشن قطعه به جز زعفران');
    expect(unknown.proposal).toBeUndefined();
    expect(unknown.text).toContain('زعفران');
    // Two products exclude each other, so this one is exact.
    const exact = await ask('مولتی لوکیشن قطعه به جز آلمان ویژه');
    expect(exact.preview?.[0]?.excluded.join()).toContain('آلمان ویژه');
    expect(exact.preview?.[0]?.included.join()).not.toContain('آلمان ویژه');
  });

  it('J11: a plan length narrows or asks, and a correction never leaves the incident', async () => {
    await location('آلمان');
    const quarterly = await product('ویژه سه‌ماهه', 90);
    const first = await ask('سرویس سه ماهه آلمان قطعه');
    expect(first.proposal).toBeUndefined();
    expect(first.choices!.map((o) => o.label).join()).toContain('ویژه سه‌ماهه');
    await confirm(await ask('لوکیشن آلمان قطعه'));
    const narrower = await ask('فقط سرویس‌های سه‌ماهه بود');
    expect(narrower.proposal).toBeUndefined();
    expect(narrower.text).toContain('مشتری‌های دیگری');
    const chosen = await ask('-', owner, narrower.choices![0]!.id);
    await confirm(chosen);
    expect(await rows(sql`SELECT kind, ref FROM incident_targets`)).toEqual([
      { kind: 'PRODUCT', ref: quarterly },
    ]);
  });

  it('J12: a rule keeps the product it was said for and what it excludes', async () => {
    const scoped = await ask('برای مولتی لوکیشن دیگه هیدیفای پیشنهاد نده');
    expect(scoped.preview?.[0]?.included.join()).toContain('مولتی لوکیشن');
    await confirm(scoped);
    expect(
      await rows(sql`SELECT scope->'targets'->0->>'ref' AS ref FROM support_instructions`),
    ).toEqual([{ ref: multi }]);
    const inside = await customer('780101', multi);
    const outside = await customer('780102', single);
    const breaks = async (id: string) =>
      (
        await c().supportContext.build(tenantA, id as UserId, { query: 'چی نصب کنم؟' })
      ).care?.violates('هیدیفای را نصب کنید');
    expect(await breaks(inside)).toBe(true);
    expect(await breaks(outside)).toBe(false);

    const except = await ask('تا فردا به همه به جز ایرانسل بگو تنظیمات رو تغییر ندن');
    expect(except.preview?.[0]?.included.join()).not.toContain('ایرانسل');
    expect(except.preview?.[0]?.included.join()).toContain('همراه اول');
    const impossible = await ask('تا فردا به همه به جز مولتی لوکیشن بگو تنظیمات رو تغییر ندن');
    expect(impossible.proposal).toBeUndefined();
    const missing = await ask('برای زعفران طلایی دیگه هیدیفای پیشنهاد نده');
    expect(missing.proposal).toBeUndefined();
    expect(missing.choices!.map((o) => o.label)).toContain('برای همهٔ گفت‌وگوها');
  });

  it('J13: updating the same incident keeps the sentence said beside it', async () => {
    await confirm(await ask('مولتی لوکیشن قطعه'));
    const overlap = await ask('مولتی لوکیشن قطعه، به مشتری‌ها بگو تنظیمات رو تغییر ندن');
    const update = overlap.choices!.find((o) => o.label.includes('به‌روزرسانی'))!;
    await confirm(await ask('-', owner, update.id));
    expect(await incidents()).toHaveLength(1);
    expect(await rows(sql`SELECT kind, lifetime, state FROM support_instructions`)).toEqual([
      { kind: 'SAY', lifetime: 'INCIDENT', state: 'ACTIVE' },
    ]);
  });

  it('J14: naming another place never picks the only open incident', async () => {
    await confirm(await ask('مولتی لوکیشن قطعه'));
    const wrong = await ask('آلمان ویژه حل شد');
    expect(wrong.proposal).toBeUndefined();
    expect(wrong.text).toContain('نیست');
    const right = await ask('مولتی لوکیشن حل شد');
    expect(right.proposal).toBeDefined();
  });

  it('J15: a recurrence opens a new record like the resolved one', async () => {
    await confirm(await ask('مولتی لوکیشن روی همراه اول قطعه'));
    await confirm(await ask('حل شد'));
    const again = await ask('همون مشکل برگشت');
    expect(again.preview?.[0]?.included).toEqual(expect.arrayContaining(['همراه اول']));
    await confirm(again);
    const all = await rows<{ status: string }>(
      sql`SELECT status FROM incidents ORDER BY created_at, id`,
    );
    expect(all.map((r) => r.status).sort()).toEqual(['ACTIVE', 'RESOLVED']);
  });

  it('J14b: our own code is never taken for private data, even when it is all digits', async () => {
    const reply = await ask('#12345678 حل شد');
    expect(reply.text).toContain('#12345678');
    expect((await ask('شماره 09121234567 حل شد')).text).toContain('خصوصی');
  });

  it('J14c: a sales order beside an outage is shown as unused, and alone it is refused', async () => {
    const both = await ask('مولتی لوکیشن روی رایتل قطعه، فردا فروش رو هم ببند');
    expect(both.proposal).toBeDefined();
    expect(both.unused?.join()).toContain('فروش');
    const alone = await ask('فروش مولتی لوکیشن رو ببند');
    expect(alone.proposal).toBeUndefined();
    expect(alone.text).toContain('صفحهٔ مخصوص');
  });

  it('J16: an overdue incident offers its four answers, each with its own confirmation', async () => {
    await confirm(await ask('مولتی لوکیشن قطعه'));
    await db().execute(sql`UPDATE incidents SET support_audience =
      jsonb_set(support_audience, '{reviewAt}', to_jsonb(${new Date(Date.now() - 300_000).toISOString()}::text))`);
    const due = await ask('مشکلات باز رو نشون بده', onTelegram);
    const labels = due.choices!.map((o) => o.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        'هنوز برقرار است',
        'حل شد',
        'ویرایش اطلاعات',
        'یک ساعت دیگر بررسی می‌کنم',
      ]),
    );
    const press = async (label: string) => {
      const list = await ask('مشکلات باز رو نشون بده', onTelegram);
      return ask('-', onTelegram, list.choices!.find((o) => o.label === label)!.id);
    };
    expect((await press('سه ساعت دیگر بررسی می‌کنم')).preview?.[0]?.title).toContain(
      'یادآوری دیرتر',
    );
    expect((await press('ویرایش اطلاعات')).text).toContain('متن: …');
    expect((await press('حل شد')).preview?.[0]?.title).toContain('ثبت رفع');
    await confirm(await press('هنوز برقرار است'), onTelegram);
    expect((await ask('مشکلات باز رو نشون بده', onTelegram)).choices).toBeUndefined();
  });

  it('J17: two taps are one confirmation, and a confirmation that died is finished once', async () => {
    const preview = await ask('مولتی لوکیشن قطعه، به مشتری‌ها بگو تنظیمات رو تغییر ندن');
    const both = await Promise.allSettled([confirm(preview), confirm(preview)]);
    expect(both.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(await incidents()).toHaveLength(1);
    expect(await rows(sql`SELECT state FROM support_proposals`)).toEqual([{ state: 'CONFIRMED' }]);
    // The process died after the change and before the answer was stored.
    await db().execute(sql`UPDATE support_proposals
      SET state='APPLYING', result=NULL, decided_at=date_trunc('second', now())-interval '2 minutes'`);
    expect((await confirm(preview)).text).toContain('ثبت شد');
    expect(await incidents()).toHaveLength(1);
    expect(await rows(sql`SELECT count(*)::int AS n FROM support_instructions`)).toEqual([
      { n: 1 },
    ]);
    await db().execute(sql`UPDATE support_proposals
      SET state='APPLYING', result=NULL, decided_at=date_trunc('second', now())-interval '2 hours'`);
    await expect(confirm(preview)).rejects.toThrow();
  });

  it('J18: a preview too long for Telegram cannot be approved there, by button or by word', async () => {
    const long = await ask(
      'یاد بگیر: ' + 'برای اتصال برنامه را باز کنید و لینک را وارد کنید. '.repeat(28),
      onTelegram,
    );
    expect(long.proposal).toBeDefined();
    const title = 'برای اتصال برنامه را باز کنید و لینک را وارد کنید';
    await confirm(long, onTelegram);
    const body = 'متن کامل تازه برای اتصال در این برنامه نوشته شده است. '.repeat(50);
    await db().execute(sql`UPDATE support_knowledge_articles SET body=${body}`);
    const edit = await ask(
      `اموزش ${title} رو عوض کن. متن: ${'گام تازه برای اتصال. '.repeat(60)}`,
      onTelegram,
    );
    expect(edit.proposal).toBeUndefined();
    expect(edit.text).toContain('پنل وب');
    expect((await ask('تایید', onTelegram)).text).not.toContain('ثبت شد');
  });

  it('J19: a cancelled follow-up settles what was already queued, and frees those who got nothing', async () => {
    const id = await resolvedFor(['780111', '780112']);
    const view = await c().incidentFollowups.preview(tenantA, owner, id, null);
    await c().incidentFollowups.approve(tenantA, owner, view.id, { idempotencyKey: key() });
    await c().incidentFollowups.pass(tenantA);
    const parallel = await c()
      .incidentFollowups.preview(tenantA, owner, id, null)
      .catch(() => null);
    if (parallel && parallel.recipients)
      await expect(
        c().incidentFollowups.approve(tenantA, owner, parallel.id, { idempotencyKey: key() }),
      ).rejects.toMatchObject({ kind: 'CONFLICT' });
    await c().incidentFollowups.cancel(tenantA, owner, view.id);
    await c().businessOutboundLoop.tick();
    await c().incidentFollowups.pass(tenantA);
    const done = await c().incidentFollowups.get(tenantA, owner, view.id);
    expect(done.results).toMatchObject({ queued: 0, sent: 0, suppressed: 2 });
    expect(heard('780111') + heard('780112')).toBe(0);
    const next = await c().incidentFollowups.preview(tenantA, owner, id, null);
    expect(next.recipients).toBe(2);
  });

  it('J20: every question the review found can be answered, and ordinary words do not ask one', async () => {
    await location('هلند');
    await location('آلمان');
    // Words around an understood network are shown, and the proposal still comes.
    const plain = await ask('مولتی لوکیشن فقط روی همراه اول مشکل داره، ایرانسل اصلا مشکلی نداره');
    expect(plain.proposal).toBeDefined();
    const unsold = await ask('لوکیشن آلمان قطعه، ترکیه سالمه');
    expect(unsold.proposal).toBeDefined();
    expect(unsold.unused?.join()).toContain('ثبت نشده');
    // «بگو به مشتری‌ها …»: the message is not a name.
    const told = await ask('مولتی لوکیشن قطعه، بگو به مشتری‌ها تنظیمات رو تغییر ندن');
    expect(told.preview?.[0]?.customerText).toContain('تنظیمات');
    await confirm(await ask('مولتی لوکیشن قطعه'));
    // A button that answers the question moves on instead of asking it again.
    const healthy = await ask('هلند سالمه');
    expect(healthy.proposal).toBeUndefined();
    const pressed = await ask('-', owner, healthy.choices![0]!.id);
    expect(pressed.text).not.toBe(healthy.text);
    // Another request beside an overdue one is never lost to its question.
    await db().execute(sql`UPDATE incidents SET support_audience = jsonb_set(support_audience,
      '{reviewAt}', to_jsonb(${new Date(Date.now() - 300_000).toISOString()}::text))`);
    const both = await ask('لوکیشن هلند قطعه، مشکلات باز رو نشون بده');
    expect(both.proposal).toBeDefined();
  });

  it('requires automatic reply authority on resume, including after a preview', async () => {
    const admin = await createAdmin(c(), tenantA, { username: 'ops-pauser', roleKeys: ['owner'] });
    const actor = adminActorFor(admin);
    const name = 'support.ops.automation_paused';
    await setting(name, true);
    const resume = await ask('پاسخ خودکار رو دوباره روشن کن', actor);
    await db().execute(sql`INSERT INTO admin_permission_overrides
      (tenant_id, admin_id, permission_key, effect, reason, created_by_admin_id)
      VALUES (${SEED_IDS.tenantA}, ${admin.id}, 'support_ai.auto_reply', 'DENY', 'test', ${owner.id})`);
    const set = async (value: boolean) =>
      c().settingsService.set(tenantA, actor, {
        key: name,
        value,
        expectedVersion: (await c().settingsService.get(tenantA, actor, name)).version,
        idempotencyKey: key('resume'),
      });
    await expect(confirm(resume, actor)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(set(false)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    expect(
      await rows(sql`SELECT id FROM audit_logs WHERE entity_id=${name}
      AND action='settings.set' AND result='DENIED'
      AND after->>'deniedPermission'='support_ai.auto_reply'`),
    ).toHaveLength(2);
    expect((await c().settingsService.get(tenantA, owner, name)).value).toBe(true);
    await setting(name, false);
    expect((await set(true)).changed).toBe(true);
  });

  it('refuses an older resume preview after another administrator paused again', async () => {
    const name = 'support.ops.automation_paused';
    await setting(name, true);
    const resume = await ask('پاسخ خودکار رو دوباره روشن کن');
    await setting(name, false);
    await setting(name, true);
    await expect(confirm(resume)).rejects.toMatchObject({ code: 'support_ai.proposal_stale' });
    expect((await c().settingsService.get(tenantA, owner, name)).value).toBe(true);
  });

  it('J21: how many wait is answerable for resolved incidents, and a resumed pause is a success', async () => {
    await confirm(await ask('مولتی لوکیشن قطعه'));
    await confirm(await ask('آلمان ویژه قطعه'));
    await confirm(await ask('مولتی لوکیشن حل شد'));
    await confirm(await ask('آلمان ویژه حل شد'));
    const which = await ask('چند نفر منتظرن؟');
    const answer = which.choices ? await ask('-', owner, which.choices[0]!.id) : which;
    expect(answer.text).toContain('نفر');
    const pause = await ask('پاسخ خودکار رو متوقف کن');
    await confirm(pause);
    await db().execute(sql`UPDATE support_proposals SET state='APPLYING', result=NULL,
      decided_at=date_trunc('second', now())-interval '2 minutes' WHERE id=${pause.proposal!.token}`);
    expect((await confirm(pause)).text).toContain('متوقف شد');
  });

  it('J22: a lesson is taught, replaced, restored and retired in chat, and its history stays', async () => {
    const lesson = async () =>
      (
        await rows<{ id: string; body: string; state: string; revision: number }>(
          sql`SELECT id, body, state, revision FROM support_knowledge_articles`,
        )
      )[0]!;
    await confirm(
      await ask(
        'یاد بگیر: عنوان: به‌روزرسانی ساب. برای به‌روزرسانی، دکمهٔ تازه‌سازی برنامه را بزنید.',
      ),
    );
    const first = await lesson();
    expect(first.state).toBe('APPROVED');
    const changed = await ask(
      'اموزش به‌روزرسانی ساب رو عوض کن. متن: اول برنامه را ببندید و بعد دکمهٔ تازه‌سازی را بزنید.',
    );
    expect(changed.preview?.[0]?.before).toBe(first.body);
    await confirm(changed);
    expect((await lesson()).body).toContain('اول برنامه را ببندید');
    await confirm(await ask('نسخه قبلی اموزش به‌روزرسانی ساب رو برگردون'));
    const restored = await lesson();
    expect(restored.body).toBe(first.body);
    expect(restored.revision).toBe(first.revision + 2);
    await confirm(await ask('اموزش به‌روزرسانی ساب رو بردار'));
    expect((await lesson()).state).toBe('RETIRED');
    const refused = await ask('اموزش به‌روزرسانی ساب رو بردار', support);
    expect(refused.proposal).toBeUndefined();
  });

  it('J23: the digest is one entry a day, and only where it was asked for', async () => {
    await confirm(await ask('مولتی لوکیشن قطعه'));
    const late = () =>
      db().execute(sql`UPDATE incidents SET support_audience = jsonb_set(support_audience,
        '{reviewAt}', to_jsonb(${new Date(Date.now() - 300_000).toISOString()}::text))`);
    const entries = () =>
      rows(
        sql`SELECT context->>'overdue' AS n FROM operational_events WHERE code='incident.review_digest'`,
      );
    await late();
    await c().incidentReminders.remindDue(tenantA);
    expect(await entries()).toEqual([]);
    await setting('support.ops.overdue_digest_enabled', true);
    await db().execute(sql`DELETE FROM incident_review_reminders`);
    await c().incidentReminders.remindDue(tenantA);
    await db().execute(sql`DELETE FROM incident_review_reminders`);
    await c().incidentReminders.remindDue(tenantA);
    expect(await entries()).toEqual([{ n: '1' }]);
  });
});
