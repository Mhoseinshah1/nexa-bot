import { z } from 'zod';
import {
  KNOWLEDGE_AUTOMATION_POLICIES,
  SUPPORT_KNOWLEDGE_ARTICLE_STATES,
  SUPPORT_KNOWLEDGE_CATEGORIES,
  SUPPORT_KNOWLEDGE_LIMITS,
  supportKnowledgeContentSchema,
} from './support-knowledge.js';

export const SUPPORT_KNOWLEDGE_PACKAGE_BYTES = 16 * 1024 * 1024;
export const SUPPORT_KNOWLEDGE_IMPORT_BATCH = 100;
export const KNOWLEDGE_PLATFORMS = ['WINDOWS', 'MACOS', 'LINUX', 'ANDROID', 'IOS'] as const;

const externalId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u);
const phrase = z.string().trim().min(1).max(120);
const portableTroubleshootingSteps = z
  .array(
    z.strictObject({
      no: z.number().int().min(1).max(32),
      text: z.string().trim().min(1).max(600),
    }),
  )
  .min(1)
  .max(32)
  .refine((steps) => steps.every((step, index) => step.no === index + 1), {
    message: 'Number the troubleshooting steps consecutively from one.',
  });
export const portableKnowledgeMetadataSchema = z
  .object({
    reference: externalId.optional(),
    platform: z.enum(KNOWLEDGE_PLATFORMS).optional(),
    app: phrase.optional(),
    errorSignatures: z.array(phrase).max(8).optional(),
    aliases: z.array(phrase).max(8).optional(),
    related: z.array(externalId).max(8).optional(),
    steps: portableTroubleshootingSteps.optional(),
    automation: z.enum(KNOWLEDGE_AUTOMATION_POLICIES).default('HUMAN_REVIEW'),
  })
  .strict();
export type PortableKnowledgeMetadata = z.infer<typeof portableKnowledgeMetadataSchema>;

const legacyRow = z
  .object({
    idempotencyKey: externalId.min(8),
    content: supportKnowledgeContentSchema,
    publish: z.boolean().optional(),
  })
  .strict();

export const portableKnowledgeRowSchema = z
  .object({
    externalId,
    content: supportKnowledgeContentSchema,
    metadata: portableKnowledgeMetadataSchema.optional(),
    review: z
      .object({
        state: z.enum(SUPPORT_KNOWLEDGE_ARTICLE_STATES),
        revision: z.number().int().nonnegative(),
        updatedAt: z.iso.datetime({ offset: true }),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PortableKnowledgeRow = z.infer<typeof portableKnowledgeRowSchema>;

export const portableKnowledgeLegacyRowSchema = legacyRow.transform(
  ({ idempotencyKey, content }) => ({
    externalId: idempotencyKey,
    content,
  }),
);

export const portableKnowledgePackageSchema = z
  .object({
    version: z.literal(1),
    articles: z.array(portableKnowledgeRowSchema).max(SUPPORT_KNOWLEDGE_LIMITS.articles),
  })
  .strict();

// Validate the envelope separately so one bad row does not hide every valid one.
export const portableKnowledgeImportSchema = z.union([
  z.array(z.unknown()).max(SUPPORT_KNOWLEDGE_LIMITS.articles),
  portableKnowledgePackageSchema.extend({
    articles: z.array(z.unknown()).max(SUPPORT_KNOWLEDGE_LIMITS.articles),
  }),
]);

export const portableKnowledgeSelectionSchema = z
  .object({
    document: portableKnowledgeImportSchema,
    rows: z
      .array(
        z
          .number()
          .int()
          .nonnegative()
          .max(SUPPORT_KNOWLEDGE_LIMITS.articles - 1),
      )
      .min(1)
      .max(SUPPORT_KNOWLEDGE_IMPORT_BATCH)
      .refine((rows) => new Set(rows).size === rows.length),
    idempotencyKey: z.string().min(8).max(128),
    replacements: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .nonnegative()
              .max(SUPPORT_KNOWLEDGE_LIMITS.articles - 1),
            articleId: z.uuid(),
            expectedVersion: z.number().int().positive(),
          })
          .strict(),
      )
      .max(SUPPORT_KNOWLEDGE_IMPORT_BATCH)
      .default([]),
  })
  .strict();

export const portableKnowledgeExportFilterSchema = z
  .object({
    category: z.enum(SUPPORT_KNOWLEDGE_CATEGORIES).optional(),
    state: z.enum(SUPPORT_KNOWLEDGE_ARTICLE_STATES).optional(),
    ids: z.array(z.uuid()).max(SUPPORT_KNOWLEDGE_LIMITS.articles).optional(),
  })
  .strict();

const portableKnowledgeStatus = z.enum([
  'NEW',
  'UNCHANGED',
  'DUPLICATE',
  'CONFLICT',
  'INVALID',
  'IMPORTED',
  'LIMIT',
]);
export type PortableKnowledgeStatus = z.infer<typeof portableKnowledgeStatus>;
export const portableKnowledgeImportResultSchema = z
  .object({
    rows: z.array(
      z
        .object({
          row: z.number().int().nonnegative(),
          status: portableKnowledgeStatus,
          title: z.string().optional(),
          fields: z.array(z.string()).optional(),
          articleId: z.uuid().optional(),
          expectedVersion: z.number().int().positive().optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type PortableKnowledgeImportResult = z.infer<typeof portableKnowledgeImportResultSchema>;

export const SUPPORT_KNOWLEDGE_PORTABLE_ROUTES = {
  preview: '/support-knowledge/import/preview',
  import: '/support-knowledge/import',
  export: '/support-knowledge/export',
  matches: '/support-knowledge/matches',
} as const;

export const supportKnowledgeMatchQuerySchema = z
  .object({
    question: z.string().trim().min(1).max(1000),
    platform: z.enum(KNOWLEDGE_PLATFORMS).optional(),
    draftIds: z.array(z.uuid()).max(5).default([]),
  })
  .strict();
export const supportKnowledgeMatchResultSchema = z
  .object({
    matches: z
      .array(
        z
          .object({
            reference: externalId,
            title: z.string(),
            state: z.enum(SUPPORT_KNOWLEDGE_ARTICLE_STATES),
            automation: z.enum(KNOWLEDGE_AUTOMATION_POLICIES),
            reason: z.enum(['EXACT_SIGNATURE', 'WEIGHTED_RELEVANCE']),
          })
          .strict(),
      )
      .max(5),
    available: z.number().int().nonnegative(),
    elapsedMs: z.number().int().nonnegative(),
  })
  .strict();
