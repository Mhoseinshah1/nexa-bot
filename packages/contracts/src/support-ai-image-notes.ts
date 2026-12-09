import { z } from 'zod';
import { SUPPORT_AI_VISION_MAX_IMAGES } from './support-ai.js';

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
