import { digitalPricingRuleSchema } from './digital-pricing.js';
import { z } from 'zod';
import { digitalPeriodStartSchema, digitalReminderDaysSchema } from './digital-subscriptions.js';
import { CURRENCY_CODES } from './money.js';
import { digitalVariantStateSchema } from './virtual-services.js';

export const DIGITAL_CATALOG_ROUTES = {
  list: '/digital-catalog/:resource',
  mutate: '/digital-catalog/commands',
} as const;

export const digitalCatalogResourceSchema = z.enum(['categories', 'products', 'variants', 'forms']);
export type DigitalCatalogResource = z.infer<typeof digitalCatalogResourceSchema>;

const id = z.string().uuid();
const version = z.number().int().min(1).max(2147483647);
const title = z.string().trim().min(1).max(120);
const titles = { titleFa: title, titleEn: title.nullable() };
const position = z.number().int().min(0).max(100_000);
const createdAt = z.string().datetime();
const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u);
const condition = z.object({ key: fieldKey, equals: z.string().trim().min(1).max(64) }).strict();
export const digitalFormFieldSchema = z
  .object({
    key: fieldKey,
    ...titles,
    helpFa: z.string().trim().max(400).nullable(),
    helpEn: z.string().trim().max(400).nullable(),
    kind: z.enum([
      'SHORT_TEXT',
      'LONG_TEXT',
      'NUMBER',
      'SINGLE_SELECT',
      'EMAIL',
      'TELEGRAM_USERNAME',
      'TELEGRAM_ID',
      'GAME_PLAYER_ID',
      'REGION',
      'QUANTITY',
      'ACKNOWLEDGMENT',
    ]),
    classification: z.enum(['PUBLIC_IDENTIFIER', 'PERSONAL']),
    required: z.boolean(),
    requiresWhen: condition.nullable(),
    options: z
      .array(z.object({ value: z.string().trim().min(1).max(64), ...titles }).strict())
      .max(40),
    // A bounded character set, never an operator-supplied executable expression.
    playerId: z
      .object({
        characters: z.enum(['DIGITS', 'ALPHANUMERIC', 'ALPHANUMERIC_DASH']),
        min: z.number().int().min(1).max(64),
        max: z.number().int().min(1).max(64),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type DigitalFormField = z.infer<typeof digitalFormFieldSchema>;

const bannedFieldText =
  /password|passphrase|passcode|otp|one.?time|verification.?code|2fa|mfa|totp|recovery|backup.?code|seed.?phrase|mnemonic|private.?key|access.?token|refresh.?token|cookie|card.?number|cvv|cvc|رمز|شمار[هۀ]کارت|توکن|کوکی|کلیدخصوصی|کدبازیابی|عبارتبازیابی/iu;
function forbiddenFormText(text: string): boolean {
  const clean = text.normalize('NFKC').replace(/[\p{Cf}\p{M}]/gu, '');
  return bannedFieldText.test(clean) || bannedFieldText.test(clean.replace(/[\s\p{P}]/gu, ''));
}

export const digitalFormFieldsSchema = z
  .array(digitalFormFieldSchema)
  .min(1)
  .max(30)
  .superRefine((fields, ctx) => {
    const previous = new Map<string, DigitalFormField>();
    for (const [index, field] of fields.entries()) {
      function invalid(key: keyof DigitalFormField, message: string): void {
        ctx.addIssue({ code: 'custom', path: [index, key], message });
      }
      if (previous.has(field.key)) invalid('key', 'Duplicate field key');
      if (
        [
          field.key,
          field.titleFa,
          field.titleEn,
          field.helpFa,
          field.helpEn,
          ...field.options.flatMap((o) => [o.value, o.titleFa, o.titleEn]),
        ].some((text) => text !== null && forbiddenFormText(text))
      ) {
        invalid('key', 'A sensitive field is forbidden');
      }
      const choice = field.kind === 'SINGLE_SELECT' || field.kind === 'REGION';
      if (choice ? field.options.length < 1 : field.options.length > 0)
        invalid('options', 'Options are required only for selection fields');
      if (new Set(field.options.map((option) => option.value)).size !== field.options.length)
        invalid('options', 'Duplicate option value');
      if (field.kind === 'EMAIL' && field.classification !== 'PERSONAL')
        invalid('classification', 'Email is personal information');
      if (field.kind === 'ACKNOWLEDGMENT' && !field.required)
        invalid('required', 'Acknowledgment must be required');
      if (
        (field.kind === 'GAME_PLAYER_ID') !== (field.playerId !== null) ||
        (field.playerId !== null && field.playerId.min > field.playerId.max)
      )
        invalid('playerId', 'Invalid player identifier format');
      if (field.requiresWhen !== null) {
        const depends = previous.get(field.requiresWhen.key);
        if (
          depends === undefined ||
          !depends.required ||
          depends.requiresWhen !== null ||
          !depends.options.some((option) => option.value === field.requiresWhen?.equals)
        ) {
          invalid('requiresWhen', 'Condition must reference a prior unconditional required option');
        }
      }
      previous.set(field.key, field);
    }
  });

const categoryDraft = z
  .object({ ...titles, parentId: id.nullable(), sortOrder: position })
  .strict();
const minor = z.string().regex(/^(0|[1-9][0-9]{0,14})$/u);
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,14}$/u);
const money = z.object({ amountMinor: minor, currency: z.enum(CURRENCY_CODES) }).strict();
const productPricing = z
  .strictObject({
    price: money,
    pricing: digitalPricingRuleSchema.nullable(),
  })
  .refine(
    ({ price, pricing }) =>
      pricing === null
        ? price.amountMinor !== '0'
        : price.amountMinor === '0' && ['IRT', 'IRR'].includes(price.currency),
    { message: 'Select a positive fixed price or a local calculated price' },
  );
const productDraft = z
  .object({
    ...titles,
    categoryId: id,
    /** Explicit default for opt-in variants. Omission preserves existing settings. */
    productPricing: productPricing.nullable().optional(),
    /** What the customer reads about the product, above its variants. */
    descriptionFa: z.string().trim().min(1).max(2000).nullable().default(null),
    sortOrder: position,
    mediaFileIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,512}$/u)).max(10),
  })
  .strict();
const positiveInt = z.number().int().min(1).max(100_000);
const digitalTierOffer = z
  .strictObject({
    tierId: id,
    amountMinor: minor,
    fixedStars: positiveMinor.nullable(),
    pricing: digitalPricingRuleSchema.optional(),
    discountBps: z
      .string()
      .regex(/^[1-9][0-9]{0,3}$/u)
      .optional(),
    minQuantity: positiveInt.optional(),
    compareRetail: z.literal(true).optional(),
  })
  .refine(
    (o) =>
      !(o.pricing && o.discountBps) &&
      (!!o.pricing || !!o.discountBps || o.amountMinor !== '0') &&
      o.pricing?.amount !== null,
    { message: 'Select one positive tier price' },
  );
export type DigitalTierOffer = z.infer<typeof digitalTierOffer>;
const resellerOffers = z
  .array(digitalTierOffer)
  .max(50)
  .refine((offers) => new Set(offers.map(({ tierId }) => tierId)).size === offers.length, {
    message: 'A reseller tier can have only one offer for a variant',
  });
const formRef = z.object({ id, version }).strict();
const window = z.object({ startsAt: createdAt.nullable(), endsAt: createdAt.nullable() }).strict();
const allocationStep = z.object({ kind: z.literal('ALLOCATE_INVENTORY') }).strict();
const manualStep = z
  .object({
    kind: z.literal('MANUAL_ACTION'),
    instructionsFa: z.string().trim().min(1).max(800),
  })
  .strict();
const fulfillment = z.discriminatedUnion('strategy', [
  z
    .object({
      strategy: z.literal('INVENTORY'),
      steps: z.tuple([allocationStep]),
      revealAfter: z.enum(['ALLOCATION', 'COMPLETION']),
    })
    .strict(),
  z
    .object({
      strategy: z.literal('MANUAL'),
      steps: z.tuple([manualStep]),
      revealAfter: z.literal('COMPLETION'),
    })
    .strict(),
  z
    .object({
      strategy: z.literal('INVENTORY_THEN_MANUAL'),
      steps: z.tuple([allocationStep, manualStep]),
      revealAfter: z.enum(['ALLOCATION', 'COMPLETION']),
    })
    .strict(),
]);

const variantShape = z
  .object({
    ...titles,
    productId: id,
    durationDays: positiveInt.nullable(),
    /** When a timed product's period begins. Without a duration it means nothing. */
    periodStart: digitalPeriodStartSchema.default('DELIVERY'),
    /** Days before the end to remind at: null follows the shop's own, an empty list is never. */
    reminderDays: digitalReminderDaysSchema.nullable().default(null),
    denomination: title.nullable(),
    region: z.string().trim().min(1).max(64).nullable(),
    minQuantity: positiveInt,
    maxQuantity: positiveInt,
    price: money,
    fixedStars: positiveMinor.nullable(),
    cost: money.nullable(),
    form: formRef.nullable(),
    availability: window,
    purchaseLimits: z.object({ perCustomer: positiveInt.nullable() }).strict(),
    policy: z
      .object({
        termsFa: z.string().trim().min(1).max(3000),
        warrantyDays: positiveInt.nullable(),
        /** Omission reads old variants; null keeps the ordinary sale terms. */
        resellerOffers: resellerOffers.nullable().optional(),
        resellerOnly: z.boolean().optional(),
        followProduct: z.boolean().optional(),
        pricing: digitalPricingRuleSchema.nullable().optional(),
      })
      .strict(),
    fulfillmentPlan: fulfillment,
  })
  .strict();

const variantDraft = variantShape.superRefine((draft, ctx) => {
  const { pricing, resellerOffers: offers } = draft.policy;
  // Old rows may contain ignored fixed amounts. Only new writes require a single basis.
  if (
    (pricing && draft.price.amountMinor !== '0') ||
    offers?.some((o) => (o.pricing || o.discountBps) && o.amountMinor !== '0')
  )
    ctx.addIssue({ code: 'custom', message: 'A calculated price must have a zero fixed amount' });
  if (
    pricing?.amount === null &&
    (!draft.cost || draft.cost.currency !== (pricing.conversion?.asset ?? draft.price.currency))
  )
    ctx.addIssue({ code: 'custom', message: 'A matching procurement cost is required' });
  if (
    (pricing || offers?.some((offer) => offer.pricing)) &&
    !['IRT', 'IRR'].includes(draft.price.currency)
  )
    ctx.addIssue({ code: 'custom', message: 'FX requires a local sale currency' });
  if (offers?.some((o) => (o.minQuantity ?? 1) > draft.maxQuantity))
    ctx.addIssue({ code: 'custom', message: 'The tier minimum exceeds the sale maximum' });
  if (draft.minQuantity > draft.maxQuantity)
    ctx.addIssue({
      code: 'custom',
      path: ['maxQuantity'],
      message: 'Maximum quantity is below the minimum',
    });
  if (draft.durationDays !== null && draft.denomination !== null)
    ctx.addIssue({
      code: 'custom',
      path: ['denomination'],
      message: 'Duration and denomination are mutually exclusive',
    });
  const { startsAt, endsAt } = draft.availability;
  if (startsAt !== null && endsAt !== null && Date.parse(startsAt) >= Date.parse(endsAt))
    ctx.addIssue({
      code: 'custom',
      path: ['availability'],
      message: 'Availability must end after it starts',
    });
});

const key = z.string().trim().min(1).max(96);
const base = { idempotencyKey: key };
export const digitalCatalogCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...base, action: z.literal('CREATE_CATEGORY'), draft: categoryDraft }).strict(),
  z
    .object({
      ...base,
      action: z.literal('UPDATE_CATEGORY'),
      id,
      draft: categoryDraft.omit({ parentId: true }),
    })
    .strict(),
  z.object({ ...base, action: z.literal('CREATE_PRODUCT'), draft: productDraft }).strict(),
  z
    .object({
      ...base,
      action: z.literal('UPDATE_PRODUCT'),
      id,
      draft: productDraft,
      expectedProductPricing: productPricing.nullable().optional(),
    })
    .strict(),
  z.object({ ...base, action: z.literal('CREATE_FORM'), fields: digitalFormFieldsSchema }).strict(),
  z
    .object({
      ...base,
      action: z.literal('REVISE_FORM'),
      id,
      expectedVersion: version,
      fields: digitalFormFieldsSchema,
    })
    .strict(),
  z.object({ ...base, action: z.literal('CREATE_VARIANT'), draft: variantDraft }).strict(),
  z
    .object({
      ...base,
      action: z.literal('UPDATE_VARIANT'),
      pricingVersion: z.literal(1).optional(),
      id,
      expectedRevision: version,
      draft: variantDraft,
    })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal('SET_VARIANT_STATUS'),
      id,
      expectedRevision: version,
      expectedStatus: digitalVariantStateSchema,
      status: z.enum(['PUBLISHED', 'UNPUBLISHED', 'ARCHIVED']),
    })
    .strict(),
]);
export type DigitalCatalogCommand = z.infer<typeof digitalCatalogCommandSchema>;

const catalogRow = { id, createdAt };
export const digitalCategorySchema = categoryDraft.extend({
  ...catalogRow,
  depth: z.number().int().min(0).max(2),
});
export const digitalProductSchema = productDraft.extend(catalogRow);
export const digitalFormSchema = z
  .object({ ...catalogRow, version, fields: digitalFormFieldsSchema })
  .strict();
export type DigitalVariant = z.infer<typeof digitalVariantSchema>;
export const digitalVariantSchema = variantShape.extend({
  ...catalogRow,
  status: digitalVariantStateSchema,
  publishable: z.boolean(),
  revision: version,
});
export const digitalCatalogEntitySchema = z.union([
  digitalCategorySchema,
  digitalProductSchema,
  digitalFormSchema,
  digitalVariantSchema,
]);
export type DigitalCatalogEntity = z.infer<typeof digitalCatalogEntitySchema>;
export const digitalCatalogPageSchema = z
  .object({ items: z.array(digitalCatalogEntitySchema), next: id.nullable() })
  .strict();
export type DigitalCatalogPage = z.infer<typeof digitalCatalogPageSchema>;
export const digitalCatalogQuerySchema = z.object({ after: id.optional() }).strict();
