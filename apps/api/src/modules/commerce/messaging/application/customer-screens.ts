import {
  UNLIMITED_TRAFFIC_BYTES,
  type LedgerDirection,
  type LedgerReason,
  type Money,
  type PaymentGatewayProvider,
  type ReferralCommissionScope,
  type ProviderLastSeen,
  type ScopeContext,
  type ServiceState,
  type TemplateKey,
  type TemplateValues,
} from '@nexa/contracts';
import type { TemplateResolver } from '../../../control/templates/application/template-resolver.js';
import {
  startGreetingValues,
  type StartGreetingFacts,
  type StartGreetingKey,
} from './start-greeting.js';
import {
  SERVICE_STATUS_PRESENTATION,
  serviceDisplayStatus,
  type ServiceStatusFacts,
} from '../../provisioning/domain/service-display-status.js';

/**
 * The customer screens that are COMPOSED (docs/customer-ux-completion-audit.md §M).
 *
 * Each screen is one main key plus per-line keys. The surface cannot render a sub-line
 * itself — `check-boundaries.sh` keeps the template resolver out of the surfaces — so
 * this application service renders the pieces and hands the surface a `{ key, values }`
 * it can send. Every figure comes from a row or a setting the caller read; nothing here
 * decides a fact, and nothing here is persisted.
 */
export interface ComposedScreen {
  readonly key: TemplateKey;
  readonly values: TemplateValues;
}

export interface PreinvoiceFacts {
  /** The order's 8-character public code (PR-C); absent before the backfill reaches it. */
  readonly orderCode?: string | null;
  readonly serviceUsername: string | null;
  readonly productName: string;
  /** Validity bought; null for a traffic-only package. */
  readonly durationDays: number | null;
  readonly total: Money;
  /** The plan's allowance; null for a time-only package. */
  readonly trafficBytes: bigint | null;
  /** What an add-traffic package adds; null otherwise. */
  readonly addedTrafficBytes: bigint | null;
  /**
   * `personalPercent` (R10 D3): set when the order's frozen quote was priced with the
   * customer's personal discount — the line then names it, instead of the generic one.
   */
  readonly discount: {
    readonly subtotal: Money;
    readonly discount: Money;
    readonly personalPercent?: number | null;
  } | null;
  readonly cashback: Money | null;
  readonly locations: readonly string[];
  readonly features: readonly string[];
  /**
   * B1: the product's ONE customer-facing description, as the operator wrote it. Null or
   * blank renders nothing — no empty block. The locations and features above are still
   * composed for an override that uses their blocks; the default body shows this instead.
   */
  readonly description?: string | null;
  readonly walletBalance: Money;
  /**
   * An extra users / devices purchase (WP-A5), from the order's own frozen line; null or
   * absent for every other order.
   */
  readonly devices?: {
    readonly quantity: number;
    readonly unitPrice: Money;
    readonly currentLimit: number;
    readonly targetLimit: number;
  } | null;
  /**
   * A paid location change (WP-A6), from the change request frozen with the order: from
   * where and to where. Null or absent for every other order.
   */
  readonly locationChange?: {
    readonly fromLocation: string;
    readonly toLocation: string;
  } | null;
  /**
   * A custom service's breakdown (Package D), from the order's frozen terms; null or
   * absent for every other order.
   */
  readonly custom?: {
    readonly location: string;
    readonly volumeBytes: bigint;
    readonly pricePerGb: Money;
    readonly volumePrice: Money;
    readonly durationDays: number;
    readonly pricePerDay: Money;
    readonly timePrice: Money;
  } | null;
}

/**
 * The phone line of the account screen. The number itself is never shown.
 * NOT_ACCEPTED: a shared non-Iranian number stored while IRAN_ONLY is on (v099).
 */
export type WalletPhoneState = 'CUSTOMER_VERIFIED' | 'ADMIN_VERIFIED' | 'NOT_ACCEPTED' | 'NONE';

const WALLET_PHONE_TEMPLATE: Record<WalletPhoneState, TemplateKey> = {
  CUSTOMER_VERIFIED: 'bot.wallet.phone_verified',
  ADMIN_VERIFIED: 'bot.wallet.phone_admin_verified',
  NOT_ACCEPTED: 'bot.wallet.phone_not_accepted',
  NONE: 'bot.wallet.phone_missing',
};

/**
 * Nothing on the row tells an operator-recorded number from the customer's own share (both
 * write `phone_verified_at`; only the audit action differs), so the exemption is what marks
 * the operator's hand. An exempt customer reads «تأیید توسط مدیر» even with a number; any
 * other verified number reads as the customer's own.
 */
export function walletPhoneState(
  customer: {
    readonly phoneNumber: string | null;
    readonly phoneVerifiedAt: Date | null;
    readonly phoneVerificationExemptAt: Date | null;
    readonly phoneNotAcceptedAt?: Date | null;
  },
  /**
   * NEXA v099: whether a number stored as NOT accepted counts as verified under the setting
   * as it is now (`notAcceptedPhoneCounts`: ALL). Default false: it reads «مجاز نیست».
   */
  notAcceptedCounts = false,
): WalletPhoneState {
  if (customer.phoneVerificationExemptAt !== null) return 'ADMIN_VERIFIED';
  if (customer.phoneNumber !== null && customer.phoneVerifiedAt !== null) {
    return 'CUSTOMER_VERIFIED';
  }
  if (customer.phoneNumber !== null && (customer.phoneNotAcceptedAt ?? null) !== null) {
    return notAcceptedCounts ? 'CUSTOMER_VERIFIED' : 'NOT_ACCEPTED';
  }
  return 'NONE';
}

export interface WalletSummaryFacts {
  readonly telegramId: string;
  readonly displayName: string;
  readonly registeredAt: Date;
  readonly balance: Money;
  readonly serviceCount: number;
  readonly paidInvoiceCount: number;
  readonly referralCount: number;
  readonly group: 'CUSTOMER' | 'RESELLER';
  readonly phone: WalletPhoneState;
  /**
   * Owner spec §3: the moment the screen is drawn, from the `Clock` — shown as today's date
   * and the time of day in the tenant's zone and calendar. Never the registration and never
   * the last activity: reopening or refreshing the screen shows the time again.
   */
  readonly now: Date;
}

/** R12 F3 item 7: one wallet movement as the history list draws it. */
export interface WalletHistoryEntry {
  readonly direction: LedgerDirection;
  readonly reason: LedgerReason;
  readonly amount: Money;
  readonly createdAt: Date;
}

export interface ServiceCardFacts {
  readonly state: ServiceState;
  readonly serviceUsername: string;
  readonly serviceLocation: string | null;
  readonly productName: string;
  readonly trafficLimitBytes: bigint;
  readonly trafficUsedBytes: bigint;
  /** Null means usage was never read: the figures are unknown, never 0. */
  readonly usageSyncedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly now: Date;
  readonly lastSeen: ProviderLastSeen;
  readonly note: string | null;
  /** Drawn only when the rotate button is: the hint names a button. */
  readonly rotateOffered: boolean;
  /**
   * Round N (F4): a change asked for this service is still being applied on the server (or
   * its ambiguous answer reconciled). The status reads `bot.service.state_working` instead of
   * the state, which is not final until the change is.
   */
  readonly working?: boolean;
  /**
   * Round N (F4): a one-line notice under the status about the last change asked from this
   * card — a rendered template key, e.g. `bot.service.notice_action_failed`.
   */
  readonly notice?: TemplateKey;
  /**
   * Track 3 §1: the card is drawn from stored figures because the panel could not be read
   * just now; the status is followed by `bot.service.last_updated` naming this moment —
   * the last read (`usage_synced_at`). Absent when the figures are fresh, or were never
   * read (the traffic lines already say «unknown» then).
   */
  readonly lastUpdatedAt?: Date;
  /**
   * R11 B4: the location changes left, «۲ از ۳». Absent or null draws nothing: the feature is
   * off for this service, or no limit is set.
   */
  readonly locationChanges?: { readonly remaining: number; readonly max: number } | null;
}

/** What the location change screen shows (WP-A6 / R11 B4). */
export interface LocationChoiceFacts {
  readonly currentLocation: string;
  /** Absent or null draws no remaining line: no limit is set. */
  readonly locationChanges?: { readonly remaining: number; readonly max: number } | null;
}

/** What a transfer's summary shows of a service (Package F). */
export interface ServiceSummaryFacts {
  readonly serviceUsername: string;
  readonly serviceLocation: string | null;
  readonly trafficLimitBytes: bigint;
  readonly trafficUsedBytes: bigint;
  /** Null means usage was never read: what is left is unknown, never the whole allowance. */
  readonly usageSyncedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly now: Date;
}

/**
 * The customer's referral figures and the program's terms, for the dashboard (R1). Every
 * figure is one `ReferralProgram.terms` or `ReferralSignupGiftService.stats` computed —
 * this composes, it does not calculate.
 */
export interface ReferralScreenFacts {
  readonly commissionPercent: number;
  /** Whether only a referred customer's first order earns a commission, or every one. */
  readonly commissionScope: ReferralCommissionScope;
  /** The smallest order that earns one; zero means there is no minimum. */
  readonly minimumOrder: Money;
  readonly gift: {
    readonly total: Money;
    readonly referrerPercent: number;
    readonly referredPercent: number;
    /** R10 D5 (b): the gift waits for the referee's first paid, delivered purchase. */
    readonly afterPurchase?: boolean;
  } | null;
  readonly referralCount: number;
  readonly referredPurchaseCount: number;
  readonly referredPurchaseTotal: Money;
  readonly commissionReceivedTotal: Money;
}

/**
 * The key the service card names a service's status with — also the file caption's
 * `{status}` (item 4), so the two never disagree. Derived from the facts (item 3), never
 * the stored state alone: an ACTIVE row past its deadline reads «منقضی شده».
 */
export function serviceStateLabelKey(facts: ServiceStatusFacts): TemplateKey {
  return SERVICE_STATUS_PRESENTATION[serviceDisplayStatus(facts)].label;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** One key per route this installation can operate; grows with `PAYMENT_GATEWAY_PROVIDERS`. */
export const ROUTE_NAME_KEYS: Readonly<Record<PaymentGatewayProvider, TemplateKey>> = {
  MANUAL_TRANSFER: 'bot.payment.route_name_manual_transfer',
  TONPAYS: 'bot.payment.route_name_tonpays',
  TELEGRAM_STARS: 'bot.payment.route_name_telegram_stars',
  TONPAYS_TELEGRAM: 'bot.payment.route_name_tonpays_telegram',
  TONPAYS_V2: 'bot.payment.route_name_tonpays_v2',
  NOWPAYMENTS: 'bot.payment.route_name_nowpayments',
  CENTRALPAY: 'bot.payment.route_name_centralpay',
  TETRAPAY: 'bot.payment.route_name_tetrapay',
  RIALIT: 'bot.payment.route_name_rialit',
  CUSTOM: 'bot.payment.route_name_custom',
};

export class CustomerScreenComposer {
  constructor(
    private readonly templates: Pick<TemplateResolver, 'render'>,
    /**
     * The customer-facing name of each ledger reason (the wallet history). A port filled by the
     * composition root from the catalogue, because an application file never imports it.
     */
    private readonly ledgerReasonLabels: Readonly<Partial<Record<LedgerReason, string>>> = {},
    private readonly connectionAge?: (at: Date, now: Date) => string,
  ) {}

  async preinvoice(scope: ScopeContext, facts: PreinvoiceFacts): Promise<ComposedScreen> {
    const lines = (items: readonly string[]) => items.join('\n');
    const values: TemplateValues = {
      ...(facts.orderCode === null || facts.orderCode === undefined
        ? {}
        : { orderCode: facts.orderCode }),
      ...(facts.serviceUsername === null ? {} : { serviceUsername: facts.serviceUsername }),
      productName: facts.productName,
      ...(facts.durationDays === null ? {} : { durationDays: facts.durationDays }),
      total: facts.total,
      ...(facts.trafficBytes === null ? {} : { trafficBytes: facts.trafficBytes }),
      ...(facts.addedTrafficBytes === null ? {} : { addedTrafficBytes: facts.addedTrafficBytes }),
      ...(facts.discount === null
        ? {}
        : {
            discountLine:
              facts.discount.personalPercent === null ||
              facts.discount.personalPercent === undefined
                ? await this.templates.render(scope, 'bot.order.preinvoice_discount_line', {
                    discount: facts.discount.discount,
                    subtotal: facts.discount.subtotal,
                  })
                : await this.templates.render(
                    scope,
                    'bot.order.preinvoice_personal_discount_line',
                    {
                      percent: facts.discount.personalPercent,
                      discount: facts.discount.discount,
                      subtotal: facts.discount.subtotal,
                    },
                  ),
          }),
      ...(facts.cashback === null
        ? {}
        : {
            cashbackLine: await this.templates.render(scope, 'bot.order.preinvoice_cashback_line', {
              cashback: facts.cashback,
            }),
          }),
      ...(facts.description === null ||
      facts.description === undefined ||
      facts.description.trim() === ''
        ? {}
        : { description: facts.description.trim() }),
      ...(facts.locations.length === 0
        ? {}
        : {
            locationsBlock: await this.templates.render(scope, 'bot.order.preinvoice_locations', {
              lines: lines(facts.locations),
            }),
          }),
      ...(facts.features.length === 0
        ? {}
        : {
            featuresBlock: await this.templates.render(scope, 'bot.order.preinvoice_features', {
              lines: lines(facts.features),
            }),
          }),
      ...(facts.custom === null || facts.custom === undefined
        ? {}
        : {
            customBlock: await this.templates.render(scope, 'bot.order.preinvoice_custom', {
              location: facts.custom.location,
              volumeBytes: facts.custom.volumeBytes,
              pricePerGb: facts.custom.pricePerGb,
              volumePrice: facts.custom.volumePrice,
              durationDays: facts.custom.durationDays,
              pricePerDay: facts.custom.pricePerDay,
              timePrice: facts.custom.timePrice,
            }),
          }),
      ...(facts.devices === null || facts.devices === undefined
        ? {}
        : {
            devicesBlock: await this.templates.render(scope, 'bot.order.preinvoice_devices', {
              quantity: facts.devices.quantity,
              unitPrice: facts.devices.unitPrice,
              currentLimit: facts.devices.currentLimit,
              targetLimit: facts.devices.targetLimit,
            }),
          }),
      ...(facts.locationChange === null || facts.locationChange === undefined
        ? {}
        : {
            locationChangeBlock: await this.templates.render(
              scope,
              'bot.order.preinvoice_location_change',
              {
                fromLocation: facts.locationChange.fromLocation,
                toLocation: facts.locationChange.toLocation,
              },
            ),
          }),
      walletBalance: facts.walletBalance,
    };
    return { key: 'bot.order.preinvoice', values };
  }

  /**
   * R6 item 3: `/start`'s greeting for ONE customer, as `{ key, values }`. A pure function of
   * the receiving customer's own facts and the clock (`startGreetingValues`): the rendered text
   * is made by the one renderer when the message is sent and is persisted nowhere.
   */
  startGreeting(key: StartGreetingKey, facts: StartGreetingFacts): ComposedScreen {
    return { key, values: startGreetingValues(facts) };
  }

  async walletSummary(scope: ScopeContext, facts: WalletSummaryFacts): Promise<ComposedScreen> {
    return {
      key: 'bot.wallet.summary',
      values: {
        telegramId: facts.telegramId,
        displayName: facts.displayName,
        phoneState: await this.templates.render(scope, WALLET_PHONE_TEMPLATE[facts.phone], {}),
        registeredAt: facts.registeredAt,
        balance: facts.balance,
        serviceCount: facts.serviceCount,
        paidInvoiceCount: facts.paidInvoiceCount,
        referralCount: facts.referralCount,
        customerGroup: await this.templates.render(
          scope,
          facts.group === 'RESELLER' ? 'bot.wallet.group_reseller' : 'bot.wallet.group_customer',
          {},
        ),
        // DATE and TIME placeholders: the renderer applies the tenant's zone and calendar.
        nowDate: facts.now,
        nowTime: facts.now,
      },
    };
  }

  /**
   * R12 F3 item 7: the customer's last wallet movements, newest first — one line each from
   * `bot.wallet.history_line_credit` / `_debit`, the reason in the customer's own word
   * (the `ledgerReasonLabels` port). Read-only: the entries are the ledger's, in the selling
   * currency the balance above is derived in, and nothing here changes a balance.
   */
  async walletHistory(
    scope: ScopeContext,
    entries: readonly WalletHistoryEntry[],
  ): Promise<ComposedScreen> {
    if (entries.length === 0) return { key: 'bot.wallet.history_empty', values: {} };
    const lines: string[] = [];
    for (const entry of entries) {
      lines.push(
        await this.templates.render(
          scope,
          entry.direction === 'CREDIT'
            ? 'bot.wallet.history_line_credit'
            : 'bot.wallet.history_line_debit',
          {
            amount: entry.amount,
            reason: this.ledgerReasonLabels[entry.reason] ?? entry.reason,
            at: entry.createdAt,
          },
        ),
      );
    }
    return { key: 'bot.wallet.history', values: { lines: lines.join('\n') } };
  }

  async serviceCard(scope: ScopeContext, facts: ServiceCardFacts): Promise<ComposedScreen> {
    const known = facts.usageSyncedAt !== null;
    const usedTraffic = known
      ? await this.templates.render(scope, 'bot.service.traffic_value', {
          bytes: facts.trafficUsedBytes,
        })
      : await this.templates.render(scope, 'bot.service.traffic_unknown', {});
    const remainingTraffic = await this.remainingTraffic(scope, facts);

    const lastSeen =
      facts.lastSeen.kind === 'AT'
        ? await this.templates.render(scope, 'bot.service.last_seen_at', {
            at: facts.lastSeen.at,
            ...(this.connectionAge === undefined
              ? {}
              : { connectionAge: this.connectionAge(facts.lastSeen.at, facts.now) }),
          })
        : facts.lastSeen.kind === 'NEVER'
          ? await this.templates.render(scope, 'bot.service.last_seen_never', {})
          : await this.templates.render(scope, 'bot.service.last_seen_unavailable', {});

    const expiry = await this.expiry(scope, facts);

    return {
      key: 'bot.service.card',
      values: {
        status: await this.statusLine(scope, facts),
        serviceUsername: facts.serviceUsername,
        ...(facts.serviceLocation === null ? {} : { serviceLocation: facts.serviceLocation }),
        productName: facts.productName,
        trafficBytes: facts.trafficLimitBytes,
        usedTraffic,
        remainingTraffic,
        ...expiry,
        lastSeen,
        ...(facts.note === null ? {} : { note: facts.note }),
        ...(facts.rotateOffered
          ? { rotateHint: await this.templates.render(scope, 'bot.service.rotate_hint', {}) }
          : {}),
        ...(await this.locationRemaining(scope, facts.locationChanges)),
      },
    };
  }

  /**
   * The location change screen: where the service is, and — only where a limit is set — how
   * many changes it has left (R11 B4). The targets are the buttons.
   */
  async locationChoice(scope: ScopeContext, facts: LocationChoiceFacts): Promise<ComposedScreen> {
    return {
      key: 'bot.service.location_choice',
      values: {
        currentLocation: facts.currentLocation,
        ...(await this.locationRemaining(scope, facts.locationChanges)),
      },
    };
  }

  /** The optional `locationRemaining` value: the rendered line, or nothing (the line drops). */
  private async locationRemaining(
    scope: ScopeContext,
    left: { readonly remaining: number; readonly max: number } | null | undefined,
  ): Promise<TemplateValues> {
    if (left === null || left === undefined) return {};
    return {
      locationRemaining: await this.templates.render(scope, 'bot.service.location_remaining', {
        remaining: left.remaining,
        max: left.max,
      }),
    };
  }

  /**
   * The card's status value (round N, F4): the shown status, or «working» while a change is
   * still being applied — and, when the card carries a notice, the status followed by it
   * through `bot.service.status_with_notice`, so an override of the card keeps showing both.
   *
   * Batch 01 item 3: the shown status is DERIVED (`serviceDisplayStatus`) from the state,
   * the deadline and the read usage — the same facts this card prints below it — so an
   * ACTIVE row past its deadline reads «منقضی شده» in red, never «فعال» in green.
   */
  private async statusLine(scope: ScopeContext, facts: ServiceCardFacts): Promise<string> {
    const status = await this.templates.render(
      scope,
      facts.working === true
        ? 'bot.service.state_working'
        : SERVICE_STATUS_PRESENTATION[serviceDisplayStatus(facts)].label,
      {},
    );
    const noticed =
      facts.notice === undefined
        ? status
        : await this.templates.render(scope, 'bot.service.status_with_notice', {
            status,
            notice: await this.templates.render(scope, facts.notice, {}),
          });
    if (facts.lastUpdatedAt === undefined) return noticed;
    return this.templates.render(scope, 'bot.service.status_with_notice', {
      status: noticed,
      notice: await this.templates.render(scope, 'bot.service.last_updated', {
        at: facts.lastUpdatedAt,
      }),
    });
  }

  /**
   * A service's name, location and what is left of it (Package F): the lines a transfer's
   * confirmation and the recipient's notification show. The same pieces, rendered the same
   * way, as the service card — so the two screens cannot disagree about what is left.
   */
  async serviceSummary(scope: ScopeContext, facts: ServiceSummaryFacts): Promise<TemplateValues> {
    return {
      service: facts.serviceUsername,
      ...(facts.serviceLocation === null ? {} : { location: facts.serviceLocation }),
      remainingTraffic: await this.remainingTraffic(scope, facts),
      ...(await this.expiry(scope, facts)),
    };
  }

  /** What is left of the allowance: a figure with its percentage, unlimited, or unknown. */
  private async remainingTraffic(
    scope: ScopeContext,
    facts: Pick<ServiceSummaryFacts, 'trafficLimitBytes' | 'trafficUsedBytes' | 'usageSyncedAt'>,
  ): Promise<string> {
    if (facts.trafficLimitBytes === UNLIMITED_TRAFFIC_BYTES) {
      return this.templates.render(scope, 'bot.service.remaining_unlimited', {});
    }
    if (facts.usageSyncedAt === null) {
      return this.templates.render(scope, 'bot.service.traffic_unknown', {});
    }
    const remaining =
      facts.trafficUsedBytes >= facts.trafficLimitBytes
        ? 0n
        : facts.trafficLimitBytes - facts.trafficUsedBytes;
    // Whole percent, rounded DOWN: a customer with 0.9% left is told 0%, never 1%.
    const percent = Number((remaining * 100n) / facts.trafficLimitBytes);
    return this.templates.render(scope, 'bot.service.remaining_value', {
      bytes: remaining,
      percent,
    });
  }

  /** The deadline and the whole days to it, or the rendered no-expiry line. */
  private async expiry(
    scope: ScopeContext,
    facts: Pick<ServiceSummaryFacts, 'expiresAt' | 'now'>,
  ): Promise<TemplateValues> {
    if (facts.expiresAt === null) {
      return { noExpiry: await this.templates.render(scope, 'bot.service.no_expiry', {}) };
    }
    return {
      expiresAt: facts.expiresAt,
      remainingDays: Math.max(
        0,
        Math.ceil((facts.expiresAt.getTime() - facts.now.getTime()) / DAY_MS),
      ),
    };
  }

  /**
   * A payment route's name as the customer sees it: the operator's display name, else
   * the product's own name for the route from the catalogue.
   */
  async routeName(
    scope: ScopeContext,
    route: { readonly provider: PaymentGatewayProvider; readonly displayName: string | null },
  ): Promise<string> {
    if (route.displayName !== null) return route.displayName;
    return this.templates.render(scope, ROUTE_NAME_KEYS[route.provider], {});
  }

  /**
   * R1, message 1: the invite a customer FORWARDS — the program's introduction and their
   * link, with no figure about them at all. The commission percent is the program's term.
   */
  referralInviteCard(facts: {
    readonly commissionPercent: number;
    readonly referralLink: string;
  }): ComposedScreen {
    return {
      key: 'bot.referral.invite_card',
      values: { commissionPercent: facts.commissionPercent, referralLink: facts.referralLink },
    };
  }

  /**
   * The gift terms, and — while the guard holds the gift for the referee's first paid,
   * delivered purchase (R10 D5) — the line that says so, under them. Both are templates;
   * the line break between them is layout, as between the dashboard's own blocks.
   */
  private async giftBlock(
    scope: ScopeContext,
    gift: NonNullable<ReferralScreenFacts['gift']>,
  ): Promise<string> {
    const terms = await this.templates.render(scope, 'bot.referral.gift_block', {
      total: gift.total,
      referrerPercent: gift.referrerPercent,
      referredPercent: gift.referredPercent,
    });
    if (gift.afterPurchase !== true) return terms;
    const after = await this.templates.render(scope, 'bot.referral.gift_after_purchase', {});
    return `${terms}\n${after}`;
  }

  /**
   * R1, message 2: the customer's own dashboard — the gift terms (absent while the gift is
   * off), the commission, its scope and minimum (absent when there is none), and the
   * figures. Never the link: that is the invite's, and the share button's.
   */
  async referralDashboard(
    scope: ScopeContext,
    facts: ReferralScreenFacts,
  ): Promise<ComposedScreen> {
    return {
      key: 'bot.referral.dashboard',
      values: {
        commissionPercent: facts.commissionPercent,
        commissionScope: await this.templates.render(
          scope,
          facts.commissionScope === 'FIRST_PAID_ORDER'
            ? 'bot.referral.scope_first_order'
            : 'bot.referral.scope_every_order',
          {},
        ),
        ...(facts.minimumOrder.amountMinor > 0n ? { minimumOrder: facts.minimumOrder } : {}),
        ...(facts.gift === null
          ? {}
          : {
              giftBlock: await this.giftBlock(scope, facts.gift),
            }),
        referralCount: facts.referralCount,
        referredPurchaseCount: facts.referredPurchaseCount,
        referredPurchaseTotal: facts.referredPurchaseTotal,
        commissionReceivedTotal: facts.commissionReceivedTotal,
      },
    };
  }
}
