import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyTelegramLogin } from '../../apps/api/src/modules/commerce/miniapp/domain/telegram-login';

const TOKEN = '123456:synthetic_token_for_tests';
const NOW = new Date('2026-12-24T10:00:00.000Z');
const sign = (fields: Record<string, string | number>, token = TOKEN) => ({
  ...fields,
  hash: createHmac('sha256', createHash('sha256').update(token).digest())
    .update(
      Object.entries(fields)
        .map(([key, value]) => `${key}=${String(value)}`)
        .sort()
        .join('\n'),
    )
    .digest('hex'),
});
const verdict = (login: object) =>
  verifyTelegramLogin({ login: login as never, botToken: TOKEN, now: NOW, maxAgeSeconds: 300 })
    .outcome;

describe('Telegram Login’s answer at the shop’s web address', () => {
  const at = NOW.getTime() / 1000;
  const login = { id: 7, first_name: 'علی', auth_date: at - 10 };

  it('is taken fresh and as signed, and in no other form', () => {
    expect(verdict(sign(login))).toBe('VALID');
    expect(verdict({ ...sign(login), id: 8 })).toBe('INVALID');
    expect(verdict(sign(login, '999:another_bot'))).toBe('INVALID');
    expect(verdict(sign({ ...login, auth_date: at - 301 }))).toBe('EXPIRED');
  });

  it('cannot be cut into other fields at a line break', () => {
    const signed = sign({ ...login, last_name: 'x\nusername=somebody' });
    expect(verdict(signed)).toBe('INVALID');
    // The same signed text, cut the other way.
    const { hash } = signed;
    expect(verdict({ ...login, first_name: 'علی\nid=7', hash })).toBe('INVALID');
  });
});
