import { readFileSync } from 'node:fs';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  businessDomainSchema,
  businessDomainScopeSchema,
  DIGITAL_ADAPTER_CAPABILITIES,
  DIGITAL_PAYMENT_POLICY_VERSION,
  commercialOrderDomainMatchesPurpose,
  commercialOrderPurposeSchema,
  commercialPaymentPurposeSchema,
  customerWorkspacePaymentSchema,
  DIGITAL_PAYMENT_METHODS,
  digitalMethodPermittedOn,
  digitalVariantStateSchema,
  operationTypeForOrderPurpose,
  orderPurposeCreatesNewService,
  orderPurposeSchema,
  orderPurposeTargetsExistingService,
  PAYMENT_GATEWAY_PROVIDERS,
  PAYMENT_PURPOSES,
  SALES_CHANNELS,
  VIRTUAL_SERVICES_FLAG,
} from '@nexa/contracts';
import { orders } from '../../apps/api/src/infrastructure/persistence/schema/orders.js';

function orderCheckSql(name: string): string {
  const check = getTableConfig(orders).checks.find((candidate) => candidate.name === name);
  if (check === undefined) throw new Error(`Missing order constraint ${name}`);
  return new PgDialect().sqlToQuery(check.value).sql;
}

describe('Virtual Services contracts', () => {
  it('recognizes the digital order on reads without accepting it as a VPN write or operation', () => {
    expect(businessDomainSchema.parse('DIGITAL')).toBe('DIGITAL');
    expect(businessDomainSchema.safeParse('ALL').success).toBe(false);
    expect(businessDomainScopeSchema.parse('ALL')).toBe('ALL');
    expect(commercialOrderPurposeSchema.parse('DIGITAL_PRODUCT')).toBe('DIGITAL_PRODUCT');
    expect(orderPurposeSchema.safeParse('DIGITAL_PRODUCT').success).toBe(false);
    expect(orderPurposeCreatesNewService('DIGITAL_PRODUCT')).toBe(false);
    expect(orderPurposeTargetsExistingService('DIGITAL_PRODUCT')).toBe(false);
    expect(operationTypeForOrderPurpose('DIGITAL_PRODUCT')).toBeNull();
    expect(commercialOrderDomainMatchesPurpose({ purpose: 'NEW_SERVICE' })).toBe(true);
    expect(commercialOrderDomainMatchesPurpose({ purpose: 'DIGITAL_PRODUCT' })).toBe(false);
    expect(
      commercialOrderDomainMatchesPurpose({
        businessDomain: 'DIGITAL',
        purpose: 'DIGITAL_PRODUCT',
      }),
    ).toBe(true);
    expect(
      commercialOrderDomainMatchesPurpose({ businessDomain: 'DIGITAL', purpose: 'NEW_SERVICE' }),
    ).toBe(false);

    expect(orderPurposeSchema.parse('NEW_SERVICE')).toBe('NEW_SERVICE');
    expect(orderPurposeCreatesNewService('NEW_SERVICE')).toBe(true);
    expect(operationTypeForOrderPurpose('RENEW')).toBe('RENEW');
  });

  it('preserves the accepted R1 order allowlist and adds WHEEL_PRIZE and ADD_TRAFFIC_TIME to the current SQL', () => {
    const r1 = readFileSync('apps/api/drizzle/0415_r1_digital_products_schema.sql', 'utf8');
    const original =
      "purpose IN ('NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'TRIAL', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION', 'DIGITAL_PRODUCT')";
    expect(r1).toContain(`ADD CONSTRAINT "orders_purpose_check" CHECK (${original}) NOT VALID;`);
    expect(orderCheckSql('orders_purpose_check')).toBe(
      original
        .replace("'TRIAL'", "'TRIAL', 'WHEEL_PRIZE'")
        .replace("'DIGITAL_PRODUCT'", "'ADD_TRAFFIC_TIME', 'DIGITAL_PRODUCT'"),
    );
  });

  it('recognizes wheel plan awards as zero-price VPN service creation orders', () => {
    expect(orderPurposeSchema.parse('WHEEL_PRIZE')).toBe('WHEEL_PRIZE');
    expect(
      commercialOrderDomainMatchesPurpose({ businessDomain: 'VPN', purpose: 'WHEEL_PRIZE' }),
    ).toBe(true);
    expect(
      commercialOrderDomainMatchesPurpose({ businessDomain: 'DIGITAL', purpose: 'WHEEL_PRIZE' }),
    ).toBe(false);
    expect(orderPurposeCreatesNewService('WHEEL_PRIZE')).toBe(true);
    expect(orderPurposeTargetsExistingService('WHEEL_PRIZE')).toBe(false);
    expect(orderCheckSql('orders_wheel_prize_is_free_check')).toBe(
      "purpose <> 'WHEEL_PRIZE' OR total_amount = 0",
    );
  });

  it('accepts only the persisted digital variant states', () => {
    expect(digitalVariantStateSchema.options).toEqual([
      'DRAFT',
      'PUBLISHED',
      'UNPUBLISHED',
      'ARCHIVED',
    ]);
    expect(digitalVariantStateSchema.safeParse('ACTIVE').success).toBe(false);
  });

  it('keeps VPN payment purposes and separates architectural support from channel eligibility', () => {
    expect(PAYMENT_PURPOSES).toEqual(['SERVICE_PURCHASE', 'WALLET_TOPUP']);
    expect(commercialPaymentPurposeSchema.parse('DIGITAL_PURCHASE')).toBe('DIGITAL_PURCHASE');
    expect(DIGITAL_PAYMENT_METHODS).toEqual([...PAYMENT_GATEWAY_PROVIDERS, 'WALLET']);
    const legacyPayment = {
      id: 'existing-payment',
      reference: 'test-reference',
      method: 'GATEWAY',
      state: 'CONFIRMED',
      amount: '1000',
      currency: 'IRT',
      createdAt: '2026-12-15T00:00:00Z',
    };
    expect(customerWorkspacePaymentSchema.parse(legacyPayment).businessDomain).toBeUndefined();
    const digitalPayment = { ...legacyPayment, businessDomain: 'DIGITAL' };
    expect(customerWorkspacePaymentSchema.parse(digitalPayment).businessDomain).toBe('DIGITAL');

    // Every method has a checkout; where it may be offered is the platform's rule, apart from it.
    for (const method of DIGITAL_PAYMENT_METHODS) {
      const stars = method === 'TELEGRAM_STARS';
      expect(DIGITAL_ADAPTER_CAPABILITIES[method].checkout === 'STARS').toBe(stars);
      expect(
        SALES_CHANNELS.filter((channel) => digitalMethodPermittedOn(method, channel)),
        method,
      ).toEqual(stars ? ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'] : ['EXTERNAL_WEB']);
    }
    // Invoices already in the database carry it.
    expect(DIGITAL_PAYMENT_POLICY_VERSION).toBe(1);
    expect(VIRTUAL_SERVICES_FLAG).toEqual({ key: 'virtual_services', defaultEnabled: false });
  });
});
