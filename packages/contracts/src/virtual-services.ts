import { z } from 'zod';
import { PAYMENT_GATEWAY_PROVIDERS } from './payment-gateways.js';

export const SALES_CHANNELS = ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP', 'EXTERNAL_WEB'] as const;
export const salesChannelSchema = z.enum(SALES_CHANNELS);
export type SalesChannel = z.infer<typeof salesChannelSchema>;

/** Methods with a place in the digital architecture. Activation is a separate decision. */
export const DIGITAL_PAYMENT_METHODS = [...PAYMENT_GATEWAY_PROVIDERS, 'WALLET'] as const;
export type DigitalPaymentMethod = (typeof DIGITAL_PAYMENT_METHODS)[number];

export const CHANNEL_PAYMENT_POLICY = {
  version: 1,
  DIGITAL_PURCHASE: {
    TELEGRAM_BOT: ['TELEGRAM_STARS'],
    TELEGRAM_MINIAPP: ['TELEGRAM_STARS'],
    EXTERNAL_WEB: [],
  },
} as const satisfies {
  readonly version: number;
  readonly DIGITAL_PURCHASE: Readonly<Record<SalesChannel, readonly DigitalPaymentMethod[]>>;
};

/** Gates new digital checkout. Existing paid obligations and reveal remain available. */
export const VIRTUAL_SERVICES_FLAG = {
  key: 'virtual_services',
  defaultEnabled: false,
} as const;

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
