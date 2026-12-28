import { z } from 'zod';

export const MINIAPP_HOME_SECTIONS = [
  'pending',
  'services',
  'banner',
  'vpn',
  'digital',
  'shortcuts',
] as const;
export const MINIAPP_IMAGE_SLOTS = [
  'banner',
  'vpn',
  'digital',
  'vpn-store',
  'digital-store',
] as const;
export const MINIAPP_APPEARANCE_MODES = ['telegram', 'light', 'dark'] as const;
export const MINIAPP_APPEARANCE_ACCENTS = [
  'mono',
  'cobalt',
  'emerald',
  'violet',
  'gold',
  'teal',
  'orange',
  'sapphire',
  'burgundy',
  'indigo',
] as const;
export const MINIAPP_CARD_STYLES = ['glass', 'compact'] as const;
export const MINIAPP_DOCK_STYLES = ['floating', 'bar'] as const;
export const MINIAPP_BANNER_DESTINATIONS = ['store', 'digital', 'wallet', 'support'] as const;
export const MINIAPP_APPEARANCE_IMAGE_TYPES = ['image/png', 'image/jpeg'] as const;

// At most three images in one atomic save. Their Base64 and the bounded settings fit the API body limit.
export const MINIAPP_APPEARANCE_IMAGE_MAX_BYTES = 192 * 1024;

export const MINIAPP_APPEARANCE_ROUTES = {
  design: '/miniapp-appearance/:botInstanceId',
  adminImage: '/miniapp-appearance/:botInstanceId/images/:slot',
} as const;

export const MINIAPP_APPEARANCE_IMAGE_ROUTE = '/:botInstanceId/design-images/:slot/:digest';
export const miniAppImageSlotSchema = z.enum(MINIAPP_IMAGE_SLOTS);
export type MiniAppImageSlot = z.infer<typeof miniAppImageSlotSchema>;

const httpsLink = z
  .url({ protocol: /^https$/u, hostname: z.regexes.domain })
  .max(512)
  .refine((value) => /^https:\/\/[^/@?#\s\\]+(?:[/?#]|$)/iu.test(value));

const shop = z.strictObject({
  title: z.string().trim().max(80),
  text: z.string().trim().max(260),
});

const bannerAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('NONE') }),
  z.strictObject({ kind: z.literal('INTERNAL'), destination: z.enum(MINIAPP_BANNER_DESTINATIONS) }),
  z.strictObject({ kind: z.literal('LINK'), url: httpsLink }),
]);

export const miniAppDesignSchema = z.strictObject({
  home: z
    .array(z.strictObject({ id: z.enum(MINIAPP_HOME_SECTIONS), enabled: z.boolean() }))
    .length(MINIAPP_HOME_SECTIONS.length)
    .refine(
      (sections) => new Set(sections.map(({ id }) => id)).size === MINIAPP_HOME_SECTIONS.length,
    ),
  banner: z.strictObject({
    title: z.string().trim().max(80),
    text: z.string().trim().max(260),
    action: bannerAction,
  }),
  vpn: shop,
  digital: shop,
  mode: z.enum(MINIAPP_APPEARANCE_MODES),
  accent: z.enum(MINIAPP_APPEARANCE_ACCENTS),
  cards: z.enum(MINIAPP_CARD_STYLES),
  dock: z.enum(MINIAPP_DOCK_STYLES),
});
export type MiniAppDesign = z.infer<typeof miniAppDesignSchema>;

export const DEFAULT_MINIAPP_DESIGN: MiniAppDesign = {
  home: MINIAPP_HOME_SECTIONS.map((id) => ({ id, enabled: true })),
  banner: { title: '', text: '', action: { kind: 'NONE' } },
  vpn: { title: '', text: '' },
  digital: { title: '', text: '' },
  mode: 'telegram',
  accent: 'mono',
  cards: 'glass',
  dock: 'floating',
};

export const miniAppImageDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

const imageMetadata = z.strictObject({
  mimeType: z.enum(MINIAPP_APPEARANCE_IMAGE_TYPES),
  byteLength: z.number().int().positive().max(MINIAPP_APPEARANCE_IMAGE_MAX_BYTES),
  sha256: miniAppImageDigestSchema,
});
export type MiniAppImageMetadata = z.infer<typeof imageMetadata>;

export const miniAppAppearanceSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  design: miniAppDesignSchema,
  images: z.strictObject({
    banner: imageMetadata.nullable(),
    vpn: imageMetadata.nullable(),
    digital: imageMetadata.nullable(),
    'vpn-store': imageMetadata.nullable().optional(),
    'digital-store': imageMetadata.nullable().optional(),
  }),
});
export type MiniAppAppearance = z.infer<typeof miniAppAppearanceSchema>;

const upload = z.strictObject({
  mimeType: z.enum(MINIAPP_APPEARANCE_IMAGE_TYPES),
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil(MINIAPP_APPEARANCE_IMAGE_MAX_BYTES / 3) * 4),
});

export const saveMiniAppAppearanceSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: z.string().trim().min(1).max(200),
  design: miniAppDesignSchema,
  images: z.partialRecord(miniAppImageSlotSchema, upload.nullable()),
});
export type SaveMiniAppAppearance = z.infer<typeof saveMiniAppAppearanceSchema>;

export const saveMiniAppAppearanceResponseSchema = miniAppAppearanceSchema.extend({
  changed: z.boolean(),
});
export type SaveMiniAppAppearanceResponse = z.infer<typeof saveMiniAppAppearanceResponseSchema>;
