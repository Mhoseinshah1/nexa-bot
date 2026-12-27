import type {
  DigitalShopSubscription,
  DigitalSubscription,
  DigitalSubscriptionDetail,
  DigitalSubscriptionListQuery,
  DigitalSubscriptionState,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface DigitalSubscriptionRow extends DigitalSubscription {
  readonly customer: { readonly id: string; readonly name: string };
  readonly cursor: string;
}

/** A period as a command changes it, with its row held. */
export interface HeldSubscription {
  readonly durationDays: number;
  readonly periodStart: 'DELIVERY' | 'ACTIVATION';
  readonly deliveredAt: Date;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly reminders: boolean;
  /** Its order is delivered and its money was not given back. */
  readonly standing: boolean;
}

/** A reminder step to announce. */
export interface DueReminder {
  readonly orderId: string;
  readonly customerId: string;
  readonly endsAt: Date;
  readonly days: number;
}

export interface DigitalSubscriptionRepository {
  /** Writes a delivered timed order's period, once. False when it has none or already has it. */
  open(scope: TenantContext, orderId: string, now: Date, tx: TransactionScope): Promise<boolean>;
  page(
    scope: TenantContext,
    query: DigitalSubscriptionListQuery & { readonly searchCustomer: boolean },
    now: Date,
    tx: TransactionScope,
  ): Promise<{
    readonly rows: readonly DigitalSubscriptionRow[];
    readonly totals: Record<DigitalSubscriptionState, number>;
  }>;
  detail(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<
    | (Omit<DigitalSubscriptionDetail, 'subscription'> & {
        readonly subscription: DigitalSubscriptionRow;
      })
    | null
  >;
  forOrder(
    scope: TenantContext,
    orderId: string,
    now: Date,
  ): Promise<DigitalShopSubscription | null>;
  hold(
    scope: TenantContext,
    orderId: string,
    tx: TransactionScope,
  ): Promise<HeldSubscription | null>;
  activate(
    scope: TenantContext,
    input: { orderId: string; startsAt: Date; endsAt: Date; adminId: string; at: Date },
    tx: TransactionScope,
  ): Promise<void>;
  correct(
    scope: TenantContext,
    input: { orderId: string; endsAt: Date; reason: string; adminId: string; at: Date },
    tx: TransactionScope,
  ): Promise<void>;
  setReminders(
    scope: TenantContext,
    orderId: string,
    enabled: boolean,
    tx: TransactionScope,
  ): Promise<void>;
  /** The steps due now: for each period only the latest one, and never one it was past already. */
  due(
    scope: TenantContext,
    input: {
      /** Reminders before the end are on. Off, no product's own days count either. */
      readonly before: boolean;
      readonly days: readonly number[];
      readonly ended: boolean;
      readonly respectOptOut: boolean;
      readonly now: Date;
      readonly limit: number;
    },
    tx: TransactionScope,
  ): Promise<readonly DueReminder[]>;
  recordReminder(
    scope: TenantContext,
    input: DueReminder & { readonly id: string; readonly at: Date },
    tx: TransactionScope,
  ): Promise<boolean>;
}
