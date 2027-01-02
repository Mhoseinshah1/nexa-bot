import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RICKPANEL_SUPPORT_CONFIG,
  EMPTY_PRODUCT_DISPLAY,
  RICKPANEL_EMERGENCY_RECHARGE_JOB,
  money,
  systemJobActor,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type PanelId,
  type ProductCategoryId,
  type ProductId,
  type RickpanelSupportConfig,
  type UserId,
} from '@nexa/contracts';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { startFakeRickpanel, type FakeRickpanel } from '../support/fake-rickpanel';
import { FakeRickpanelDesk } from '../support/fake-rickpanel-desk';
import {
  SEED_IDS,
  adminActorFor,
  createAdmin,
  createTestContainer,
  createTestContext,
  tenantA,
  tenantB,
  testConfig,
  validatePanelConnection,
  type TestContext,
} from './harness';

/**
 * RickPanel in the support workspace against a local panel: the real HTTP client, the real
 * ticket service, the real assistant pipeline and lanes. The desk is a fixture written from
 * the supplied extract, so these prove the adapter against the contract, never a live panel.
 */
const BOT = SEED_IDS.botA1 as BotInstanceId;
const ON: RickpanelSupportConfig = {
  syncEnabled: true,
  assistEnabled: true,
  autoReplyEnabled: true,
  wordsEnabled: false,
  deliveryChoice: 'LINK',
  emergencyMode: 'OFF',
};

describe('RickPanel support', () => {
  let ctx: TestContext;
  let panel: FakeRickpanel;
  let desk: FakeRickpanelDesk;
  let telegram: Server;
  let sent: { url: string; body: string }[] = [];
  let owner: ActorContext;
  let support: ActorContext;
  let panelId: string;
  let product: string;
  let seq = 0;
  const key = (label = 'rick') => `${label}-${String((seq += 1))}-key`;
  const c = () => ctx.container;
  const db = () => c().database.db;
  const system = () => systemJobActor('rick-test', 'c' as CorrelationId);
  const rows = async <T>(query: ReturnType<typeof sql>) =>
    (await db().execute(query)).rows as unknown as T[];

  beforeAll(async () => {
    telegram = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        sent.push({ url: request.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, result: { message_id: 9000 + sent.length } }));
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    panel = await startFakeRickpanel({ host: '127.0.0.2' });
    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      PANEL_HTTP_TIMEOUT_MS: '2000',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    await panel.close();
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

  async function configure(change: Partial<RickpanelSupportConfig>, actor = owner) {
    const [view] = await c().rickpanelDesk.configs(tenantA, owner);
    await c().rickpanelDesk.configure(tenantA, actor, panelId, {
      expectedVersion: view!.version,
      config: { ...view!.config, ...change },
      acknowledgeReadSideEffect: true,
    });
  }

  /** A customer with one live service whose account exists on the fake panel. */
  async function customer(telegramUserId: string, status = 'active') {
    const { customer: row } = await c().customers.resolveFromUpdate(tenantA, system(), {
      intake: 'INTERNAL',
      idempotencyKey: key('resolve'),
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'سارا' },
      botInstanceId: BOT,
    });
    const order = await c().orders.createDraft(tenantA, system(), {
      idempotencyKey: key('order'),
      customerId: row.id as UserId,
      productId: product as ProductId,
    });
    const id = c().ids.uuid();
    const username = 'r' + id.replace(/-/g, '').slice(20, 32);
    const token = `tok${id.replace(/-/g, '').slice(0, 20)}`;
    panel.seedUser(username, {
      status,
      expire: 0,
      dataLimit: 0,
      usedTraffic: 0,
      onlineAt: null,
      proxies: {},
      subToken: token,
    });
    await db().execute(sql`
      INSERT INTO services (id, tenant_id, customer_id, order_id, panel_id, product_id, provider_username,
                            subscription_ref, provider_client_id, subscription_url, traffic_limit_bytes, state, provisioned_at)
      VALUES (${id}, ${tenantA.tenantId}, ${row.id}, ${order.id}, ${panelId}, ${product}, ${username},
              ${id.replace(/-/g, '')}, ${c().ids.uuid()}, ${`${panel.baseUrl}/sub/${username}/${token}`}, 0, 'ACTIVE', now())`);
    return { customerId: row.id as string, serviceId: id, username, token };
  }

  /** One due pass of the desk, whatever its clock says. */
  async function sync() {
    await db()
      .execute(sql`UPDATE rickpanel_support_configs SET next_sync_at=now()-interval '1 second'
      WHERE sync_enabled`);
    return c().rickpanelSync.pass(tenantA);
  }
  async function deliver() {
    await db().execute(
      sql`UPDATE rickpanel_ticket_messages SET next_attempt_at=now()-interval '1 second' WHERE state='PENDING'`,
    );
    return c().rickpanelDesk.deliverDue(tenantA);
  }
  async function assistant() {
    await db().execute(
      sql`UPDATE support_ai_ticket_jobs SET due_at=now()-interval '5 seconds' WHERE state='QUEUED'`,
    );
    await c().assistantLoop.tick();
  }
  const inbox = async (query = {}) =>
    (await c().rickpanelDesk.list(tenantA, support, query)).tickets;
  const outbound = (remote: number) =>
    desk.tickets
      .get(remote)!
      .messages.filter((m) => m.sender === 'admin')
      .map((m) => m.body);

  beforeEach(async () => {
    await ctx.reset();
    sent = [];
    desk = new FakeRickpanelDesk();
    panel.desk = desk.routes;
    c().setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'rick-owner', roleKeys: ['owner'] }),
    );
    support = adminActorFor(
      await createAdmin(c(), tenantA, { username: 'rick-support', roleKeys: ['support'] }),
    );
    const created = await c().panels.create(tenantA, owner, {
      name: 'Rick',
      providerType: 'rickpanel',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: {},
      idempotencyKey: key('panel'),
    });
    panelId = created.view.panel.id;
    await validatePanelConnection(c(), tenantA, panelId);
    const products = new DrizzleProductRepository(db());
    const made = await products.create(tenantA, {
      id: c().ids.uuid() as ProductId,
      draft: {
        title: 'یک‌ماهه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 1,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        specification: { durationDays: 30, trafficBytes: 0n, deviceLimit: 1 },
        price: money(100_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: c().clock.now(),
    });
    await products.setStatus(tenantA, made.id, 'INACTIVE', 'ACTIVE', c().clock.now());
    product = made.id;
    await setting('support.ai.tickets_enabled', true);
    const ai = await c().supportAiConfig.view(tenantA as never, owner);
    await c().supportAiConfig.update(tenantA as never, owner, {
      idempotencyKey: key('config'),
      expectedVersion: ai.version === 0 ? null : ai.version,
      config: {
        ...ai.config,
        mode: 'AUTO_REPLY_SAFE',
        primary: { provider: 'OPENAI', model: 'gpt-5.4-mini-2026-03-17' },
        autoTopics: ['CONNECTION_TROUBLESHOOTING', 'GREETING', 'SERVICE_INFO'],
      },
    } as never);
  });

  it('is entirely off until an administrator opts a panel in', async () => {
    const [view] = await c().rickpanelDesk.configs(tenantA, owner);
    expect(view!.config).toEqual(DEFAULT_RICKPANEL_SUPPORT_CONFIG);
    await customer('900001');
    desk.open('someone', 'سلام');
    await c().rickpanelSupportLoop.tick();
    expect(desk.calls).toEqual([]);
    await expect(
      c().rickpanelDesk.configure(tenantA, owner, panelId, {
        expectedVersion: 0,
        config: ON,
        acknowledgeReadSideEffect: false,
      }),
    ).rejects.toMatchObject({ code: 'rickpanel_support.acknowledge_required' });
    await expect(configure(ON, support)).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
  });

  it('mirrors a verified customer ticket once, and answers it on the same remote ticket', async () => {
    const buyer = await customer('900002');
    await configure({ ...ON, autoReplyEnabled: false });
    const remote = desk.open(buyer.username, 'سلام، وصل نمیشم');
    await sync();
    const [ticket] = await inbox();
    expect(ticket).toMatchObject({
      remoteId: remote,
      identity: 'VERIFIED',
      serviceId: buyer.serviceId,
      unread: true,
      status: 'open',
      owner: 'HUMAN',
    });
    expect(desk.tickets.get(remote)!.unread).toBe(false);
    await sync();
    expect(
      await rows(sql`SELECT 1 FROM ticket_messages WHERE ticket_id=${ticket!.ticketId}`),
    ).toHaveLength(1);
    // The auto reply is off for this panel, so nothing was queued for the assistant.
    expect(await rows(sql`SELECT 1 FROM support_ai_ticket_jobs`)).toEqual([]);

    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'سلام، در حال بررسی هستیم.',
      idempotencyKey: 'reply-1',
    });
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'سلام، در حال بررسی هستیم.',
      idempotencyKey: 'reply-1',
    });
    await deliver();
    expect(outbound(remote)).toEqual(['سلام، در حال بررسی هستیم.']);
    // The same words coming back are our own message, and no Telegram notice was made.
    await sync();
    const detail = await c().rickpanelDesk.detail(tenantA, support, ticket!.id);
    expect(detail.messages.map((m) => [m.sender, m.state])).toEqual([
      ['CUSTOMER', null],
      ['STAFF', 'SENT'],
    ]);
    expect(detail.ticket.unread).toBe(false);
    expect(await rows(sql`SELECT 1 FROM customer_notifications WHERE kind='TICKET_REPLY'`)).toEqual(
      [],
    );
  });

  it('keeps an old conversation as history and never reads reseller requests', async () => {
    const buyer = await customer('900003');
    const old = desk.open(buyer.username, 'مشکل قدیمی', new Date(Date.now() - 3 * 86_400_000));
    desk.open(buyer.username, 'درخواست نماینده', new Date(), 'reseller');
    await configure(ON);
    await sync();
    const list = await inbox();
    expect(list.map((t) => t.remoteId)).toEqual([old]);
    expect(list[0]).toMatchObject({ unread: false, ticketId: null });
    expect(await rows(sql`SELECT 1 FROM tickets`)).toEqual([]);
    desk.say(old, 'user', 'هنوز وصل نمیشم');
    await sync();
    const [again] = await inbox();
    expect(again).toMatchObject({ unread: true, identity: 'VERIFIED' });
    expect(
      await rows<{ body: string }>(
        sql`SELECT body FROM ticket_messages WHERE sender_type='CUSTOMER'`,
      ),
    ).toEqual([{ body: 'هنوز وصل نمیشم' }]);
  });

  it('never guesses an owner: missing, reused and ambiguous names wait for a person', async () => {
    const buyer = await customer('900004');
    const reused = await customer('900005');
    await configure(ON);
    // The account was recreated under the same name: the panel reports another token.
    panel.user(reused.username)!.subToken = 'tokanotherperson0000';
    desk.open('nobody-here', `من صاحب ${buyer.username} هستم`);
    desk.open(reused.username, 'وصل نمیشم');
    await sync();
    const list = await inbox({ status: 'attention' });
    expect(list.map((t) => t.identity).sort()).toEqual(['MISSING', 'STALE']);
    expect(await rows(sql`SELECT 1 FROM tickets`)).toEqual([]);
    const missing = list.find((t) => t.identity === 'MISSING')!;
    await expect(
      c().rickpanelDesk.link(tenantA, owner, missing.id, buyer.serviceId),
    ).rejects.toMatchObject({ code: 'rickpanel_support.link_refused' });
    const stale = list.find((t) => t.identity === 'STALE')!;
    await expect(
      c().rickpanelDesk.link(tenantA, owner, stale.id, reused.serviceId),
    ).rejects.toMatchObject({ code: 'rickpanel_support.link_refused' });
    expect(await rows(sql`SELECT 1 FROM tickets`)).toEqual([]);
    // Manual selection is valid once the panel corroborates the chosen service again.
    panel.user(reused.username)!.subToken = reused.token;
    await c().rickpanelDesk.link(tenantA, owner, stale.id, reused.serviceId);
    const linked = (await inbox()).find((t) => t.id === stale.id)!;
    expect(linked).toMatchObject({ identity: 'VERIFIED' });
    expect(linked.ticketId).not.toBeNull();
  });

  it('binding guard drops queued staff text and files when a manually linked owner changes', async () => {
    const buyer = await customer('901101');
    await configure({ ...ON, autoReplyEnabled: false });
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    await c().rickpanelDesk.link(tenantA, owner, ticket!.id, buyer.serviceId);
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'پاسخ خصوصی',
      idempotencyKey: key(),
    });
    await c().tickets.reply(tenantA, owner, {
      ticketId: ticket!.ticketId!,
      text: 'پیوست خصوصی',
      attachment: {
        fileName: 'instructions.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('synthetic guidance').toString('base64'),
      },
      idempotencyKey: key(),
    });
    expect(
      await rows(sql`SELECT 1 FROM rickpanel_ticket_messages WHERE state='PENDING'`),
    ).toHaveLength(2);
    panel.user(buyer.username)!.subToken = 'changed-service-token';
    desk.say(remote, 'user', 'پیام تازه');
    await sync();
    await deliver();
    expect((await inbox())[0]).toMatchObject({ identity: 'STALE', ticketId: null });
    expect(
      await rows(sql`SELECT 1 FROM rickpanel_ticket_messages WHERE state='DROPPED'
      AND failure_code='IDENTITY'`),
    ).toHaveLength(2);
    expect(desk.replies).toEqual([]);
  });

  it('binding guard rechecks provider ownership even when a pending reply retries before sync', async () => {
    const buyer = await customer('901102');
    await configure({ ...ON, autoReplyEnabled: false });
    desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'پیام ویژه',
      idempotencyKey: key(),
    });
    desk.nextReply = '429';
    await deliver();
    expect(
      await rows(sql`SELECT 1 FROM rickpanel_ticket_messages WHERE state='PENDING'`),
    ).toHaveLength(1);
    panel.user(buyer.username)!.subToken = 'recycled-service-token';
    await deliver();
    expect(desk.replies).toEqual([]);
    expect(
      await rows(sql`SELECT 1 FROM rickpanel_ticket_messages WHERE state='DROPPED'
      AND failure_code='IDENTITY'`),
    ).toHaveLength(1);
  });

  it('binding guard stops a staff reply when the remote ticket moves before the next sync', async () => {
    const buyer = await customer('901104');
    const other = await customer('901105');
    await configure({ ...ON, autoReplyEnabled: false });
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'پاسخ اولیه',
      idempotencyKey: key(),
    });
    desk.tickets.set(remote, { ...desk.tickets.get(remote)!, username: other.username });
    await expect(
      c().rickpanelDesk.link(tenantA, owner, ticket!.id, buyer.serviceId),
    ).rejects.toMatchObject({ code: 'rickpanel_support.link_refused' });
    await deliver();
    expect(desk.replies).toEqual([]);
    expect(
      await rows(sql`SELECT 1 FROM rickpanel_ticket_messages WHERE state='DROPPED'
      AND failure_code='IDENTITY'`),
    ).toHaveLength(1);
    // The remote username was the only change. There was no timestamp or message-count bump.
    await sync();
    expect((await inbox())[0]).toMatchObject({
      username: other.username,
      ticketId: null,
      serviceId: other.serviceId,
    });
  });

  it('a person answering on the panel stops the assistant, even for a reply about to leave', async () => {
    const buyer = await customer('900006');
    await configure(ON);
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    expect(ticket!.owner).toBe('AI');
    const jobs = await rows<{ id: string }>(sql`SELECT id FROM support_ai_ticket_jobs`);
    expect(jobs).toHaveLength(1);
    desk.say(remote, 'admin', 'من خودم جواب می‌دهم');
    await sync();
    expect((await inbox())[0]!.owner).toBe('HUMAN');
    await assistant();
    await deliver();
    expect(outbound(remote)).toEqual(['من خودم جواب می‌دهم']);
  });

  it('an uncertain send is settled by reading the ticket and never sent twice', async () => {
    const buyer = await customer('900007');
    await configure({ ...ON, autoReplyEnabled: false });
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    const states = async () =>
      (
        await rows<{ state: string }>(
          sql`SELECT state FROM rickpanel_ticket_messages WHERE state IS NOT NULL ORDER BY created_at, id`,
        )
      ).map((r) => r.state);
    desk.nextReply = 'posted-then-drops';
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'یک',
      idempotencyKey: 'a',
    });
    await deliver();
    expect(await states()).toEqual(['UNKNOWN']);
    await deliver();
    await sync();
    expect(await states()).toEqual(['SENT']);
    expect(outbound(remote)).toEqual(['یک']);

    desk.nextReply = 'not-posted-500';
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'دو',
      idempotencyKey: 'b',
    });
    await deliver();
    desk.say(remote, 'user', 'ممنون');
    await sync();
    expect(await states()).toEqual(['SENT', 'FAILED']);
    expect((await inbox({ status: 'attention' }))[0]).toMatchObject({ failedReplies: 1 });

    desk.nextReply = '429';
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'سه',
      idempotencyKey: 'c',
    });
    await c().rickpanelDesk.deliverDue(tenantA);
    expect(await states()).toEqual(['SENT', 'FAILED', 'PENDING']);
    await c().rickpanelDesk.deliverDue(tenantA);
    expect(outbound(remote)).toEqual(['یک']);
    await deliver();
    expect(outbound(remote)).toEqual(['یک', 'سه']);
  });

  it('claims a close before reaching the panel and cannot replay it over a reopen', async () => {
    await configure(ON);
    const remote = desk.open(null, 'سلام');
    await sync();
    const [ticket] = await inbox();
    const closeKey = key('close');
    const close = () => c().rickpanelDesk.action(tenantA, owner, ticket!.id, 'CLOSE', closeKey);
    const pair = await Promise.allSettled([close(), close()]);
    expect(pair.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const result of pair)
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ code: 'platform.idempotency_in_flight' });
    expect(desk.tickets.get(remote)!.status).toBe('closed');
    await expect(
      c().rickpanelDesk.action(tenantA, owner, ticket!.id, 'REOPEN', closeKey),
    ).rejects.toMatchObject({ code: 'platform.idempotency_payload_mismatch' });
    await c().rickpanelDesk.action(tenantA, owner, ticket!.id, 'REOPEN', key('reopen'));
    await close();
    expect(desk.tickets.get(remote)!.status).toBe('open');
    expect((await inbox())[0]!.status).toBe('open');
    expect(desk.calls.filter((call) => call.startsWith('POST '))).toEqual([
      `POST /api/support/tickets/${String(remote)}/close`,
      `POST /api/support/tickets/${String(remote)}/reopen`,
    ]);
  });

  it('replaying a read acknowledgement leaves a later customer message unread', async () => {
    await configure(ON);
    const remote = desk.open(null, 'سلام');
    await sync();
    const [ticket] = await inbox();
    const readKey = key('read');
    const read = () => c().rickpanelDesk.action(tenantA, owner, ticket!.id, 'MARK_READ', readKey);
    await read();
    expect((await inbox())[0]!.unread).toBe(false);
    desk.say(remote, 'user', 'پیام تازه');
    await sync();
    expect((await inbox())[0]!.unread).toBe(true);
    await read();
    expect((await inbox())[0]!.unread).toBe(true);
  });

  it('disappearance is unavailable, a closed change is read, and a return is picked up', async () => {
    const buyer = await customer('900008');
    await configure(ON);
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const held = desk.tickets.get(remote)!;
    desk.tickets.delete(remote);
    await sync();
    const [gone] = await inbox();
    expect(gone!.status).toBe('unavailable');
    await expect(
      c().rickpanelDesk.reply(tenantA, support, gone!.id, { body: 'x', idempotencyKey: 'gone' }),
    ).rejects.toMatchObject({ code: 'rickpanel_support.closed' });
    desk.tickets.set(remote, held);
    await sync();
    expect((await inbox())[0]!.status).toBe('open');
    await c().rickpanelDesk.action(tenantA, owner, gone!.id, 'CLOSE', key('close'));
    expect(desk.tickets.get(remote)!.status).toBe('closed');
    expect((await inbox())[0]!.status).toBe('closed');
    desk.say(remote, 'user', 'باز هم قطع شد');
    await sync();
    expect((await inbox())[0]).toMatchObject({ status: 'open', unread: true });
  });

  it('backs off on a failing panel and honours Retry-After', async () => {
    await configure(ON);
    desk.listStatus = 429;
    await sync();
    const [row] = await rows<{ failures: number; last_error: string; wait: number }>(sql`
      SELECT failures, last_error, extract(epoch FROM next_sync_at-now())::int AS wait FROM rickpanel_support_configs`);
    expect(row).toMatchObject({ failures: 1, last_error: 'RATE_LIMITED' });
    expect(row!.wait).toBeGreaterThan(110);
    expect(await c().rickpanelSync.pass(tenantA)).toBe(false);
  });

  it('drains more than one batch of remote changes without rereading unchanged tickets', async () => {
    await configure(ON);
    for (let n = 0; n < 11; n += 1) desk.open(null, 'سلام');
    await sync();
    expect(await inbox()).toHaveLength(10);
    await sync();
    expect(await inbox()).toHaveLength(11);
    await sync();
    expect(desk.calls.filter((path) => path.startsWith('GET /api/support/tickets/'))).toHaveLength(
      11,
    );
  });

  it('serves only an allowed file this conversation listed', async () => {
    const buyer = await customer('900009');
    await configure(ON);
    const remote = desk.open(buyer.username, 'سلام');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    desk.files.set(71, { bytes: png, contentType: 'image/png' });
    desk.files.set(72, { bytes: new Uint8Array([0x4d, 0x5a, 0]), contentType: 'image/png' });
    const file = (id: number, filename: string, content_type: string, size: number) => ({
      id,
      filename,
      content_type,
      size,
      is_image: false,
    });
    desk.say(remote, 'user', 'این عکس', new Date(), [
      file(71, '../shot.png', 'image/png', 7),
      file(72, 'fake.png', 'image/png', 3),
      file(73, 'run.exe', 'application/octet-stream', 9),
      file(74, 'big.pdf', 'application/pdf', 3_000_000),
    ]);
    await sync();
    const [ticket] = await inbox();
    // A picture is for a person: the assistant does not answer what it cannot see.
    expect(ticket!.owner).toBe('HUMAN');
    const detail = await c().rickpanelDesk.detail(tenantA, support, ticket!.id);
    expect(detail.messages.at(-1)!.attachments.map((a) => a.allowed)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const good = await c().rickpanelDesk.attachment(tenantA, support, ticket!.id, 71);
    expect(Buffer.from(good.bytes)).toEqual(Buffer.from(png));
    expect(good.filename).toBe('.._shot.png');
    await expect(
      c().rickpanelDesk.attachment(tenantA, support, ticket!.id, 72),
    ).rejects.toMatchObject({ code: 'rickpanel_support.file_refused' });
    for (const id of [73, 74, 999])
      await expect(
        c().rickpanelDesk.attachment(tenantA, support, ticket!.id, id),
      ).rejects.toMatchObject({ kind: 'NOT_FOUND' });
  });

  it('another store sees and changes nothing', async () => {
    const buyer = await customer('900010');
    await configure(ON);
    desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    const stranger = adminActorFor(
      await createAdmin(c(), tenantB, { username: 'other-owner', roleKeys: ['owner'] }),
    );
    expect((await c().rickpanelDesk.list(tenantB, stranger, {})).tickets).toEqual([]);
    for (const act of [
      () => c().rickpanelDesk.detail(tenantB, stranger, ticket!.id),
      () =>
        c().rickpanelDesk.reply(tenantB, stranger, ticket!.id, { body: 'x', idempotencyKey: 'x' }),
      () => c().rickpanelDesk.link(tenantB, stranger, ticket!.id, buyer.serviceId),
      () => c().emergencyRecharge.byStaff(tenantB, stranger, buyer.serviceId),
    ])
      await expect(act()).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    expect(
      await c().rickpanelWords.reveal(tenantB, {
        customerId: buyer.customerId,
        serviceId: buyer.serviceId,
      }),
    ).toEqual({ outcome: 'NOT_OFFERED' });
  });

  describe('connection words', () => {
    it('shows the exact ten words to the owner only, and the new ones after a link change', async () => {
      const buyer = await customer('900011');
      const other = await customer('900012');
      const reveal = (who = buyer) =>
        c().rickpanelWords.reveal(tenantA, {
          customerId: who.customerId,
          serviceId: buyer.serviceId,
        });
      expect(await reveal()).toEqual({ outcome: 'NOT_OFFERED' });
      await configure({ wordsEnabled: true, deliveryChoice: 'PHRASE' });
      const first = await reveal();
      expect(first).toMatchObject({ outcome: 'SHOWN' });
      if (first.outcome !== 'SHOWN') throw new Error('unreachable');
      expect(first.phrase.split(' ')).toHaveLength(10);
      expect(first.phrase.startsWith('north harbor cloud seven river')).toBe(true);
      expect(await reveal(other)).toEqual({ outcome: 'NOT_OFFERED' });
      // The link is withheld everywhere an ordinary link would be shown.
      const service = await c().provisioning.getForCustomer(
        tenantA,
        buyer.customerId as UserId,
        buyer.serviceId,
      );
      expect(await c().delivery.isFilesOnly(tenantA, service!)).toBe(true);
      expect(await c().delivery.isWordsOnly(tenantA, service!)).toBe(true);

      // A changed link: NEXA still holds the old token, so the words are refused, not guessed.
      panel.user(buyer.username)!.subToken = 'rotatedtoken000001';
      await new Promise((resolve) => setTimeout(resolve, 5_100));
      expect(await reveal()).toEqual({ outcome: 'UNAVAILABLE', linkAllowed: false });
      const stored = await rows<{ hit: number }>(sql`
        SELECT (SELECT count(*) FROM audit_logs WHERE after::text LIKE '%harbor%' OR before::text LIKE '%harbor%')::int
             + (SELECT count(*) FROM rickpanel_ticket_messages WHERE body LIKE '%harbor%')::int AS hit`);
      expect(stored[0]!.hit).toBe(0);
    }, 20_000);

    it('never substitutes the six personal words', async () => {
      const buyer = await customer('900013');
      await configure({ wordsEnabled: true, deliveryChoice: 'BOTH' });
      desk.words = () => ({
        words: ['a', 'b', 'c', 'd', 'e', 'f'],
        address_words: [],
        phrase: 'a b c d e f',
        tester: 't',
      });
      expect(
        await c().rickpanelWords.reveal(tenantA, {
          customerId: buyer.customerId,
          serviceId: buyer.serviceId,
        }),
      ).toEqual({ outcome: 'UNAVAILABLE', linkAllowed: true });
    });
  });

  describe('emergency recharge', () => {
    const eligible = async (telegramUserId: string, status = 'limited') => {
      const buyer = await customer(telegramUserId, status);
      desk.eligible.set(buyer.username, true);
      return buyer;
    };

    it('checks and audits automatic grant authority inside the reservation transaction', async () => {
      const buyer = await eligible('902101');
      await configure({ emergencyMode: 'AUTOMATIC' });
      const guard = c().guard;
      const check = guard.check.bind(guard);
      const spy = vi
        .spyOn(guard, 'check')
        .mockImplementation((scope, actor, permission, tx) =>
          check(
            scope,
            permission === 'services.emergency_recharge' && tx ? system() : actor,
            permission,
            tx,
          ),
        );
      try {
        await expect(
          c().emergencyRecharge.forComplaint(tenantA, {
            customerId: buyer.customerId,
            channel: 'BUSINESS',
            threadId: c().ids.uuid(),
            text: 'اینترنت قطع شده',
          }),
        ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
        expect(
          await rows(sql`SELECT 1 FROM audit_logs WHERE result='DENIED'
          AND actor_id=${RICKPANEL_EMERGENCY_RECHARGE_JOB} AND action='rickpanel_support.emergency_recharge'`),
        ).toHaveLength(1);
        expect(await rows(sql`SELECT 1 FROM emergency_grants`)).toEqual([]);
        expect(desk.emergencies).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });

    it('does not let the automatic worker claim a staff-only grant', async () => {
      const buyer = await eligible('902102');
      await configure({ emergencyMode: 'STAFF' });
      const actor = systemJobActor(RICKPANEL_EMERGENCY_RECHARGE_JOB, 'job' as CorrelationId);
      await expect(
        c().emergencyRecharge.byStaff(tenantA, actor, buyer.serviceId),
      ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
      expect(desk.emergencies).toEqual([]);
    });

    it.each(['syncEnabled', 'autoReplyEnabled'] as const)(
      'does not spend a queued complaint after %s is disabled',
      async (flag) => {
        const buyer = await eligible('902103');
        await configure({ ...ON, emergencyMode: 'AUTOMATIC' });
        desk.open(buyer.username, 'اینترنت قطع شده');
        await sync();
        const [ticket] = await inbox();
        expect(
          await rows(sql`SELECT 1 FROM support_ai_ticket_jobs WHERE state='QUEUED'`),
        ).toHaveLength(1);
        await configure({ [flag]: false });
        await assistant();
        // A revocation even after the job's own check must still stop the reservation.
        await expect(
          c().emergencyRecharge.forComplaint(tenantA, {
            customerId: buyer.customerId,
            channel: 'TICKET',
            threadId: ticket!.ticketId!,
            text: 'اینترنت قطع شده',
          }),
        ).resolves.toMatchObject({ state: 'DENIED', code: 'OFF' });
        expect(await rows(sql`SELECT 1 FROM emergency_grants`)).toEqual([]);
        expect(desk.emergencies).toEqual([]);
      },
    );

    async function pendingNotice() {
      const buyer = await eligible('902104');
      await configure({ ...ON, emergencyMode: 'AUTOMATIC' });
      const remote = desk.open(buyer.username, 'اینترنتم قطع شده و وصل نمیشه');
      await sync();
      await assistant();
      const [ticket] = await inbox();
      expect(
        await rows(
          sql`SELECT 1 FROM rickpanel_ticket_messages WHERE sender='ASSISTANT' AND state='PENDING'`,
        ),
      ).toHaveLength(1);
      return { buyer, remote, ticket: ticket! };
    }

    it.each(['admin', 'user'])(
      'drops an AI reply when %s wrote on the panel before the next sync',
      async (sender) => {
        const { remote } = await pendingNotice();
        desk.say(remote, sender, 'پیام تازه');
        await deliver();
        expect(desk.replies).toEqual([]);
        expect(
          await rows(
            sql`SELECT 1 FROM rickpanel_ticket_messages WHERE sender='ASSISTANT' AND state='DROPPED'`,
          ),
        ).toHaveLength(1);
      },
    );

    it('drops the older answer while the newest panel question is cached but not mirrored', async () => {
      const { remote } = await pendingNotice();
      desk.say(remote, 'user', 'سوال تازه');
      const identify = vi.spyOn(c().rickpanelSync, 'identify').mockResolvedValue(null);
      try {
        await sync();
        expect(identify).toHaveBeenCalled();
      } finally {
        identify.mockRestore();
      }
      await deliver();
      expect(desk.replies).toEqual([]);
      expect(
        await rows(sql`SELECT state FROM rickpanel_ticket_messages WHERE sender='ASSISTANT'`),
      ).toEqual([{ state: 'DROPPED' }]);
    });

    it('a staff takeover during automatic recharge preparation cancels the reservation', async () => {
      const buyer = await eligible('902500');
      await configure({ ...ON, emergencyMode: 'AUTOMATIC' });
      desk.open(buyer.username, 'اینترنتم قطع شده و وصل نمیشه');
      await sync();
      const [ticket] = await inbox();
      const charge = c().emergencyRecharge.forComplaint.bind(c().emergencyRecharge);
      const spy = vi
        .spyOn(c().emergencyRecharge, 'forComplaint')
        .mockImplementationOnce(async (...args) => {
          await c().rickpanelDesk.action(tenantA, owner, ticket!.id, 'TAKE_OVER', key('late-take'));
          return charge(...args);
        });
      try {
        await assistant();
        expect(spy).toHaveBeenCalledOnce();
        expect(desk.emergencies).toEqual([]);
        expect(await rows(sql`SELECT 1 FROM emergency_grants`)).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });

    it('checks the panel switch again after the last account read', async () => {
      await pendingNotice();
      const identify = c().rickpanelSync.identify.bind(c().rickpanelSync);
      const spy = vi
        .spyOn(c().rickpanelSync, 'identify')
        .mockImplementationOnce(async (...args) => {
          const identity = await identify(...args);
          await configure({ autoReplyEnabled: false });
          return identity;
        });
      try {
        await deliver();
        expect(spy).toHaveBeenCalledOnce();
        expect(desk.replies).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });

    it.each(['FAILED', 'DROPPED'])(
      'recovers a %s grant notice once without granting again',
      async (state) => {
        const { buyer, remote, ticket } = await pendingNotice();
        if (state === 'FAILED') desk.nextReply = '404';
        else desk.say(remote, 'user', 'هنوز وصل نمیشه');
        await deliver();
        expect(
          await rows(sql`SELECT state FROM rickpanel_ticket_messages WHERE sender='ASSISTANT'`),
        ).toEqual([{ state }]);
        if (state === 'FAILED') desk.say(remote, 'user', 'هنوز وصل نمیشه');
        await sync();
        await assistant();
        await deliver();
        expect(outbound(remote)).toHaveLength(1);
        expect(outbound(remote)[0]).toContain('شارژ اضطراری سرویس شما فعال شد');
        await expect(
          c().emergencyRecharge.forComplaint(tenantA, {
            customerId: buyer.customerId,
            channel: 'TICKET',
            threadId: ticket.ticketId!,
            text: 'وصل نمیشه',
          }),
        ).resolves.toMatchObject({ state: 'DENIED', customerText: null });
        expect(desk.emergencies).toHaveLength(1);
      },
    );

    it('does not repeat a grant notice whose delivery is uncertain', async () => {
      const { buyer, ticket } = await pendingNotice();
      desk.nextReply = 'posted-then-drops';
      await deliver();
      expect(
        await rows(sql`SELECT state FROM rickpanel_ticket_messages WHERE sender='ASSISTANT'`),
      ).toEqual([{ state: 'UNKNOWN' }]);
      await expect(
        c().emergencyRecharge.forComplaint(tenantA, {
          customerId: buyer.customerId,
          channel: 'TICKET',
          threadId: ticket.ticketId!,
          text: 'وصل نمیشه',
        }),
      ).resolves.toMatchObject({ state: 'DENIED', customerText: null });
      expect(desk.emergencies).toHaveLength(1);
    });

    it('grants once after a staff confirmation, from two tabs at the same moment', async () => {
      const buyer = await eligible('900020');
      expect(await c().emergencyRecharge.byStaff(tenantA, owner, buyer.serviceId)).toMatchObject({
        state: 'DENIED',
        code: 'OFF',
      });
      await configure({ emergencyMode: 'STAFF' });
      const results = await Promise.all([
        c().emergencyRecharge.byStaff(tenantA, owner, buyer.serviceId),
        c().emergencyRecharge.byStaff(tenantA, owner, buyer.serviceId),
      ]);
      expect(results.filter((r) => r.state === 'CONFIRMED')).toHaveLength(1);
      expect(desk.emergencies).toHaveLength(1);
      // The subscriber's route never receives the management credential.
      expect(desk.emergencies[0]!.hadManagementBearer).toBe(false);
      const granted = results.find((r) => r.state === 'CONFIRMED')!;
      expect(granted.customerText).toContain('تمدید');
      expect(granted.customerText).not.toMatch(/50|۵۰|30|۳۰/u);
      expect(
        await rows(sql`SELECT 1 FROM audit_logs WHERE after::text LIKE ${`%${buyer.token}%`}`),
      ).toEqual([]);
      // Support staff without the permission cannot, and nothing is sent to the customer.
      await expect(
        c().emergencyRecharge.byStaff(tenantA, support, buyer.serviceId),
      ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
      expect(sent.filter((m) => m.url.includes('sendMessage'))).toEqual([]);
    });

    it('refuses every account that is not clearly eligible', async () => {
      await configure({ emergencyMode: 'STAFF' });
      const ask = (id: string) => c().emergencyRecharge.byStaff(tenantA, owner, id);
      for (const status of ['active', 'disabled', 'on_hold']) {
        const buyer = await eligible(`9001${String((seq += 1))}`, status);
        expect(await ask(buyer.serviceId)).toMatchObject({ code: 'STATE_NOT_ELIGIBLE' });
      }
      const used = await eligible('900031');
      desk.eligible.set(used.username, false);
      expect(await ask(used.serviceId)).toMatchObject({ code: 'NOT_ELIGIBLE' });
      const silent = await eligible('900032');
      desk.eligible.set(silent.username, undefined);
      expect(await ask(silent.serviceId)).toMatchObject({ code: 'ELIGIBILITY_UNKNOWN' });
      const reused = await eligible('900033');
      panel.user(reused.username)!.subToken = 'tokanotherperson0000';
      expect(await ask(reused.serviceId)).toMatchObject({ code: 'IDENTITY_UNCONFIRMED' });
      expect(desk.emergencies).toEqual([]);
    });

    it('a lost answer is never asked again, and the account settles it', async () => {
      await configure({ emergencyMode: 'STAFF' });
      const ask = (id: string) => c().emergencyRecharge.byStaff(tenantA, owner, id);
      const lost = await eligible('900034');
      desk.emergency = 'grants-then-drops';
      expect(await ask(lost.serviceId)).toMatchObject({ state: 'CONFIRMED' });
      const unclear = await eligible('900035');
      desk.emergency = 'drops';
      expect(await ask(unclear.serviceId)).toMatchObject({
        state: 'UNCERTAIN',
        customerText: null,
      });
      desk.emergency = 'grants';
      expect(await ask(unclear.serviceId)).toMatchObject({ code: 'UNCONFIRMED' });
      expect(desk.emergencies).toHaveLength(2);
      const conflict = await eligible('900036');
      desk.emergency = 409;
      expect(await ask(conflict.serviceId)).toMatchObject({ code: 'ALREADY_USED' });
      for (const status of [400, 403, 404] as const) {
        const buyer = await eligible(`90004${String(status).slice(-1)}${String((seq += 1))}`);
        desk.emergency = status;
        expect(await ask(buyer.serviceId)).toMatchObject({ state: 'DENIED', code: 'REFUSED' });
      }
      const empty = await eligible('900037');
      desk.emergency = 'ok-no-effect';
      expect(await ask(empty.serviceId)).toMatchObject({ state: 'UNCERTAIN' });
      // A throttled request spent nothing, so the same period may be asked again.
      const slow = await eligible('900038');
      desk.emergency = 429;
      expect(await ask(slow.serviceId)).toMatchObject({ code: 'RATE_LIMITED' });
      desk.emergency = 'grants';
      expect(await ask(slow.serviceId)).toMatchObject({ state: 'CONFIRMED' });
    });

    it.each(['limited', 'expired'])(
      'binding guard never confirms an inactive %s grant after a lost response',
      async (status) => {
        await configure({ ...ON, emergencyMode: 'AUTOMATIC' });
        const buyer = await eligible('901103', status);
        const threadId = c().ids.uuid();
        const complain = () =>
          c().emergencyRecharge.forComplaint(tenantA, {
            customerId: buyer.customerId,
            channel: 'BUSINESS',
            threadId,
            text: 'اینترنت قطع شده',
          });
        desk.emergency = 'drops';
        expect(await complain()).toMatchObject({ state: 'UNCERTAIN', customerText: null });
        desk.eligible.set(buyer.username, false);
        for (let attempt = 0; attempt < 2; attempt += 1) {
          expect(await complain()).toMatchObject({
            state: 'UNCERTAIN',
            code: 'UNCONFIRMED',
            customerText: null,
          });
        }
        expect(
          await rows(sql`SELECT state FROM emergency_grants WHERE service_id=${buyer.serviceId}`),
        ).toEqual([{ state: 'UNCERTAIN' }]);
        // Only a live, active account of this same period now corroborates the grant.
        panel.user(buyer.username)!.status = 'active';
        expect(await complain()).toMatchObject({ state: 'CONFIRMED', code: 'GRANTED' });
        // A renewal with an unchanged account and token must not inherit the previous notice.
        panel.user(buyer.username)!.expire = 2_000_000_000;
        expect(await complain()).toMatchObject({
          state: 'DENIED',
          code: 'STATE_NOT_ELIGIBLE',
          customerText: null,
        });
        panel.user(buyer.username)!.status = status;
        expect((await complain())?.state).not.toBe('CONFIRMED');
        expect(desk.emergencies).toHaveLength(1);
      },
    );

    it('automatic mode answers a real disconnection on the same ticket, and nothing else', async () => {
      await configure({ ...ON, emergencyMode: 'AUTOMATIC' });
      const asks = await eligible('900050');
      desk.open(asks.username, 'چطور تمدید کنم؟');
      await sync();
      await assistant();
      expect(desk.emergencies).toEqual([]);
      const cut = await eligible('900052');
      const complaint = desk.open(cut.username, 'اینترنتم قطع شده و وصل نمیشه');
      await sync();
      await assistant();
      expect(desk.emergencies).toHaveLength(1);
      await deliver();
      expect(outbound(complaint).at(-1)).toContain('شارژ اضطراری سرویس شما فعال شد');

      // Spent, and a restart lost the sentence: the next turn says it and spends nothing.
      const lost = await eligible('900056');
      const silent = desk.open(lost.username, 'سلام');
      await configure({ autoReplyEnabled: false });
      await sync();
      await configure({ autoReplyEnabled: true });
      const thread = (await inbox()).find((t) => t.remoteId === silent)!;
      const [mirror] = await rows<{ id: string }>(
        sql`SELECT ticket_id AS id FROM rickpanel_tickets WHERE id=${thread.id}`,
      );
      await c().emergencyRecharge.forComplaint(tenantA, {
        customerId: lost.customerId,
        channel: 'TICKET',
        threadId: mirror!.id,
        text: 'وصل نمیشه',
      });
      expect(desk.emergencies).toHaveLength(2);
      desk.say(silent, 'user', 'هنوز وصل نمیشه');
      await sync();
      await assistant();
      await deliver();
      expect(desk.emergencies).toHaveLength(2);
      expect(outbound(silent).at(-1)).toContain('شارژ اضطراری سرویس شما فعال شد');
      expect(await rows(sql`SELECT 1 FROM emergency_grants WHERE told_at IS NULL`)).toEqual([]);

      // An ordinary bot ticket reaches the same rule, and two services are too many to guess.
      const native = async (buyer: { customerId: string }, text: string) => {
        const [category] = await c().ticketCategories.activeForCustomer(tenantA);
        return c().tickets.openByCustomer(tenantA, system(), {
          customerId: buyer.customerId as never,
          botInstanceId: BOT as never,
          categoryId: category!.id,
          text,
          file: null,
          idempotencyKey: key('native'),
        });
      };
      const inBot = await eligible('900053');
      await native(inBot, 'وصل نمیشه');
      await assistant();
      expect(desk.emergencies).toHaveLength(3);
      const two = await eligible('900054');
      await eligible('900054');
      await native(two, 'وصل نمیشه');
      await assistant();
      expect(desk.emergencies).toHaveLength(3);

      // A person owns this one: the same words spend nothing.
      const owned = await eligible('900051');
      const second = desk.open(owned.username, 'سلام');
      await sync();
      const ticket = (await inbox()).find((t) => t.remoteId === second)!;
      await c().rickpanelDesk.action(tenantA, owner, ticket.id, 'TAKE_OVER', key('take'));
      desk.say(second, 'user', 'وصل نمیشه');
      await sync();
      await assistant();
      expect(desk.emergencies).toHaveLength(3);
    });
  });

  it('the first NEXA ticket opens in the hands of the person who already answered', async () => {
    const buyer = await customer('900081');
    await configure(ON);
    const remote = desk.open(buyer.username, 'وصل نمیشه');
    desk.say(remote, 'admin', 'سلام، بررسی می‌کنم');
    desk.say(remote, 'user', 'ممنون، هنوز وصل نمیشه');
    await sync();
    await assistant();
    await deliver();
    expect(outbound(remote)).toEqual(['سلام، بررسی می‌کنم']);
    const [hold] = await rows<{ state: string }>(sql`SELECT state FROM support_ai_ticket_holds`);
    expect(hold?.state).toBe('HANDOFF_REQUIRED');
  });

  it('a send the panel never received is settled without waiting for a new message', async () => {
    const buyer = await customer('900082');
    await configure({ ...ON, autoReplyEnabled: false });
    desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'گم شد',
      idempotencyKey: 'lost',
    });
    await db().execute(sql`UPDATE rickpanel_ticket_messages
      SET state='UNKNOWN', updated_at=now()-interval '1 minute' WHERE body='گم شد'`);
    await sync();
    expect(
      await rows(
        sql`SELECT state, failure_code AS code FROM rickpanel_ticket_messages WHERE body='گم شد'`,
      ),
    ).toEqual([{ state: 'FAILED', code: 'NOT_RECEIVED' }]);
  });

  describe('a draft for a person to send', () => {
    const waiting = async () => {
      const buyer = await customer(`9007${String((seq += 1))}`);
      await configure({ ...ON, autoReplyEnabled: false });
      const remote = desk.open(buyer.username, 'چطور برنامه را به‌روز کنم؟');
      await sync();
      const ticket = (await inbox()).find((t) => t.remoteId === remote)!;
      return { buyer, remote, id: ticket.id };
    };
    const view = async (id: string) => (await c().rickpanelDesk.detail(tenantA, support, id)).draft;
    const answers = (replyText: string) =>
      vi.spyOn(c().supportAiChain, 'generate').mockImplementation((async () => ({
        attempts: [],
        outcome: {
          outcome: 'OK',
          model: 'mocked',
          usage: { inputTokens: 1, outputTokens: 1 },
          output: {
            decision: 'REPLY',
            replyText,
            topic: 'CONNECTION_TROUBLESHOOTING',
            confidence: 'HIGH',
            factRefs: [],
            knowledgeRefs: [],
            ticketAction: 'NONE',
            summary: 'پرسش دربارهٔ به‌روزرسانی',
            intent: 'به‌روزرسانی',
          },
        },
      })) as never);
    afterEach(() => vi.restoreAllMocks());

    it('is written for the person, marked out of date by a new message, and never sent', async () => {
      const { id, remote } = await waiting();
      const spy = answers('از فروشگاه برنامه، نسخهٔ جدید را نصب کنید.');
      await c().rickpanelDrafts.request(tenantA, support, id);
      expect(await view(id)).toMatchObject({ state: 'QUEUED', body: null });
      await c().rickpanelDrafts.pass(tenantA);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await view(id)).toMatchObject({ state: 'READY', current: true });
      await deliver();
      expect(outbound(remote)).toEqual([]);
      desk.say(remote, 'user', 'ممنون، حل شد');
      await sync();
      expect(await view(id)).toMatchObject({ current: false });
    });

    it('withholds text that fails the same checks as an automatic reply', async () => {
      const { id } = await waiting();
      answers('از این لینک بگیرید: https://evil.example/app');
      await c().rickpanelDrafts.request(tenantA, support, id);
      await c().rickpanelDrafts.pass(tenantA);
      expect(await view(id)).toMatchObject({ state: 'FAILED', body: null });
    });

    it('is refused where the owner has not turned it on', async () => {
      const { id } = await waiting();
      await configure({ assistEnabled: false });
      await expect(c().rickpanelDrafts.request(tenantA, support, id)).rejects.toMatchObject({
        kind: 'CONFLICT',
      });
    });

    it('does not send a queued draft to the model after assistance is disabled', async () => {
      const { id } = await waiting();
      const spy = answers('از فروشگاه برنامه، نسخهٔ جدید را نصب کنید.');
      await c().rickpanelDrafts.request(tenantA, support, id);
      await configure({ assistEnabled: false });
      await c().rickpanelDrafts.pass(tenantA);
      expect(spy).not.toHaveBeenCalled();
      expect(await view(id)).toMatchObject({ state: 'FAILED', body: null });
    });
  });

  it('a restarted worker continues the same lane without a second message', async () => {
    const buyer = await customer('900060');
    await configure({ ...ON, autoReplyEnabled: false });
    const remote = desk.open(buyer.username, 'سلام');
    await sync();
    const [ticket] = await inbox();
    await c().rickpanelDesk.reply(tenantA, support, ticket!.id, {
      body: 'یک',
      idempotencyKey: 'r',
    });
    const again = createTestContainer(testConfig(), 'worker');
    try {
      await Promise.all([
        c().rickpanelDesk.deliverDue(tenantA),
        again.rickpanelDesk.deliverDue(tenantA),
      ]);
    } finally {
      await again.shutdown();
    }
    expect(outbound(remote)).toEqual(['یک']);
    // A process that died mid-send: unknown, never repeated.
    await db().execute(sql`UPDATE rickpanel_ticket_messages
      SET state='SENDING', remote_id=NULL, claimed_until=now()-interval '1 minute' WHERE state='SENT'`);
    await deliver();
    expect(outbound(remote)).toEqual(['یک']);
  });
});
