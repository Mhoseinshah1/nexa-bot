import { digitalVariantSchema, type DigitalVariant } from '@nexa/contracts';

type Plan = DigitalVariant['fulfillmentPlan'];

/** The delivery plan of an order line, or null when it is not one this release can carry out. */
export function digitalCheckoutPlan(plan: unknown): Plan | null {
  const parsed = digitalVariantSchema.shape.fulfillmentPlan.safeParse(plan);
  return parsed.success ? parsed.data : null;
}

/** Whether a plan hands over a code from stock. Hand-made delivery needs no stock at all. */
export const planUsesStock = (plan: Plan): boolean => plan.strategy !== 'MANUAL';
