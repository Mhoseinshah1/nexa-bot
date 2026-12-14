import { z } from 'zod';
import { KNOWLEDGE_PLATFORMS } from './support-knowledge-portable.js';

export const SUPPORT_TROUBLESHOOTING_SYMPTOMS = [
  'NO_CONNECT',
  'NO_TRAFFIC',
  'ONE_DESTINATION',
  'SLOW',
  'DISCONNECTS',
  'IMPORT_FAILED',
  'APP_ERROR',
  'ACCOUNT',
] as const;

/** A locally selected next step. These names are never supplied by a model. */
export const SUPPORT_TROUBLESHOOTING_REPLY_KINDS = [
  'CHOOSE_SERVICE',
  'PLATFORM',
  'APP',
  'SYMPTOM',
  'ERROR_TEXT',
  'EXPIRED',
  'EXHAUSTED',
  'PENDING',
  'ACCOUNT_UNVERIFIED',
] as const;
export type SupportTroubleshootingReplyKind = (typeof SUPPORT_TROUBLESHOOTING_REPLY_KINDS)[number];

const approvedStepSchema = z
  .object({
    articleId: z.uuid(),
    revision: z.number().int().positive(),
    number: z.number().int().min(1).max(32),
    author: z.enum(['AI', 'STAFF']),
    result: z.enum(['FAILED', 'WORKED', 'UNKNOWN']),
    recordedAt: z.iso.datetime(),
  })
  .strict();

/** Exact native response to a delivered step. Stored separately from the episode evidence. */
export const supportTroubleshootingFailedStepSourceSchema = approvedStepSchema
  .pick({ articleId: true, revision: true, number: true, recordedAt: true })
  .extend({
    messageId: z.uuid(),
    businessVersion: z.number().int().positive().optional(),
  })
  .strict();
export type SupportTroubleshootingFailedStepSource = z.infer<
  typeof supportTroubleshootingFailedStepSourceSchema
>;

/** Only structured reviewed or observed information goes in the episode record. */
export const supportTroubleshootingEvidenceSchema = z
  .object({
    platform: z.enum(KNOWLEDGE_PLATFORMS).optional(),
    clientAppId: z.uuid().optional(),
    network: z.enum(['CELLULAR', 'WIFI', 'WIRED']).optional(),
    symptom: z.enum(SUPPORT_TROUBLESHOOTING_SYMPTOMS).optional(),
    /** Exact codes or signatures already present in approved knowledge. */
    errorReferences: z
      .array(
        z
          .object({
            articleId: z.uuid(),
            ordinal: z.number().int().min(0).max(7),
            /** Historical observations can be read, but use requires a known exact revision. */
            revision: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    steps: z.array(approvedStepSchema).max(20).optional(),
    evidenceAsked: z.enum(['ERROR_TEXT', 'SCREENSHOT']).optional(),
    /** A shadow observation of the owned service list; never a durable selection. */
    ownedServiceChoices: z.enum(['NONE', 'UNIQUE', 'MULTIPLE']).optional(),
    /** Outcome of a same-scope shadow check at the time of this observation. */
    shadowAssessment: z
      .strictObject({
        account: z.enum([
          'NO_SELECTION',
          'CURRENT_ACCOUNT',
          'UNKNOWN_USAGE',
          'EXPIRED',
          'EXHAUSTED',
          'SUSPENDED',
          'PENDING',
          'UNRECONCILED',
          'TERMINATED',
        ]),
        next: z
          .enum(['ACCOUNT', 'CHOOSE_SERVICE', 'PLATFORM', 'APP', 'SYMPTOM', 'ERROR_TEXT'])
          .nullable(),
      })
      .optional(),
    /** Local replay fence for the exact customer message and optional edit revision. */
    customerTurn: z
      .object({
        messageId: z.uuid(),
        businessVersion: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type SupportTroubleshootingEvidence = z.infer<typeof supportTroubleshootingEvidenceSchema>;

/** Exposed beside, rather than inside, the strict troubleshooting snapshot. */
export const supportTroubleshootingAccountSchema = z.strictObject({
  status: z.enum([
    'CURRENT_ACCOUNT',
    'UNKNOWN_USAGE',
    'MISSING_ON_PANEL',
    'EXPIRED',
    'EXHAUSTED',
    'SUSPENDED',
    'PENDING',
    'UNRECONCILED',
    'TERMINATED',
  ]),
  usageVerifiedAt: z.iso.datetime().optional(),
});
export type SupportTroubleshootingAccount = z.infer<typeof supportTroubleshootingAccountSchema>;

/** Staff-only shadow results. No customer text, identifiers, service references or selections. */
export const supportTroubleshootingOperatorViewSchema = supportTroubleshootingEvidenceSchema
  .pick({ platform: true, network: true, symptom: true })
  .extend({
    observedAt: z.iso.datetime(),
    nextCheck: supportTroubleshootingEvidenceSchema.shape.shadowAssessment
      .unwrap()
      .shape.next.unwrap()
      .optional(),
    app: z.string().min(1).max(120).optional(),
    errorsMatched: z.number().int().min(0).max(8),
    steps: z.array(approvedStepSchema.pick({ number: true, author: true, result: true })).max(20),
  });

export type SupportTroubleshootingOperatorView = z.infer<
  typeof supportTroubleshootingOperatorViewSchema
>;
