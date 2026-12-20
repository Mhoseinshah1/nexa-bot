import { digitalVariantSchema } from '@nexa/contracts';

/** PR 7 can complete a single inventory step. Manual execution is reserved for PR 10. */
export function supportsDigitalCheckoutPlan(plan: unknown): boolean {
  const parsed = digitalVariantSchema.shape.fulfillmentPlan.safeParse(plan);
  return parsed.success && parsed.data.strategy === 'INVENTORY';
}
