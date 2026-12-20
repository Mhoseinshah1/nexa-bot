import { z } from 'zod';

export const DIGITAL_STOCK_MAX_ROWS = 100;
export const DIGITAL_STOCK_MAX_CODE_LENGTH = 512;
export const DIGITAL_STOCK_MAX_UPLOAD_BYTES = 64 * 1024;
export const DIGITAL_INVENTORY_PATH = '/digital-inventory';

export const digitalInventoryPreviewSchema = z
  .object({
    variantId: z.uuid(),
    codes: z
      .array(z.string().trim().min(1).max(DIGITAL_STOCK_MAX_CODE_LENGTH))
      .min(1)
      .max(DIGITAL_STOCK_MAX_ROWS),
    expiresAt: z.iso.datetime().nullable(),
  })
  .strict();
export const digitalInventoryConfirmSchema = z
  .object({ previewId: z.uuid(), typedCount: z.number().int().min(1).max(DIGITAL_STOCK_MAX_ROWS) })
  .strict();
export const digitalInventoryRevealSchema = z.object({ orderId: z.uuid(), allocationId: z.uuid() });

export const digitalInventoryPreviewResponseSchema = z.object({
  previewId: z.uuid(),
  newCount: z.number().int().nonnegative(),
  duplicateCount: z.number().int().nonnegative(),
});
export const digitalInventoryReceiptSchema = z.object({
  insertedCount: z.number().int().positive(),
});
const digitalInventoryVariantSummarySchema = z.object({
  id: z.uuid(),
  productTitle: z.string(),
  title: z.string(),
  availableCount: z.number().int().nonnegative(),
});
export const digitalInventoryListResponseSchema = z.object({
  variants: z.array(digitalInventoryVariantSummarySchema),
});
export type DigitalInventoryPreview = z.infer<typeof digitalInventoryPreviewResponseSchema>;
export type DigitalInventoryReceipt = z.infer<typeof digitalInventoryReceiptSchema>;
export interface DigitalInventoryReveal {
  code: string;
}
