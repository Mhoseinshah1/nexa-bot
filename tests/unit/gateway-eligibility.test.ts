import { describe, expect, it } from 'vitest';
import {
  MAX_MONEY_AMOUNT_MINOR,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PARITY_DEFERRALS,
  PAYMENT_GATEWAY_PROVIDERS,
  PROVIDER_REVIEW_GATEWAY_PROVIDERS,
  paymentGatewayConfigSchema,
  type PaymentGatewayEligibility,
} from '@nexa/contracts';
import {
  accountAgeInDays,
  evaluateGatewayEligibility,
  phoneRuleRefuses,
  phoneStandingOf,
} from '../../apps/api/src/modules/commerce/payments/domain/gateway-eligibility.js';

/** Every condition off, so each case below turns on exactly the one it is about. */
const OFF: PaymentGatewayEligibility = {
  activateAfterPayments: 0,
  deactivateAfterPayments: 0,
  activateAfterAccountDays: 0,
};

describe('gateway eligibility', () => {
  it('offers a route with every condition switched off', () => {
    expect(
      evaluateGatewayEligibility('ACTIVE', OFF, { confirmedPayments: 0, accountAgeDays: 0 }),
    ).toEqual({ eligible: true });
  });

  it('reports DISABLED before any fact about the customer', () => {
    /*
     * The ordering is the rule, not an accident: this customer fails the age bound too,
     * and an operator told `ACCOUNT_TOO_NEW` for a route they themselves switched off
     * goes looking at the wrong screen.
     */
    expect(
      evaluateGatewayEligibility(
        'DISABLED',
        { ...OFF, activateAfterAccountDays: 30 },
        { confirmedPayments: 0, accountAgeDays: 1 },
      ),
    ).toEqual({ eligible: false, reason: 'DISABLED' });
  });

  it('requires an explicitly authorized pilot buyer and still applies the existing thresholds', () => {
    const pilot = { ...OFF, rolloutAudience: 'AUTHORIZED_ADMINS' } as const;
    const buyer = { confirmedPayments: 1, accountAgeDays: 30 };
    const administrator = { ...buyer, authorizedPilotAdmin: true };
    expect(evaluateGatewayEligibility('ACTIVE', pilot, buyer)).toEqual({
      eligible: false,
      reason: 'PILOT_RESTRICTED',
    });
    expect(evaluateGatewayEligibility('ACTIVE', pilot, administrator)).toEqual({ eligible: true });
    expect(
      evaluateGatewayEligibility('ACTIVE', { ...pilot, activateAfterPayments: 2 }, administrator),
    ).toEqual({ eligible: false, reason: 'TOO_FEW_PAYMENTS' });
    expect(evaluateGatewayEligibility('DISABLED', pilot, administrator)).toEqual({
      eligible: false,
      reason: 'DISABLED',
    });
  });

  it('treats the show-after threshold as satisfied AT the threshold', () => {
    const eligibility = { ...OFF, activateAfterPayments: 3 };
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 2,
        accountAgeDays: 0,
      }),
    ).toEqual({ eligible: false, reason: 'TOO_FEW_PAYMENTS' });
    // "After 3 payments" is satisfied by the third, not the fourth.
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 3,
        accountAgeDays: 0,
      }),
    ).toEqual({ eligible: true });
  });

  it('hides the route AT the hide-after threshold', () => {
    const eligibility = { ...OFF, deactivateAfterPayments: 10 };
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 9,
        accountAgeDays: 0,
      }),
    ).toEqual({ eligible: true });
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 10,
        accountAgeDays: 0,
      }),
    ).toEqual({ eligible: false, reason: 'TOO_MANY_PAYMENTS' });
  });

  it('reads a zero hide-after count as OFF, not as "everybody is past it"', () => {
    /*
     * The one place `WEB-BR-014`'s "0 disables the condition" is load-bearing rather
     * than tidy. Read as a bound, `deactivateAfterPayments: 0` would hide the route
     * from every customer alive — including the ones who have paid nothing — which is
     * the default row a migration writes.
     */
    expect(
      evaluateGatewayEligibility(
        'ACTIVE',
        { ...OFF, deactivateAfterPayments: 0 },
        { confirmedPayments: 0, accountAgeDays: 0 },
      ),
    ).toEqual({ eligible: true });
  });

  it('refuses an account younger than the age bound, and admits it at the bound', () => {
    const eligibility = { ...OFF, activateAfterAccountDays: 7 };
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 0,
        accountAgeDays: 6,
      }),
    ).toEqual({ eligible: false, reason: 'ACCOUNT_TOO_NEW' });
    expect(
      evaluateGatewayEligibility('ACTIVE', eligibility, {
        confirmedPayments: 0,
        accountAgeDays: 7,
      }),
    ).toEqual({ eligible: true });
  });

  it('names the payment bound before the age bound when both refuse', () => {
    expect(
      evaluateGatewayEligibility(
        'ACTIVE',
        { activateAfterPayments: 2, deactivateAfterPayments: 0, activateAfterAccountDays: 30 },
        { confirmedPayments: 0, accountAgeDays: 1 },
      ),
    ).toEqual({ eligible: false, reason: 'TOO_FEW_PAYMENTS' });
  });

  it('keeps the existing customer thresholds limited to payment count and account age', () => {
    /*
     * `FBR-011`'s negative, asserted rather than trusted to review: the legacy gateway
     * gating keys off payment count and days since joining and NEVER off the customer's
     * tier, even though product visibility, discount codes and cashback-on-topup all do.
     * A tier arriving here later would be inventing a rule the evidence contradicts —
     * and the tier is Phase 7 besides.
     */
    expect(Object.keys(OFF).sort()).toEqual([
      'activateAfterAccountDays',
      'activateAfterPayments',
      'deactivateAfterPayments',
    ]);
  });
});

/**
 * R11 B7 / NEXA v095 PR-4 C/D: the verified-phone rule. ONE predicate (`phoneRuleRefuses`), the
 * money gate asked where a payment would be opened; the evaluator no longer applies it (a route
 * with the rule is SHOWN to everybody). Independent of `phone_verification`; an exemption wins.
 */
describe('the verified-phone rule (NEXA v095 PR-4 C/D)', () => {
  const PHONE: PaymentGatewayEligibility = { ...OFF, requiresVerifiedPhone: true };
  const audience = (phone?: 'EXEMPT' | 'VERIFIED' | 'UNVERIFIED') => ({
    confirmedPayments: 0,
    accountAgeDays: 0,
    ...(phone === undefined ? {} : { phone }),
  });

  it('gates an UNVERIFIED customer on a route with the rule — and only them', () => {
    expect(phoneRuleRefuses(PHONE, 'UNVERIFIED')).toBe(true);
    expect(phoneRuleRefuses(PHONE, 'VERIFIED')).toBe(false);
    expect(phoneRuleRefuses(PHONE, 'EXEMPT')).toBe(false);
    expect(phoneRuleRefuses(PHONE, undefined)).toBe(false);
  });

  it('gates nobody on a route without the rule', () => {
    for (const phone of ['UNVERIFIED', 'VERIFIED', 'EXEMPT', undefined] as const) {
      expect(phoneRuleRefuses(OFF, phone)).toBe(false);
    }
  });

  it('SHOWS the route to everybody: the evaluator does not apply the phone rule', () => {
    for (const phone of ['UNVERIFIED', 'VERIFIED', 'EXEMPT', undefined] as const) {
      expect(evaluateGatewayEligibility('ACTIVE', PHONE, audience(phone))).toEqual({
        eligible: true,
      });
    }
  });

  it('reads the customer row alone — an exemption wins, the bot-wide flag plays no part', () => {
    expect(phoneStandingOf(false, false)).toBe('UNVERIFIED');
    expect(phoneStandingOf(true, false)).toBe('VERIFIED');
    expect(phoneStandingOf(false, true)).toBe('EXEMPT');
    expect(phoneStandingOf(true, true)).toBe('EXEMPT');
  });

  it('keeps the operator’s own thresholds as eligibility reasons', () => {
    expect(
      evaluateGatewayEligibility(
        'ACTIVE',
        { ...PHONE, activateAfterAccountDays: 7 },
        { confirmedPayments: 0, accountAgeDays: 1, phone: 'UNVERIFIED' },
      ),
    ).toEqual({ eligible: false, reason: 'ACCOUNT_TOO_NEW' });
  });
});

describe('account age', () => {
  const now = new Date('2026-09-17T12:00:00.000Z');

  it('floors partial days rather than rounding them up', () => {
    // Six days and twenty-three hours is not seven days.
    expect(accountAgeInDays(new Date('2026-09-10T13:00:00.000Z'), now)).toBe(6);
    expect(accountAgeInDays(new Date('2026-09-10T12:00:00.000Z'), now)).toBe(7);
  });

  it('clamps a first-seen timestamp in the future to zero', () => {
    /*
     * A negative age would make `activateAfterAccountDays` compare against a number
     * below every threshold — which is the SAFE direction — but a negative day count
     * is also a clock disagreement being reported as a fact, and the floor says so.
     */
    expect(accountAgeInDays(new Date('2026-09-18T12:00:00.000Z'), now)).toBe(0);
  });

  it('counts elapsed time, not calendar days in any timezone', () => {
    /*
     * Two customers first seen an hour apart across local midnight have the same age
     * here. A calendar-day count needs a timezone, and the tenant's display timezone is
     * a presentation setting — deriving payment eligibility from it would make the same
     * customer eligible or not depending on a field nobody associates with payments.
     */
    expect(accountAgeInDays(new Date('2026-09-16T23:30:00.000Z'), now)).toBe(0);
    expect(accountAgeInDays(new Date('2026-09-16T11:30:00.000Z'), now)).toBe(1);
  });
});

describe('the provider catalogue', () => {
  it('publishes only routes this release can operate', () => {
    /*
     * The rule `PAYMENT_METHODS` states, asserted where it can actually be broken: what
     * a product publishes is how it tells an operator what it can do, and the legacy
     * system's eleven gateways (`FBR-004`) are nine third parties this codebase has no
     * adapter for. A member added here without one is an operator switching on a route
     * that silently cannot take money.
     */
    // WP11A added TonPays WITH its adapter (`TonPaysAdapter`), and Package A added Telegram
    // Stars with its own (`TelegramStarsAdapter`), and TonPays Telegram its own
    // (`TonPaysTelegramAdapter`, `docs/tonpays-telegram-gateway-audit.md`), and NOWPayments its
    // own (`NowPaymentsAdapter`, `docs/nowpayments-gateway-audit.md`), and CentralPay its own
    // (`CentralPayAdapter`, `docs/centralpay-gateway-audit.md`), and TetraPay its own
    // (`TetraPayAdapter`, `docs/tetrapay-gateway-audit.md`), and Rialit its own
    // (`RialitAdapter`, `docs/rialit-gateway-audit.md`), and the custom gateway its own
    // (`CustomGatewayAdapter`, `docs/protocols/custom-gateway.md`) — ONE code-backed protocol a
    // bridge speaks, never an operator-defined provider; that is what this pins.
    expect([...PAYMENT_GATEWAY_PROVIDERS]).toEqual([
      'MANUAL_TRANSFER',
      'TONPAYS',
      'TELEGRAM_STARS',
      'TONPAYS_TELEGRAM',
      'TONPAYS_V2',
      'NOWPAYMENTS',
      'CENTRALPAY',
      'TETRAPAY',
      'RIALIT',
      'CUSTOM',
    ]);
  });

  it('declares how each route settles and whether it holds credentials', () => {
    for (const provider of PAYMENT_GATEWAY_PROVIDERS) {
      const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[provider];
      expect(descriptor.provider).toBe(provider);
    }
    /*
     * Only TonPays requires credentials, and it arrived with the storage for them
     * (`payment_gateway_credentials`, WP11A). The assertion is what makes adding another
     * deliberate: a route that needs a secret has to arrive with the storage for it.
     */
    expect(PAYMENT_GATEWAY_DESCRIPTORS.MANUAL_TRANSFER).toMatchObject({
      settlesVia: 'MANUAL_TRANSFER',
      requiresCredentials: false,
    });
    expect(PAYMENT_GATEWAY_DESCRIPTORS.TONPAYS).toMatchObject({
      settlesVia: 'GATEWAY',
      requiresCredentials: true,
    });
  });
});

describe('the invoice-form descriptor fields (TonPays Telegram, audit §5.3)', () => {
  it('pins how each route is paid, bound and reviewed, so the existing routes keep their behaviour exactly', () => {
    const table = Object.fromEntries(
      PAYMENT_GATEWAY_PROVIDERS.map((provider) => {
        const d = PAYMENT_GATEWAY_DESCRIPTORS[provider];
        return [
          provider,
          [
            d.invoiceForm,
            d.boundToBot,
            d.requiresBuyerChatId,
            d.providerReview,
            d.invoiceCredential,
            d.webhookSecret,
            d.verifyKey,
            d.browserReturn,
            d.numericIdentity,
            d.webhookSecretOptional,
            d.returnToBot,
          ],
        ];
      }),
    );
    expect(table).toEqual({
      MANUAL_TRANSFER: [
        'NONE',
        false,
        false,
        false,
        'NONE',
        false,
        false,
        false,
        false,
        false,
        false,
      ],
      // TonPays (R7): both routes take an OPTIONAL signed webhook secret, like TetraPay.
      TONPAYS: ['LINK', false, false, false, 'GATEWAY_KEY', true, false, false, false, true, false],
      TELEGRAM_STARS: [
        'BOT_INVOICE',
        true,
        false,
        false,
        'BOT_TOKEN',
        false,
        false,
        false,
        false,
        false,
        false,
      ],
      TONPAYS_TELEGRAM: [
        'CARD_TRANSFER',
        true,
        true,
        true,
        'GATEWAY_KEY',
        true,
        false,
        false,
        false,
        true,
        false,
      ],
      TONPAYS_V2: [
        'LINK',
        false,
        false,
        true,
        'GATEWAY_KEY',
        true,
        false,
        false,
        true,
        false,
        false,
      ],
      // NOWPayments: a link, its coins-on-chain review, and the only signed webhook.
      NOWPAYMENTS: [
        'LINK',
        false,
        false,
        true,
        'GATEWAY_KEY',
        true,
        false,
        false,
        false,
        false,
        false,
      ],
      // CentralPay: a link, a separate verify key, a browser return and integer identities.
      CENTRALPAY: [
        'LINK',
        false,
        false,
        false,
        'GATEWAY_KEY',
        false,
        true,
        true,
        true,
        false,
        false,
      ],
      // TetraPay: a link, an OPTIONAL signed webhook secret, and a return to the bot's t.me link.
      TETRAPAY: ['LINK', false, false, false, 'GATEWAY_KEY', true, false, false, false, true, true],
      // Rialit: a link, the payer's Telegram id REQUIRED (`payer_id`), and an unsigned webhook.
      RIALIT: ['LINK', false, true, false, 'GATEWAY_KEY', false, false, false, false, false, false],
      // Custom (R10 C1): a link, an opaque per-customer number, and NO second secret (below).
      CUSTOM: ['LINK', false, false, false, 'GATEWAY_KEY', false, false, false, true, false, false],
    });
    /*
     * The custom bridge supplies its endpoint and uses its API key for webhooks.
     * TonPays V2 also lets inquiry recover by Nexa's order id, with separate webhook credentials.
     */
    for (const provider of PAYMENT_GATEWAY_PROVIDERS) {
      const d = PAYMENT_GATEWAY_DESCRIPTORS[provider];
      const custom = provider === 'CUSTOM';
      expect([d.operatorEndpoint, d.inquiresByOrderId, d.webhookSignedByCredential]).toEqual([
        custom,
        custom || provider === 'TONPAYS_V2',
        custom,
      ]);
    }
    // Only the routes that review may carry the review columns: the list generates the CHECK.
    expect([...PROVIDER_REVIEW_GATEWAY_PROVIDERS]).toEqual([
      'TONPAYS_TELEGRAM',
      'TONPAYS_V2',
      'NOWPAYMENTS',
    ]);
    // Its own key, through the same credential store, never the website route's.
    expect(PAYMENT_GATEWAY_DESCRIPTORS.TONPAYS_TELEGRAM).toMatchObject({
      settlesVia: 'GATEWAY',
      requiresCredentials: true,
      approval: 'INQUIRY',
    });
  });
});

describe('the gateway configuration schema', () => {
  const base = {
    displayName: 'کارت به کارت',
    instructions: null,
    minAmountMinor: 0n,
    maxAmountMinor: 0n,
    eligibility: OFF,
    sortOrder: 0,
    topupCashbackPercent: 0,
  };

  it('bounds the top-up gift to a whole percentage from 0 to 100 (D5)', () => {
    for (const ok of [0, 10, 100]) {
      expect(
        paymentGatewayConfigSchema.safeParse({ ...base, topupCashbackPercent: ok }).success,
      ).toBe(true);
    }
    for (const bad of [-1, 101, 2.5]) {
      expect(
        paymentGatewayConfigSchema.safeParse({ ...base, topupCashbackPercent: bad }).success,
      ).toBe(false);
    }
    // Required, not defaulted: the form submits what it rendered, the rule for every field.
    const { topupCashbackPercent: _omitted, ...without } = base;
    void _omitted;
    expect(paymentGatewayConfigSchema.safeParse(without).success).toBe(false);
  });

  it('refuses a maximum below the minimum', () => {
    const parsed = paymentGatewayConfigSchema.safeParse({
      ...base,
      minAmountMinor: 500_000n,
      maxAmountMinor: 100_000n,
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a bound the payments table cannot hold, before the database has to', () => {
    /*
     * Both columns are `bigint`. The wire schema admits nineteen digits, which is one
     * digit wider than the column's ceiling, so `9999999999999999999` used to pass every
     * parse and fail inside the UPDATE as a range error the operator met as a 500.
     * `MAX_MONEY_AMOUNT_MINOR` is that ceiling written down; the value at it is a valid
     * bound and the value one above it is not.
     */
    for (const field of ['minAmountMinor', 'maxAmountMinor'] as const) {
      const at = paymentGatewayConfigSchema.safeParse({ ...base, [field]: MAX_MONEY_AMOUNT_MINOR });
      expect(at.success, `${field} at the ceiling`).toBe(true);
      const over = paymentGatewayConfigSchema.safeParse({
        ...base,
        [field]: MAX_MONEY_AMOUNT_MINOR + 1n,
      });
      expect(over.success, `${field} one above the ceiling`).toBe(false);
    }
  });

  it('admits a zero maximum as unbounded above', () => {
    const parsed = paymentGatewayConfigSchema.safeParse({
      ...base,
      minAmountMinor: 500_000n,
      maxAmountMinor: 0n,
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses payment bounds that cross, rather than resolving them', () => {
    /*
     * `FBR-008` could not establish what a legacy installation does when limits
     * conflict — reading it off a screen would have meant writing a value to a
     * production gateway. This product refuses the configuration at the boundary
     * instead, which needs no evidence: the operator is told while they can still fix it.
     */
    const crossed = paymentGatewayConfigSchema.safeParse({
      ...base,
      eligibility: { ...OFF, activateAfterPayments: 5, deactivateAfterPayments: 5 },
    });
    expect(crossed.success).toBe(false);

    const ordered = paymentGatewayConfigSchema.safeParse({
      ...base,
      eligibility: { ...OFF, activateAfterPayments: 5, deactivateAfterPayments: 6 },
    });
    expect(ordered.success).toBe(true);
  });

  it('stores an instruction raw, and an emptied field as no instruction at all', () => {
    const cleared = paymentGatewayConfigSchema.parse({ ...base, instructions: '   ' });
    expect(cleared.instructions).toBeNull();

    const body = 'به شمارهٔ کارت زیر واریز کنید.\nسپس رسید را بفرستید.';
    const kept = paymentGatewayConfigSchema.parse({ ...base, instructions: body });
    // Raw, newline and all. Nothing in this codebase persists a rendered string.
    expect(kept.instructions).toBe(body);
  });
});

describe('the parity field this release does not store', () => {
  const base = {
    displayName: null,
    instructions: null,
    minAmountMinor: 0n,
    maxAmountMinor: 0n,
    eligibility: OFF,
    sortOrder: 0,
    topupCashbackPercent: 0,
  };

  it('names it, so nobody has to go looking — the cashback percent is built now (D5)', () => {
    expect([...PAYMENT_GATEWAY_PARITY_DEFERRALS]).toEqual(['BUTTON_COLOUR']);
  });

  it('keeps a button colour OUT of the configuration, and the gift under its own name', () => {
    /*
     * The assertion that makes adding a colour deliberate rather than incidental: a
     * stored colour nothing renders is configuration an operator would believe and
     * nothing honours. The legacy `cashbackPercent` spelling is not an alias either —
     * the gift is `topupCashbackPercent`, snapshotted onto each top-up (D5).
     *
     * `z.object` strips unknown keys rather than refusing them, so this checks the
     * OUTPUT does not carry either field — which is what a repository would go on to
     * write.
     */
    const parsed = paymentGatewayConfigSchema.parse({
      ...base,
      cashbackPercent: 10,
      buttonColour: 'GREEN',
    });
    expect(Object.keys(parsed).sort()).toEqual([
      // The two purpose switches (customer UX completion §D/§F), defaulted ON for a
      // body that does not send them — the state every existing route is in.
      'allowServicePurchase',
      'allowWalletTopup',
      'displayName',
      'eligibility',
      'instructions',
      'maxAmountMinor',
      'minAmountMinor',
      'sortOrder',
      'topupCashbackPercent',
    ]);
    expect(parsed.topupCashbackPercent).toBe(0);
    expect(parsed.allowServicePurchase).toBe(true);
    expect(parsed.allowWalletTopup).toBe(true);
  });
});
