import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { moneySchema } from './money.js';

export const MINIAPP_DIGITAL_ROUTES = {
  catalog: '/digital-catalog',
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

export type MiniAppDigitalCatalogQuery = z.infer<typeof miniAppDigitalCatalogQuerySchema>;
export type MiniAppDigitalCatalog = z.infer<typeof miniAppDigitalCatalogSchema>;
export type MiniAppDigitalOrders = z.infer<typeof miniAppDigitalOrdersSchema>;
export type MiniAppDigitalOrder = z.infer<typeof miniAppDigitalOrderSchema>;
