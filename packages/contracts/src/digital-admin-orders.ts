import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { salesChannelSchema } from './virtual-services.js';

export const DIGITAL_ADMIN_ORDER_ROUTES = {
  list: '/virtual-services/orders',
  detail: '/virtual-services/orders/:id',
} as const;

export const digitalAdminOrderPageQuerySchema = z.strictObject({
  cursor: z.string().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const digitalAdminOrderFulfillmentSchema = z.enum(['DELIVERED', 'REFUND_REQUESTED']);
export const digitalAdminOrderIdSchema = z.uuid();
const digitalAdminOrderRowSchema = z.strictObject({
  id: digitalAdminOrderIdSchema,
  code: z.string().nullable(),
  state: orderStateSchema,
  fulfillment: digitalAdminOrderFulfillmentSchema.nullable(),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
});
export const digitalAdminOrderPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalAdminOrderRowSchema),
  nextCursor: z.string().nullable(),
});

export const digitalAdminOrderDetailSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  order: digitalAdminOrderRowSchema,
  lines: z.array(
    z.strictObject({
      productTitle: z.string(),
      variantTitle: z.string(),
      quantity: z.number().int().positive(),
      channel: salesChannelSchema,
    }),
  ),
});

export type DigitalAdminOrderRow = z.infer<typeof digitalAdminOrderRowSchema>;
export type DigitalAdminOrderPage = z.infer<typeof digitalAdminOrderPageSchema>;
export type DigitalAdminOrderDetail = z.infer<typeof digitalAdminOrderDetailSchema>;
