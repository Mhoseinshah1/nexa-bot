import { describe, expect, it } from 'vitest';
import { minimiseProviderText } from '../../apps/api/src/modules/control/support-ai/domain/provider-egress.js';

describe('support provider text minimisation', () => {
  it.each([
    '۶۰۳۷ ۹۹۷۵ ۱۲۳۴ ۵۶۷۸',
    '6037997512345678',
    '+۹۸۹۱۲۱۲۳۴۵۶۷',
    '00989121234567',
    'synthetic@example.test',
    'synthetic@exam\u200Bple.test',
    'vless://synthetic',
    'vmess:\\/\\/synthetic',
    'https://panel.example.test/sub/synthetic',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.fixture',
    'password is synthetic',
  ])('removes planted values from every outbound text position (%s)', (value) => {
    const text = `v2rayNG HTTP 403 0x800704cf; ${value}`;
    const result = minimiseProviderText({
      system: text,
      messages: [
        { role: 'user', text },
        { role: 'assistant', text },
      ],
    });
    expect(result).not.toBeNull();
    for (const outbound of [result?.system, ...result!.messages.map((message) => message.text)]) {
      expect(outbound).not.toContain(value);
      expect(outbound).toContain('[REDACTED:');
      expect(outbound).toContain('v2rayNG HTTP 403 0x800704cf');
    }
    expect(JSON.stringify(result)).not.toContain('synthetic');
  });

  it('refuses oversized payloads instead of sending a partial value', () => {
    expect(minimiseProviderText({ system: 'a'.repeat(96 * 1024 + 1), messages: [] })).toBeNull();
    expect(
      minimiseProviderText({
        system: '',
        messages: Array.from({ length: 65 }, () => ({ role: 'user', text: '' })),
      }),
    ).toBeNull();
  });
});
