import { z } from 'zod';

// A confirmation conveys no fields, permissions or policy. Only the server can mint a proposal.
export const assistantTurnSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ASK'),
      text: z.string().trim().min(1).max(1000),
      selectedId: z.uuid().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('CONFIRM'), token: z.uuid() }).strict(),
]);
export type AssistantTurn = z.infer<typeof assistantTurnSchema>;
export const assistantRequestSchema = z
  .object({ tenantId: z.uuid(), turn: assistantTurnSchema })
  .strict();
export interface AssistantReply {
  readonly store: string;
  readonly text: string;
  readonly choices?: readonly { id: string; label: string }[];
  readonly proposal?: { token: string; expiresAt: string };
}
export const assistantAudienceSchema = z
  .object({
    countries: z.array(z.string().max(8)).max(20),
    networks: z.array(z.string().max(24)).max(10),
    apps: z.array(z.string().max(32)).max(20),
    platform: z.string().max(32).nullable(),
    confirmedAt: z.iso.datetime(),
    reviewAt: z.iso.datetime(),
  })
  .strict();
export type AssistantAudience = z.infer<typeof assistantAudienceSchema>;

// The sandbox has a closed vocabulary of fixtures. No real account, thread or provider ID.
export const simulationSchema = z
  .object({
    customer: z.enum(['DE', 'NL', 'BOTH', 'BUYER', 'UNKNOWN']),
    turns: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(500),
            incident: z.enum(['NONE', 'ACTIVE', 'RESOLVED', 'CHANGED_DURING_SEND', 'GATEWAY']),
            decision: z.enum(['AUTO', 'SILENT', 'ERROR', 'UNSUPPORTED', 'HANDOFF_FAILED']),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export type AssistantSimulation = z.infer<typeof simulationSchema>;
export interface SimulationDecision {
  readonly answer: string;
  readonly action: 'ANSWER' | 'ASK' | 'HANDOFF' | 'BLOCKED' | 'SILENT' | 'CLOSED';
  readonly reason: string;
  readonly sources: readonly string[];
  readonly tools: readonly string[];
}

export const assistantStoreSchema = z
  .object({
    tenantId: z.uuid(),
    store: z.string(),
    enabled: z.boolean(),
    reviewDue: z.number().int().nonnegative(),
  })
  .strict();
export const assistantReplySchema = z
  .object({
    store: z.string(),
    text: z.string(),
    choices: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
    proposal: z.object({ token: z.uuid(), expiresAt: z.iso.datetime() }).optional(),
  })
  .strict();
export const simulationResultsSchema = z
  .array(
    z.object({
      answer: z.string(),
      action: z.enum(['ANSWER', 'ASK', 'HANDOFF', 'BLOCKED', 'SILENT', 'CLOSED']),
      reason: z.string(),
      sources: z.array(z.string()),
      tools: z.array(z.string()),
    }),
  )
  .max(20);
export const ASSISTANT_ROUTES = {
  store: '/support/assistant',
  turn: '/support/assistant/turn',
  simulate: '/support/assistant/simulate',
} as const;
