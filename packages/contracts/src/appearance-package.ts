import { z } from 'zod';
import {
  APPEARANCE_SLOTS,
  customEmojiIdSchema,
  customEmojiLibrarySchema,
  isAppearanceSlot,
  parseCustomEmojiMarkerBody,
} from './appearance.js';
import { anyExplicitMainMenuSchema } from './bot-menu-builder.js';
import {
  buttonEmojiAppearanceSchema,
  categoryColorsSchema,
  categoryIconsSchema,
  inlineButtonIconsSchema,
  inlineButtonStylesSchema,
} from './inline-buttons.js';
import { paymentMethodAppearancesSchema } from './payment-method-appearance.js';
import { templateAllowsDirectCustomEmoji } from './templates.js';

export const appearancePackageSettings = {
  'bot.button_emoji_appearance': buttonEmojiAppearanceSchema,
  'bot.custom_emoji_library': customEmojiLibrarySchema,
  'bot.inline_buttons': inlineButtonStylesSchema,
  'bot.inline_button_icons': inlineButtonIconsSchema,
  'bot.payment_method_appearance': paymentMethodAppearancesSchema,
  'bot.category_colors': categoryColorsSchema,
  'bot.category_icons': categoryIconsSchema,
} as const;
export type AppearancePackageSetting = keyof typeof appearancePackageSettings;

const portableMarkerSchema = z.strictObject({
  offset: z.number().int().min(0).max(4096),
  marker: z
    .string()
    .max(80)
    .refine((value) => isAppearanceSlot(value) || parseCustomEmojiMarkerBody(value) !== null),
});
export const appearanceMessagePatchSchema = z.strictObject({
  key: z.string().max(150).refine(templateAllowsDirectCustomEmoji),
  baseSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  markers: z
    .array(portableMarkerSchema)
    .max(64)
    .refine((items) =>
      items.every((item, index) => index === 0 || item.offset >= (items[index - 1]?.offset ?? 0)),
    ),
});
export type AppearanceMessagePatch = z.infer<typeof appearanceMessagePatchSchema>;

/** Portable appearance data. No message bodies, custom actions, credentials or tenant IDs. */
export const appearancePackageSchema = z.strictObject({
  format: z.literal('nexa.appearance'),
  version: z.literal(1),
  settings: z.strictObject(appearancePackageSettings).partial(),
  slots: z
    .array(
      z.strictObject({
        slot: z.enum(APPEARANCE_SLOTS),
        customEmojiId: customEmojiIdSchema.nullable(),
        enabled: z.boolean(),
      }),
    )
    .max(APPEARANCE_SLOTS.length)
    .refine((items) => new Set(items.map(({ slot }) => slot)).size === items.length),
  main: anyExplicitMainMenuSchema.optional(),
  messages: z
    .array(appearanceMessagePatchSchema)
    .max(256)
    .refine((items) => new Set(items.map(({ key }) => key)).size === items.length),
});
export type AppearancePackage = z.infer<typeof appearancePackageSchema>;
