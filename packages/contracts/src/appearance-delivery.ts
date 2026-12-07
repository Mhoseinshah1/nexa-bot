import { z } from 'zod';
import { APPEARANCE_TEST_OUTCOMES, customEmojiIdSchema } from './appearance.js';
import { INLINE_BUTTON_STYLES } from './inline-buttons.js';

const label = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() !== '');
const button = z.strictObject({
  premium: label,
  ordinary: label,
  customEmojiId: customEmojiIdSchema.optional(),
  buttonStyle: z.enum(INLINE_BUTTON_STYLES).optional(),
});

export const appearanceDeliveryPreviewSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('reply'),
    rows: z.array(z.array(button).min(1).max(8)).min(1).max(12),
  }),
  z.strictObject({
    kind: z.literal('inline'),
    rows: z.array(z.array(button).min(1).max(8)).min(1).max(12),
  }),
  z.strictObject({
    kind: z.literal('template'),
    key: z.string().min(1).max(128),
    body: z.string().min(1).max(16_384),
    caption: z.boolean().optional(),
  }),
]);
export type AppearanceDeliveryPreview = z.infer<typeof appearanceDeliveryPreviewSchema>;

export const appearanceDeliveryRequestSchema = z.strictObject({
  botInstanceId: z.uuid(),
  idempotencyKey: z.string().min(8).max(220),
  ordinary: z.boolean(),
  preview: appearanceDeliveryPreviewSchema,
});
export const appearanceDeliveryResponseSchema = z.object({
  outcome: z.enum(APPEARANCE_TEST_OUTCOMES),
  ordinary: z.boolean(),
});
export type AppearanceDeliveryResponse = z.infer<typeof appearanceDeliveryResponseSchema>;

/** Telegram echoes reply button text. This prefix makes a test tap inert in the bot router. */
export const APPEARANCE_TEST_REPLY_PREFIX = '/nexa_preview ';
