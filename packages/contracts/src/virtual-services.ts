import { z } from 'zod';
import { PAYMENT_GATEWAY_PROVIDERS } from './payment-gateways.js';

export const SALES_CHANNELS = ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP', 'EXTERNAL_WEB'] as const;
export const salesChannelSchema = z.enum(SALES_CHANNELS);
export type SalesChannel = z.infer<typeof salesChannelSchema>;

/** Methods with a place in the digital architecture. Activation is a separate decision. */
export const DIGITAL_PAYMENT_METHODS = [...PAYMENT_GATEWAY_PROVIDERS, 'WALLET'] as const;
export type DigitalPaymentMethod = (typeof DIGITAL_PAYMENT_METHODS)[number];

/**
 * Frozen into every digital invoice, so that one opened under different rules is recognised. It is
 * internal evidence: nobody configures it and no screen shows it.
 */
export const DIGITAL_PAYMENT_POLICY_VERSION = 1;

/** Gates new digital checkout. Existing paid obligations and reveal remain available. */
export const VIRTUAL_SERVICES_FLAG = {
  key: 'virtual_services',
  defaultEnabled: false,
} as const;

export const DIGITAL_STORE_ACCESS_MODE_SETTING = 'dp_store_access_mode' as const;
export const DIGITAL_STORE_ACCESS_MODES = ['DISABLED', 'AUTHORIZED_ADMINS', 'PUBLIC'] as const;
export type DigitalStoreAccessMode = (typeof DIGITAL_STORE_ACCESS_MODES)[number];

export const DIGITAL_RESERVATION_MINUTES_SETTING = 'dp_reservation_minutes' as const;
export const DIGITAL_RESERVATION_MINUTES_DEFAULT = 15;
export const DIGITAL_RESERVATION_MINUTES_MAX = 1_440;

export const DIGITAL_SUPPORT_MODES = ['DISABLED', 'HUMAN_HANDOFF_ONLY', 'AI_TOPICS'] as const;
export const digitalSupportModeSchema = z.enum(DIGITAL_SUPPORT_MODES);
export const DEFAULT_DIGITAL_SUPPORT_MODE = 'HUMAN_HANDOFF_ONLY';

export const DIGITAL_VARIANT_STATES = ['DRAFT', 'PUBLISHED', 'UNPUBLISHED', 'ARCHIVED'] as const;
export const digitalVariantStateSchema = z.enum(DIGITAL_VARIANT_STATES);
export type DigitalVariantState = z.infer<typeof digitalVariantStateSchema>;

export const DIGITAL_INVENTORY_STATES = [
  'AVAILABLE',
  'RESERVED',
  'ALLOCATED',
  'INVALID',
  'REMOVED',
] as const;
export const DIGITAL_MANUAL_FULFILLMENT_STATES = [
  'QUEUED',
  'CLAIMED',
  'EXECUTING',
  'RECONCILING',
  'DELIVERED',
  'REFUND_REQUESTED',
  'REFUNDED',
] as const;
/** What a paid digital order's delivery stands at. `REFUND_REQUESTED`: it will not be delivered. */
export const DIGITAL_FULFILLMENT_STATES = [
  'AWAITING_DELIVERY',
  'PARTIALLY_DELIVERED',
  'DELIVERED',
  'REFUND_REQUESTED',
] as const;
export type DigitalFulfillmentState = (typeof DIGITAL_FULFILLMENT_STATES)[number];
export const DIGITAL_REFUND_REQUEST_STATES = ['REQUESTED', 'ACCEPTED', 'DECLINED'] as const;
export type DigitalRefundRequestState = (typeof DIGITAL_REFUND_REQUEST_STATES)[number];
/** How long an operator has to deliver by hand, unless the shop says otherwise. */
export const DIGITAL_MANUAL_DELIVERY_HOURS_SETTING = 'dp_manual_delivery_hours' as const;
export const DIGITAL_MANUAL_DELIVERY_HOURS_DEFAULT = 24;
export const DIGITAL_MANUAL_DELIVERY_HOURS_MAX = 720;
export const DIGITAL_REFUND_ATTEMPT_STATES = [
  'PLANNED',
  'IN_FLIGHT',
  'SUCCEEDED',
  'FAILED',
  'UNKNOWN',
] as const;

/** Reserved keys. Granting them requires registration with their eventual write/read paths. */
export const DIGITAL_PERMISSION_KEYS = [
  'digital.reconcile',
  'digital.refunds.manage',
  'digital.warranty.decide',
  'digital.reports.financial',
] as const;
