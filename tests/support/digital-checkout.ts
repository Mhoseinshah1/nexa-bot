import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  VIRTUAL_SERVICES_FLAG,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type DigitalFormField,
} from '@nexa/contracts';
import { expect } from 'vitest';
import { digitalTermsTextHash } from '../../apps/api/src/modules/commerce/digital-orders/application/digital-order-confirm.service';
import {
  TWIN_TELEGRAM_USER_ID,
  webhookHeaders,
  type World,
} from '../integration/isolation-proof/fixtures';

let nextUpdateId = 1_990_001;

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
  deactivateAfterPayments: 0,
  activateAfterAccountDays: 0,
} as const;

async function confirmFixture(
  world: World,
  cost: { readonly amountMinor: bigint; readonly currency: string } | null,
) {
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
          fulfillment_plan, stock_source, publishable, status, cost_amount, cost_currency, created_at)
        values (${tenantId}, ${variant}, ${product}, 'گونه آزمایشی', 1000, 'IRT', 15, 2,
          '{"startsAt":null,"endsAt":null}', '{"perCustomer":2}', ${formId}, 1,
          ${JSON.stringify({ termsFa: terms, warrantyDays: null })}::jsonb, ${JSON.stringify(plan)}::jsonb,
          'INVENTORY', true, 'PUBLISHED', ${cost?.amountMinor ?? null}, ${cost?.currency ?? null}, now())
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
    variant,
  };
}

/**
 * A synthetic published digital variant with one code in stock, a confirmed fixed-Stars order for
 * it, and the Telegram updates that pay for it. Nothing leaves the process: Telegram is the
 * world's recorder.
 */
export async function digitalCheckout(
  world: World,
  cost: Parameters<typeof confirmFixture>[1] = null,
) {
  const f = await confirmFixture(world, cost);
  const { container, owner } = f;
  await container.digitalPayments.configure(owner.scope, owner.ownerActor, {
    provider: 'TELEGRAM_STARS',
    idempotencyKey: randomUUID(),
    settings: digitalStarsSettings,
  });
  const flag = await container.featureFlagResolver.resolve(owner.scope, VIRTUAL_SERVICES_FLAG.key);
  if (!flag.enabled) {
    await container.featureFlags.set(owner.scope, owner.ownerActor, {
      key: VIRTUAL_SERVICES_FLAG.key,
      enabled: true,
      expectedVersion: flag.version,
      idempotencyKey: randomUUID(),
      reason: 'synthetic digital checkout',
    });
  }
  const confirmed = await container.digitalOrderConfirm.confirm(
    f.scope,
    f.actor,
    owner.customerId,
    f.command,
  );
  const [invoice] = (
    await f.db.execute(
      sql`select provider_order_id from gateway_invoices where payment_id = ${confirmed.paymentId}`,
    )
  ).rows;
  const payload = String(invoice?.['provider_order_id']);
  const from = { id: Number(TWIN_TELEGRAM_USER_ID), is_bot: false, first_name: 'Synthetic' };
  const total = Number(confirmed.starsAmount);
  const hook = (update: Record<string, unknown>) =>
    world.inject({
      method: 'POST',
      url: `/telegram/webhook/${owner.botId}`,
      headers: webhookHeaders,
      payload: { update_id: (nextUpdateId += 1), ...update },
    });

  return {
    ...f,
    confirmed,
    payload,
    /** The worker sends the invoice; Telegram accepts it. */
    async send() {
      world.telegram.failNext('sendInvoice', { kind: 'ok_without_applying' });
      await container.gatewayPayments.runOnce(owner.scope);
    },
    /** Telegram asks whether it may charge. Answers what NEXA said. */
    async preCheckout(): Promise<boolean> {
      world.telegram.failNext('answerPreCheckoutQuery', { kind: 'ok_without_applying' });
      await hook({
        pre_checkout_query: {
          id: randomUUID(),
          from,
          currency: 'XTR',
          total_amount: total,
          invoice_payload: payload,
        },
      });
      const answer = world.telegram.calls
        .filter((call) => call.method === 'answerPreCheckoutQuery')
        .at(-1);
      return answer?.body['ok'] === true;
    },
    /** `successful_payment`, dated `at` (null: Telegram's date is absent). */
    async charge(at: Date | null, chargeId: string = randomUUID()) {
      const answered = await hook({
        message: {
          message_id: nextUpdateId,
          ...(at === null ? {} : { date: Math.floor(at.getTime() / 1000) }),
          chat: { id: from.id, type: 'private' },
          from,
          successful_payment: {
            currency: 'XTR',
            total_amount: total,
            invoice_payload: payload,
            telegram_payment_charge_id: chargeId,
            provider_payment_charge_id: '',
          },
        },
      });
      expect(answered.statusCode).toBeLessThan(300);
      return chargeId;
    },
    async state() {
      const [row] = (
        await f.db.execute(sql`
          select o.state as "order", p.state as payment, f.state as fulfillment, s.state as stock,
            g.provider_charge_at as charge_at, g.provider_charge_id as charge_id, g.outcome,
            p.resolution_note as note, p.resolved_by_admin_id as resolver
          from orders o
          join payments p on p.order_id = o.id and p.tenant_id = o.tenant_id
          join gateway_invoices g on g.payment_id = p.id and g.tenant_id = p.tenant_id
          left join dp_order_fulfillments f on f.order_id = o.id and f.tenant_id = o.tenant_id
          join dp_inventory_items s on s.id = ${f.stockId}
          where o.tenant_id = ${f.tenantId} and o.id = ${confirmed.orderId}
        `)
      ).rows;
      return row as Record<string, unknown>;
    },
    async count(query: ReturnType<typeof sql>) {
      return Number((await f.db.execute(query)).rows[0]?.['n']);
    },
  };
}
