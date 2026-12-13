import { z } from 'zod';
import { uuidV7Schema } from './ids.js';

export const SUPPORT_AI_IMAGE_REVIEW_ROUTES = {
  preview: '/support-ai/image-review/preview',
  approve: (reviewId: string) => `/support-ai/image-review/${encodeURIComponent(reviewId)}/approve`,
} as const;

export const SUPPORT_AI_IMAGE_REVIEW_ID_HEADER = 'x-nexa-image-review-id';
export const SUPPORT_AI_IMAGE_REVIEW_SHA256_HEADER = 'x-nexa-image-sha256';

export const SUPPORT_AI_IMAGE_REVIEW_CHANNELS = ['BUSINESS', 'TICKET'] as const;
export const supportAiImageReviewPreviewSchema = z.strictObject({
  channel: z.enum(SUPPORT_AI_IMAGE_REVIEW_CHANNELS),
  threadId: uuidV7Schema,
  messageId: uuidV7Schema,
  idempotencyKey: z.string().min(8).max(128),
});
export type SupportAiImageReviewPreview = z.infer<typeof supportAiImageReviewPreviewSchema>;

export const supportAiImageReviewApproveSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(128),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  confirmed: z.literal(true),
});
export type SupportAiImageReviewApprove = z.infer<typeof supportAiImageReviewApproveSchema>;

export const supportAiImageReviewApprovedSchema = z.strictObject({
  approvedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type SupportAiImageReviewApproved = z.infer<typeof supportAiImageReviewApprovedSchema>;
