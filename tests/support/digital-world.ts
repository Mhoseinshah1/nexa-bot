import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { sql } from 'drizzle-orm';
import {
  DIGITAL_SHOP_ROUTES,
  MINIAPP_API_PREFIX,
  VIRTUAL_SERVICES_FLAG,
  digitalOrderConfirmationSchema,
  digitalShopOrderDetailSchema,
  digitalShopProductSchema,
  miniAppPath,
  type ActorContext,
} from '@nexa/contracts';
import { expect } from 'vitest';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  createTestContext,
  SEED_IDS,
  tenantA,
  testConfig,
  type TestContext,
} from '../integration/harness';

const BOT = SEED_IDS.botA1;
const TOKEN = '000000:seed-token-acme-1';

export interface SampleVariant {
  readonly productId: string;
  readonly variantId: string;
  readonly categoryId: string;
}

/**
 * One digital shop, sold through its real web checkout and paid by a transfer an operator
 * confirms. Every order made here took the path a customer's order takes; nothing is inserted
 * behind the shop's back except the catalogue.
 */
export class DigitalWorld {
  owner!: ActorContext;
  /** What the bot sent to Telegram's stand-in, newest last. */
  readonly sent: { method: string; body: Record<string, unknown> }[] = [];
  private constructor(
    readonly ctx: TestContext,
    readonly api: ApiApp,
    private readonly stop: () => Promise<void>,
  ) {}

  /** The application over a Telegram that accepts everything and reaches nobody. */
  static async start(): Promise<DigitalWorld> {
    let world: DigitalWorld | null = null;
    const telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        world?.sent.push({
          method: (request.url ?? '').split('/').at(-1) ?? '',
          body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {},
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            ok: true,
            result: { message_id: 7, photo: [{ file_id: 'F', file_unique_id: 'U' }] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    const env = { TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}` };
    const ctx = await createTestContext(env);
    const api = await createApiApp(testConfig(env));
    world = new DigitalWorld(ctx, api, async () => {
      await api.close();
      await ctx.close();
      await new Promise<void>((resolve) => telegram.close(() => resolve()));
    });
    return world;
  }

  close(): Promise<void> {
    return this.stop();
  }

  async rows(query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> {
    return (await this.ctx.container.database.db.execute(query)).rows as Record<string, unknown>[];
  }

  /** After `ctx.reset()`: the shop open, its owner, and a card to transfer to. */
  async open(): Promise<void> {
    this.ctx.container.setInstallationTenant(tenantA.tenantId);
    this.api.container.setInstallationTenant(tenantA.tenantId);
    this.owner = adminActorFor(
      await createAdmin(this.ctx.container, tenantA, {
        username: 'digital-owner',
        roleKeys: ['owner'],
      }),
    );
    // Where a customer signs in from is derived from the bot's own registered address.
    await this.rows(sql`UPDATE bot_instances SET
      webhook_url = 'https://bot.example.test/telegram/webhook/x', webhook_registered_at = now()
      WHERE id = ${BOT}`);
    await this.rows(sql`INSERT INTO feature_flag_states (id, tenant_id, flag_key, enabled, version)
      VALUES (${randomUUID()}, ${tenantA.tenantId}, ${VIRTUAL_SERVICES_FLAG.key}, true, 1),
             (${randomUUID()}, ${tenantA.tenantId}, 'mini_app', true, 1)`);
    await this.ctx.container.digitalPayments.configure(tenantA, this.owner, {
      provider: 'MANUAL_TRANSFER',
      settings: {
        enabled: true,
        minAmountMinor: '0',
        maxAmountMinor: '0',
        boundsCurrency: 'IRT',
        customerFeeBps: 0,
        sortOrder: 0,
        pendingLifetimeMinutes: 60,
        receiptRequired: false,
        activateAfterPayments: 0,
        deactivateAfterPayments: 0,
        activateAfterAccountDays: 0,
      },
      config: {
        receivingAccount: {
          bankName: 'بانک آزمایشی',
          holderName: 'فروشگاه دیجیتال',
          cardNumber: '6037991100000001',
          iban: null,
        },
      },
      idempotencyKey: randomUUID(),
    });
  }

  async variant(
    title: string,
    options: {
      readonly strategy?: 'INVENTORY' | 'MANUAL';
      readonly price?: number;
      readonly cost?: number | null;
      readonly days?: number | null;
      readonly warrantyDays?: number | null;
      readonly stock?: number;
      readonly start?: 'DELIVERY' | 'ACTIVATION';
    } = {},
  ): Promise<SampleVariant> {
    const { tenantId } = tenantA;
    const strategy = options.strategy ?? 'INVENTORY';
    const [categoryId, productId, variantId] = [randomUUID(), randomUUID(), randomUUID()];
    const steps =
      strategy === 'MANUAL'
        ? [{ kind: 'MANUAL_ACTION', instructionsFa: 'تحویل' }]
        : [{ kind: 'ALLOCATE_INVENTORY' }];
    await this.rows(sql`INSERT INTO dp_categories (tenant_id, id, title_fa, created_at)
      VALUES (${tenantId}, ${categoryId}, ${`دستهٔ ${title}`}, now())`);
    await this.rows(sql`INSERT INTO dp_products (tenant_id, id, category_id, title_fa, created_at)
      VALUES (${tenantId}, ${productId}, ${categoryId}, ${title}, now())`);
    await this.rows(sql`INSERT INTO dp_variants (tenant_id, id, product_id, title_fa, price_amount,
        currency, max_quantity, duration_days, availability, purchase_limits, policy,
        fulfillment_plan, stock_source, publishable, status, cost_amount, cost_currency, period_start,
        created_at)
      VALUES (${tenantId}, ${variantId}, ${productId}, 'یک‌ماهه', ${options.price ?? 1000}, 'IRT', 3,
        ${options.days ?? null}, '{"startsAt":null,"endsAt":null}', '{"perCustomer":null}',
        ${JSON.stringify({ termsFa: 'شرایط آزمایشی', warrantyDays: options.warrantyDays ?? null })}::jsonb,
        ${JSON.stringify({ strategy, steps, revealAfter: 'COMPLETION' })}::jsonb,
        ${strategy}, true, 'PUBLISHED', ${options.cost ?? null},
        ${options.cost == null ? null : 'IRT'}, ${options.start ?? 'DELIVERY'}, now())`);
    await this.rows(sql`INSERT INTO dp_activation_records
      (tenant_id, variant_id, revision, admin_id, activated_at)
      VALUES (${tenantId}, ${variantId}, 1, ${this.owner.id}, now())`);
    for (let n = 0; strategy === 'INVENTORY' && n < (options.stock ?? 1); n += 1) {
      const item = randomUUID();
      const code = this.ctx.container.cipher.encrypt(`SECRET-CODE-${String(n)}`, {
        tenantId,
        entityId: item,
        purpose: 'digital_inventory.code',
      });
      await this.rows(sql`INSERT INTO dp_inventory_items
        (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
        VALUES (${tenantId}, ${item}, ${variantId}, ${code.ciphertext}, ${code.keyId}, now())`);
    }
    return { productId, variantId, categoryId };
  }

  async call(method: 'GET' | 'POST', path: string, token: string | null, payload?: unknown) {
    const response = await this.api.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method,
        url: `${MINIAPP_API_PREFIX}${path}`,
        headers: {
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}),
        },
        ...(method === 'POST' ? { payload: payload ?? {} } : {}),
      } as never);
    return { status: response.statusCode, body: response.json() as unknown };
  }

  /** A browser signed in with Telegram's own login signature. */
  async session(telegramId: number): Promise<string> {
    const fields: Record<string, unknown> = {
      id: telegramId,
      first_name: 'خریدار',
      auth_date: Math.floor(Date.now() / 1000),
    };
    const text = Object.keys(fields)
      .sort()
      .map((key) => `${key}=${String(fields[key])}`)
      .join('\n');
    const secret = createHash('sha256').update(TOKEN).digest();
    const hash = createHmac('sha256', secret).update(text).digest('hex');
    const { status, body } = await this.call(
      'POST',
      miniAppPath(DIGITAL_SHOP_ROUTES.webSession, { botInstanceId: BOT }),
      null,
      { ...fields, hash },
    );
    expect({ status, body }).toMatchObject({ status: 201 });
    return (body as { token: string }).token;
  }

  async order(token: string, sample: SampleVariant, quantity = 1): Promise<string> {
    const shown = digitalShopProductSchema.parse(
      (
        await this.call(
          'GET',
          miniAppPath(DIGITAL_SHOP_ROUTES.product, { productId: sample.productId }),
          token,
        )
      ).body,
    );
    const [variant] = shown.variants;
    if (variant === undefined) throw new Error('Nothing on sale.');
    const { status, body } = await this.call('POST', DIGITAL_SHOP_ROUTES.confirm, token, {
      variantId: variant.id,
      expectedRevision: variant.revision,
      quantity,
      expectedForm: null,
      termsTextHash: variant.termsTextHash,
      inputs: {},
    });
    expect({ status, body }).toMatchObject({ status: 201 });
    return digitalOrderConfirmationSchema.parse(body).orderId;
  }

  async detail(token: string, orderId: string) {
    return digitalShopOrderDetailSchema.parse(
      (await this.call('GET', miniAppPath(DIGITAL_SHOP_ROUTES.order, { orderId }), token)).body,
    );
  }

  /** Chooses the transfer and has an operator confirm it. Returns the payment's id. */
  async pay(token: string, orderId: string): Promise<string> {
    const paid = await this.call('POST', miniAppPath(DIGITAL_SHOP_ROUTES.pay, { orderId }), token, {
      method: 'MANUAL_TRANSFER',
    });
    expect(paid.status).toBe(200);
    const paymentId = (await this.detail(token, orderId)).payment?.id ?? '';
    await this.ctx.container.digitalPaymentService.confirmManualTransfer(
      tenantA,
      this.owner,
      paymentId,
      { note: 'دیده شد', idempotencyKey: randomUUID() },
    );
    return paymentId;
  }

  /** An operator claims, starts and completes the hand-made delivery of an order. */
  async deliver(orderId: string, delivery = 'SECRET-DELIVERY'): Promise<void> {
    const { manualFulfillment } = this.ctx.container;
    const [step] = await this.rows(sql`SELECT id FROM dp_manual_steps WHERE order_id = ${orderId}`);
    const run = (command: object) =>
      manualFulfillment.command(tenantA, this.owner, String(step?.['id']), {
        ...command,
        idempotencyKey: randomUUID(),
      });
    await run({ action: 'CLAIM' });
    const { intent } = await run({ action: 'START', leaseVersion: 1 });
    await run({ action: 'COMPLETE', leaseVersion: 1, intentId: intent?.id, delivery });
  }

  /** The customer asks, an operator accepts and records the refund. */
  async refund(token: string, orderId: string): Promise<void> {
    const asked = await this.call(
      'POST',
      miniAppPath(DIGITAL_SHOP_ROUTES.refund, { orderId }),
      token,
      { reason: 'متن خصوصی مشتری' },
    );
    expect(asked.status).toBe(200);
    const [request] = await this.rows(
      sql`SELECT id FROM dp_refund_requests WHERE order_id = ${orderId} AND state = 'REQUESTED'`,
    );
    const desk = this.ctx.container.digitalRefundDesk;
    await desk.decide(tenantA, this.owner, {
      requestId: String(request?.['id']),
      decision: 'ACCEPT',
      idempotencyKey: randomUUID(),
    });
    await desk.recordRefund(tenantA, this.owner, {
      orderId,
      note: 'بازگشت آزمایشی',
      externalReference: 'TEST-REF-1',
      idempotencyKey: randomUUID(),
    });
  }

  /** Runs the outbox relay until it has nothing left, as the worker does. */
  async relay(): Promise<void> {
    for (let pass = 0; pass < 50; pass += 1) {
      await this.ctx.container.relay.processBatch();
      const [left] = await this.rows(
        sql`SELECT count(*)::int AS n FROM outbox_messages WHERE published_at IS NULL`,
      );
      if (left?.['n'] === 0) return;
    }
    throw new Error('The outbox did not drain.');
  }

  /** The operations log's queue: what would be posted, where, in the order it was written. */
  async reports(): Promise<{ template: string; topic: string; text: string }[]> {
    const found = await this.rows(sql`SELECT template_key, destination ->> 'opsTopic' AS topic,
        payload::text AS payload FROM notifications
       WHERE template_key LIKE 'ops.digital.%' OR template_key LIKE 'ops.financial.%'
       ORDER BY created_at, id`);
    return found.map((row) => ({
      template: String(row['template_key']),
      topic: String(row['topic']),
      text: String(row['payload']),
    }));
  }
}
