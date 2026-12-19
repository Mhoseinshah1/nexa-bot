import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  businessDomainSchema,
  businessDomainScopeSchema,
  CHANNEL_PAYMENT_POLICY,
  commercialOrderDomainMatchesPurpose,
  commercialOrderPurposeSchema,
  commercialPaymentPurposeSchema,
  customerWorkspacePaymentSchema,
  DIGITAL_PAYMENT_METHODS,
  digitalVariantStateSchema,
  operationTypeForOrderPurpose,
  orderPurposeCreatesNewService,
  orderPurposeSchema,
  orderPurposeTargetsExistingService,
  PAYMENT_GATEWAY_PROVIDERS,
  PAYMENT_PURPOSES,
  VIRTUAL_SERVICES_FLAG,
} from '@nexa/contracts';
import { orders } from '../../apps/api/src/infrastructure/persistence/schema/orders.js';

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

  it('adds only DIGITAL_PRODUCT to the SQL allowlist and preserves every VPN purpose', () => {
    const purposeCheck = getTableConfig(orders).checks.find(
      ({ name }) => name === 'orders_purpose_check',
    );
    expect(purposeCheck).toBeDefined();
    if (purposeCheck === undefined) throw new Error('orders_purpose_check missing');
    expect(new PgDialect().sqlToQuery(purposeCheck.value).sql).toBe(
      "purpose IN ('NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'TRIAL', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION', 'DIGITAL_PRODUCT')",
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

    expect(CHANNEL_PAYMENT_POLICY.DIGITAL_PURCHASE).toEqual({
      TELEGRAM_BOT: ['TELEGRAM_STARS'],
      TELEGRAM_MINIAPP: ['TELEGRAM_STARS'],
      EXTERNAL_WEB: [],
    });
    expect(VIRTUAL_SERVICES_FLAG).toEqual({ key: 'virtual_services', defaultEnabled: false });
  });
});
