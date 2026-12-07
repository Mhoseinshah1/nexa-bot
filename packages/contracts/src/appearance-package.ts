import { z } from 'zod';
import {
  APPEARANCE_SLOTS,
  buttonEmojiCleanupSchema,
  customEmojiIdSchema,
  customEmojiLibrarySchema,
  isAppearanceSlot,
  parseCustomEmojiMarkerBody,
  portableEmojiLibrarySchema,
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
import { TEMPLATE_BODY_MAX_LENGTH, templateAllowsDirectCustomEmoji } from './templates.js';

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

// A complete backup can contain more data than a single emoji-library import.
export const APPEARANCE_BACKUP_JSON_MAX_BYTES = 4 * 1024 * 1024;
// The smallest supported marker, {icon:1:x}, takes ten UTF-16 units.
export const APPEARANCE_BACKUP_MAX_MESSAGE_MARKERS = Math.floor(TEMPLATE_BODY_MAX_LENGTH / 10);
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/u);

const portableBaseAdjustmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('LEADING_SEPARATOR') }),
  z.strictObject({ kind: z.literal('EDGE_EMOJI'), cleanup: buttonEmojiCleanupSchema }),
]);
export type AppearanceBaseAdjustment = z.infer<typeof portableBaseAdjustmentSchema>;

const portableMarkerSchema = z.strictObject({
  offset: z.number().int().min(0).max(TEMPLATE_BODY_MAX_LENGTH),
  marker: z
    .string()
    .max(80)
    .refine((value) => isAppearanceSlot(value) || parseCustomEmojiMarkerBody(value) !== null),
});
export const appearanceMessagePatchSchema = z.strictObject({
  key: z.string().max(150).refine(templateAllowsDirectCustomEmoji),
  baseSha256: fingerprintSchema,
  markers: z
    .array(portableMarkerSchema)
    .max(APPEARANCE_BACKUP_MAX_MESSAGE_MARKERS)
    .refine((items) =>
      items.every((item, index) => index === 0 || item.offset >= (items[index - 1]?.offset ?? 0)),
    ),
  // Exact alternate bases for the bounded appearance-only edits made by the bulk editor.
  compatibleBases: z
    .array(
      z.strictObject({ baseSha256: fingerprintSchema, adjustment: portableBaseAdjustmentSchema }),
    )
    .max(5)
    .optional(),
});
export type AppearanceMessagePatch = z.infer<typeof appearanceMessagePatchSchema>;

/** Portable appearance data. No message bodies, custom actions, credentials or tenant IDs. */
export const appearancePackageSchema = z.strictObject({
  format: z.literal('nexa.appearance'),
  version: z.literal(1),
  settings: z
    .strictObject({
      ...appearancePackageSettings,
      'bot.custom_emoji_library': portableEmojiLibrarySchema,
    })
    .partial(),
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
