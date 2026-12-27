import { z } from 'zod';
import { tenantMediaSchema } from './http.js';

/**
 * The bot's answer to `/start`: its text (two templates) and, optionally, a picture.
 *
 * With `start_welcome_image` on and a picture stored in the `START_WELCOME` media slot, `/start` is
 * ONE photo message with the text as its caption and the main menu keyboard on it. Otherwise it is
 * the text message it always was. The text is sent alone only when Telegram definitely did not
 * take the photo; when it may have, nothing more is sent.
 */
export const WELCOME_MESSAGE_KEYS = ['bot.start.welcome', 'bot.start.welcome_back'] as const;
export const WELCOME_IMAGE_FLAG = 'start_welcome_image' as const;
/** Telegram's own bound on a photo's caption, in characters. */
export const WELCOME_CAPTION_MAX = 1024;

export const WELCOME_MESSAGE_ROUTES = {
  state: '/welcome-message',
  image: '/welcome-message/image',
  test: '/welcome-message/test',
} as const;

export const welcomeMessageStateSchema = z.strictObject({
  enabled: z.boolean(),
  image: tenantMediaSchema.nullable(),
  messages: z.array(
    z.strictObject({
      key: z.enum(WELCOME_MESSAGE_KEYS),
      /** Rendered for a sample customer. */
      text: z.string(),
      length: z.number().int().nonnegative(),
      /** Whether it goes under the picture. Too long, it is sent as text without the picture. */
      fits: z.boolean(),
    }),
  ),
  /** Whether this administrator has a Telegram chat with the bot for a test to go to. */
  mayTest: z.boolean(),
});
export type WelcomeMessageState = z.infer<typeof welcomeMessageStateSchema>;

export const welcomeMessageTestSchema = z.strictObject({
  key: z.enum(WELCOME_MESSAGE_KEYS),
  idempotencyKey: z.string().min(8).max(128),
});
export const welcomeMessageTestedSchema = z.strictObject({
  /** `TEXT_ONLY`: the picture was refused and the text arrived without it. */
  outcome: z.enum(['SENT', 'TEXT_ONLY', 'UNCONFIRMED', 'RATE_LIMITED', 'NOT_SENT']),
});
export type WelcomeMessageTested = z.infer<typeof welcomeMessageTestedSchema>;
