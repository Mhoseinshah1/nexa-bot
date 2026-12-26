import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { digitalFormFieldsSchema } from './digital-catalog.js';
import { moneySchema } from './money.js';

export const MINIAPP_DIGITAL_ROUTES = {
  catalog: '/digital-catalog',
  checkoutPreview: '/digital-catalog/variants/:variantId/checkout-preview',
  orders: '/digital-orders',
  order: '/digital-orders/:orderId',
} as const;

export const miniAppDigitalCatalogQuerySchema = z
  .strictObject({
    kind: z.enum(['category', 'product', 'variant']),
    parentId: z.uuid().optional(),
    after: z.uuid().optional(),
  })
  .refine((value) => value.kind === 'category' || value.parentId !== undefined);

export const miniAppDigitalCatalogSchema = z.strictObject({
  enabled: z.boolean(),
  items: z.array(
    z.strictObject({ id: z.uuid(), title: z.string(), price: moneySchema.nullable() }),
  ),
  next: z.uuid().nullable(),
});

export const miniAppDigitalOrdersQuerySchema = z.strictObject({ after: z.uuid().optional() });
export const miniAppDigitalOrderIdSchema = z.strictObject({ orderId: z.uuid() });

const orderSummary = z.strictObject({
  id: z.uuid(),
  orderCode: z.string().nullable(),
  product: z.string(),
  variant: z.string(),
  quantity: z.number().int().positive(),
  state: orderStateSchema,
  total: moneySchema,
  createdAt: z.iso.datetime(),
  fulfillment: z.enum(['DELIVERED', 'REFUND_REQUESTED']).nullable(),
});

export const miniAppDigitalOrdersSchema = z.strictObject({
  items: z.array(orderSummary),
  next: z.uuid().nullable(),
});

export const miniAppDigitalOrderSchema = orderSummary.extend({
  allocations: z.array(z.uuid()),
  nextAllocation: z.uuid().nullable(),
});

const positiveQuantity = z.number().int().min(1).max(100_000);
export const miniAppDigitalVariantIdSchema = z.strictObject({ variantId: z.uuid() });
export const miniAppDigitalCheckoutPreviewSchema = z.strictObject({
  variantId: z.uuid(),
  product: z.string(),
  variant: z.string(),
  expectedRevision: z.number().int().positive(),
  minQuantity: positiveQuantity,
  maxQuantity: positiveQuantity,
  unitPrice: moneySchema,
  fixedStarsPerUnit: z
    .string()
    .regex(/^[1-9]\d*$/u)
    .nullable(),
  terms: z.strictObject({
    text: z.string().min(1).max(3000),
    hash: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
  form: z
    .strictObject({
      id: z.uuid(),
      version: z.number().int().positive(),
      fields: digitalFormFieldsSchema,
    })
    .nullable(),
});
export type MiniAppDigitalCheckoutPreview = z.infer<typeof miniAppDigitalCheckoutPreviewSchema>;

export type MiniAppDigitalCatalogQuery = z.infer<typeof miniAppDigitalCatalogQuerySchema>;
export type MiniAppDigitalCatalog = z.infer<typeof miniAppDigitalCatalogSchema>;
export type MiniAppDigitalOrders = z.infer<typeof miniAppDigitalOrdersSchema>;
export type MiniAppDigitalOrder = z.infer<typeof miniAppDigitalOrderSchema>;
