import { z } from 'zod';

export const serviceBlockCommandSchema = z.object({
  category: z.string(),
  blocked: z.boolean(),
});

export const serviceBlockBatchSchema = z.object({
  changes: z
    .array(serviceBlockCommandSchema)
    .min(1)
    .max(1000)
    .refine(
      (changes) => new Set(changes.map(({ category }) => category)).size === changes.length,
      'Each category may appear only once.',
    ),
});

export const serviceBlockWriteSchema = z.union([
  serviceBlockBatchSchema.strict(),
  serviceBlockCommandSchema.strict(),
]);
export type ServiceBlockChange = z.infer<typeof serviceBlockCommandSchema>;

export const serviceBlocksResponseSchema = z.union([
  z.object({
    outcome: z.enum(['READY', 'CHANGED', 'UNCHANGED', 'LOCKED', 'RATE_LIMITED']),
    categories: z.array(z.object({ key: z.string(), name: z.string() })),
    state: z.object({
      categories: z.array(z.string()),
      inherited: z.array(z.string()),
      effective: z.array(z.string()),
      cooldown: z.record(z.string(), z.number().int()).optional(),
      cooldown_s: z.number().int().optional(),
      exempt: z.boolean().optional(),
    }),
  }),
  z.object({ outcome: z.enum(['UNAVAILABLE', 'BUSY', 'UNCONFIRMED']) }),
  z.object({ outcome: z.literal('REFUSED'), status: z.number().int().nullable() }),
]);

export const ADMIN_SERVICE_BLOCKS_ROUTE = '/services/:id/blocks';
const blockWriteIdentity = { idempotencyKey: z.string().min(1).max(120) };
export const serviceBlockAdminCommandSchema = z.union([
  serviceBlockBatchSchema.extend(blockWriteIdentity).strict(),
  serviceBlockCommandSchema.extend(blockWriteIdentity).strict(),
]);

export const ADMIN_PANEL_BLOCKS_ROUTE = '/panels/:id/blocks';
const globalWriteIdentity = { ...blockWriteIdentity, confirmGlobal: z.literal(true) };
export const panelBlockAdminCommandSchema = z.union([
  serviceBlockBatchSchema.extend(globalWriteIdentity).strict(),
  serviceBlockCommandSchema.extend(globalWriteIdentity).strict(),
]);
export const panelBlocksResponseSchema = z.union([
  z.object({
    outcome: z.enum(['READY', 'CHANGED', 'UNCHANGED', 'LOCKED', 'RATE_LIMITED']),
    categories: z.array(z.object({ key: z.string(), name: z.string() })),
    state: z.object({ categories: z.array(z.string()), editable: z.boolean() }),
    globalWriteAllowed: z.boolean().optional(),
  }),
  z.object({ outcome: z.enum(['UNAVAILABLE', 'BUSY', 'UNCONFIRMED']) }),
  z.object({ outcome: z.literal('REFUSED'), status: z.number().int().nullable() }),
]);

export type ServiceBlockAdminCommand = z.infer<typeof serviceBlockAdminCommandSchema>;
export type PanelBlockAdminCommand = z.infer<typeof panelBlockAdminCommandSchema>;
