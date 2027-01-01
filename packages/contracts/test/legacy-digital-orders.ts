import { z } from 'zod';
import { DIGITAL_FULFILLMENT_STATES } from '../src/virtual-services.js';
import { orderStateSchema } from '../src/commerce.js';
// Frozen list contract from 0fe1dff87b879aa34be6898ba26fce38fa200a4e.
// A tab loaded before the upgrade rejects any extra row key.
const digitalAdminOrderFulfillmentSchema = z.enum(DIGITAL_FULFILLMENT_STATES);
const digitalAdminOrderIdSchema = z.uuid();
const digitalAdminOrderRowSchema = z.strictObject({
  id: digitalAdminOrderIdSchema,
  code: z.string().nullable(),
  state: orderStateSchema,
  fulfillment: digitalAdminOrderFulfillmentSchema.nullable(),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
});
export const legacyPage = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalAdminOrderRowSchema),
  nextCursor: z.string().nullable(),
  /** What the other filters match, by delivery state: never a count of the page. */
  totals: z.record(
    z.enum([...DIGITAL_FULFILLMENT_STATES, 'UNRECORDED']),
    z.number().int().nonnegative(),
  ),
});
