import { createHash, createHmac } from 'node:crypto';
import { MINIAPP_INIT_DATA_CLOCK_SKEW_SECONDS, type TelegramLogin } from '@nexa/contracts';
import { dataCheckString, hashesMatch, type InitDataVerdict } from './init-data.js';

/**
 * Telegram Login's answer ("Checking authorization"): the same data-check-string as a Mini App
 * launch, with `SHA256(bot_token)` as the key. A launch can therefore never pass for a login, nor
 * a login for a launch: the two are signed with different keys.
 */
export function verifyTelegramLogin(input: {
  readonly login: TelegramLogin;
  readonly botToken: string;
  readonly now: Date;
  readonly maxAgeSeconds: number;
}): InitDataVerdict {
  const { hash, ...fields } = input.login;
  const signed = new Map(Object.entries(fields).map(([key, value]) => [key, String(value)]));
  // A line break inside a field would let one signed text be cut into other fields.
  if ([...signed].some((field) => field.join('').includes('\n'))) return { outcome: 'INVALID' };
  const key = createHash('sha256').update(input.botToken).digest();
  const expected = createHmac('sha256', key).update(dataCheckString(signed)).digest('hex');
  if (!hashesMatch(hash, expected)) return { outcome: 'INVALID' };
  const age = input.now.getTime() / 1000 - fields.auth_date;
  if (age > input.maxAgeSeconds || age < -MINIAPP_INIT_DATA_CLOCK_SKEW_SECONDS) {
    return { outcome: 'EXPIRED' };
  }
  const { auth_date, ...from } = fields;
  return {
    outcome: 'VALID',
    hash,
    authDate: new Date(auth_date * 1000),
    user: from as { readonly id: number },
    from: { ...from, is_bot: false },
    startParam: null,
  };
}

/** Where the shop sends a visitor to sign in, and Telegram sends them back from. */
export function telegramLoginUrl(botToken: string, shopUrl: string): string | null {
  const botId = /^([0-9]+):/u.exec(botToken)?.[1];
  if (botId === undefined) return null;
  const query = new URLSearchParams({
    bot_id: botId,
    origin: new URL(shopUrl).origin,
    return_to: shopUrl,
  });
  return `https://oauth.telegram.org/auth?${query.toString()}`;
}
