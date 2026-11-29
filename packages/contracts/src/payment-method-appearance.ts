import { z } from 'zod';
import { customEmojiIdSchema } from './appearance.js';
import { INLINE_BUTTON_STYLES } from './inline-buttons.js';
import { PAYMENT_GATEWAY_PROVIDERS } from './payment-gateways.js';

export const paymentMethodIdentitySchema = z.enum([...PAYMENT_GATEWAY_PROVIDERS, 'WALLET']);
export type PaymentMethodIdentity = z.infer<typeof paymentMethodIdentitySchema>;

const paymentMethodAppearanceSchema = z.strictObject({
  buttonStyle: z.enum(INLINE_BUTTON_STYLES).optional(),
  // Omitted inherits the shared icon. Null explicitly hides it.
  customEmojiId: customEmojiIdSchema.nullable().optional(),
});

export const paymentMethodAppearancesSchema = z.partialRecord(
  paymentMethodIdentitySchema,
  paymentMethodAppearanceSchema,
);
export type PaymentMethodAppearances = z.infer<typeof paymentMethodAppearancesSchema>;
