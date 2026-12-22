import { z } from 'zod';

export const DIGITAL_MANUAL_CLAIM_STATES = [
  'ACTIVE',
  'RELEASED_SAFE',
  'LAPSED',
  'CONCLUDED',
] as const;
export const DIGITAL_MANUAL_INTENT_STATES = [
  'COMMITTED',
  'UNCERTAIN',
  'EXECUTED',
  'NOT_EXECUTED',
] as const;
export const DIGITAL_MANUAL_STAGING_ROUTES = {
  status: '/virtual-services/staging/manual-fulfillment/:stepId',
  command: '/virtual-services/staging/manual-fulfillment/:stepId',
} as const;

const key = z.string().min(8).max(128);
const leaseVersion = z.number().int().min(1).max(2147483647);
const note = z.string().trim().min(1).max(300);
export const digitalManualStepIdSchema = z.uuid();
export const digitalManualStagingCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('CLAIM'), idempotencyKey: key }),
  z.strictObject({
    action: z.literal('RELEASE'),
    leaseVersion,
    nothingDone: z.literal(true),
    reason: note,
    idempotencyKey: key,
  }),
  z.strictObject({ action: z.literal('START'), leaseVersion, idempotencyKey: key }),
  z.strictObject({
    action: z.literal('SIMULATE'),
    leaseVersion,
    intentId: z.uuid(),
    outcome: z.enum(['EXECUTED', 'UNCERTAIN']),
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('RECONCILE'),
    intentId: z.uuid(),
    outcome: z.enum(['EXECUTED', 'NOT_EXECUTED']),
    reason: note,
    idempotencyKey: key,
  }),
  z.strictObject({
    action: z.literal('RECONCILE_UNSTARTED'),
    leaseVersion,
    evidence: z.literal('NO_COMMITTED_INTENT'),
    idempotencyKey: key,
  }),
]);
export type DigitalManualStagingCommand = z.infer<typeof digitalManualStagingCommandSchema>;
