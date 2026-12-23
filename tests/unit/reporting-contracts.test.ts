import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER_ORIGIN,
  LEDGER_REASONS,
  GIFT_CARD_REFERENCE_PREFIX,
  MIGRATION_OPENING_REFERENCE_PREFIX,
  ORDER_ORIGINS,
  SALE_ORDER_ORIGINS,
  orderOriginIsSale,
  orderOriginSchema,
  ORDER_PURPOSES,
  REPORT_FAILED_PAYMENT_STATES,
  PAYMENT_RESOLVED_STATES,
  SALE_ORDER_PURPOSES,
  WALLET_REPORT_GROUP_OF,
  ledgerReasonsIn,
  giftCardReference,
  migrationOpeningReference,
  orderPurposeIsSale,
  reportGranularityFor,
  reportRangeQuerySchema,
} from '@nexa/contracts';

/**
 * The WP12 reporting vocabulary (`docs/wp12-business-analytics-audit.md` §3, §4).
 *
 * Each rule here is one a report query reads, so each has the assertion that would fail
 * if it were quietly changed.
 */
describe('reporting contracts', () => {
  it('counts every commercial purpose as a sale and never a trial', () => {
    expect([...SALE_ORDER_PURPOSES].sort()).toEqual(
      [
        'ADD_DEVICES',
        'ADD_TIME',
        'ADD_TRAFFIC',
        'ADD_TRAFFIC_TIME',
        'CHANGE_LOCATION',
        'CUSTOM_SERVICE',
        'NEW_SERVICE',
        'RENEW',
      ].sort(),
    );
    expect(orderPurposeIsSale('TRIAL')).toBe(false);
    expect(orderPurposeIsSale('WHEEL_PRIZE')).toBe(false);
    for (const purpose of ORDER_PURPOSES)
      expect(typeof orderPurposeIsSale(purpose)).toBe('boolean');
  });

  it('counts only a STANDARD order as a sale, never a legacy adoption (Migration P3)', () => {
    expect([...ORDER_ORIGINS]).toEqual([
      'STANDARD',
      'LEGACY_ADOPTION',
      'LEGACY_HISTORY',
      'SERVICE_ATTACHMENT',
    ]);
    expect(orderOriginIsSale('SERVICE_ATTACHMENT')).toBe(false);
    expect(DEFAULT_ORDER_ORIGIN).toBe('STANDARD');
    expect([...SALE_ORDER_ORIGINS]).toEqual(['STANDARD']);
    expect(orderOriginIsSale('LEGACY_ADOPTION')).toBe(false);
    // A Mirza invoice carried as history is Mirza's sale, never this installation's.
    expect(orderOriginIsSale('LEGACY_HISTORY')).toBe(false);
    expect(orderOriginSchema.safeParse('MIGRATED').success).toBe(false);
  });

  it('classifies every ledger reason into exactly one wallet group, top-ups apart from gifts', () => {
    expect(Object.keys(WALLET_REPORT_GROUP_OF).sort()).toEqual([...LEDGER_REASONS].sort());
    expect([...ledgerReasonsIn('TOPUP')].sort()).toEqual(
      [
        'GATEWAY_LATE_CREDIT',
        'TOPUP_CRYPTO',
        'TOPUP_GATEWAY',
        'TOPUP_RECEIPT',
        'TOPUP_STARS',
      ].sort(),
    );
    // Cashback, gifts and commissions are never a top-up: that is wallet inflow the
    // customer paid for, and the other three are money the business gave away.
    for (const reason of [
      'CASHBACK_TOPUP',
      'REFERRAL_SIGNUP_GIFT',
      'REFERRAL_COMMISSION',
    ] as const) {
      expect(WALLET_REPORT_GROUP_OF[reason]).not.toBe('TOPUP');
    }
    expect(WALLET_REPORT_GROUP_OF.RECEIPT_CREDIT).toBe('RECEIPT_CREDIT');
    expect(WALLET_REPORT_GROUP_OF.PURCHASE).toBe('SPENDING');
  });

  it('files a gift card redemption alone, never as a top-up or a signup gift (R10 D4)', () => {
    // Sold or given away is the owner's open question; its own group reads either way.
    expect(WALLET_REPORT_GROUP_OF.GIFT_CARD_REDEMPTION).toBe('GIFT_CARD');
    expect(ledgerReasonsIn('GIFT_CARD')).toEqual(['GIFT_CARD_REDEMPTION']);
    expect(ledgerReasonsIn('TOPUP')).not.toContain('GIFT_CARD_REDEMPTION');
    expect(GIFT_CARD_REFERENCE_PREFIX).toBe('giftcard:');
    const id = '0190a5b2-7c3d-7e4f-8a1b-2c3d4e5f6a7b';
    expect(giftCardReference(id)).toBe(`giftcard:${id}`);
    for (const bad of ['', 'abc', id.toUpperCase(), `${id} `]) {
      expect(() => giftCardReference(bad)).toThrow();
    }
  });

  it('files a legacy opening balance alone, never as a top-up, a sale, a grant or a gift', () => {
    // Migration P2: an inherited liability. Filed anywhere else it reads as money that
    // arrived (TOPUP), something sold (SPENDING), or an operator's grant (ADMINISTRATIVE).
    expect(WALLET_REPORT_GROUP_OF.MIGRATION_OPENING_BALANCE).toBe('OPENING_BALANCE');
    expect(ledgerReasonsIn('OPENING_BALANCE')).toEqual(['MIGRATION_OPENING_BALANCE']);
    expect(migrationOpeningReference('123456789')).toBe('legacy:opening:123456789');
    expect(MIGRATION_OPENING_REFERENCE_PREFIX).toBe('legacy:opening:');
    for (const bad of ['', '0', '-5', '012', 'abc', '1 2']) {
      expect(() => migrationOpeningReference(bad)).toThrow();
    }
  });

  it('counts only the money-less terminal states as a failed payment', () => {
    expect([...REPORT_FAILED_PAYMENT_STATES].sort()).toEqual([...PAYMENT_RESOLVED_STATES].sort());
    expect(REPORT_FAILED_PAYMENT_STATES as readonly string[]).not.toContain('PENDING');
    expect(REPORT_FAILED_PAYMENT_STATES as readonly string[]).not.toContain('UNKNOWN');
  });

  it('chooses the granularity from the number of local days', () => {
    expect(reportGranularityFor(1)).toBe('HOUR');
    expect(reportGranularityFor(2)).toBe('DAY');
    expect(reportGranularityFor(31)).toBe('DAY');
    expect(reportGranularityFor(32)).toBe('WEEK');
    expect(reportGranularityFor(186)).toBe('WEEK');
    expect(reportGranularityFor(187)).toBe('MONTH');
    expect(reportGranularityFor(366)).toBe('MONTH');
  });

  it('requires from and to exactly when the range is CUSTOM', () => {
    expect(reportRangeQuerySchema.safeParse({ range: 'TODAY' }).success).toBe(true);
    expect(
      reportRangeQuerySchema.safeParse({ range: 'CUSTOM', from: '1405-07-01', to: '1405-07-30' })
        .success,
    ).toBe(true);
    expect(reportRangeQuerySchema.safeParse({ range: 'CUSTOM', from: '1405-07-01' }).success).toBe(
      false,
    );
    expect(
      reportRangeQuerySchema.safeParse({ range: 'TODAY', from: '1405-07-01', to: '1405-07-02' })
        .success,
    ).toBe(false);
    expect(
      reportRangeQuerySchema.safeParse({ range: 'CUSTOM', from: '1405/07/01', to: '1405-07-02' })
        .success,
    ).toBe(false);
    expect(reportRangeQuerySchema.safeParse({ range: 'ALL_TIME' }).success).toBe(false);
  });
});
