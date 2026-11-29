import { z } from 'zod';

export const serviceBlockCommandSchema = z.object({
  category: z.string(),
  blocked: z.boolean(),
});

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
export const serviceBlockAdminCommandSchema = serviceBlockCommandSchema.extend({
  idempotencyKey: z.string().min(1).max(120),
});

export const ADMIN_PANEL_BLOCKS_ROUTE = '/panels/:id/blocks';
export const panelBlockAdminCommandSchema = serviceBlockAdminCommandSchema.extend({
  confirmGlobal: z.literal(true),
});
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
