import { z } from 'zod';
import { SUPPORT_AI_DECISION_JSON_SCHEMA, SUPPORT_AI_VISION_MAX_IMAGES } from './support-ai.js';

/** Request-local image references reveal neither Telegram file IDs nor conversation IDs. */
export const supportAiImageNoteSchema = z
  .object({
    ref: z.string().regex(/^I[1-4]$/u),
    text: z.string().trim().min(1).max(300),
  })
  .strict();

export const supportAiImageNotesSchema = z
  .array(supportAiImageNoteSchema)
  .max(SUPPORT_AI_VISION_MAX_IMAGES);

export type SupportAiImageNote = z.infer<typeof supportAiImageNoteSchema>;

/** Only an attempt carrying an approved image requests the extra response field. */
export const SUPPORT_AI_IMAGE_DECISION_JSON_SCHEMA: Record<string, unknown> = {
  ...SUPPORT_AI_DECISION_JSON_SCHEMA,
  required: [...(SUPPORT_AI_DECISION_JSON_SCHEMA.required as readonly string[]), 'imageNotes'],
  properties: {
    ...(SUPPORT_AI_DECISION_JSON_SCHEMA.properties as Readonly<Record<string, unknown>>),
    imageNotes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'text'],
        properties: { ref: { type: 'string' }, text: { type: 'string' } },
      },
    },
  },
};
