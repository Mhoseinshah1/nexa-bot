import { describe, expect, it } from 'vitest';
import {
  DIGITAL_PAYMENT_METHODS,
  SALES_CHANNELS,
  digitalRouteSettingsSchema,
  money,
  type DigitalRouteSettings,
} from '@nexa/contracts';
import {
  digitalRouteBlockers,
  digitalRouteStatus,
} from '../../apps/api/src/modules/commerce/payments/domain/digital-payment-routes';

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

describe('digital payment routes', () => {
  const facts = {
    amount: money(9007199254740993n, 'IRT'),
    confirmedPayments: 2,
    accountAgeDays: 3,
  };

  it.each(DIGITAL_PAYMENT_METHODS)(
    '%s is on only when the owner enabled it and its checkout exists',
    (method) => {
      const built = method === 'TELEGRAM_STARS';
      expect(digitalRouteStatus(method, enabled)).toMatchObject({
        channels: built ? ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'] : [],
        enabled: built,
        needsCorrection: false,
        latePaymentPolicy: built ? 'NATIVE_REFUND' : 'REVIEW',
      });
      expect(digitalRouteStatus(method, { ...enabled, enabled: false }).enabled).toBe(false);
      expect(digitalRouteStatus(method, null)).toMatchObject({ enabled: false, settings: null });
      for (const channel of SALES_CHANNELS) {
        const works = built && channel !== 'EXTERNAL_WEB';
        expect(digitalRouteBlockers(method, enabled, channel, facts)).toEqual(
          works ? [] : ['NOT_SUPPORTED'],
        );
        expect(digitalRouteBlockers(method, null, channel, facts)).toContain('DOMAIN_DISABLED');
      }
    },
  );

  it.each([{ customerFeeBps: 25 }, { receiptRequired: true }])(
    'never calls Stars enabled with a setting its checkout cannot honour: %o',
    (unsupported) => {
      const settings = { ...enabled, ...unsupported };
      expect(digitalRouteStatus('TELEGRAM_STARS', settings)).toMatchObject({
        enabled: false,
        needsCorrection: true,
      });
      expect(digitalRouteBlockers('TELEGRAM_STARS', settings, 'TELEGRAM_BOT', facts)).toEqual([
        'SETTINGS_UNSUPPORTED',
      ]);
    },
  );

  it('keeps issued attempts subject to support and amount rules while the route is off', () => {
    const off = { ...enabled, enabled: false };
    const issued = { issuedAttempt: true };
    const blockers = (
      settings: DigitalRouteSettings | null,
      channel: (typeof SALES_CHANNELS)[number],
      options?: { issuedAttempt: boolean },
      amount = facts.amount,
    ) => digitalRouteBlockers('TELEGRAM_STARS', settings, channel, { ...facts, amount }, options);
    expect(blockers(off, 'TELEGRAM_MINIAPP')).toEqual(['DOMAIN_DISABLED']);
    expect(blockers(off, 'TELEGRAM_MINIAPP', issued)).toEqual([]);
    expect(blockers(null, 'TELEGRAM_MINIAPP', issued)).toEqual(['DOMAIN_DISABLED']);
    expect(blockers(off, 'EXTERNAL_WEB', issued)).toEqual(['NOT_SUPPORTED']);
    expect(blockers(off, 'TELEGRAM_MINIAPP', issued, money(9007199254740992n, 'IRT'))).toEqual([
      'AMOUNT_BELOW_MINIMUM',
    ]);
  });

  it('checks exact amount and audience boundaries without lossy numbers', () => {
    const base = { confirmedPayments: 2, accountAgeDays: 3 };
    const evaluate = (value: bigint) =>
      digitalRouteBlockers('TELEGRAM_STARS', enabled, 'TELEGRAM_MINIAPP', {
        ...base,
        amount: money(value, 'IRT'),
      });

    expect(evaluate(9007199254740993n)).toEqual([]);
    expect(evaluate(9007199254740998n)).toEqual([]);
    expect(evaluate(9007199254740992n)).toEqual(['AMOUNT_BELOW_MINIMUM']);
    expect(evaluate(9007199254740999n)).toEqual(['AMOUNT_ABOVE_MAXIMUM']);
    expect(
      digitalRouteBlockers('TELEGRAM_STARS', enabled, 'TELEGRAM_BOT', {
        amount: money(9007199254740993n, 'IRR'),
        confirmedPayments: 1,
        accountAgeDays: 2,
      }),
    ).toEqual(['BOUNDS_CURRENCY', 'PAYMENT_COUNT_BELOW_MINIMUM', 'ACCOUNT_TOO_NEW']);
    expect(
      digitalRouteBlockers('TELEGRAM_STARS', enabled, 'TELEGRAM_BOT', {
        amount: money(9007199254740993n, 'IRT'),
        confirmedPayments: 4,
        accountAgeDays: 3,
      }),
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
