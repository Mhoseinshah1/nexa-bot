import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  CHANNEL_PAYMENT_POLICY,
  COMMERCE_ERROR_CODES,
  TELEGRAM_STARS_CHECKOUT_HOLD_MS,
  VIRTUAL_SERVICES_FLAG,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type DigitalFormField,
} from '@nexa/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DigitalOrderConfirmService,
  digitalTermsTextHash,
} from '../../apps/api/src/modules/commerce/digital-orders/application/digital-order-confirm.service';
import { DrizzleDigitalOrderConfirmRepository } from '../../apps/api/src/modules/commerce/digital-orders/infrastructure/drizzle-digital-order-confirm.repository';
import { DrizzleDigitalOrderStock } from '../../apps/api/src/modules/commerce/digital-order-stock/stock.repository';
import { DrizzleWalletRepository } from '../../apps/api/src/modules/commerce/wallet/infrastructure/drizzle-wallet.repository';
import { payments } from '../../apps/api/src/infrastructure/persistence/schema';
import { createAdmin } from './harness';
import {
  buildWorld,
  TWIN_TELEGRAM_USER_ID,
  webhookHeaders,
  type World,
} from './isolation-proof/fixtures';

const terms = 'شرایط مصنوعی سفارش آزمایشی';
const plan = {
  strategy: 'INVENTORY',
  revealAfter: 'ALLOCATION',
  steps: [{ kind: 'ALLOCATE_INVENTORY' }],
};
const formFields: DigitalFormField[] = [
  {
    key: 'display_name',
    titleFa: 'نام نمایشی',
    titleEn: null,
    classification: 'PUBLIC_IDENTIFIER',
    kind: 'SHORT_TEXT',
    required: true,
    options: [],
    requiresWhen: null,
    helpFa: null,
    helpEn: null,
    playerId: null,
  },
  {
    key: 'contact_email',
    titleFa: 'ایمیل تماس',
    titleEn: null,
    classification: 'PERSONAL',
    kind: 'EMAIL',
    required: true,
    options: [],
    requiresWhen: null,
    helpFa: null,
    helpEn: null,
    playerId: null,
  },
];

const digitalStarsSettings = {
  enabled: true,
  minAmountMinor: '0',
  maxAmountMinor: '0',
  boundsCurrency: 'IRT',
  customerFeeBps: 0,
  sortOrder: 0,
  pendingLifetimeMinutes: 15,
  receiptRequired: false,
  activateAfterPayments: 0,
  deactivateAfterPayments: 1,
  activateAfterAccountDays: 0,
} as const;

async function confirmFixture(world: World) {
  const { container } = world.api;
  const owner = world.tenants.HOSTED_1;
  const scope = { ...owner.scope, botInstanceId: owner.botId as BotInstanceId };
  const actor: ActorContext = {
    type: 'SYSTEM_JOB',
    id: 'miniapp:synthetic',
    label: null,
    surface: 'MINI_APP',
    correlationId: randomUUID() as CorrelationId,
  };
  const [category, product, variant, formId, stockId] = Array.from({ length: 5 }, () =>
    randomUUID(),
  ) as [string, string, string, string, string];
  const tenantId = owner.tenantId;
  const { db } = container.database;
  await db.transaction(async (tx) => {
    await tx.execute(sql`
        insert into dp_categories (tenant_id, id, title_fa, created_at)
        values (${tenantId}, ${category}, 'دسته آزمایشی', now())
      `);
    await tx.execute(sql`
        insert into dp_products (tenant_id, id, category_id, title_fa, created_at)
        values (${tenantId}, ${product}, ${category}, 'محصول آزمایشی', now())
      `);
    await tx.execute(sql`
        insert into dp_input_schemas (tenant_id, id, version, fields, created_at)
        values (${tenantId}, ${formId}, 1, ${JSON.stringify(formFields)}::jsonb, now())
      `);
    await tx.execute(sql`
        insert into dp_variants (tenant_id, id, product_id, title_fa, price_amount, currency,
          fixed_stars, max_quantity, availability, purchase_limits, form_id, form_version, policy,
          fulfillment_plan, stock_source, publishable, status, created_at)
        values (${tenantId}, ${variant}, ${product}, 'گونه آزمایشی', 1000, 'IRT', 15, 2,
          '{"startsAt":null,"endsAt":null}', '{"perCustomer":2}', ${formId}, 1,
          ${JSON.stringify({ termsFa: terms, warrantyDays: null })}::jsonb, ${JSON.stringify(plan)}::jsonb,
          'INVENTORY', true, 'PUBLISHED', now())
      `);
    await tx.execute(sql`
        insert into dp_activation_records (tenant_id, variant_id, revision, admin_id, activated_at)
        values (${tenantId}, ${variant}, 1, ${owner.owner.id}, now())
      `);
    const cipher = container.cipher.encrypt(randomUUID(), {
      tenantId,
      entityId: stockId,
      purpose: 'digital_inventory.code',
    });
    await tx.execute(sql`
        insert into dp_inventory_items (tenant_id, id, variant_id, code_ciphertext, code_key_id, created_at)
        values (${tenantId}, ${stockId}, ${variant}, ${cipher.ciphertext}, ${cipher.keyId}, now())
      `);
  });

  const syntheticContact = `${randomUUID()}@profile.invalid`;
  const command = {
    variantId: variant,
    expectedRevision: 1,
    quantity: 1,
    expectedForm: { id: formId, version: 1 },
    termsTextHash: digitalTermsTextHash(terms),
    inputs: { display_name: 'شناسه مصنوعی', contact_email: syntheticContact },
    idempotencyKey: randomUUID(),
  };

  return {
    actor,
    container,
    db,
    owner,
    scope,
    stockId,
    tenantId,
    command,
    formId,
    syntheticContact,
    category,
    product,
    variant,
  };
}

describe('digital order confirmation on isolated RLS-bound PostgreSQL', () => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld();
  }, 120_000);
  afterAll(async () => world?.close());

  it('creates one payable immutable snapshot with safe replay, and rolls back declines', async () => {
    const {
      actor,
      container,
      db,
      owner,
      scope,
      stockId,
      tenantId,
      command,
      formId,
      syntheticContact,
      variant,
    } = await confirmFixture(world);
    const other = world.tenants.HOSTED_2;
    let enabled = false;
    let starsEligible = true;
    const stock = new DrizzleDigitalOrderStock();
    const service = new DigitalOrderConfirmService({
      repository: new DrizzleDigitalOrderConfirmRepository(),
      wallet: new DrizzleWalletRepository(db),
      uow: container.uow,
      clock: container.clock,
      ids: container.ids,
      cipher: container.cipher,
      guard: container.guard,
      opsLog: container.opsLog,
      sessions: container.sessions,
      audit: container.audit,
      outbox: container.outbox,
      idempotency: container.idempotency,
      scopeActivity: container.tenants,
      enabled: async () => enabled,
      starsEligible: async () => starsEligible,
      reservationPolicy: async () => ({ minutes: 15, marginMs: 30_000 }),
      reserve: (scope, hold, tx) => stock.reserve(scope, hold, tx),
      openAttempt: async (scope, order, { tx }) => {
        const id = container.ids.uuid();
        await tx.insert(payments).values({
          id,
          tenantId: scope.tenantId,
          customerId: order.customerId,
          orderId: order.orderId,
          businessDomain: 'DIGITAL',
          method: 'GATEWAY',
          gatewayProvider: 'TELEGRAM_STARS',
          amount: order.total.amountMinor,
          currency: order.total.currency,
          reference: id,
          expiresAt: order.expiresAt,
          createdAt: order.createdAt,
          updatedAt: order.createdAt,
        });
        return id;
      },
    });
    await expect(service.confirm(scope, actor, owner.customerId, command)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    enabled = true;
    await expect(
      service.confirm(scope, { ...actor, surface: 'API' }, owner.customerId, command),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(service.confirm(scope, actor, other.customerId, command)).rejects.toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    await expect(
      service.confirm(
        { ...scope, botInstanceId: other.botId as BotInstanceId },
        actor,
        owner.customerId,
        command,
      ),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    await expect(
      service.confirm(scope, actor, owner.customerId, { ...command, expectedRevision: 2 }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    await expect(
      service.confirm(scope, actor, owner.customerId, {
        ...command,
        expectedForm: { id: formId, version: 2 },
      }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    await expect(
      service.confirm(scope, actor, owner.customerId, {
        ...command,
        termsTextHash: '0'.repeat(64),
      }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    await expect(
      service.confirm(scope, actor, owner.customerId, { ...command, inputs: {} }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    await expect(
      service.confirm(scope, actor, owner.customerId, { ...command, quantity: 2 }),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    starsEligible = false;
    await expect(service.confirm(scope, actor, owner.customerId, command)).rejects.toMatchObject({
      kind: 'CONFLICT',
    });
    starsEligible = true;
    const declined = await db.execute(sql`
      select count(*)::int as rows from orders where tenant_id = ${tenantId} and business_domain = 'DIGITAL'
    `);
    expect(declined.rows).toEqual([{ rows: 0 }]);
    const unused = await db.execute(
      sql`select state from dp_inventory_items where id = ${stockId}`,
    );
    expect(unused.rows).toEqual([{ state: 'AVAILABLE' }]);

    const [first, repeated] = await Promise.all([
      service.confirm(scope, actor, owner.customerId, command),
      service.confirm(scope, actor, owner.customerId, command),
    ]);
    expect(first).toEqual(repeated);
    expect(first.starsAmount).toBe('15');
    await expect(
      service.confirm(scope, actor, owner.customerId, { ...command, quantity: 2 }),
    ).rejects.toMatchObject({ code: 'platform.idempotency_payload_mismatch' });

    await db.execute(sql`
      update dp_variants set title_fa = 'نسخه بعدی آزمایشی', price_amount = 2000, revision = 2
      where tenant_id = ${tenantId} and id = ${variant}
    `);
    enabled = false;
    await expect(service.confirm(scope, actor, owner.customerId, command)).resolves.toEqual(first);

    const copies = await db.execute(sql`
      select o.id, o.state, o.business_domain, o.total_amount::text, l.variant_revision,
        l.form_id, l.form_version, l.variant_title, l.terms_text_hash, l.public_identifiers,
        l.inputs_ciphertext, l.inputs_key_id, l.bot_instance_id, l.sales_channel, l.quantity,
        p.id as payment_id, p.state as payment_state, p.expires_at = o.expires_at as same_expiry,
        s.state as stock_state, s.reserved_until = o.expires_at as same_hold
      from orders o
      join dp_order_lines l on l.order_id = o.id and l.tenant_id = o.tenant_id
      join payments p on p.order_id = o.id and p.tenant_id = o.tenant_id
      join dp_inventory_items s on s.reserved_order_line_id = l.id and s.tenant_id = l.tenant_id
      where o.tenant_id = ${tenantId} and o.id = ${first.orderId}
    `);
    expect(copies.rows).toMatchObject([
      {
        id: first.orderId,
        state: 'AWAITING_PAYMENT',
        business_domain: 'DIGITAL',
        total_amount: '1000',
        variant_revision: 1,
        variant_title: 'گونه آزمایشی',
        form_id: formId,
        form_version: 1,
        terms_text_hash: command.termsTextHash,
        public_identifiers: { display_name: 'شناسه مصنوعی' },
        quantity: 1,
        bot_instance_id: owner.botId,
        sales_channel: 'TELEGRAM_MINIAPP',
        payment_id: first.paymentId,
        payment_state: 'PENDING',
        same_expiry: true,
        stock_state: 'RESERVED',
        same_hold: true,
      },
    ]);
    const stored = copies.rows[0];
    const decoded = container.cipher.decrypt(
      {
        ciphertext: String(stored?.['inputs_ciphertext']),
        keyId: String(stored?.['inputs_key_id']),
      },
      { tenantId, entityId: first.lineId, purpose: 'digital_order.input' },
    );
    expect(decoded === JSON.stringify({ contact_email: syntheticContact })).toBe(true);
    expect(JSON.stringify(copies.rows).includes(syntheticContact)).toBe(false);

    const event = await db.execute(sql`
      select payload from outbox_messages
      where tenant_id = ${tenantId} and event_type = 'DigitalOrderConfirmed' and aggregate_id = ${first.orderId}
    `);
    expect(event.rows).toEqual([{ payload: { orderId: first.orderId } }]);
    const audit = await db.execute(sql`
      select after from audit_logs where tenant_id = ${tenantId}
        and entity_id = ${first.orderId} and action = 'digital_order.confirm'
    `);
    expect(audit.rows).toMatchObject([{ after: { quantity: 1, customerId: owner.customerId } }]);
    expect(JSON.stringify(audit.rows).includes(syntheticContact)).toBe(false);
  }, 30_000);

  it.each(['storefront', 'route', 'pilot'] as const)(
    'never sends a pending, unissued invoice after %s shutdown',
    async (stop) => {
      const { actor, container, db, owner, scope, stockId, tenantId, command } =
        await confirmFixture(world);
      async function setCheckout(enabled: boolean) {
        const current = await container.featureFlagResolver.resolve(
          owner.scope,
          VIRTUAL_SERVICES_FLAG.key,
        );
        await container.featureFlags.set(owner.scope, owner.ownerActor, {
          key: VIRTUAL_SERVICES_FLAG.key,
          enabled,
          expectedVersion: current.version,
          idempotencyKey: randomUUID(),
          reason: 'Synthetic digital issuance stop',
        });
      }
      await setCheckout(true);
      await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
        provider: 'TELEGRAM_STARS',
        idempotencyKey: randomUUID(),
        settings: { ...digitalStarsSettings, rolloutAudience: 'ALL' },
      });
      const opened = await container.digitalOrderConfirm.confirm(
        scope,
        actor,
        owner.customerId,
        command,
      );
      if (stop === 'storefront') await setCheckout(false);
      else
        await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
          provider: 'TELEGRAM_STARS',
          idempotencyKey: randomUUID(),
          settings:
            stop === 'route'
              ? { ...digitalStarsSettings, enabled: false }
              : { ...digitalStarsSettings, rolloutAudience: 'AUTHORIZED_ADMINS' },
        });

      const sentBefore = world.telegram.calls.filter(
        (call) => call.method === 'sendInvoice',
      ).length;
      await container.gatewayPayments.runOnce(owner.scope);
      expect(world.telegram.calls.filter((call) => call.method === 'sendInvoice')).toHaveLength(
        sentBefore,
      );
      const result = await db.execute(sql`
      select i.creation_state, i.creation_sent_at, p.state as payment_state, s.state as stock_state
      from gateway_invoices i
      join payments p on p.tenant_id = i.tenant_id and p.id = i.payment_id
      join dp_inventory_items s on s.tenant_id = i.tenant_id and s.id = ${stockId}
      where i.tenant_id = ${tenantId} and i.payment_id = ${opened.paymentId}
    `);
      expect(result.rows).toEqual([
        {
          creation_state: 'CREATE_FAILED',
          creation_sent_at: null,
          payment_state: 'FAILED',
          stock_state: 'AVAILABLE',
        },
      ]);
      if (stop !== 'storefront') await setCheckout(false);
    },
    30_000,
  );

  it('settles an authenticated fixed-Stars attempt exactly once after checkout is turned off', async () => {
    const {
      actor,
      container,
      db,
      owner,
      scope,
      stockId,
      tenantId,
      command,
      category,
      product,
      variant,
    } = await confirmFixture(world);
    const flag = await container.featureFlagResolver.resolve(
      owner.scope,
      VIRTUAL_SERVICES_FLAG.key,
    );
    expect(flag.enabled).toBe(false);
    const reader = container.miniAppDigitalReader;
    await expect(reader.catalog(scope, { kind: 'category' })).resolves.toEqual({
      enabled: false,
      items: [],
      next: null,
    });
    await expect(reader.checkoutPreview(scope, variant)).resolves.toBeNull();
    await expect(
      container.digitalOrderConfirm.confirm(scope, actor, owner.customerId, command),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });

    await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
      provider: 'TELEGRAM_STARS',
      idempotencyKey: randomUUID(),
      settings: { ...digitalStarsSettings, rolloutAudience: 'ALL' },
    });
    async function setCheckout(enabled: boolean) {
      const current = await container.featureFlagResolver.resolve(
        owner.scope,
        VIRTUAL_SERVICES_FLAG.key,
      );
      await container.featureFlags.set(owner.scope, owner.ownerActor, {
        key: VIRTUAL_SERVICES_FLAG.key,
        enabled,
        expectedVersion: current.version,
        idempotencyKey: randomUUID(),
        reason: 'Synthetic digital order lifecycle',
      });
    }
    await setCheckout(true);
    const categories = await reader.catalog(scope, { kind: 'category' });
    expect(categories.enabled).toBe(true);
    expect(categories.items).toContainEqual({ id: category, title: 'دسته آزمایشی', price: null });
    const products = await reader.catalog(scope, { kind: 'product', parentId: category });
    expect(products.items).toContainEqual({ id: product, title: 'محصول آزمایشی', price: null });
    const variants = await reader.catalog(scope, { kind: 'variant', parentId: product });
    expect(variants.items).toContainEqual({
      id: variant,
      title: 'گونه آزمایشی',
      price: { amountMinor: '1000', currency: 'IRT' },
    });
    const preview = await reader.checkoutPreview(scope, variant);
    expect(preview).toEqual({
      variantId: variant,
      product: 'محصول آزمایشی',
      variant: 'گونه آزمایشی',
      expectedRevision: command.expectedRevision,
      minQuantity: 1,
      maxQuantity: 2,
      unitPrice: { amountMinor: '1000', currency: 'IRT' },
      fixedStarsPerUnit: '15',
      terms: { text: terms, hash: command.termsTextHash },
      form: { ...command.expectedForm, fields: formFields },
    });
    expect(JSON.stringify(preview)).not.toContain(command.inputs.contact_email);
    // The catalog projects only public values and cannot use a category in another tenant.
    expect(Object.keys(variants.items[0] ?? {}).sort()).toEqual(['id', 'price', 'title']);
    const otherScope = world.tenants.HOSTED_2.scope;
    expect(
      (await reader.catalog(otherScope, { kind: 'product', parentId: category })).items,
    ).toEqual([]);
    await db.execute(sql`
      insert into wallet_entries (id, tenant_id, customer_id, direction, reason, amount,
        currency, reference)
      values (${container.ids.uuid()}, ${tenantId}, ${owner.customerId}, 'DEBIT',
        'MIGRATION_OPENING_BALANCE', 9000000, 'IRT', ${`legacy:opening:${TWIN_TELEGRAM_USER_ID}`})
    `);
    await expect(
      container.digitalOrderConfirm.confirm(scope, actor, owner.customerId, command),
    ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.WALLET_NEGATIVE_TOP_UP_REQUIRED });
    const refused = await db.execute(sql`
      select state, reserved_order_line_id from dp_inventory_items where id = ${stockId}
    `);
    expect(refused.rows).toEqual([{ state: 'AVAILABLE', reserved_order_line_id: null }]);
    await db.execute(sql`
      insert into wallet_entries (id, tenant_id, customer_id, direction, reason, amount,
        currency, reference)
      values (${container.ids.uuid()}, ${tenantId}, ${owner.customerId}, 'CREDIT',
        'ADMIN_CREDIT', 9000000, 'IRT', ${`synthetic:credit:${randomUUID()}`})
    `);
    const confirmed = await container.digitalOrderConfirm.confirm(
      scope,
      actor,
      owner.customerId,
      command,
    );
    const [invoice] = (
      await db.execute(sql`
      select provider_order_id, conversion_policy, sent_amount::text, digital_policy_version
      from gateway_invoices where tenant_id = ${tenantId} and payment_id = ${confirmed.paymentId}
    `)
    ).rows;
    expect(invoice).toMatchObject({
      conversion_policy: 'FIXED_STARS',
      sent_amount: confirmed.starsAmount,
      digital_policy_version: CHANNEL_PAYMENT_POLICY.version,
    });
    const payload = invoice?.['provider_order_id'];
    if (typeof payload !== 'string') throw new Error('Missing synthetic invoice reference.');
    let updateId = 740_001;
    const webhook = (update: Record<string, unknown>) =>
      world.inject({
        method: 'POST',
        url: `/telegram/webhook/${owner.botId}`,
        headers: webhookHeaders,
        payload: { update_id: updateId++, ...update },
      });
    const from = { id: Number(TWIN_TELEGRAM_USER_ID), is_bot: false, first_name: 'Synthetic' };
    const total = Number(confirmed.starsAmount);
    const ask = async (id: string, amount: number) => {
      world.telegram.failNext('answerPreCheckoutQuery', { kind: 'ok_without_applying' });
      expect(
        (
          await webhook({
            pre_checkout_query: {
              id,
              from,
              currency: 'XTR',
              total_amount: amount,
              invoice_payload: payload,
            },
          })
        ).statusCode,
      ).toBe(201);
      return world.telegram.calls.filter((one) => one.method === 'answerPreCheckoutQuery').at(-1)
        ?.body['ok'];
    };

    await setCheckout(false);
    expect(await ask('synthetic-unissued-while-stopped', total)).toBe(false);
    await setCheckout(true);

    // Telegram can send an authenticated checkout query for an invoice whose
    // already-stamped send answer was lost. Keep the approved attempt recoverable.
    world.telegram.failNext('sendInvoice', { kind: 'ok_without_applying' });
    await container.gatewayPayments.runOnce(owner.scope);
    expect(
      world.telegram.calls.filter(
        (call) => call.method === 'sendInvoice' && call.body['payload'] === payload,
      ),
    ).toHaveLength(1);
    const issued = await db.execute(sql`
      select creation_state, creation_sent_at is not null as sent
      from gateway_invoices where tenant_id = ${tenantId} and payment_id = ${confirmed.paymentId}
    `);
    expect(issued.rows).toEqual([{ creation_state: 'CREATE_UNKNOWN', sent: true }]);
    await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
      provider: 'TELEGRAM_STARS',
      idempotencyKey: randomUUID(),
      settings: { ...digitalStarsSettings, enabled: false },
    });
    await setCheckout(false);
    expect(await ask('synthetic-issued-wrong-amount', total + 1)).toBe(false);
    expect(await ask('synthetic-issued-right-amount', total)).toBe(true);

    const [[held], chargeDate] = [
      (
        await db.execute(sql`
        select checkout_held_until is not null as held from payments where id = ${confirmed.paymentId}
      `)
      ).rows,
      Math.floor(container.clock.now().getTime() / 1000),
    ] as const;
    expect(held).toEqual({ held: true });

    const afterShortHold = new Date(
      container.clock.now().getTime() + TELEGRAM_STARS_CHECKOUT_HOLD_MS + 1_000,
    );
    expect(afterShortHold.getTime()).toBeLessThan(Date.parse(confirmed.expiresAt));
    const clock = vi.spyOn(container.clock, 'now').mockReturnValue(afterShortHold);
    try {
      world.telegram.failNext('answerPreCheckoutQuery', { kind: 'ok_without_applying' });
      expect(
        (
          await webhook({
            pre_checkout_query: {
              id: 'synthetic-second-checkout-after-hold',
              from,
              currency: 'XTR',
              total_amount: total,
              invoice_payload: payload,
            },
          })
        ).statusCode,
      ).toBe(201);
      expect(
        world.telegram.calls.filter((one) => one.method === 'answerPreCheckoutQuery').at(-1)?.body[
          'ok'
        ],
      ).toBe(false);
    } finally {
      clock.mockRestore();
    }
    await expect(
      container.digitalOrderCancellation.cancel(
        scope,
        actor,
        owner.customerId,
        { orderId: confirmed.orderId, paymentId: confirmed.paymentId },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ kind: 'CONFLICT' });
    const charge = {
      currency: 'XTR',
      total_amount: total,
      invoice_payload: payload,
      telegram_payment_charge_id: randomUUID(),
      provider_payment_charge_id: '',
    };
    for (const messageId of [750_001, 750_002]) {
      const response = await webhook({
        message: {
          message_id: messageId,
          date: chargeDate,
          chat: { id: from.id, type: 'private' },
          from,
          successful_payment: charge,
        },
      });
      expect(response.statusCode).toBe(201);
    }
    const notice = () =>
      db.execute(sql`
      select state, bot_instance_id, next_attempt_at > now() as delayed
      from customer_notifications
      where tenant_id = ${tenantId} and subject_id = ${confirmed.orderId}
        and kind = 'DIGITAL_ORDER_DELIVERED'
    `);
    expect((await notice()).rows).toMatchObject([
      { state: 'PENDING', bot_instance_id: owner.botId },
    ]);
    world.telegram.failNext('sendMessage', { kind: 'rate_limit', retryAfter: 30 });
    await container.customerNotificationLoop.tick();
    expect((await notice()).rows).toEqual([
      { state: 'PENDING', bot_instance_id: owner.botId, delayed: true },
    ]);
    const delivered = await db.execute(sql`
      select o.state as order_state, p.state as payment_state, s.state as stock_state,
        a.id as allocation_id, a.item_id, count(d.allocation_id)::int as deliveries,
        (select count(*)::int from services where order_id = o.id) as vpn_services
      from orders o
      join payments p on p.order_id = o.id and p.tenant_id = o.tenant_id
      join dp_order_lines l on l.order_id = o.id and l.tenant_id = o.tenant_id
      join dp_allocations a on a.order_line_id = l.id and a.tenant_id = l.tenant_id
      join dp_inventory_items s on s.id = a.item_id and s.tenant_id = a.tenant_id
      left join dp_inventory_deliveries d on d.allocation_id = a.id and d.tenant_id = a.tenant_id
      where o.tenant_id = ${tenantId} and o.id = ${confirmed.orderId}
      group by o.id, p.state, s.state, a.id, a.item_id
    `);
    expect(delivered.rows).toEqual([
      {
        order_state: 'PAID',
        payment_state: 'CONFIRMED',
        stock_state: 'ALLOCATED',
        allocation_id: expect.any(String),
        item_id: stockId,
        deliveries: 1,
        vpn_services: 0,
      },
    ]);
    const [entitlement] = delivered.rows;
    const allocationId = entitlement?.['allocation_id'];
    if (typeof allocationId !== 'string')
      throw new Error('Missing delivered synthetic allocation.');
    expect(await reader.catalog(scope, { kind: 'category' })).toEqual({
      enabled: false,
      items: [],
      next: null,
    });
    await expect(reader.checkoutPreview(scope, variant)).resolves.toBeNull();
    const orders = await reader.orders(scope, owner.customerId);
    expect(orders.items).toContainEqual(
      expect.objectContaining({ id: confirmed.orderId, state: 'PAID' }),
    );
    const detail = await reader.order(scope, owner.customerId, confirmed.orderId);
    expect(detail).toMatchObject({
      id: confirmed.orderId,
      state: 'PAID',
      fulfillment: 'DELIVERED',
      allocations: [allocationId],
      nextAllocation: null,
    });
    expect(Object.keys(detail ?? {}).sort()).toEqual([
      'allocations',
      'createdAt',
      'fulfillment',
      'id',
      'nextAllocation',
      'orderCode',
      'product',
      'quantity',
      'state',
      'total',
      'variant',
    ]);
    await expect(reader.order(scope, randomUUID(), confirmed.orderId)).resolves.toBeNull();
    await expect(
      reader.order(
        { ...scope, botInstanceId: randomUUID() as BotInstanceId },
        owner.customerId,
        confirmed.orderId,
      ),
    ).resolves.toBeNull();
    await expect(
      reader.order(world.tenants.HOSTED_2.scope, owner.customerId, confirmed.orderId),
    ).resolves.toBeNull();
    const customer = await container.customers.get(scope, owner.ownerActor, owner.customerId);
    const revealContext = {
      scope,
      botInstanceId: owner.botId as BotInstanceId,
      sessionId: 'synthetic',
      customer,
    };
    const first = await container.digitalInventory.reveal(revealContext, actor, {
      orderId: confirmed.orderId,
      allocationId,
      requestKey: randomUUID(),
    });
    const retry = await container.digitalInventory.reveal(revealContext, actor, {
      orderId: confirmed.orderId,
      allocationId,
      requestKey: randomUUID(),
    });
    expect(first.code.length).toBeGreaterThan(0);
    expect(retry).toEqual(first);
  }, 30_000);

  it('reserves stock only for a same-tenant administrator during the digital Stars pilot', async () => {
    const { actor, container, db, owner, scope, stockId, tenantId, command } =
      await confirmFixture(world);
    const flag = await container.featureFlagResolver.resolve(
      owner.scope,
      VIRTUAL_SERVICES_FLAG.key,
    );
    await container.featureFlags.set(owner.scope, owner.ownerActor, {
      key: VIRTUAL_SERVICES_FLAG.key,
      enabled: true,
      expectedVersion: flag.version,
      idempotencyKey: randomUUID(),
      reason: 'Synthetic digital Stars pilot',
    });
    const settings = { ...digitalStarsSettings, deactivateAfterPayments: 0 };
    await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
      provider: 'TELEGRAM_STARS',
      idempotencyKey: randomUUID(),
      settings: { ...settings, rolloutAudience: 'AUTHORIZED_ADMINS' },
    });
    await expect(
      container.digitalPayments.configure(owner.scope, owner.ownerActor, {
        provider: 'TELEGRAM_STARS',
        idempotencyKey: randomUUID(),
        settings,
      }),
    ).resolves.toEqual({ changed: false });
    expect(
      (
        await db.execute(sql`
      select enabled, rollout_audience from payment_gateway_domain_settings
      where tenant_id = ${tenantId} and provider = 'TELEGRAM_STARS'
    `)
      ).rows,
    ).toEqual([{ enabled: false, rollout_audience: 'AUTHORIZED_ADMINS' }]);
    const confirm = () =>
      container.digitalOrderConfirm.confirm(scope, actor, owner.customerId, command);
    await expect(confirm()).rejects.toMatchObject({ kind: 'CONFLICT' });
    expect(
      (
        await db.execute(sql`
      select state, reserved_order_line_id from dp_inventory_items where id = ${stockId}
    `)
      ).rows,
    ).toEqual([{ state: 'AVAILABLE', reserved_order_line_id: null }]);

    await createAdmin(container, owner.scope, {
      username: 'digital-pilot-buyer',
      roleKeys: ['owner'],
      telegramUserId: TWIN_TELEGRAM_USER_ID,
    });
    const opened = await confirm();
    expect(opened.starsAmount).toBe('15');
    await expect(confirm()).resolves.toEqual(opened);
    expect(
      (
        await db.execute(sql`
      select state, reserved_order_line_id from dp_inventory_items where id = ${stockId}
    `)
      ).rows,
    ).toEqual([{ state: 'RESERVED', reserved_order_line_id: opened.lineId }]);
  }, 30_000);
});
