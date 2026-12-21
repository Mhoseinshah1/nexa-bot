import { describe, expect, it } from 'vitest';
import {
  DIGITAL_PAYMENT_METHODS,
  SALES_CHANNELS,
  digitalRouteSettingsSchema,
  money,
  type DigitalRouteSettings,
} from '@nexa/contracts';
import { evaluateDigitalRoute } from '../../apps/api/src/modules/commerce/payments/domain/digital-payment-routes';

const enabled: DigitalRouteSettings = {
  enabled: true,
  minAmountMinor: '9007199254740993',
  maxAmountMinor: '9007199254740998',
  boundsCurrency: 'IRT',
  customerFeeBps: 0,
  sortOrder: 10,
  pendingLifetimeMinutes: 45,
  receiptRequired: false,
  activateAfterPayments: 2,
  deactivateAfterPayments: 4,
  activateAfterAccountDays: 3,
};

describe('digital route policy', () => {
  it.each(DIGITAL_PAYMENT_METHODS)(
    '%s keeps capability, activation, policy and late disposition separate',
    (method) => {
      for (const channel of SALES_CHANNELS) {
        const expectedEligibility = method === 'TELEGRAM_STARS' && channel !== 'EXTERNAL_WEB';
        const expectedSupported = method !== 'TONPAYS_V2';
        const capabilityBlockers = expectedSupported ? [] : ['NOT_SUPPORTED'];
        const channelBlockers = expectedEligibility ? [] : ['CHANNEL_POLICY'];
        expect(evaluateDigitalRoute(method, enabled, channel)).toMatchObject({
          supported: expectedSupported,
          enabled: true,
          eligible: expectedEligibility,
          blockers: [...capabilityBlockers, ...channelBlockers],
          latePaymentPolicy: method === 'TELEGRAM_STARS' ? 'NATIVE_REFUND' : 'REVIEW',
        });
        expect(evaluateDigitalRoute(method, null, channel)).toMatchObject({
          supported: expectedSupported,
          enabled: false,
          eligible: false,
          blockers: [...capabilityBlockers, 'DOMAIN_DISABLED', ...channelBlockers],
        });
      }
    },
  );

  it('keeps issued attempts subject to policy and amount rules while the route is off', () => {
    const off = { ...enabled, enabled: false };
    const facts = {
      amount: money(9007199254740993n, 'IRT'),
      confirmedPayments: 2,
      accountAgeDays: 3,
    };
    const issued = { issuedAttempt: true };
    expect(evaluateDigitalRoute('TELEGRAM_STARS', off, 'TELEGRAM_MINIAPP', facts).blockers).toEqual(
      ['DOMAIN_DISABLED'],
    );
    expect(
      evaluateDigitalRoute('TELEGRAM_STARS', off, 'TELEGRAM_MINIAPP', facts, issued),
    ).toMatchObject({
      enabled: false,
      eligible: true,
    });
    expect(
      evaluateDigitalRoute('TELEGRAM_STARS', null, 'TELEGRAM_MINIAPP', facts, issued).blockers,
    ).toEqual(['DOMAIN_DISABLED']);
    expect(
      evaluateDigitalRoute('TELEGRAM_STARS', off, 'EXTERNAL_WEB', facts, issued).blockers,
    ).toEqual(['CHANNEL_POLICY']);
    expect(
      evaluateDigitalRoute(
        'TELEGRAM_STARS',
        off,
        'TELEGRAM_MINIAPP',
        {
          ...facts,
          amount: money(9007199254740992n, 'IRT'),
        },
        issued,
      ).blockers,
    ).toEqual(['AMOUNT_BELOW_MINIMUM']);
  });

  it('checks exact amount and audience boundaries without lossy numbers', () => {
    const base = { confirmedPayments: 2, accountAgeDays: 3 };
    const evaluate = (value: bigint) =>
      evaluateDigitalRoute('TELEGRAM_STARS', enabled, 'TELEGRAM_MINIAPP', {
        ...base,
        amount: money(value, 'IRT'),
      });

    expect(evaluate(9007199254740993n).eligible).toBe(true);
    expect(evaluate(9007199254740998n).eligible).toBe(true);
    expect(evaluate(9007199254740992n).blockers).toEqual(['AMOUNT_BELOW_MINIMUM']);
    expect(evaluate(9007199254740999n).blockers).toEqual(['AMOUNT_ABOVE_MAXIMUM']);
    expect(
      evaluateDigitalRoute('TELEGRAM_STARS', enabled, 'TELEGRAM_BOT', {
        amount: money(9007199254740993n, 'IRR'),
        confirmedPayments: 1,
        accountAgeDays: 2,
      }).blockers,
    ).toEqual(['BOUNDS_CURRENCY', 'PAYMENT_COUNT_BELOW_MINIMUM', 'ACCOUNT_TOO_NEW']);
    expect(
      evaluateDigitalRoute('TELEGRAM_STARS', enabled, 'TELEGRAM_BOT', {
        amount: money(9007199254740993n, 'IRT'),
        confirmedPayments: 4,
        accountAgeDays: 3,
      }).blockers,
    ).toEqual(['PAYMENT_COUNT_AT_MAXIMUM']);
  });

  it('canonicalizes equivalent minor-unit strings before change detection', () => {
    expect(
      digitalRouteSettingsSchema.parse({
        ...enabled,
        minAmountMinor: '09007199254740993',
        maxAmountMinor: '000',
      }),
    ).toMatchObject({ minAmountMinor: '9007199254740993', maxAmountMinor: '0' });
  });

  it('refuses malformed, overflowing and crossed settings and accepts an uncapped maximum', () => {
    expect(
      digitalRouteSettingsSchema.safeParse({ ...enabled, minAmountMinor: 'hello' }).success,
    ).toBe(false);
    expect(
      digitalRouteSettingsSchema.safeParse({ ...enabled, minAmountMinor: '9223372036854775808' })
        .success,
    ).toBe(false);
    expect(digitalRouteSettingsSchema.safeParse({ ...enabled, maxAmountMinor: '4' }).success).toBe(
      false,
    );
    expect(
      digitalRouteSettingsSchema.safeParse({ ...enabled, deactivateAfterPayments: 2 }).success,
    ).toBe(false);
    expect(digitalRouteSettingsSchema.safeParse({ ...enabled, maxAmountMinor: '0' }).success).toBe(
      true,
    );
  });
});
