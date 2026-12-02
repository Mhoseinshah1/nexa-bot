import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ProductCategoryId } from '@nexa/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMERCE_ERROR_CODES,
  EMPTY_PRODUCT_DISPLAY,
  money,
  systemContext,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type OrderId,
  type PanelId,
  type ProductId,
  type UserId,
} from '@nexa/contracts';
import { encodeIdPair } from '../../apps/api/src/surfaces/telegram/bot-runtime';
import { DrizzleProductRepository } from '../../apps/api/src/modules/commerce/catalog/infrastructure/drizzle-product.repository';
import { DrizzleServiceRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository';
import { DrizzleOperationRepository } from '../../apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-operation.repository';
import { ProviderBearerSessions } from '../../apps/api/src/modules/platform/providers/infrastructure/provider-bearer-sessions';
import { startFakeMarzban, type FakeMarzban } from '../support/fake-marzban';
import {
  adminActorFor,
  createAdmin,
  createTestContext,
  validatePanelConnection,
  SEED_IDS,
  tenantA,
  type TestContext,
} from './harness';

/**
 * Pausing, resuming and ending a service — end to end, against real everything.
 *
 * A real PostgreSQL, the real provisioner, the real Marzban adapter, the real
 * `SafeHttpClient`, a deterministic Marzban on a real socket, a real socket standing in
 * for Telegram, and the real bot runtime. Nothing is mocked.
 *
 * A MARZBAN panel, and that is not incidental. `docs/phase4e-audit.md` records the
 * owner's scope correction: Marzban is the supported service-management provider, and
 * 3X-UI keeps what it has. So this file is where the three operations are exercised,
 * and `provisioning-delivery.test.ts` holds the mirror case — a TERMINATE against a
 * 3X-UI panel, refused with `CAPABILITY_UNSUPPORTED` before anything is dialled.
 *
 * ## The three things a panel cannot observe
 *
 * The real-panel acceptance (`tests/acceptance/real-panel-marzban.test.ts`) proves the
 * wire: one account stops serving, its sibling does not, a replay is safe. What it
 * cannot prove is anything about Nexa's own machinery, so these are proved here:
 *
 *   1. an uncertain outcome is retried as the SAME mutation rather than routed to a
 *      reconciliation that could not answer the question;
 *   2. no provider call happens inside a database transaction — enforced at the sink by
 *      `refuseNetworkInsideTransaction`, so a suspend that succeeds is the proof;
 *   3. one tenant's customer cannot reach another tenant's service.
 *
 * ## And the one thing neither proves without the other
 *
 * That ending a service takes TWO taps. The button on the detail screen carries the ASK
 * prefix and the destructive prefix is produced in exactly one place — the confirmation
 * screen — so there is no message in this product whose single tap deletes an account.
 */

const BOT_A = SEED_IDS.botA1 as BotInstanceId;

const systemActor = (correlationId: string): ActorContext => ({
  type: 'SYSTEM_JOB',
  id: null,
  label: 'telegram-update:test',
  surface: 'TELEGRAM',
  correlationId: correlationId as CorrelationId,
});

interface Sent {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

describe('a customer manages the service they bought', () => {
  let ctx: TestContext;
  let telegram: Server;
  let sent: Sent[];
  let reply: (request: IncomingMessage, response: ServerResponse) => void;
  let panel: FakeMarzban;
  let products: DrizzleProductRepository;
  let services: DrizzleServiceRepository;
  let operations: DrizzleOperationRepository;
  let panelId: string;
  let customerA: UserId;
  let owner: ActorContext;
  let updateSeq = 0;

  beforeAll(async () => {
    sent = [];
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { unparseable: raw };
        }
        sent.push({ url: request.url ?? '', body });
        reply(request, response);
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');

    ctx = await createTestContext({
      PANEL_HTTP_ALLOW_LOOPBACK: 'true',
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  afterEach(async () => {
    await panel?.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    ctx.container.setInstallationTenant(tenantA.tenantId);
    products = new DrizzleProductRepository(ctx.container.database.db);
    services = new DrizzleServiceRepository(ctx.container.database.db);
    operations = new DrizzleOperationRepository(ctx.container.database.db);
    sent = [];
    reply = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { message_id: 11 } }));
    };

    /*
     * 127.0.0.2, not 127.0.0.1, for the reason the delivery suite gives: the
     * container's real URL policy denies whatever DATABASE_URL and REDIS_URL name, and
     * here that is 127.0.0.1. A panel elsewhere on loopback is the production shape.
     */
    panel = await startFakeMarzban({ host: '127.0.0.2' });

    owner = adminActorFor(
      await createAdmin(ctx.container, tenantA, { username: 'owner-manage', roleKeys: ['owner'] }),
    );

    const created = await ctx.container.panels.create(tenantA, owner, {
      name: 'Marzban A',
      providerType: 'marzban',
      baseUrl: panel.baseUrl,
      credentials: { username: panel.username, password: panel.password },
      activation: { proxyProtocols: ['vless'], inboundTags: { vless: ['VLESS TCP'] } },
      idempotencyKey: 'panel-manage-create',
    });
    panelId = created.view.panel.id;
    /*
     * And CONNECTION-TESTED, which the create alone is not.
     *
     * `panels.create` writes an ACTIVE row and contacts nothing, so since this
     * hotfix the panel is `UNVALIDATED` and cannot be sold onto — a brand-new
     * row being immediately sellable is one of the holes being closed. The
     * fake panel here is real and reachable, so recording a successful
     * connection test is exactly what an operator would do next.
     */
    await validatePanelConnection(ctx.container, tenantA, panelId);

    const resolved = await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r'), {
      intake: 'INTERNAL',
      idempotencyKey: 'resolve-manage',
      telegramUserId: '910910',
      from: { id: 910910, first_name: 'مریم' },
      botInstanceId: BOT_A,
    });
    customerA = resolved.customer.id;
  });

  /** A settled order, which is what plans a provisioning operation. */
  async function paidOrder(key: string, customerId: UserId = customerA): Promise<OrderId> {
    const product = await products.create(tenantA, {
      id: ctx.container.ids.uuid() as ProductId,
      draft: {
        title: 'پلن پایه',
        description: null,
        audience: 'EVERYONE',
        sortOrder: 10,
        panelId: panelId as PanelId,
        categoryId: SEED_IDS.categoryA as ProductCategoryId,
        /*
         * No device limit. Marzban's descriptor does not declare `LIMIT_DEVICES` and
         * the executor refuses to sell one a panel cannot apply, so a fixture with a
         * device limit would never reach ACTIVE and every case here would be testing
         * that refusal instead.
         */
        specification: { durationDays: 30, trafficBytes: 53_687_091_200n, deviceLimit: null },
        price: money(250_000n, 'IRT'),
        display: EMPTY_PRODUCT_DISPLAY,
      },
      now: ctx.container.clock.now(),
    });
    await products.setStatus(tenantA, product.id, 'INACTIVE', 'ACTIVE', ctx.container.clock.now());
    const draft = await ctx.container.orders.createDraft(tenantA, systemActor(key), {
      idempotencyKey: `${key}-draft`,
      customerId,
      productId: product.id,
    });
    const confirmed = await ctx.container.orders.confirm(tenantA, systemActor(key), {
      idempotencyKey: `${key}-confirm`,
      customerId,
      orderId: draft.id,
    });
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: `${key}-credit`,
      direction: 'CREDIT',
      amountMinor: 1_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), customerId, {
      idempotencyKey: `${key}-pay`,
      orderId: confirmed.id,
    });
    return confirmed.id;
  }

  /** A service that exists on the panel and is ACTIVE here. */
  async function activeService(key: string): Promise<{ id: string; username: string }> {
    const orderId = await paidOrder(key);
    await ctx.container.provisionerLoop.tick();
    const service = await services.findByOrderId(tenantA, orderId);
    if (service === undefined || service === null) throw new Error('no service');
    expect(service.state, 'the fixture must start ACTIVE').toBe('ACTIVE');
    /*
     * The STORED name, never one recomputed from the id.
     *
     * Settlement takes the name from the order's reservation now, so recomputing
     * `providerUsernameFor(service.id)` here handed every operation below a name no
     * account has. That is the same coupling `ae6f173` removed from production code —
     * "the provider is asked for the name the row stores, not one recomputed" — and
     * this fixture had not followed it.
     */
    return { id: service.id, username: service.providerUsername };
  }

  const customerUpdate = (payload: Record<string, unknown>, telegramUserId = '910910') => {
    updateSeq += 1;
    return {
      idempotencyKey: `bot-update-${String(updateSeq)}`,
      botInstanceId: BOT_A,
      update: { update_id: updateSeq, ...payload },
      telegramUserId,
      from: { id: Number(telegramUserId), first_name: 'مریم' },
    };
  };

  const tapUpdate = (data: string, telegramUserId = '910910') =>
    customerUpdate(
      {
        callback_query: {
          id: `cbq-${String(updateSeq)}`,
          from: { id: Number(telegramUserId), is_bot: false, first_name: 'مریم' },
          data,
          message: {
            message_id: updateSeq,
            date: 0,
            chat: { id: 5150, type: 'private' },
            from: { id: 999999, is_bot: true, first_name: 'Nexa' },
          },
        },
      },
      telegramUserId,
    );

  const runtime = () => ctx.container.botRuntime;
  const messages = () => sent.filter((one) => one.url.includes('/sendMessage'));
  const lastMessage = () => JSON.stringify(messages()[messages().length - 1] ?? {});

  const operationOf = async (serviceId: string, type: string) =>
    (await operations.listForService(tenantA, serviceId, 50)).find(
      (operation) => operation.type === type,
    );

  /** Makes a backed-off operation due again without waiting out its retry interval. */
  async function makeOperationDue(): Promise<void> {
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 hour'`,
    );
  }

  // =========================================================================
  // What the customer is offered
  // =========================================================================

  /** Every callback on the last message, whole — `nt:<id>` must not read as `t:<id>`. */
  const drawnCallbacks = (): string[] =>
    [...lastMessage().matchAll(/callback_data\\?":\\?"([^"\\]+)/gu)].map((match) => match[1] ?? '');

  it('offers pause on an active service, and NO end button at all (WP15 G1)', async () => {
    const service = await activeService('offer-active');

    const result = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`s:${service.id}`),
    );

    expect(result.replyKey).toBe('bot.service.card');
    const drawn = drawnCallbacks();
    expect(drawn, 'pause is offered').toContain(`u:${service.id}`);
    expect(drawn, 'resume is not, because the service is not suspended').not.toContain(
      `e:${service.id}`,
    );
    /*
     * The owner removed customer termination. Neither half of the old two-tap pair is
     * drawn — a customer ends a service by asking an operator.
     */
    expect(drawn, 'no end question').not.toContain(`t:${service.id}`);
    expect(drawn, 'no end confirmation').not.toContain(`k:${service.id}`);
  });

  // =========================================================================
  // Suspend and resume
  // =========================================================================

  it('pauses the account on the panel, and claims nothing on the tap', async () => {
    const service = await activeService('suspend-ok');

    const tapped = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`uq:${service.id}`),
    );

    // B8: the confirm (`uq:`) is the tap that plans it; `u:` only asks.
    expect(tapped.intent).toBe('SERVICE_SUSPEND_CONFIRM');
    /*
     * The panel has NOT been called yet. The provisioner claims the operation on its
     * next tick — so the tap claims nothing at all (R3 item 10): no «request recorded»,
     * and certainly no «paused». The result is shown on the card once the panel has
     * answered (`tests/integration/r3-service-card.test.ts`).
     */
    expect(tapped.replyKey).toBeNull();
    expect(panel.users.get(service.username)?.status, 'still active on the panel').toBe('active');
    expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');

    await ctx.container.provisionerLoop.tick();

    expect(panel.users.get(service.username)?.status).toBe('disabled');
    expect((await services.findById(tenantA, service.id))?.state).toBe('SUSPENDED');
    expect((await operationOf(service.id, 'SUSPEND'))?.state).toBe('SUCCEEDED');
  });

  it('then offers resume instead of pause, and resuming puts it back', async () => {
    const service = await activeService('resume-ok');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    await ctx.container.provisionerLoop.tick();

    const detail = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`s:${service.id}`),
    );
    expect(detail.replyKey).toBe('bot.service.card');
    expect(lastMessage(), 'resume is offered').toContain(`e:${service.id}`);
    expect(lastMessage(), 'pause is not, because it is already paused').not.toContain(
      `u:${service.id}`,
    );

    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`eq:${service.id}`));
    await ctx.container.provisionerLoop.tick();

    expect(panel.users.get(service.username)?.status).toBe('active');
    expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');
    expect((await operationOf(service.id, 'RESUME'))?.state).toBe('SUCCEEDED');
  });

  it('does not rewrite the allowance the customer paid for while pausing', async () => {
    /*
     * `UserModify` applies every field that is PRESENT, so an adapter echoing the
     * service's expiry or volume would silently reset the customer's plan on every
     * pause. The acceptance suite proves the adapter sends only a status; this proves
     * it end to end, through the executor, against what the panel actually stored.
     */
    const service = await activeService('suspend-keeps-plan');
    const before = panel.users.get(service.username);
    expect(before?.dataLimit, 'the fixture sells 50GB').toBe(53_687_091_200);

    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    await ctx.container.provisionerLoop.tick();

    const after = panel.users.get(service.username);
    expect(after?.dataLimit).toBe(53_687_091_200);
    expect(after?.expire).toBe(before?.expire);
  });

  // =========================================================================
  // Terminate takes two taps
  // =========================================================================

  it('answers a stale end QUESTION with a refusal, and plans nothing (WP15 G1)', async () => {
    const service = await activeService('terminate-asks');

    const asked = await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`t:${service.id}`));

    // Still recognised — a message drawn before this release carries the button — and
    // refused with the sentence a service that cannot do something already gets.
    expect(asked.intent).toBe('SERVICE_TERMINATE_ASK');
    expect(asked.replyKey).toBe('bot.service.capability_unsupported');
    expect(drawnCallbacks(), 'no confirmation is offered').not.toContain(`k:${service.id}`);
    expect(await operationOf(service.id, 'TERMINATE'), 'nothing was planned').toBeUndefined();
    expect(panel.users.has(service.username), 'and nothing was deleted').toBe(true);
  });

  it('refuses a stale or bookmarked CONFIRMATION tap: nothing planned, nothing deleted', async () => {
    const service = await activeService('terminate-ok');

    const confirmed = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`k:${service.id}`),
    );

    expect(confirmed.intent).toBe('SERVICE_TERMINATE');
    expect(confirmed.replyKey).toBe('bot.service.capability_unsupported');
    await ctx.container.provisionerLoop.tick();

    expect(await operationOf(service.id, 'TERMINATE'), 'nothing was planned').toBeUndefined();
    expect(panel.users.has(service.username), 'the account is still there').toBe(true);
    expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');
    const audited = await ctx.container.database.db.execute(
      sql`SELECT action FROM audit_logs WHERE entity_id = ${service.id}`,
    );
    expect(
      audited.rows.map((row) => row['action']),
      'no terminate was even requested',
    ).not.toContain('service.request_terminate');
  });

  it('cannot plan a customer TERMINATE through the application layer either', async () => {
    const service = await activeService('terminate-app-layer');
    await expect(
      ctx.container.provisioning.requestFromCustomer(
        tenantA,
        systemActor('bot'),
        customerA,
        service.id,
        // The type no longer admits it; a caller that is not TypeScript still must not.
        'TERMINATE' as never,
        { idempotencyKey: 'customer-terminate-direct' },
      ),
    ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.ORDER_STATE_INVALID });
    expect(await operationOf(service.id, 'TERMINATE'), 'nothing was planned').toBeUndefined();
  });

  it('offers nothing further once an OPERATOR has ended the service', async () => {
    const service = await activeService('terminate-then-detail');
    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'TERMINATE', {
      idempotencyKey: 'op-terminate-then-detail',
    });
    await ctx.container.provisionerLoop.tick();
    expect(panel.users.has(service.username), 'the operator path still deletes').toBe(false);

    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`s:${service.id}`));
    const drawn = drawnCallbacks();
    expect(drawn.length).toBeGreaterThan(0);
    for (const prefix of ['u:', 'e:', 't:', 'k:']) {
      expect(drawn, `${prefix} must not be offered for a terminated service`).not.toContain(
        `${prefix}${service.id}`,
      );
    }
    const again = await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`k:${service.id}`));
    expect(again.replyKey).toBe('bot.service.capability_unsupported');
    /*
     * And a stale PAUSE on the ended service is refused by the state it is legal from —
     * the customer path's own check, since the end tap no longer reaches it at all.
     */
    const paused = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`uq:${service.id}`),
    );
    // R3: answered as a notice on the button. Round N (F4): and the stale card is redrawn
    // as the service now is, so the keyboard that offered the pause is gone.
    expect(paused.replyKey).toBe('bot.service.card');
    expect(await operationOf(service.id, 'SUSPEND'), 'nothing was planned').toBeUndefined();
  });

  // =========================================================================
  // FIX-10: an ended service leaves «سرویس‌های من»
  // =========================================================================

  const listedIds = async (): Promise<string[]> =>
    (await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1)).items.map(
      (item) => item.id,
    );

  // =========================================================================
  // Plan v3 A4 (D6) and A10: provider usernames compare case-insensitively
  // =========================================================================

  it('finds a mixed-case service name with any letter case in My Services search (A4, D6)', async () => {
    const service = await activeService('search-case');
    await ctx.container.database.db.execute(
      sql`UPDATE services SET provider_username = 'MixedCaseName' WHERE id = ${service.id}`,
    );
    for (const query of ['mixedcase', 'MIXEDCASE', 'MixedCaseName']) {
      expect(
        (await ctx.container.provisioning.searchForCustomer(tenantA, customerA, query)).map(
          (item) => item.id,
        ),
        query,
      ).toEqual([service.id]);
      const page = await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1, query);
      expect(
        page.items.map((item) => item.id),
        `page ${query}`,
      ).toEqual([service.id]);
    }
  });

  it('treats a differently cased name on another live service as a host-alias conflict (A10)', async () => {
    const first = await activeService('alias-first');
    const second = await activeService('alias-second');
    await ctx.container.database.db.execute(
      sql`UPDATE services SET provider_username = 'AliasUser' WHERE id = ${first.id}`,
    );
    const system = systemContext('a10-host-alias');
    expect(await services.ambiguousRickpanelUsername(system, second.id, 'aliasuser')).toBe(true);
    expect(await services.ambiguousRickpanelUsername(system, second.id, 'ALIASUSER')).toBe(true);
    expect(await services.ambiguousRickpanelUsername(system, first.id, 'AliasUser')).toBe(false);
    expect(await services.ambiguousRickpanelUsername(system, second.id, 'other-name')).toBe(false);
  });

  it('drops a service an OPERATOR ended from the customer’s list, count and search (FIX-10)', async () => {
    const kept = await activeService('list-kept');
    const ended = await activeService('list-ended');
    expect((await listedIds()).sort()).toEqual([kept.id, ended.id].sort());

    await ctx.container.provisioning.requestFromOperator(tenantA, owner, ended.id, 'TERMINATE', {
      idempotencyKey: 'op-terminate-list',
    });
    await ctx.container.provisionerLoop.tick();
    expect((await services.findById(tenantA, ended.id))?.state).toBe('TERMINATED');

    const page = await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1);
    expect(
      page.items.map((item) => item.id),
      'the ended one is gone, the live one is not',
    ).toEqual([kept.id]);
    expect(page.count, 'the count is the list’s, not the table’s').toBe(1);
    expect(page.pages).toBe(1);
    expect(
      (await ctx.container.provisioning.searchForCustomer(tenantA, customerA, ended.username)).map(
        (item) => item.id,
      ),
      'search does not find it either',
    ).toEqual([]);
    expect(
      (await ctx.container.provisioning.searchForCustomer(tenantA, customerA, kept.username)).map(
        (item) => item.id,
      ),
    ).toEqual([kept.id]);

    // The bot's list screen is that page: one button for the live service, none for the ended.
    sent = [];
    const listed = await runtime().handle(tenantA, systemActor('bot'), tapUpdate('sl:1'));
    expect(listed.replyKey).toBe('bot.service.list');
    // The list page is drawn by an edit of the tapped message (or a send): read whichever.
    const drawn = JSON.stringify(
      sent.filter((one) => /\/(sendMessage|editMessageText)$/u.test(one.url)),
    );
    expect(drawn).toContain(`sv:${kept.id}`);
    expect(drawn).not.toContain(`sv:${ended.id}`);

    // Nothing was deleted: an old card button still answers, and the operator still sees it.
    expect(
      (await ctx.container.provisioning.getForCustomer(tenantA, customerA, ended.id)).state,
    ).toBe('TERMINATED');
    expect((await services.findById(tenantA, ended.id))?.id).toBe(ended.id);
  });

  it('keeps a service listed while its terminate has not succeeded, and an UNRECONCILED one (FIX-10)', async () => {
    const pending = await activeService('list-terminate-failing');
    const unreconciled = await activeService('list-unreconciled');
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'UNRECONCILED', provisioned_at = NULL
           WHERE id = ${unreconciled.id}` as never,
    );

    await ctx.container.provisioning.requestFromOperator(tenantA, owner, pending.id, 'TERMINATE', {
      idempotencyKey: 'op-terminate-failing',
    });
    panel.behaviour = 'server-error';
    await ctx.container.provisionerLoop.tick();
    panel.behaviour = 'healthy';
    const terminate = await operationOf(pending.id, 'TERMINATE');
    expect(terminate?.state, 'the terminate has not succeeded').not.toBe('SUCCEEDED');
    expect((await services.findById(tenantA, pending.id))?.state).toBe('ACTIVE');

    const page = await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1);
    expect(page.items.map((item) => item.id).sort()).toEqual([pending.id, unreconciled.id].sort());
    expect(page.count).toBe(2);
  });

  it('pages the list over the same predicate it counts with (FIX-10)', async () => {
    const one = await activeService('page-one');
    const two = await activeService('page-two');
    const three = await activeService('page-three');
    await ctx.container.provisioning.requestFromOperator(tenantA, owner, two.id, 'TERMINATE', {
      idempotencyKey: 'op-terminate-page',
    });
    await ctx.container.provisionerLoop.tick();
    expect((await services.findById(tenantA, two.id))?.state).toBe('TERMINATED');

    // Page size 1 at the repository: every page holds exactly one live service, the count
    // says how many pages there are, and the page after the last is empty.
    const pageOf = (number: number) =>
      services.pageForCustomer(tenantA, customerA, { number, size: 1 });
    const first = await pageOf(1);
    const second = await pageOf(2);
    const third = await pageOf(3);
    expect(first.count).toBe(2);
    expect(second.count).toBe(2);
    expect([...first.items, ...second.items].map((item) => item.id).sort()).toEqual(
      [one.id, three.id].sort(),
    );
    expect(third.items).toEqual([]);
  });

  /*
   * R4 A2: a service the live check found MISSING on its panel leaves «سرویس‌های من», its
   * count «کل: N سرویس» and its pages — and comes back once a read finds the account again.
   * A flag, not a state: the service's state and money are untouched.
   */
  it('excludes a service missing on its panel from the list, count and pages; a found read brings it back (R4 A2)', async () => {
    const kept = await activeService('missing-kept');
    const gone = await activeService('missing-gone');
    const at = ctx.container.clock.now();
    const marked = await ctx.container.database.db.transaction((tx) =>
      services.markMissingOnPanel(tenantA, gone.id, at, { tx } as never),
    );
    expect(marked).toBe(true);
    // The first finding is kept: a second mark changes nothing.
    expect(
      await ctx.container.database.db.transaction((tx) =>
        services.markMissingOnPanel(tenantA, gone.id, new Date(at.getTime() + 1000), {
          tx,
        } as never),
      ),
    ).toBe(false);

    const page = await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1);
    expect(
      page.items.map((item) => item.id),
      'not listed',
    ).toEqual([kept.id]);
    expect(page.count, 'not counted').toBe(1);
    // R4 A6: a broadcast's {servicesTotal}/{servicesActive} read the SAME list predicate.
    const counts = await services.listedCountsForCustomer(
      tenantA,
      customerA,
      ctx.container.clock.now(),
    );
    expect(counts).toMatchObject({ listed: 1, serving: 1 });
    // R6 item 3: the nearest deadline is the serving service's own, never the missing one's.
    expect((await services.findById(tenantA, kept.id))?.expiresAt?.getTime()).toBe(
      counts.nearestExpiresAt?.getTime(),
    );
    const paged = await services.pageForCustomer(tenantA, customerA, { number: 2, size: 1 });
    expect(paged.items, 'no page holds it').toEqual([]);
    expect((await services.findById(tenantA, gone.id))?.state, 'its state is untouched').toBe(
      'ACTIVE',
    );
    // The operator still sees it, flagged.
    expect((await services.findById(tenantA, gone.id))?.missingOnPanelAt).not.toBeNull();

    // A successful usage read (any writer of one) clears it, and it is listed again.
    const recorded = await ctx.container.database.db.transaction((tx) =>
      services.recordUsage(
        tenantA,
        gone.id,
        { usedBytes: 1n, syncedAt: ctx.container.clock.now() },
        { tx } as never,
      ),
    );
    expect(recorded).toBe(true);
    const back = await ctx.container.provisioning.pageForCustomer(tenantA, customerA, 1);
    expect(back.items.map((item) => item.id).sort()).toEqual([kept.id, gone.id].sort());
    expect(back.count).toBe(2);
  });

  // =========================================================================
  // Who may act
  // =========================================================================

  it('refuses another customer’s service with the SAME answer as one that does not exist', async () => {
    const service = await activeService('owner-only');
    await ctx.container.customers.resolveFromUpdate(tenantA, systemActor('r2'), {
      intake: 'INTERNAL',
      idempotencyKey: 'resolve-other',
      telegramUserId: '920920',
      from: { id: 920920, first_name: 'سارا' },
      botInstanceId: BOT_A,
    });

    // A pause, the destructive tap a customer still has, aimed at somebody else's row.
    const stolen = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`uq:${service.id}`, '920920'),
    );

    // R3: the SAME notice an unknown id gets, on the button (`bot.service.not_found`).
    expect(stolen.replyKey).toBeNull();
    expect(await operationOf(service.id, 'SUSPEND'), 'nothing was planned').toBeUndefined();
    await ctx.container.provisionerLoop.tick();
    expect(panel.users.get(service.username)?.status, 'and the account is untouched').toBe(
      'active',
    );
  });

  it('cannot be reached from another tenant', async () => {
    /*
     * Tenant isolation, at the layer that matters for this phase: the repository read
     * is scoped, so tenant B asking for tenant A's service id finds nothing — and the
     * answer is the same one an id that does not exist gets, so the id is not an
     * oracle either.
     */
    const service = await activeService('tenant-isolation');
    await expect(
      ctx.container.provisioning.getForCustomer(
        { tenantId: SEED_IDS.tenantB } as never,
        customerA,
        service.id,
      ),
    ).rejects.toMatchObject({ code: 'commerce.service_not_found' });
    expect(panel.users.has(service.username)).toBe(true);
  });

  // =========================================================================
  // Replays, failures and divergence
  // =========================================================================

  it('plans ONE operation however many times the same tap arrives', async () => {
    /*
     * Two taps of one button share an idempotency key, and `findOpen` returns the
     * operation that exists rather than rivalling it. Both matter: the key stops two
     * simultaneous taps deriving two ids, and `findOpen` stops a later tap queueing a
     * second suspend for a service that is already being suspended.
     */
    const service = await activeService('replay-one');
    const tap = tapUpdate(`uq:${service.id}`);

    await runtime().handle(tenantA, systemActor('bot'), tap);
    await runtime().handle(tenantA, systemActor('bot'), tap);
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));

    const all = (await operations.listForService(tenantA, service.id, 50)).filter(
      (operation) => operation.type === 'SUSPEND',
    );
    expect(all).toHaveLength(1);
  });

  it('retries an uncertain suspend as the same suspend, rather than stranding it', async () => {
    /*
     * The rule `operationFailureOutcome` encodes. A create whose answer was lost is
     * UNKNOWN and waits for a read; a suspend whose answer was lost is FAILED and is
     * tried again, because repeating it changes nothing the first one did not already
     * do — measured against a real v0.8.4, not assumed.
     *
     * Routing it to UNKNOWN would strand it for ever: RECONCILE calls `lookupUser`,
     * which answers whether an account EXISTS and never what state it is in.
     */
    const service = await activeService('suspend-retry');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));

    panel.behaviour = 'server-error';
    await ctx.container.provisionerLoop.tick();

    const failed = await operationOf(service.id, 'SUSPEND');
    expect(failed?.state, 'planned again, not UNKNOWN and not terminal').toBe('PLANNED');
    expect((await services.findById(tenantA, service.id))?.state, 'and nothing moved').toBe(
      'ACTIVE',
    );

    panel.behaviour = 'healthy';
    await makeOperationDue();
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'SUSPEND'))?.state).toBe('SUCCEEDED');
    expect(panel.users.get(service.username)?.status).toBe('disabled');
  });

  it('never reports a suspend that suspended nothing', async () => {
    /*
     * The panel answers, authenticated, that it does not have this account. That is a
     * divergence and not a failure to reach anything: the operation FAILS with a
     * message naming it, and the service is NOT moved. Moving it would tell the
     * customer their service is paused while something, somewhere, keeps serving it.
     */
    const service = await activeService('suspend-absent');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    // Removed behind Nexa's back, as an operator poking the panel directly would.
    panel.forget(service.username);

    await ctx.container.provisionerLoop.tick();

    const operation = await operationOf(service.id, 'SUSPEND');
    expect(operation?.state).toBe('FAILED');
    expect(operation?.failureMessage).toContain('does not have');
    expect(operation?.failureKind, 'not a wire failure, so no failure kind').toBeNull();
    expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');

    /*
     * And nobody is given their purchase price back for failing to pause it.
     *
     * A terminal `FAILED` is what the refund lane acts on, and this operation carries
     * the `order_id` of the purchase that CREATED the service — every SUSPEND, RESUME
     * and TERMINATE does. `PURCHASED_AS` is the one thing standing between that id and
     * a credit: it refunds only when the failed operation is the operation the order
     * was bought AS, which for a `NEW_SERVICE` order is `PROVISION` and nothing else.
     *
     * Without it a customer who asks to pause a working service, on a panel that has
     * quietly lost the account, is handed the whole price of it — while the service
     * stays ACTIVE, as the line above asserts. That is the shape this reads for:
     * money back, service kept.
     */
    const settled = (await ctx.container.database.db.execute(
      sql`SELECT o.state, (SELECT count(*)::int FROM refunds r WHERE r.order_id = o.id) AS refunds
            FROM orders o JOIN services s ON s.order_id = o.id
           WHERE s.id = ${service.id}` as never,
    )) as unknown as { rows: { state: string; refunds: number }[] };
    expect(settled.rows, 'the purchase that made this service is untouched').toEqual([
      { state: 'PAID', refunds: 0 },
    ]);
  });

  it('treats an account the panel has already lost as a terminate that succeeded', async () => {
    /*
     * The other side of the same fact, and the reason `wasPresent` exists: the goal of
     * a terminate is that this account is not on this panel, and that holds whether or
     * not the DELETE found anything. Failing here would strand every terminate whose
     * response went missing. An OPERATOR's terminate since WP15 G1.
     */
    const service = await activeService('terminate-absent');
    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'TERMINATE', {
      idempotencyKey: 'op-terminate-absent',
    });
    panel.forget(service.username);

    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'TERMINATE'))?.state).toBe('SUCCEEDED');
    expect((await services.findById(tenantA, service.id))?.state).toBe('TERMINATED');
  });

  it('claims no second operation for a service that already has one in flight', async () => {
    /*
     * The race this phase created, and the only one it created.
     *
     * Until TERMINATE became performable, two operations for one service could not both
     * be claimable: each type is legal from exactly one state and a service is in one
     * state. TERMINATE is legal from every non-terminal state, so a customer tapping
     * "end my service" while its PROVISION is on the wire gives two replicas two
     * claimable rows for one service.
     *
     * What that produces is invisible to everything else: the terminate DELETEs an
     * account that does not exist yet — a 404, which is a success — the service goes
     * TERMINATED, and then the create returns 200 and correctly moves nothing. Both
     * operations SUCCEED, no state is wrong, and an account exists on somebody's panel
     * that this installation has no row for.
     *
     * Simulated by stamping a PROVISION in flight with a live lease, which is what a
     * second replica mid-call looks like from this one's point of view.
     */
    const service = await activeService('one-in-flight');
    await ctx.container.database.db.execute(
      /*
       * `completed_at` is cleared in the same statement because
       * `provisioning_operations_completed_check` ties it to the state: a row in
       * IN_FLIGHT that still carries a completion timestamp is not a state this
       * schema will hold. Stamping one is the shape of the real race — a PROVISION
       * still on the wire — not a finished row pretending to be running.
       */
      sql`UPDATE provisioning_operations
             SET state = 'IN_FLIGHT',
                 claimed_by = 'other-replica',
                 lease_until = now() + interval '5 minutes',
                 completed_at = NULL
           WHERE service_id = ${service.id} AND type = 'PROVISION'`,
    );
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    const deletesBefore = panel.requests.filter((one) => one.method === 'PUT').length;

    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'SUSPEND'))?.state, 'not claimed').toBe('PLANNED');
    expect(panel.requests.filter((one) => one.method === 'PUT').length).toBe(deletesBefore);
    expect(panel.users.get(service.username)?.status).toBe('active');

    /*
     * And it is BLOCKED, not lost: once the sibling is no longer in flight the next
     * tick claims it and it runs on real information rather than a guess about
     * ordering.
     */
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations
             SET state = 'SUCCEEDED',
                 claimed_by = NULL,
                 lease_until = NULL,
                 completed_at = now()
           WHERE service_id = ${service.id} AND type = 'PROVISION'`,
    );
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'SUSPEND'))?.state).toBe('SUCCEEDED');
    expect(panel.users.get(service.username)?.status).toBe('disabled');
  });

  it('retries a suspend whose worker died mid-call, instead of stranding it for ever', async () => {
    /*
     * The dead end this phase would have shipped, found by review.
     *
     * `reapStrandedCalls` moves an operation whose worker died after the provider call
     * began to `UNKNOWN`, because a create that may have landed must be resolved by a
     * READ. Every mutation this module had until now was such a create. The three added
     * here are not, and for them `UNKNOWN` has no exit at all: the only path out is
     * `listUnknown`, which requires the SERVICE to be `UNRECONCILED`, and a service is
     * moved there from `PENDING_PROVISION` alone. A suspend strands its service `ACTIVE`,
     * so the row matched nothing — never reconciled, never retired, never claimable, and
     * still the open operation the customer's next tap is handed. The one thing they
     * asked for becomes the one thing that can no longer happen.
     *
     * A read could not have rescued it either: `lookupUser` answers whether an account
     * EXISTS, never whether it is disabled, so a reconcile has no question to ask. What
     * resolves it is what the real panel proved — sending the same disable again is
     * sending it once.
     *
     * Simulated exactly as a dead worker leaves the row: IN_FLIGHT, a lapsed lease, and
     * `call_started_at` set, which is the stamp that makes the ordinary lease sweep
     * refuse it.
     */
    const service = await activeService('stranded-suspend');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations
             SET state = 'IN_FLIGHT',
                 attempts = 1,
                 claimed_by = 'a-worker-that-died',
                 lease_until = now() - interval '5 minutes',
                 call_started_at = now() - interval '6 minutes'
           WHERE service_id = ${service.id} AND type = 'SUSPEND'`,
    );

    await ctx.container.provisionerLoop.tick();

    const suspend = await operationOf(service.id, 'SUSPEND');
    expect(suspend?.state, 'reaped to PLANNED and then performed in the same tick').toBe(
      'SUCCEEDED',
    );
    expect(panel.users.get(service.username)?.status, 'the account really was paused').toBe(
      'disabled',
    );
    expect((await services.findById(tenantA, service.id))?.state).toBe('SUSPENDED');

    /*
     * And the two things a stranded CREATE gets, which this must not: a service moved to
     * `UNRECONCILED` announces that this installation does not know what exists, when it
     * does, and an operator condition tells somebody to look into what the next tick
     * simply did.
     */
    const stalled = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS open FROM operational_events
           WHERE code = 'provisioning.stalled' AND resolved_at IS NULL`,
    );
    expect(stalled.rows[0]?.['open'], 'no operator was told to look into it').toBe(0);
  });

  it('does not answer an outage with a sentence about the customer’s panel', async () => {
    /*
     * The refusal mapping is a CLOSED list, and this is the half of that decision no
     * reader can check by reading it.
     *
     * A catch-all would answer a database failure with `bot.service.capability_unsupported`
     * — "this is not available for your service" — which is a false statement about
     * the customer's panel, made to hide an outage, and indistinguishable in every log
     * this installation keeps from the three codes that really are refusals. The request
     * would also be reported as handled, so nothing would retry it and nothing would
     * record that anything had gone wrong.
     *
     * Injected where a real failure happens, at the write: a trigger that refuses the
     * INSERT the request makes. It is not a `CommerceError`, so no code in the list
     * matches, and the turn must fail rather than reply. Dropped in `finally`, because a
     * trigger left behind would fail every later test in this file with the same error
     * this one asserts.
     */
    const service = await activeService('outage-is-not-a-refusal');
    await ctx.container.database.db.execute(
      sql`CREATE FUNCTION nexa_test_refuse_operation() RETURNS trigger AS $$
            BEGIN RAISE EXCEPTION 'injected storage failure'; END;
          $$ LANGUAGE plpgsql`,
    );
    await ctx.container.database.db.execute(
      sql`CREATE TRIGGER nexa_test_refuse_operation
            BEFORE INSERT ON provisioning_operations
            FOR EACH ROW EXECUTE FUNCTION nexa_test_refuse_operation()`,
    );
    const said = messages().length;

    try {
      await expect(
        runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`)),
      ).rejects.toThrow();
    } finally {
      await ctx.container.database.db.execute(
        sql`DROP TRIGGER nexa_test_refuse_operation ON provisioning_operations`,
      );
      await ctx.container.database.db.execute(sql`DROP FUNCTION nexa_test_refuse_operation()`);
    }

    expect(messages().length, 'the customer was told nothing').toBe(said);
    expect(await operationOf(service.id, 'SUSPEND'), 'and nothing was planned').toBeUndefined();
  });

  it('records WHO asked for a service to be ended, as its own decision', async () => {
    /*
     * `plan` records no actor — an operation row says what is to be done and which
     * worker claimed it, not who wanted it — so without this row the only answer to
     * "who asked for this account to be deleted" is inferred from the fact that nobody
     * else can. Inference is what the legacy `/admin/logs` offered.
     *
     * TWO rows, and they are different facts: the request is a decision and the
     * execution is an effect. Since WP15 G1 the one who can ask is an operator.
     */
    const service = await activeService('audit-terminate');
    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'TERMINATE', {
      idempotencyKey: 'op-audit-terminate',
    });

    const requested = await ctx.container.database.db.execute(
      sql`SELECT action, after FROM audit_logs WHERE entity_id = ${service.id} ORDER BY occurred_at`,
    );
    expect(requested.rows.map((row) => row['action'])).toContain('service.request_terminate');
    const decision = requested.rows.find((row) => row['action'] === 'service.request_terminate');
    expect((decision?.['after'] as Record<string, unknown>)['requestedBy']).toBe('OPERATOR');

    await ctx.container.provisionerLoop.tick();

    const after = await ctx.container.database.db.execute(
      sql`SELECT action FROM audit_logs WHERE entity_id = ${service.id} ORDER BY occurred_at`,
    );
    expect(after.rows.map((row) => row['action'])).toEqual([
      'service.plan',
      'service.provision',
      'service.request_terminate',
      'service.terminate',
    ]);
  });

  it('makes its provider calls outside every database transaction', async () => {
    /*
     * Not an assertion about a counter: `refuseNetworkInsideTransaction` THROWS inside
     * `SafeHttpClient` whenever a request is made while a business transaction is open,
     * so an executor that called the panel from inside `uow.run` would fail this case
     * by never reaching the panel at all.
     *
     * Asserted through the whole management lifecycle rather than one call: the
     * customer's two taps, then the operator's terminate.
     */
    const service = await activeService('outside-transactions');
    for (const data of [`uq:${service.id}`, `eq:${service.id}`]) {
      await runtime().handle(tenantA, systemActor('bot'), tapUpdate(data));
      await ctx.container.provisionerLoop.tick();
    }
    await ctx.container.provisioning.requestFromOperator(tenantA, owner, service.id, 'TERMINATE', {
      idempotencyKey: 'op-outside-transactions',
    });
    await ctx.container.provisionerLoop.tick();
    expect(panel.users.has(service.username), 'every call reached the panel').toBe(false);
    expect((await services.findById(tenantA, service.id))?.state).toBe('TERMINATED');
  });

  // =========================================================================
  // Phase 4F — buying something for a service that already exists
  // =========================================================================

  /** A configured, purchasable package of one kind. */
  async function offeredAddon(
    kind: 'ADD_TRAFFIC' | 'ADD_TIME',
    amount: { trafficBytes?: bigint; durationDays?: number },
    key: string,
  ): Promise<string> {
    const created = await ctx.container.serviceAddons.create(tenantA, owner, {
      idempotencyKey: `${key}-addon`,
      draft: {
        kind,
        title: kind === 'ADD_TRAFFIC' ? 'بسته ۱۰ گیگ' : 'بسته ۱۵ روز',
        sortOrder: 10,
        specification: {
          kind,
          trafficBytes: amount.trafficBytes ?? null,
          durationDays: amount.durationDays ?? null,
        },
        price: money(50_000n, 'IRT'),
      },
    });
    await ctx.container.serviceAddons.activate(tenantA, owner, {
      idempotencyKey: `${key}-addon-on`,
      addonId: created.id,
    });
    return created.id;
  }

  /** Money in the customer's wallet, so a commercial order can settle. */
  async function fund(key: string, customerId: UserId = customerA): Promise<void> {
    await ctx.container.wallet.adjust(tenantA, owner, customerId, {
      idempotencyKey: `act-${key}-fund`,
      direction: 'CREDIT',
      amountMinor: 5_000_000n,
      currency: 'IRT',
      note: 'fixture',
    });
  }

  /** Quote, confirm, pay — the three taps a customer actually makes. */
  async function buy(
    serviceId: string,
    kind: 'RENEW' | 'ADD_TRAFFIC' | 'ADD_TIME',
    addonId: string | null,
    key: string,
    customerId: UserId = customerA,
  ): Promise<OrderId> {
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor(key),
      customerId,
      {
        serviceId,
        kind,
        ...(addonId === null ? {} : { addonId }),
        /*
         * `act-` on every key. The fixture's own purchase already spent
         * `<key>-draft`, `<key>-confirm` and `<key>-pay` in the SAME customer
         * namespace, and reusing one with a different payload is a refusal by design —
         * `IDEMPOTENCY_PAYLOAD_MISMATCH` calls it a bug rather than a retry, which is
         * exactly right and exactly what this helper would otherwise be doing.
         */
        idempotencyKey: `act-${key}-quote`,
      },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor(key), customerId, {
      orderId: order.id,
      idempotencyKey: `act-${key}-confirm`,
    });
    await ctx.container.payments.settleFromWallet(tenantA, systemActor(key), customerId, {
      idempotencyKey: `act-${key}-pay`,
      orderId: order.id,
    });
    return order.id;
  }

  /** Quote, confirm, then pay by BANK TRANSFER an operator reviews later. */
  async function buyByTransfer(
    serviceId: string,
    kind: 'RENEW' | 'ADD_TRAFFIC' | 'ADD_TIME',
    key: string,
    customerId: UserId = customerA,
    /** `RENEW` prices itself from the product; the two add-ons need an offered one. */
    addonId: string | null = null,
  ): Promise<{ orderId: OrderId; paymentId: string }> {
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor(key),
      customerId,
      {
        serviceId,
        kind,
        ...(addonId === null ? {} : { addonId }),
        idempotencyKey: `xfer-${key}-quote`,
      },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor(key), customerId, {
      orderId: order.id,
      idempotencyKey: `xfer-${key}-confirm`,
    });
    const { payment } = await ctx.container.payments.requestManualTransfer(
      tenantA,
      systemActor(key),
      customerId,
      { idempotencyKey: `xfer-${key}-manual`, orderId: order.id },
    );
    return { orderId: order.id, paymentId: payment.id };
  }

  it('answers a second ask with a verdict when the caller can refund, and throws when it cannot', async () => {
    /*
     * Codex on PR #50, raised against `STRAND` and outliving the design it named.
     *
     * `planCommercialAction` asks the three settlement refusals a SECOND time, after
     * `confirmAndSettle` has already asked them and already moved the order. Under
     * READ COMMITTED that second read takes a fresh snapshot, so a settlement for
     * another order on the same service, committed in between, is invisible to the
     * first and visible to this one — and the two can disagree.
     *
     * It used to answer that disagreement by throwing, whatever the caller was doing.
     * For a bank transfer that unwound a transaction which had already confirmed
     * money that arrived days ago, leaving it as a `PENDING` payment: neither
     * confirmable nor refundable, which is the exact state the two-outcome design
     * exists to make unreachable.
     *
     * So the disposition is the CALLER's. This case asserts both halves of it
     * directly, because the window itself is only reachable through a real
     * interleaving: the refusal is real — an operation for this service really is
     * outstanding — and the only thing under test is what the method DOES with it.
     *
     * `REFUSE` still throws, and that is not an oversight: a wallet settlement dies
     * with its transaction, so a credit there would be a credit for money that never
     * left. The asymmetry is the same one `PaymentService` draws one call earlier.
     */
    const service = await activeService('second-ask');
    await buy(service.id, 'RENEW', null, 'second-ask-first');
    const outstanding = await operationOf(service.id, 'RENEW');
    expect(outstanding, 'the fixture must leave an operation in flight').toBeDefined();

    const { orderId } = await buyByTransfer(service.id, 'RENEW', 'second-ask-loser');
    const order = await ctx.container.orders.get(tenantA, owner, orderId);
    const plan = {
      serviceId: service.id,
      kind: 'RENEW' as const,
      purchasedTrafficBytes: 0n,
      purchasedDurationDays: 30,
      purchasedDeviceCount: 0,
    };

    const verdict = await ctx.container.uow.run(tenantA, async (tx) =>
      ctx.container.provisioning.planCommercialAction(
        tenantA,
        systemActor('second-ask'),
        order,
        plan,
        new Date(),
        tx,
        'REFUND',
      ),
    );
    expect(verdict, 'a caller that can refund is told, not thrown at').toEqual({
      outcome: 'UNFULFILLABLE',
      reason: 'ACTION_IN_PROGRESS',
    });

    await expect(
      ctx.container.uow.run(tenantA, async (tx) =>
        ctx.container.provisioning.planCommercialAction(
          tenantA,
          systemActor('second-ask'),
          order,
          plan,
          new Date(),
          tx,
          'REFUSE',
        ),
      ),
      'and a caller that cannot refund still dies with its transaction',
    ).rejects.toThrow();
  });

  /*
   * Codex N4-N1 on PR #50: a capacity slot belongs to an order that CREATES a
   * service, and to no other.
   *
   * `OrderService.confirm` called `acquire` for every purpose, so a renewal took a
   * reservation that commercial settlement never consumed — it creates no service and
   * so never calls `consume`. Two consequences, and these cases hold both: the hold
   * leaked until the order's deadline, understating free capacity; and a customer
   * whose panel was AT its cap could not renew the service they already had, because
   * `decideEligibility` counts capacity and answered `AT_CAPACITY` for a purchase that
   * needed no new slot.
   *
   * The other half — a `NEW_SERVICE` order still reserving exactly once — is
   * `panel-capacity.test.ts`'s _takes exactly one slot when an order is confirmed_,
   * where the fixtures for it already live. Without that case these would pass
   * against `acquire` deleted outright rather than branched.
   */
  const holdsFor = async (orderId: string): Promise<number> => {
    const rows = (await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM panel_capacity_reservations
           WHERE order_id = ${orderId}` as never,
    )) as unknown as { rows: { n: number }[] };
    return rows.rows[0]?.n ?? 0;
  };

  for (const kind of ['RENEW', 'ADD_TRAFFIC', 'ADD_TIME'] as const) {
    it(`takes no capacity slot to confirm a ${kind}, by wallet or by transfer`, async () => {
      // `RENEW` prices itself from the product; the two add-ons need an offered one.
      const addon =
        kind === 'RENEW'
          ? null
          : await offeredAddon(
              kind,
              kind === 'ADD_TRAFFIC' ? { trafficBytes: 10_000_000_000n } : { durationDays: 15 },
              `no-slot-${kind}`,
            );

      const transferService = await activeService(`no-slot-x-${kind}`);
      const transfer = await buyByTransfer(
        transferService.id,
        kind,
        `no-slot-x-${kind}`,
        customerA,
        addon,
      );
      expect(await holdsFor(transfer.orderId), 'a transfer-paid commercial order').toBe(0);

      const walletService = await activeService(`no-slot-w-${kind}`);
      await fund(`no-slot-w-${kind}`);
      const walletOrderId = await buy(walletService.id, kind, addon, `no-slot-w-${kind}`);
      expect(await holdsFor(walletOrderId), 'a wallet-paid commercial order').toBe(0);
    });
  }

  it('refunds a transfer for a RENEW whose service was terminated while it waited', async () => {
    /*
     * Codex M1 on PR #50, under the outcome the owner chose afterwards. C4 gave a
     * manual transfer for a NEW service somewhere to go when the panel became
     * unusable; a commercial order skipped that question entirely, because it creates
     * no service and consumes no slot — true, and the wrong conclusion.
     * `planCommercialAction` has three refusals of its own, all of them can become
     * true while the receipt sits in the review queue, and each one threw INSIDE the
     * settling transaction: the confirmation rolled back and the bank money stayed a
     * `PENDING` payment, neither confirmable nor refundable.
     *
     * The money still arrives and the payment is still CONFIRMED. What changed is
     * where the order goes: there is no third state to hold it, so the exact amount
     * goes back to the wallet in the same transaction.
     */
    const service = await activeService('renew-stranded');
    const { orderId, paymentId } = await buyByTransfer(service.id, 'RENEW', 'renew-stranded');
    const before = await ctx.container.wallet.balance(tenantA, owner, customerA);

    // The customer's service is terminated before the operator gets to the receipt.
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'TERMINATED', terminated_at = now() WHERE id = ${service.id}`,
    );

    const { payment, order } = await ctx.container.payments.confirmManualTransfer(
      tenantA,
      owner,
      paymentId,
      { idempotencyKey: `xfer-renew-stranded-confirm-op`, note: 'کارت به کارت' },
    );

    expect(payment.state, 'the money arrived and the row says so').toBe('CONFIRMED');
    expect(order?.state).toBe('REFUNDED');
    const row = (await ctx.container.database.db.execute(
      sql`SELECT settled_at, refunded_at, total_amount::text AS total
            FROM orders WHERE id = ${orderId}` as never,
    )) as unknown as {
      rows: { settled_at: string | null; refunded_at: string | null; total: string }[];
    };
    expect(row.rows[0]?.settled_at, 'the receipt of money survives the reversal').not.toBeNull();
    expect(row.rows[0]?.refunded_at).not.toBeNull();

    const after = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(
      after.amountMinor - before.amountMinor,
      'the exact amount, and nothing else, is back',
    ).toBe(BigInt(row.rows[0]?.total as string));
    // And nothing was planned against a service that cannot take it.
    expect(await operationOf(service.id, 'RENEW')).toBeUndefined();
  });

  it('still REFUSES the same renewal paid from the wallet, because nothing left', async () => {
    /*
     * The asymmetry, asserted as a pair. A wallet debit is written in the settling
     * transaction and dies with it, so refusing costs the customer nothing — and an
     * installation that cannot deliver does not take money it can still decline.
     */
    const service = await activeService('renew-wallet-refused');
    await fund('renew-wallet-refused');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('renew-wallet-refused'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'wal-renew-quote' },
    );
    await ctx.container.commercialActions.confirm(
      tenantA,
      systemActor('renew-wallet-refused'),
      customerA,
      { orderId: order.id, idempotencyKey: 'wal-renew-confirm' },
    );
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'TERMINATED', terminated_at = now() WHERE id = ${service.id}`,
    );

    await expect(
      ctx.container.payments.settleFromWallet(
        tenantA,
        systemActor('renew-wallet-refused'),
        customerA,
        { idempotencyKey: 'wal-renew-pay', orderId: order.id },
      ),
    ).rejects.toMatchObject({ code: 'commerce.service_action_not_allowed' });

    const row = (await ctx.container.database.db.execute(
      sql`SELECT state FROM orders WHERE id = ${order.id}` as never,
    )) as unknown as { rows: { state: string }[] };
    expect(row.rows[0]?.state, 'still awaiting payment, and refundable by not paying').toBe(
      'AWAITING_PAYMENT',
    );
  });

  it('renews a service: charged once, applied once, and the panel ends up holding it', async () => {
    const service = await activeService('renew-happy');
    const before = await services.findById(tenantA, service.id);
    await fund('renew-happy');

    await buy(service.id, 'RENEW', null, 'renew-happy');

    /*
     * The settling transaction plans the operation and contacts NOTHING. The panel's
     * own record is still what the create left, which is what "no provider call inside
     * a transaction" looks like from outside.
     */
    const planned = await operationOf(service.id, 'RENEW');
    expect(planned?.state).toBe('PLANNED');
    expect(planned?.target?.expiresAt).not.toBeNull();
    expect(planned?.target?.trafficLimitBytes).not.toBeNull();

    await ctx.container.provisionerLoop.tick();

    const done = await operationOf(service.id, 'RENEW');
    expect(done?.state).toBe('SUCCEEDED');

    const after = await services.findById(tenantA, service.id);
    // Strictly additive, and the two numbers the panel holds are the two Nexa stored.
    expect(after?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) * 2n);
    expect(after?.expiresAt?.getTime()).toBeGreaterThan(before?.expiresAt?.getTime() ?? 0);
    const onPanel = panel.users.get(service.username);
    expect(onPanel?.dataLimit).toBe(Number(after?.trafficLimitBytes));
    expect(onPanel?.expire).toBe(Math.floor((after?.expiresAt?.getTime() ?? 0) / 1000));

    // ONE debit for the renewal, on top of the original purchase's.
    const balance = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(balance.amountMinor).toBe(5_000_000n + 1_000_000n - 250_000n - 250_000n);
  });

  it('refunds a renewal the panel definitively refused, and leaves the service ACTIVE', async () => {
    /*
     * The other half of `refundPurchase`, and the half nothing tested.
     *
     * Two lanes reach `UndeliverableOrderRefunder`, and each one asks a different
     * question of the same method. Settlement's commercial refusal is covered twice
     * over — `automatic-refund.test.ts` for a panel that stopped being operable, and
     * the stranded-transfer case above for a service terminated while the receipt
     * waited — and both of those end BEFORE an operation is planned. This one begins
     * after: the panel was operable, the RENEW was planned, the provisioner dialled,
     * and the panel answered definitively that it would not.
     *
     * What that reaches is the one branch in `refundPurchase` with a condition on it:
     *
     *     if (purchasedAs === 'PROVISION') { ...transition the service to TERMINATED }
     *
     * A failed PROVISION leaves a `PENDING_PROVISION` service holding a capacity slot
     * for an account that will never exist, so it is ended. A failed RENEW does not:
     * the customer's service is alive, they are using it, and the thing being refunded
     * is the extra month that was not applied. Deleting the `if` — the mutation this
     * case is written against — terminates a working account the customer paid for
     * last month because this month's renewal hit a wrong password. Measured, not
     * assumed: with the condition replaced by `true`, the other 49 cases in this file
     * and all 66 in `automatic-refund.test.ts` and `provisioning-delivery.test.ts`
     * stayed green, and this one was the only failure.
     *
     * A BANK TRANSFER, not the wallet, and deliberately: the money has already moved,
     * so `UNDELIVERABLE` is a genuine credit rather than a debit that could have died
     * with its transaction. The asymmetry is the owner's, and it is asserted as a
     * ledger below — one automatic refund, for the exact total, once.
     *
     * `bad-credentials` because it is the DEFINITIVE, non-retryable failure:
     * `AUTHENTICATION_FAILED` is terminal on the first attempt, so nothing here is
     * testing an attempt ceiling, and — the part that matters for the money — a
     * refund on an `UNKNOWN` outcome would be a refund for a renewal the panel may
     * have applied. Revoke the bearer from the create, then confirm that a
     * definitively rejected password grant accounts for no additional write.
     */
    const service = await activeService('renew-refused');
    const before = await services.findById(tenantA, service.id);
    const onPanelBefore = panel.users.get(service.username);
    const { orderId, paymentId } = await buyByTransfer(service.id, 'RENEW', 'renew-refused');
    const { payment } = await ctx.container.payments.confirmManualTransfer(
      tenantA,
      owner,
      paymentId,
      { idempotencyKey: 'xfer-renew-refused-confirm-op', note: 'کارت به کارت' },
    );
    expect(payment.state, 'the money arrived before the panel was asked').toBe('CONFIRMED');
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('PLANNED');
    const walletBefore = await ctx.container.wallet.balance(tenantA, owner, customerA);

    panel.revokeTokens();
    panel.behaviour = 'bad-credentials';
    await ctx.container.provisionerLoop.tick();
    expect(await operationOf(service.id, 'RENEW')).toMatchObject({
      state: 'PLANNED',
      attempts: 1,
    });
    expect(await ctx.container.wallet.balance(tenantA, owner, customerA)).toEqual(walletBefore);
    await ctx.container.database.db.execute(sql`
      UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
      WHERE order_id = ${orderId}`);
    await ctx.container.provisionerLoop.tick();

    const failed = await operationOf(service.id, 'RENEW');
    expect(failed?.state, 'definitive, so terminal — never UNKNOWN').toBe('FAILED');
    expect(failed?.failureKind).toBe('AUTHENTICATION_FAILED');
    expect(failed?.attempts, 'the rejected grant sent no additional renewal request').toBe(1);

    // THE ASSERTION THIS CASE EXISTS FOR.
    const after = await services.findById(tenantA, service.id);
    expect(after?.state, 'the service they already had is untouched').toBe('ACTIVE');
    expect(after?.state).not.toBe('TERMINATED');
    // Untouched means untouched: the allowance they paid for last month is intact,
    // and the renewal that was refunded was not quietly applied to the row either.
    expect(after?.trafficLimitBytes).toBe(before?.trafficLimitBytes);
    expect(after?.expiresAt?.getTime()).toBe(before?.expiresAt?.getTime());
    const onPanelAfter = panel.users.get(service.username);
    expect(onPanelAfter?.dataLimit).toBe(onPanelBefore?.dataLimit);
    expect(onPanelAfter?.expire).toBe(onPanelBefore?.expire);
    expect(onPanelAfter?.status, 'and the account still serves').toBe('active');

    // And the money went back, once, for the exact amount, by the one credit path.
    const order = (await ctx.container.database.db.execute(
      sql`SELECT state, total_amount::text AS total, refunded_at
            FROM orders WHERE id = ${orderId}` as never,
    )) as unknown as {
      rows: { state: string; total: string; refunded_at: string | null }[];
    };
    expect(order.rows[0]?.state).toBe('REFUNDED');
    expect(order.rows[0]?.refunded_at).not.toBeNull();
    const refunds = (await ctx.container.database.db.execute(
      sql`SELECT amount::text AS amount, state, reason, requested_by_admin_id IS NULL AS automatic
            FROM refunds WHERE order_id = ${orderId}` as never,
    )) as unknown as {
      rows: { amount: string; state: string; reason: string; automatic: boolean }[];
    };
    expect(refunds.rows, 'one automatic refund, not two and not none').toEqual([
      {
        amount: order.rows[0]?.total,
        state: 'COMPLETED',
        reason: 'UNDELIVERABLE',
        automatic: true,
      },
    ]);
    const walletAfter = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(
      walletAfter.amountMinor - walletBefore.amountMinor,
      'the exact amount, and nothing else',
    ).toBe(BigInt(order.rows[0]?.total as string));
  });

  it('adds traffic without touching the window, and keeps what has been consumed', async () => {
    const service = await activeService('traffic-happy');
    const before = await services.findById(tenantA, service.id);
    const addon = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }, 'traffic');
    await fund('traffic-happy');

    await buy(service.id, 'ADD_TRAFFIC', addon, 'traffic-happy');
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('SUCCEEDED');
    const after = await services.findById(tenantA, service.id);
    expect(after?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) + 10_000_000_000n);
    // The window is the operation's null field, so nothing wrote it.
    expect(after?.expiresAt?.getTime()).toBe(before?.expiresAt?.getTime());
    expect(panel.users.get(service.username)?.expire).toBe(
      Math.floor((before?.expiresAt?.getTime() ?? 0) / 1000),
    );
  });

  it('adds time without touching the allowance', async () => {
    const service = await activeService('time-happy');
    const before = await services.findById(tenantA, service.id);
    const addon = await offeredAddon('ADD_TIME', { durationDays: 15 }, 'time');
    await fund('time-happy');

    await buy(service.id, 'ADD_TIME', addon, 'time-happy');
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'ADD_TIME'))?.state).toBe('SUCCEEDED');
    const after = await services.findById(tenantA, service.id);
    expect(after?.trafficLimitBytes).toBe(before?.trafficLimitBytes);
    expect(after?.expiresAt?.getTime()).toBe((before?.expiresAt?.getTime() ?? 0) + 15 * 86_400_000);
    /*
     * And on the PANEL, which is the half Nexa's own row cannot speak for.
     *
     * The stored allowance is written from the operation's target, and an `ADD_TIME`
     * target carries `null` there — so Nexa's number is unchanged whatever the adapter
     * sent. F4F-17 measured exactly that gap: an adapter that always sent `data_limit`,
     * using the unlimited sentinel for the field the customer did not buy, wiped the
     * cap on the panel and this case stayed green. The mirror of the extra-traffic case
     * above, which asserts the window on the panel for the same reason.
     */
    expect(panel.users.get(service.username)?.dataLimit).toBe(Number(before?.trafficLimitBytes));
  });

  it('preserves the paid time target during a temporary Marzban authentication outage', async () => {
    const service = await activeService('marzban-add-time-auth');
    const before = await services.findById(tenantA, service.id);
    const addon = await offeredAddon('ADD_TIME', { durationDays: 15 }, 'time-auth');
    await fund('time-auth');
    await buy(service.id, 'ADD_TIME', addon, 'time-auth');
    const paidBalance = await ctx.container.wallet.balance(tenantA, owner, customerA);
    const writes = () =>
      panel.requests.filter(
        ({ method, path }) =>
          method === 'PUT' && path === `/api/user/${encodeURIComponent(service.username)}`,
      ).length;
    const initialWrites = writes();
    const unavailable = vi.spyOn(ProviderBearerSessions.prototype, 'open').mockResolvedValueOnce({
      ok: false,
      failure: 'UNREACHABLE',
      status: null,
    });
    try {
      expect(await ctx.container.provisioner.runOnce(tenantA)).toMatchObject({
        reason: 'AUTHENTICATION_DEFERRED',
        terminal: false,
      });
    } finally {
      unavailable.mockRestore();
    }
    const held = await operationOf(service.id, 'ADD_TIME');
    expect(held).toMatchObject({
      state: 'PLANNED',
      attempts: 0,
      callStartedAt: null,
      pendingDurationDays: 15,
    });
    expect(writes()).toBe(initialWrites);
    expect((await services.findById(tenantA, service.id))?.expiresAt).toEqual(before?.expiresAt);
    await ctx.container.database.db.execute(sql`
      UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
       WHERE id = ${held?.id}`);
    await ctx.container.provisioner.runOnce(tenantA);
    expect(writes()).toBe(initialWrites + 1);
    expect(await operationOf(service.id, 'ADD_TIME')).toMatchObject({
      state: 'SUCCEEDED',
      attempts: 1,
    });
    expect(await ctx.container.wallet.balance(tenantA, owner, customerA)).toEqual(paidBalance);
  });

  /**
   * Item 3 (R5C-1): an IMPORTED service buys extra traffic and extra time like a Nexa-sold one.
   *
   * The import always attaches the adoption order's product (a mapped one or the hidden product
   * of the invoice's own shape — `nexa_service_requires_purchase_order` pins product NULL to
   * CUSTOM_SERVICE orders only), so `source = 'MIRZA'` is the marker and a product is present.
   * These cases pin that nothing about `source` takes the add-on path away.
   */
  async function markImported(serviceId: string): Promise<void> {
    await ctx.container.database.db.execute(
      sql`UPDATE services SET source = 'MIRZA', source_ref = ${`mirza-${serviceId}`}
           WHERE id = ${serviceId}`,
    );
  }

  const availableOf = async (serviceId: string) => {
    const record = await services.findById(tenantA, serviceId);
    if (record === null || record === undefined) throw new Error('no service');
    return ctx.container.commercialActions.availableFor(tenantA, systemActor('avail'), record);
  };

  it.each([
    ['ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }],
    ['ADD_TIME', { durationDays: 15 }],
  ] as const)(
    'offers an imported service %s and takes the money from the ledger',
    async (kind, amount) => {
      const service = await activeService(`imp-${kind}`);
      await markImported(service.id);
      expect(
        (await services.findById(tenantA, service.id))?.source,
        'the fixture is imported',
      ).toBe('MIRZA');
      const addon = await offeredAddon(kind, amount, `imp-${kind}`);
      await fund(`imp-${kind}`);
      expect(await availableOf(service.id)).toContain(kind);

      const before = await services.findById(tenantA, service.id);
      const walletBefore = await ctx.container.wallet.balance(tenantA, owner, customerA);
      const orderId = await buy(service.id, kind, addon, `imp-${kind}`);
      await ctx.container.provisionerLoop.tick();

      expect((await operationOf(service.id, kind))?.state).toBe('SUCCEEDED');
      const walletAfter = await ctx.container.wallet.balance(tenantA, owner, customerA);
      expect(walletBefore.amountMinor - walletAfter.amountMinor, 'the quote, once').toBe(50_000n);
      const after = await services.findById(tenantA, service.id);
      if (kind === 'ADD_TRAFFIC') {
        expect(after?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) + 10_000_000_000n);
      } else {
        expect(after?.expiresAt?.getTime()).toBe(
          (before?.expiresAt?.getTime() ?? 0) + 15 * 86_400_000,
        );
      }
      const order = (await ctx.container.database.db.execute(
        sql`SELECT state, purpose FROM orders WHERE id = ${orderId}` as never,
      )) as unknown as { rows: { state: string; purpose: string }[] };
      expect(order.rows[0]).toEqual({ state: 'PAID', purpose: kind });
    },
  );

  it('applies the panel policy caps to an imported service exactly as to a Nexa-sold one', async () => {
    const service = await activeService('imp-cap');
    await markImported(service.id);
    const small = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }, 'imp-cap-s');
    const big = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 100_000_000_000n }, 'imp-cap-b');
    await offeredAddon('ADD_TIME', { durationDays: 90 }, 'imp-cap-t');
    await fund('imp-cap');
    const current = await ctx.container.panelAdvanced.advanced(tenantA, owner, panelId);
    await ctx.container.panelAdvanced.updatePolicy(tenantA, owner, panelId, {
      policy: {
        delivery: current.policy.policy.delivery,
        actions: {
          ADD_TRAFFIC: { customerEnabled: true, maxTrafficGb: 50 },
          ADD_TIME: { customerEnabled: true, maxDays: 30 },
        },
      },
      expectedRevision: current.policy.revision,
      idempotencyKey: 'imp-cap-policy',
    });

    expect(await availableOf(service.id), 'the 90-day package is over the cap').not.toContain(
      'ADD_TIME',
    );
    const offer = await ctx.container.commercialActions.offer(
      tenantA,
      systemActor('imp-cap-offer'),
      customerA,
      service.id,
      'ADD_TRAFFIC',
    );
    expect(offer.addons.map((one) => one.id)).toEqual([small]);
    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('imp-cap-over'), customerA, {
        serviceId: service.id,
        kind: 'ADD_TRAFFIC',
        addonId: big,
        idempotencyKey: 'imp-cap-over-quote',
      }),
    ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.SERVICE_ACTION_UNAVAILABLE });
  });

  it('takes an EXPIRED service back to ACTIVE, which is the edge this phase exists for', async () => {
    /*
     * `SERVICE_MACHINE`'s `EXPIRED -> ACTIVE on RENEW` was frozen in Phase 4D with no
     * caller at all. This is that caller, end to end: a service whose window closed,
     * a renewal bought for it, and the state the machine — not this file — says it
     * lands in.
     *
     * The period starts from NOW rather than from the old expiry, which is
     * `extendedExpiry`'s second half and `OQ-4F-02`: a customer must not be sold days
     * that have already elapsed. So the new window is in the future, and the sweep on
     * the next tick leaves it alone rather than expiring it again immediately.
     */
    const service = await activeService('renew-expired');
    await ctx.container.database.db.execute(
      sql`UPDATE services SET expires_at = now() - interval '2 days' WHERE id = ${service.id}`,
    );
    await ctx.container.provisionerLoop.tick();
    expect((await services.findById(tenantA, service.id))?.state).toBe('EXPIRED');

    await fund('renew-expired');
    await buy(service.id, 'RENEW', null, 'renew-expired');
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    const revived = await services.findById(tenantA, service.id);
    expect(revived?.state).toBe('ACTIVE');
    expect(revived?.expiresAt?.getTime()).toBeGreaterThan(Date.now());

    // And the panel agrees, rather than Nexa reporting a revival it did not make.
    expect(panel.users.get(service.username)?.expire).toBe(
      Math.floor((revived?.expiresAt?.getTime() ?? 0) / 1000),
    );

    // A second sweep does not take it straight back out again.
    await ctx.container.provisionerLoop.tick();
    expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');
  });

  it('settles a renewal without creating a second service', async () => {
    /*
     * The defect the whole phase opened by naming. `confirmAndSettle` used to end in an
     * unconditional `planForSettledOrder`, so a renewal — a NEW order against the SAME
     * service — would have provisioned a second provider account the customer did not
     * buy. `services_tenant_order_key` does not catch it: a renewal has its own order id.
     */
    const service = await activeService('no-second');
    await fund('no-second');
    const orderId = await buy(service.id, 'RENEW', null, 'no-second');

    expect(await services.findByOrderId(tenantA, orderId)).toBeNull();
    const all = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM services WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect((all.rows[0] as { n: number }).n).toBe(1);
    // And no PROVISION was planned for it either.
    const provisions = (await operations.listForService(tenantA, service.id, 50)).filter(
      (operation) => operation.type === 'PROVISION',
    );
    expect(provisions).toHaveLength(1);
    expect(provisions[0]?.orderId).not.toBe(orderId);
  });

  it('applies a renewal once when the worker dies mid-call and the retry lands', async () => {
    /*
     * The claim `IDEMPOTENT_MUTATIONS` rests on, measured here against Nexa's own
     * machinery rather than the wire. A renewal whose answer was lost is retried as the
     * SAME call with the SAME stored target, so the account ends up where one renewal
     * would leave it and not where two would.
     */
    const service = await activeService('renew-retry');
    const before = await services.findById(tenantA, service.id);
    await fund('renew-retry');
    await buy(service.id, 'RENEW', null, 'renew-retry');

    // A worker that claimed it, started the call and died.
    await ctx.container.provisionerLoop.tick();
    const applied = await services.findById(tenantA, service.id);
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations
             SET state = 'IN_FLIGHT', attempts = 1, completed_at = NULL,
                 claimed_by = 'a-worker-that-died',
                 lease_until = now() - interval '5 minutes',
                 call_started_at = now() - interval '6 minutes'
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    await ctx.container.provisionerLoop.tick();
    await makeOperationDue();
    await ctx.container.provisionerLoop.tick();

    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    const after = await services.findById(tenantA, service.id);
    // ONE renewal's worth, not two. An increment would have doubled it again.
    expect(after?.trafficLimitBytes).toBe(applied?.trafficLimitBytes);
    expect(after?.expiresAt?.getTime()).toBe(applied?.expiresAt?.getTime());
    expect(after?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) * 2n);
  });

  it('writes no allowance onto a service that moved while the call was in flight', async () => {
    /*
     * `recordAllowance` is a CONDITIONAL update naming the state the operation was
     * planned from, and this is what that condition is for: a service terminated or
     * expired while the PUT was on the wire keeps what that transition wrote.
     *
     * Reached directly rather than through the loop, because the window it guards is
     * between the provider answering and the transaction committing, and nothing in a
     * single-process test can land inside it. The rule is the `WHERE state = from`, and
     * that is exactly what is measured: the same call, once with the state the service
     * is in and once with the state it has left.
     *
     * F4F-26 reverted the condition and the whole suite stayed green, which is how this
     * case came to exist. Without it, a renewal whose answer arrived after an operator
     * terminated the service would quietly reactivate it and hand the customer thirty
     * days on an account that no longer exists.
     */
    const service = await activeService('late-write');
    const before = await services.findById(tenantA, service.id);
    const target = {
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
      trafficLimitBytes: 999_000_000_000n,
    };

    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'TERMINATED', terminated_at = now() WHERE id = ${service.id}`,
    );

    const applied = await ctx.container.uow.run(tenantA, async (tx) =>
      services.recordAllowance(tenantA, service.id, 'ACTIVE', 'ACTIVE', target, new Date(), tx),
    );

    expect(applied, 'the row the operation was planned from is gone').toBe(false);
    const after = await services.findById(tenantA, service.id);
    expect(after?.state).toBe('TERMINATED');
    expect(after?.expiresAt?.getTime()).toBe(before?.expiresAt?.getTime());
    expect(after?.trafficLimitBytes).toBe(before?.trafficLimitBytes);

    // And the same call against the state the row IS in does write.
    const second = await ctx.container.uow.run(tenantA, async (tx) =>
      services.recordAllowance(
        tenantA,
        service.id,
        'TERMINATED',
        'TERMINATED',
        target,
        new Date(),
        tx,
      ),
    );
    expect(second).toBe(true);
    expect((await services.findById(tenantA, service.id))?.trafficLimitBytes).toBe(
      target.trafficLimitBytes,
    );
  });

  it('charges and plans once when the same paid order is settled again', async () => {
    /*
     * Two refusals stand between a replayed settlement and a second renewal, and this
     * names which one actually fires.
     *
     * The OUTER one is the order state machine: a SETTLED order is not
     * `AWAITING_PAYMENT`, so a second settlement is refused before any of this phase's
     * code runs — even under a fresh idempotency key, which is what makes it a real
     * refusal rather than a cached answer.
     *
     * The INNER one is the operation id, derived from `service:kind:order` so a replay
     * plans the SAME row rather than a second one. F4F-24 replaced that derivation
     * with a fresh uuid and nothing failed, because the outer refusal fires first —
     * recorded as a survival in `docs/phase4f-falsification.md` rather than dressed up
     * as coverage. This case is the evidence for that reading, and it is what would
     * start failing if the order machine ever let a second settlement through.
     */
    const service = await activeService('settle-twice');
    await fund('settle-twice');
    const orderId = await buy(service.id, 'RENEW', null, 'settle-twice');
    const balanceAfterOne = await ctx.container.wallet.balance(tenantA, owner, customerA);

    await expect(
      ctx.container.payments.settleFromWallet(tenantA, systemActor('s2'), customerA, {
        idempotencyKey: 'act-settle-twice-pay-again',
        orderId,
      }),
    ).rejects.toMatchObject({ code: 'commerce.order_state_invalid' });

    const renewals = (await operations.listForService(tenantA, service.id, 50)).filter(
      (operation) => operation.type === 'RENEW',
    );
    expect(renewals).toHaveLength(1);
    const actions = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM service_commercial_actions
           WHERE tenant_id = ${tenantA.tenantId} AND service_id = ${service.id}`,
    );
    expect((actions.rows[0] as { n: number }).n).toBe(1);
    const balanceAfterTwo = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(balanceAfterTwo.amountMinor).toBe(balanceAfterOne.amountMinor);
  });

  it('refuses to quote a package priced in a currency this installation no longer sells', async () => {
    /*
     * An add-on is refused at CREATE unless it is priced in `sales.currency`, and that
     * is not enough: the setting can move afterwards, and the row keeps the currency it
     * was stored with — deliberately, because reinterpreting a stored amount under a new
     * unit is the factor of ten the setting exists to prevent.
     *
     * So the quote checks again, where the money is about to be charged. Without it a
     * customer is billed 50,000 of a unit this installation does not sell, and the only
     * ways out are converting silently at a rate nobody quoted or charging the wrong
     * number. F4F-32 removed the check and nothing failed.
     */
    const service = await activeService('stale-currency');
    const addon = await offeredAddon(
      'ADD_TRAFFIC',
      { trafficBytes: 1_000_000_000n },
      'stale-currency',
    );
    await fund('stale-currency');

    await ctx.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'sales.currency',
              ${JSON.stringify('IRR')}::jsonb, 1, now())`);

    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('c'), customerA, {
        serviceId: service.id,
        kind: 'ADD_TRAFFIC',
        addonId: addon,
        idempotencyKey: 'stale-currency-quote',
      }),
    ).rejects.toMatchObject({ code: 'commerce.product_currency_unsupported' });

    // Nothing was ordered and nothing was charged.
    const rows = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM service_commercial_actions
           WHERE tenant_id = ${tenantA.tenantId} AND service_id = ${service.id}`,
    );
    expect((rows.rows[0] as { n: number }).n).toBe(0);
  });

  it('refuses a second purchase while the first has not reached the panel', async () => {
    /*
     * The defect the Codex review of PR #28 found, and the most expensive one in the
     * phase: a commercial target is ABSOLUTE and is computed from the service row as it
     * stands when the money moves. Two purchases settling before the first reaches the
     * panel therefore read the SAME allowance and plan the SAME number — two ten-gigabyte
     * packages against a ten-gigabyte service each plan twenty, both are charged, and the
     * account ends at twenty.
     *
     * `claimDue` serialising EXECUTION does not help: the rows were wrong before either
     * ran. So the refusal is at PLAN time, and it is TRANSIENT — the customer waits a
     * tick, not for ever.
     */
    const service = await activeService('serialise');
    const before = await services.findById(tenantA, service.id);
    const addon = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }, 'serialise');
    await fund('serialise');

    await buy(service.id, 'ADD_TRAFFIC', addon, 'serialise-one');

    // The first is PLANNED and has not run. A second purchase now would read the same
    // two numbers the first did.
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('PLANNED');
    const balanceAfterOne = await ctx.container.wallet.balance(tenantA, owner, customerA);

    await expect(buy(service.id, 'ADD_TRAFFIC', addon, 'serialise-two')).rejects.toMatchObject({
      code: 'commerce.service_action_in_progress',
    });

    // Refused inside the settling transaction, so nothing moved.
    const balanceAfterTwo = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(balanceAfterTwo.amountMinor).toBe(balanceAfterOne.amountMinor);
    const planned = (await operations.listForService(tenantA, service.id, 50)).filter(
      (operation) => operation.type === 'ADD_TRAFFIC',
    );
    expect(planned).toHaveLength(1);

    // And once it HAS reached the panel, the next purchase is fine and adds to what the
    // first one left rather than to what it started from.
    await ctx.container.provisionerLoop.tick();
    const afterOne = await services.findById(tenantA, service.id);
    expect(afterOne?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) + 10_000_000_000n);

    await buy(service.id, 'ADD_TRAFFIC', addon, 'serialise-three');
    await ctx.container.provisionerLoop.tick();
    const afterTwo = await services.findById(tenantA, service.id);
    expect(afterTwo?.trafficLimitBytes).toBe((before?.trafficLimitBytes ?? 0n) + 20_000_000_000n);
  });

  it('keeps a completed resume when an add-on verification returns an older disabled snapshot', async () => {
    const service = await activeService('allowance-resume');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    await ctx.container.provisionerLoop.tick();
    const account = panel.users.get(service.username);
    expect(account?.status).toBe('disabled');

    const addon = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }, 'resume');
    await fund('allowance-resume');
    await buy(service.id, 'ADD_TRAFFIC', addon, 'allowance-resume');
    const paidBalance = await ctx.container.wallet.balance(tenantA, owner, customerA);
    panel.behaviour = 'modify-html';
    await ctx.container.provisioner.runOnce(tenantA);
    panel.behaviour = 'healthy';
    const pending = await operationOf(service.id, 'ADD_TRAFFIC');
    expect(pending?.state).toBe('UNKNOWN');
    if (account === undefined || pending?.target?.trafficLimitBytes == null) {
      throw new Error('expected an unknown allowance write to the suspended account');
    }
    // The write took effect, but its response was unusable to the provisioner.
    account.dataLimit = Number(pending.target.trafficLimitBytes);
    await ctx.container.database.db.execute(sql`
      UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
       WHERE id = ${pending.id} AND state = 'UNKNOWN'`);

    const userPath = `/api/user/${encodeURIComponent(service.username)}`;
    const lookups = () =>
      panel.requests.filter(({ method, path }) => method === 'GET' && path === userPath).length;
    const beforeLookup = lookups();
    const release = panel.holdUserReads();
    const verification = ctx.container.provisioner.runOnce(tenantA);
    try {
      await expect.poll(lookups).toBe(beforeLookup + 1);
      await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`eq:${service.id}`));
      await ctx.container.provisioner.runOnce(tenantA);
      expect((await operationOf(service.id, 'RESUME'))?.state).toBe('SUCCEEDED');
      expect(account.status).toBe('active');
      expect((await services.findById(tenantA, service.id))?.state).toBe('ACTIVE');
    } finally {
      release();
      await verification;
    }

    expect(await services.findById(tenantA, service.id)).toMatchObject({
      state: 'ACTIVE',
      trafficLimitBytes: pending.target.trafficLimitBytes,
    });
    expect((await operationOf(service.id, 'ADD_TRAFFIC'))?.state).toBe('SUCCEEDED');
    expect(await ctx.container.wallet.balance(tenantA, owner, customerA)).toEqual(paidBalance);
  });

  it('preserves manual suspension when expiry overlaps verification of a paid time add-on', async () => {
    const service = await activeService('allowance-expiry-suspension');
    await runtime().handle(tenantA, systemActor('bot'), tapUpdate(`uq:${service.id}`));
    await ctx.container.provisionerLoop.tick();
    const account = panel.users.get(service.username);
    const before = await services.findById(tenantA, service.id);
    if (account === undefined || before === null) throw new Error('expected a suspended account');
    expect(account.status).toBe('disabled');
    expect(before.state).toBe('SUSPENDED');

    const oldExpiry = new Date(Math.floor(Date.now() / 1000) * 1000 + 60_000);
    account.expire = Math.floor(oldExpiry.getTime() / 1000);
    await ctx.container.database.db.execute(
      sql`UPDATE services SET expires_at = ${oldExpiry.toISOString()}::timestamptz WHERE id = ${service.id}`,
    );
    const addon = await offeredAddon('ADD_TIME', { durationDays: 15 }, 'expiry-suspension');
    await fund('expiry-suspension');
    await buy(service.id, 'ADD_TIME', addon, 'expiry-suspension');
    const paidBalance = await ctx.container.wallet.balance(tenantA, owner, customerA);
    panel.behaviour = 'modify-html';
    await ctx.container.provisioner.runOnce(tenantA);
    panel.behaviour = 'healthy';
    const pending = await operationOf(service.id, 'ADD_TIME');
    if (pending?.target?.expiresAt == null) throw new Error('expected a frozen add-on expiry');
    expect(pending.state).toBe('UNKNOWN');
    account.expire = Math.floor(pending.target.expiresAt.getTime() / 1000);
    await ctx.container.database.db.execute(sql`
      UPDATE provisioning_operations SET next_attempt_at = now() - interval '1 second'
       WHERE id = ${pending.id} AND state = 'UNKNOWN'`);

    const userPath = `/api/user/${encodeURIComponent(service.username)}`;
    const lookups = () =>
      panel.requests.filter(({ method, path }) => method === 'GET' && path === userPath).length;
    const beforeLookup = lookups();
    const release = panel.holdUserReads();
    const verification = ctx.container.provisioner.runOnce(tenantA);
    try {
      await expect.poll(lookups).toBe(beforeLookup + 1);
      await ctx.container.uow.run(tenantA, (tx) =>
        services.expireDue(tenantA, new Date(oldExpiry.getTime() + 1_000), 10, tx),
      );
      expect((await services.findById(tenantA, service.id))?.state).toBe('EXPIRED');
    } finally {
      release();
      await verification;
    }

    expect(await services.findById(tenantA, service.id)).toMatchObject({
      state: 'SUSPENDED',
      expiresAt: pending.target.expiresAt,
      trafficLimitBytes: before.trafficLimitBytes,
      trafficUsedBytes: before.trafficUsedBytes,
    });
    expect(account.status).toBe('disabled');
    expect((await operationOf(service.id, 'ADD_TIME'))?.state).toBe('SUCCEEDED');
    expect(await ctx.container.wallet.balance(tenantA, owner, customerA)).toEqual(paidBalance);
  });

  it('refuses at settlement when the panel stopped being able to do it', async () => {
    /*
     * The window between confirming a quote and paying for it is real for the PANEL too,
     * not only for the service: an operator can disable it, archive it or rotate its
     * credentials in between. Without this the debit commits, the operation is planned,
     * and the provisioner refuses it as CAPABILITY_UNSUPPORTED — which is PERMANENT —
     * leaving a paid order nothing can ever apply.
     */
    const service = await activeService('panel-gone');
    await fund('panel-gone');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('p'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'act-panel-gone-quote' },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor('p'), customerA, {
      orderId: order.id,
      idempotencyKey: 'act-panel-gone-confirm',
    });

    const balanceBefore = await ctx.container.wallet.balance(tenantA, owner, customerA);
    await ctx.container.database.db.execute(
      sql`UPDATE panels SET status = 'DISABLED'
           WHERE id = (SELECT panel_id FROM services WHERE id = ${service.id})`,
    );

    await expect(
      ctx.container.payments.settleFromWallet(tenantA, systemActor('p'), customerA, {
        idempotencyKey: 'act-panel-gone-pay',
        orderId: order.id,
      }),
    ).rejects.toMatchObject({ code: 'commerce.panel_not_operable' });

    const balanceAfter = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(balanceAfter.amountMinor).toBe(balanceBefore.amountMinor);
    expect(await operationOf(service.id, 'RENEW')).toBeUndefined();
  });

  it('does not expire a service out from under an action it has already been paid for', async () => {
    /*
     * `runOnce` expires BEFORE it claims, in the same tick, and `ADD_TIME` is legal only
     * from ACTIVE. So a window closing between the settlement and the next claim made the
     * provisioner refuse — terminally — an operation whose whole purpose was to move that
     * window. The customer had paid for exactly the thing the sweep then made impossible.
     */
    const service = await activeService('expire-race');
    const addon = await offeredAddon('ADD_TIME', { durationDays: 30 }, 'expire-race');
    await fund('expire-race');
    await buy(service.id, 'ADD_TIME', addon, 'expire-race');

    // The window closes while the operation is still PLANNED.
    await ctx.container.database.db.execute(
      sql`UPDATE services SET expires_at = now() - interval '1 minute' WHERE id = ${service.id}`,
    );

    await ctx.container.provisionerLoop.tick();

    // Not expired out from under it, and the thing that was bought was applied.
    expect((await operationOf(service.id, 'ADD_TIME'))?.state).toBe('SUCCEEDED');
    const after = await services.findById(tenantA, service.id);
    expect(after?.state).toBe('ACTIVE');
    expect(after?.expiresAt?.getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses an allowance larger than this system can put on a wire', async () => {
    /*
     * Each package is inside `MAX_TRAFFIC_BYTES`; the CUMULATIVE figure was not bounded
     * at all. Past `Number.MAX_SAFE_INTEGER` the adapter's `Number(...)` rounds the value
     * on the way out AND `appliedPlan` re-rounds it on the way back, so the panel's answer
     * verifies and Nexa stores an exact bigint the panel does not hold.
     */
    const service = await activeService('too-big');
    await ctx.container.database.db.execute(
      sql`UPDATE services SET traffic_limit_bytes = 1099511627776000 WHERE id = ${service.id}`,
    );
    const addon = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 10_000_000_000n }, 'too-big');
    await fund('too-big');

    await expect(buy(service.id, 'ADD_TRAFFIC', addon, 'too-big')).rejects.toMatchObject({
      code: 'commerce.service_action_not_allowed',
    });
    expect(await operationOf(service.id, 'ADD_TRAFFIC')).toBeUndefined();
  });

  it('stops offering a package the store no longer has the currency for', async () => {
    /*
     * The other half of the stale-currency case below: `quoteAddon` refuses the tap, and
     * before this the button was still DRAWN — so the customer saw a package, in an
     * obsolete unit, whose every tap was a refusal. `offer` and `availableFor` apply the
     * same condition the purchase does.
     */
    const service = await activeService('offer-currency');
    await offeredAddon('ADD_TRAFFIC', { trafficBytes: 1_000_000_000n }, 'offer-currency');
    const record =
      (await services.findById(tenantA, service.id)) ??
      (() => {
        throw new Error('no service');
      })();

    expect(
      await ctx.container.commercialActions.availableFor(tenantA, systemActor('o'), record),
    ).toContain('ADD_TRAFFIC');

    await ctx.container.database.db.execute(sql`
      INSERT INTO setting_values (id, tenant_id, setting_key, value, version, updated_at)
      VALUES (${ctx.container.ids.uuid()}, ${tenantA.tenantId}, 'sales.currency',
              ${JSON.stringify('IRR')}::jsonb, 1, now())`);

    expect(
      await ctx.container.commercialActions.availableFor(tenantA, systemActor('o2'), record),
    ).not.toContain('ADD_TRAFFIC');
    await expect(
      ctx.container.commercialActions.offer(
        tenantA,
        systemActor('o3'),
        customerA,
        service.id,
        'ADD_TRAFFIC',
      ),
    ).rejects.toMatchObject({ code: 'commerce.service_action_unavailable' });
  });

  it('will not let a renewal order produce a second service, whatever settles it', async () => {
    /*
     * The rollback guard, exercised the only way it can be: by doing what the PREVIOUS
     * release's settlement path does. That code ends in an unconditional
     * `planForSettledOrder`, which creates a service from the order line — and a renewal
     * has its own order id, so `services_tenant_order_key` does not catch it.
     *
     * `botctl rollback` never restores the database, so the trigger in migration 0050 is
     * still there when the old binary comes back. It aborts the settling transaction,
     * which means no second account AND no debit: the order simply stays payable.
     */
    const service = await activeService('rollback-guard');
    await fund('rollback-guard');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('r'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'act-rollback-quote' },
    );

    await expect(
      ctx.container.database.db.execute(sql`
        INSERT INTO services (id, tenant_id, customer_id, order_id, product_id, panel_id,
                              state, provider_username, subscription_ref, provider_client_id,
                              traffic_limit_bytes, traffic_used_bytes, delivery_state,
                              delivery_attempts, created_at, updated_at)
        SELECT ${ctx.container.ids.uuid()}, ${tenantA.tenantId}, ${customerA}, ${order.id},
               product_id, panel_id, 'PENDING_PROVISION', 'nx_rollback', 'ref_rollback',
               gen_random_uuid(), 0, 0, delivery_state, 0, now(), now()
          FROM services WHERE id = ${service.id}`),
    ).rejects.toSatisfy((error: unknown) => {
      /*
       * Drizzle wraps the driver error, so the trigger's own sentence is on the CAUSE
       * and the wrapper's message is only the SQL text. Asserted on the cause rather
       * than loosened to "it threw": every other way this insert can fail — a NOT NULL,
       * a foreign key, a unique index — would satisfy a bare rejection and would not be
       * this rule.
       */
      const cause = (error as { cause?: { message?: unknown } }).cause;
      return /cannot produce a service/.test(String(cause?.message ?? ''));
    });
  });

  it('will not let an older worker kill a paid action it does not understand', async () => {
    /*
     * The mixed-version window, exercised the only way it can be: by doing what the
     * PREVIOUS release's provisioner does. Its `claimDue` has no type filter, so it can
     * claim a `RENEW` this release planned; its executor finds the type outside
     * `PERFORMABLE_OPERATION_TYPES` and transitions it `IN_FLIGHT -> ABANDONED`, which is
     * TERMINAL. A paid action, dead, unrecoverable by the new worker that follows it.
     *
     * The distinguishing fact is the attempt count: this release abandons a commercial
     * operation only at the ceiling (`retireExhausted`), and the old release's refusal
     * happens on the FIRST claim. The trigger refuses exactly that, the old worker's
     * transaction aborts, and the row stays claimable.
     */
    const service = await activeService('old-worker');
    await fund('old-worker');
    await buy(service.id, 'RENEW', null, 'old-worker');

    // What the old binary does: claim, then abandon because it cannot perform the type.
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET state = 'IN_FLIGHT', attempts = 1
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    await expect(
      ctx.container.database.db.execute(
        sql`UPDATE provisioning_operations
               SET state = 'ABANDONED', completed_at = now(),
                   failure_message = 'this release does not perform RENEW operations'
             WHERE service_id = ${service.id} AND type = 'RENEW'`,
      ),
    ).rejects.toSatisfy((error: unknown) => {
      const cause = (error as { cause?: { message?: unknown } }).cause;
      return /may not be abandoned/.test(String(cause?.message ?? ''));
    });

    // Still claimable, and the operation the customer paid for still applies.
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('IN_FLIGHT');
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET state = 'PLANNED', attempts = 0, claimed_by = NULL
           WHERE service_id = ${service.id} AND type = 'RENEW'`,
    );
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');

    // And an abandon AT the ceiling — what this release itself does — is untouched.
    const spent = await activeService('old-worker-ceiling');
    await fund('old-worker-ceiling');
    await buy(spent.id, 'RENEW', null, 'old-worker-ceiling');
    await ctx.container.database.db.execute(
      sql`UPDATE provisioning_operations SET state = 'IN_FLIGHT', attempts = 5
           WHERE service_id = ${spent.id} AND type = 'RENEW'`,
    );
    await ctx.container.database.db.execute(
      // `provisioning_operations_completed_check` pins `completed_at` to the terminal
      // states, so an abandon has to stamp it — as `retireExhausted` does.
      sql`UPDATE provisioning_operations SET state = 'ABANDONED', completed_at = now()
           WHERE service_id = ${spent.id} AND type = 'RENEW'`,
    );
    expect((await operationOf(spent.id, 'RENEW'))?.state).toBe('ABANDONED');
  });

  it('tells the customer HOW MUCH before the confirm button, not just what it costs', async () => {
    /*
     * A title is free text an operator wrote, and «بسته ویژه» encodes no allowance at
     * all. Before this the quote screen rendered a title and a price, so a customer could
     * reach the payment buttons without ever being told how many bytes they were buying.
     * The frozen order line already carried both figures.
     */
    const service = await activeService('quantity-shown');
    const addon = await offeredAddon(
      'ADD_TRAFFIC',
      { trafficBytes: 10_000_000_000n },
      'quantity-shown',
    );
    await fund('quantity-shown');
    // The fixture's first update number is 0, which is no Telegram message id: a tap that names
    // the message it came from needs a real one for its quote to be an edit of it.
    updateSeq += 7;

    const quoted = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`a:${encodeIdPair(service.id, addon)}`),
    );

    expect(quoted.replyKey).toBe('bot.order.preinvoice');
    // The amount the order was written with, on the screen carrying the confirm button — in a
    // unit, never the stored integer (pre-release §3). 10^10 bytes is 9.31 GB under the
    // project's binary gigabyte, to the nearest hundredth (Package C), the same figure the
    // Web Admin shows for it.
    // R5C-1 item 4: the tap on a package is an EDIT of the tapped message now (the quote is the
    // list message's next screen), so the screen is the last `editMessageText`.
    const screen = JSON.stringify(
      sent.filter((one) => one.url.includes('/editMessageText')).pop() ?? {},
    );
    expect(screen).toContain('حجم افزوده: 9.31 گیگابایت');
    expect(screen).not.toContain('10000000000');
  });

  it('answers a stale commercial button when the panel can no longer do it', async () => {
    /*
     * The callback outlives the message. `PANEL_NOT_OPERABLE` had no entry in the
     * commercial refusal map, so `refusal` rethrew it and the customer who tapped a
     * renewal drawn before the operator disabled the panel got NO reply at all — not a
     * refusal, nothing. 4E answers the same code inside `serviceAction`, which the
     * commercial handlers never pass through. The renew button opens a chooser now, and
     * a panel that cannot be operated offers no option on it — the answer is that
     * nothing is available, still an answer.
     */
    const service = await activeService('stale-button');
    await ctx.container.database.db.execute(
      sql`UPDATE panels SET status = 'DISABLED'
           WHERE id = (SELECT panel_id FROM services WHERE id = ${service.id})`,
    );

    const tapped = await runtime().handle(
      tenantA,
      systemActor('bot'),
      tapUpdate(`n:${service.id}`),
    );

    expect(tapped.intent).toBe('SERVICE_RENEW');
    expect(tapped.replyKey).toBe('bot.service.renew_unavailable');
  });

  it('refuses a package of the wrong kind on the extra-traffic path', async () => {
    /*
     * The ONE thing a client can influence here: the add-on id. A callback naming an
     * `ADD_TIME` row on the extra-traffic path would otherwise buy a quantity in the
     * wrong unit at the wrong price.
     */
    const service = await activeService('wrong-kind');
    const timeAddon = await offeredAddon('ADD_TIME', { durationDays: 15 }, 'wrong-kind');
    await fund('wrong-kind');

    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('wk'), customerA, {
        serviceId: service.id,
        kind: 'ADD_TRAFFIC',
        addonId: timeAddon,
        idempotencyKey: 'wrong-kind-quote',
      }),
    ).rejects.toMatchObject({ code: 'commerce.addon_not_purchasable' });
  });

  it('refuses a package the operator has withdrawn since the button was drawn', async () => {
    /*
     * The callback a customer is holding outlives the row it names.
     *
     * `availableFor` stops drawing the button the moment an add-on is deactivated, and
     * that is not the guard — a customer scrolling back to a message from this morning
     * sends the same id either way. F4F-21 measured it: with the purchasability check
     * removed, every case stayed green and a withdrawn package was still sellable.
     *
     * Deactivating is the operator saying stop selling this. The price is the other
     * half of the same rule — `catalog.ts` says an absent price means unsellable and
     * never free — and both are refused where the id arrives.
     */
    const service = await activeService('withdrawn');
    const addon = await offeredAddon('ADD_TRAFFIC', { trafficBytes: 5_000_000_000n }, 'withdrawn');
    await fund('withdrawn');

    await ctx.container.serviceAddons.deactivate(tenantA, owner, {
      idempotencyKey: 'withdrawn-addon-off',
      addonId: addon,
    });

    // Not offered any more...
    const offered = await ctx.container.commercialActions.availableFor(
      tenantA,
      systemActor('w'),
      (await services.findById(tenantA, service.id)) ??
        (() => {
          throw new Error('no service');
        })(),
    );
    expect(offered).not.toContain('ADD_TRAFFIC');

    // ...and the tap that names it anyway is refused rather than priced.
    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('w'), customerA, {
        serviceId: service.id,
        kind: 'ADD_TRAFFIC',
        addonId: addon,
        idempotencyKey: 'withdrawn-quote',
      }),
    ).rejects.toMatchObject({ code: 'commerce.addon_not_purchasable' });
  });

  it('refuses another tenant’s customer, with the answer an absent service gets', async () => {
    const service = await activeService('cross-tenant');
    const stranger = await ctx.container.customers.resolveFromUpdate(
      tenantA,
      systemActor('stranger'),
      {
        intake: 'INTERNAL',
        idempotencyKey: 'resolve-stranger',
        telegramUserId: '111222',
        from: { id: 111222, first_name: 'دیگری' },
        botInstanceId: BOT_A,
      },
    );
    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('x'), stranger.customer.id, {
        serviceId: service.id,
        kind: 'RENEW',
        idempotencyKey: 'cross-tenant-quote',
      }),
    ).rejects.toMatchObject({ code: 'commerce.service_not_found' });
  });

  it('makes an action with no configured package explicitly unavailable', async () => {
    /*
     * Never free, and never a guess. `catalog.ts` says an absent price means unsellable,
     * and this is that rule reaching the customer: no package configured, so the button
     * is not offered and the tap is refused.
     */
    const service = await activeService('nothing-offered');

    const offered = await ctx.container.commercialActions.availableFor(
      tenantA,
      systemActor('a'),
      (await services.findById(tenantA, service.id)) ??
        (() => {
          throw new Error('no service');
        })(),
    );
    expect(offered).not.toContain('ADD_TRAFFIC');
    expect(offered).not.toContain('ADD_TIME');
    // The renewal IS offered: its plan is still ACTIVE and priced.
    expect(offered).toContain('RENEW');

    /*
     * With no package configured there is no id to send, and the request that arrives
     * without one is refused as invalid rather than priced at zero. `offer` — the read
     * the surface uses — answers `SERVICE_ACTION_UNAVAILABLE` for the same situation,
     * which is why no button is drawn in the first place.
     */
    await expect(
      ctx.container.commercialActions.draft(tenantA, systemActor('n'), customerA, {
        serviceId: service.id,
        kind: 'ADD_TRAFFIC',
        idempotencyKey: 'nothing-offered-quote',
      }),
    ).rejects.toMatchObject({ code: 'commerce.request_invalid' });
    await expect(
      ctx.container.commercialActions.offer(
        tenantA,
        systemActor('n2'),
        customerA,
        service.id,
        'ADD_TRAFFIC',
      ),
    ).rejects.toMatchObject({ code: 'commerce.service_action_unavailable' });
  });

  it('does not double-buy when the customer taps the quote button twice', async () => {
    const service = await activeService('double-tap');
    await fund('double-tap');

    const first = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('d'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'double-tap-quote' },
    );
    const second = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('d'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'double-tap-quote' },
    );
    expect(second.order.id).toBe(first.order.id);
    expect(second.action.id).toBe(first.action.id);

    const rows = await ctx.container.database.db.execute(
      sql`SELECT count(*)::int AS n FROM service_commercial_actions
           WHERE tenant_id = ${tenantA.tenantId}`,
    );
    expect((rows.rows[0] as { n: number }).n).toBe(1);
  });

  it('leaves the invoice line unchanged, because evidence that can be edited is not evidence', async () => {
    const service = await activeService('append-only');
    await fund('append-only');
    await buy(service.id, 'RENEW', null, 'append-only');

    await expect(
      ctx.container.database.db.execute(
        sql`UPDATE service_commercial_actions SET amount = 1 WHERE tenant_id = ${tenantA.tenantId}`,
      ),
    ).rejects.toThrow();
    await expect(
      ctx.container.database.db.execute(
        sql`DELETE FROM service_commercial_actions WHERE tenant_id = ${tenantA.tenantId}`,
      ),
    ).rejects.toThrow();
  });

  it('refuses a renewal of a terminated service at settlement, and the money does not move', async () => {
    /*
     * The window between confirming a quote and paying for it is real: a customer can
     * confirm a renewal and pay minutes later, and the service can be terminated in
     * between. The refusal is LOUD — the settlement rolls back — because a paid order
     * with no operation behind it and nothing to say why is exactly what
     * `settlementRefusal` already refuses for the same reason.
     */
    const service = await activeService('gone-by-settlement');
    await fund('gone-by-settlement');
    const { order } = await ctx.container.commercialActions.draft(
      tenantA,
      systemActor('g'),
      customerA,
      { serviceId: service.id, kind: 'RENEW', idempotencyKey: 'gone-quote' },
    );
    await ctx.container.commercialActions.confirm(tenantA, systemActor('g'), customerA, {
      orderId: order.id,
      idempotencyKey: 'gone-confirm',
    });

    const balanceBefore = await ctx.container.wallet.balance(tenantA, owner, customerA);
    await ctx.container.database.db.execute(
      sql`UPDATE services SET state = 'TERMINATED', terminated_at = now()
           WHERE id = ${service.id}`,
    );

    await expect(
      ctx.container.payments.settleFromWallet(tenantA, systemActor('g'), customerA, {
        idempotencyKey: 'gone-pay',
        orderId: order.id,
      }),
    ).rejects.toMatchObject({ code: 'commerce.service_action_not_allowed' });

    const balanceAfter = await ctx.container.wallet.balance(tenantA, owner, customerA);
    expect(balanceAfter.amountMinor).toBe(balanceBefore.amountMinor);
  });

  // =========================================================================
  // Renewal cashback (Payment File 02 §16, `docs/payments-file02-design.md` D6)
  // =========================================================================

  /*
   * The WP8 engine already does what §16 asks; these are the tests that were missing.
   * A rule for `RENEW` promises its cashback at confirmation, and the promise is earned
   * only when the RENEW operation — the operation the order was BOUGHT as — SUCCEEDED:
   * payment alone is not enough. Each case drives the real renewal, against the fake
   * Marzban, through the provisioner.
   */
  async function renewalCashbackRule(key: string): Promise<void> {
    const created = await ctx.container.cashbackRules.create(tenantA, owner, {
      idempotencyKey: `${key}-rule`,
      write: {
        label: 'کش‌بک تمدید',
        percent: 10,
        appliesTo: ['RENEW'],
        productId: null,
        categoryId: null,
        startsAt: null,
        endsAt: null,
      },
    });
    await ctx.container.cashbackRules.activate(tenantA, owner, {
      idempotencyKey: `${key}-rule-on`,
      ruleId: created.id,
    });
  }

  const cashbackOf = async (orderId: string) =>
    (
      (await ctx.container.database.db.execute(
        sql`SELECT state, amount::text AS amount FROM order_cashback WHERE order_id = ${orderId}` as never,
      )) as unknown as { rows: { state: string; amount: string }[] }
    ).rows[0];

  const cashbackEntries = async (orderId: string) =>
    (
      (await ctx.container.database.db.execute(
        sql`SELECT amount::text AS amount, reason, reference FROM wallet_entries
             WHERE order_id = ${orderId} AND reason LIKE 'CASHBACK_%' ORDER BY created_at` as never,
      )) as unknown as { rows: { amount: string; reason: string; reference: string }[] }
    ).rows;

  it('earns renewal cashback only after the RENEW succeeded, as a separate entry, once (D6)', async () => {
    const service = await activeService('renew-cashback');
    await renewalCashbackRule('renew-cashback');
    await fund('renew-cashback');

    const orderId = await buy(service.id, 'RENEW', null, 'renew-cashback');
    // Promised at confirmation, on the renewal's own total: 10% of 250 000.
    expect(await cashbackOf(orderId)).toEqual({ state: 'PENDING', amount: '25000' });
    // PAID is not delivered: the RENEW is still only planned.
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('PLANNED');
    await ctx.container.cashback.settleDue(tenantA, 50);
    expect(await cashbackOf(orderId), 'payment alone earns nothing').toEqual({
      state: 'PENDING',
      amount: '25000',
    });
    expect(await cashbackEntries(orderId)).toEqual([]);

    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('SUCCEEDED');
    await ctx.container.cashback.settleDue(tenantA, 50);

    expect((await cashbackOf(orderId))?.state).toBe('EARNED');
    // Its OWN entry, never folded into the renewal's debit.
    expect(await cashbackEntries(orderId)).toEqual([
      { amount: '25000', reason: 'CASHBACK_PURCHASE', reference: `${orderId}:cashback` },
    ]);

    // A replay of the sweep, and of the earner itself, earns nothing more.
    expect(await ctx.container.cashback.settleDue(tenantA, 50)).toBe(0);
    expect(await ctx.container.cashback.settle(tenantA, orderId)).toBe(false);
    expect(await cashbackEntries(orderId)).toHaveLength(1);
  });

  it('earns nothing while the RENEW outcome is UNKNOWN (D6)', async () => {
    const service = await activeService('renew-cashback-unknown');
    await renewalCashbackRule('renew-cashback-unknown');
    await fund('renew-cashback-unknown');
    const orderId = await buy(service.id, 'RENEW', null, 'renew-cashback-unknown');

    // The answer was lost: the renewal may have been applied, and nobody knows yet.
    await ctx.container.database.db.execute(sql`
      UPDATE provisioning_operations
         SET state = 'UNKNOWN', claimed_by = NULL, lease_until = NULL
       WHERE order_id = ${orderId} AND type = 'RENEW'`);

    expect(await ctx.container.cashback.settleDue(tenantA, 50)).toBe(0);
    expect(await cashbackOf(orderId)).toEqual({ state: 'PENDING', amount: '25000' });
    expect(await cashbackEntries(orderId)).toEqual([]);
  });

  it('voids the renewal cashback when the RENEW FAILED and the order was refunded (D6)', async () => {
    const service = await activeService('renew-cashback-failed');
    await renewalCashbackRule('renew-cashback-failed');
    const { orderId, paymentId } = await buyByTransfer(
      service.id,
      'RENEW',
      'renew-cashback-failed',
    );
    await ctx.container.payments.confirmManualTransfer(tenantA, owner, paymentId, {
      idempotencyKey: 'renew-cashback-failed-confirm',
      note: 'کارت به کارت',
    });
    expect(await cashbackOf(orderId)).toEqual({ state: 'PENDING', amount: '25000' });

    await ctx.container.panels.setCredentials(tenantA, owner, panelId, {
      credentials: { password: 'synthetic-invalid-renewal-password' },
      idempotencyKey: 'renew-cashback-change-password',
    });
    panel.behaviour = 'bad-credentials';
    await ctx.container.provisionerLoop.tick();
    expect((await operationOf(service.id, 'RENEW'))?.state).toBe('FAILED');
    await ctx.container.cashback.settleDue(tenantA, 50);

    expect((await cashbackOf(orderId))?.state, 'a refunded renewal earns nothing').toBe('VOID');
    expect(await cashbackEntries(orderId)).toEqual([]);
    const order = (await ctx.container.database.db.execute(
      sql`SELECT state FROM orders WHERE id = ${orderId}` as never,
    )) as unknown as { rows: { state: string }[] };
    expect(order.rows[0]?.state).toBe('REFUNDED');
  });
});
