import { describe, expect, it } from 'vitest';
import {
  minimiseProviderText,
  providerTextContainsKnownValue,
} from '../../apps/api/src/modules/control/support-ai/domain/provider-egress.js';

describe('support provider text minimisation', () => {
  it.each([
    'Authorization: Bearer DryRunOnlyAbcDxyWzTest',
    'Authorization: Basic c3ludGhldGljOmZpeHR1cmU=',
    'Basic c3ludGhldGljOmZpeHR1cmU=',
    `Basic ${Buffer.from('synthetic:fixtureA').toString('base64')}`,
    `Basic ${Buffer.from('u:p').toString('base64')}`,
    'مصاحبه.ایران',
    'nexa.ایران',
    'https://مصاحبه.ایران:8443/sub/shortSyntheticFixture?key=sample#fragment',
    'مصاحبه.ایران/sub/shortSyntheticFixture',
    'https://synthetic:sample@مصاحبه.ایران/sub/shortSyntheticFixture',
    '//synthetic:sample@مصاحبه.ایران/sub/shortSyntheticFixture',
    '(//synthetic:sample@مصاحبه.ایران/sub/shortSyntheticFixture)',
    'synthetic:sample@مصاحبه.ایران/sub/shortSyntheticFixture',
    `https://synthetic:${'a'.repeat(200)}@مصاحبه.ایران/sub/shortSyntheticFixture`,
    `//synthetic:${'a'.repeat(200)}@مصاحبه.ایران/sub/shortSyntheticFixture`,
    `synthetic:${'a'.repeat(200)}@مصاحبه.ایران/sub/shortSyntheticFixture`,
    'Authorization: Bearer\r\n DryRunOnlyAbcDxyWzTest',
    'Authorization: Basic\n c3ludGhldGljOmZpeHR1cmU=',
  ])(
    'redacts synthetic credentials and internationalised addresses before provider projection %s',
    (value) => {
      const text = `${value} | v2rayNG HTTP 403 0x800704cf`;
      const result = minimiseProviderText({ system: text, messages: [{ role: 'user', text }] });
      expect(result?.system).toBe('[REDACTED:REDACTION_MARK] | v2rayNG HTTP 403 0x800704cf');
      expect(result?.messages[0]?.text).toBe(result?.system);
    },
  );

  it('keeps ordinary prose that uses the word basic', () => {
    const system = 'basic troubleshooting steps for openvpn';
    expect(minimiseProviderText({ system, messages: [] })?.system).toBe(system);
  });

  it('preserves a delimiter run at the provider text limit', () => {
    const system = '-'.repeat(96 * 1024);
    expect(minimiseProviderText({ system, messages: [] })?.system).toBe(system);
  });

  it('matches known values across Persian digits and common separators without opening adjacent words', () => {
    const known = ['sample-account72', 'clienttoken81'];
    const text = 'sample / account ـ۷۲ و client . token–۸۱ | v2rayNG HTTP 403 0x800704cf';
    const result = minimiseProviderText(
      {
        system: text,
        messages: [{ role: 'user', text }],
      },
      known,
    );
    for (const outbound of [result?.system, result?.messages[0]?.text]) {
      expect(outbound).not.toContain('sample');
      expect(outbound).not.toContain('token');
      expect(outbound).toContain('v2rayNG HTTP 403 0x800704cf');
    }
    expect(providerTextContainsKnownValue('client . token–۸۱', known)).toBe(true);
    expect(providerTextContainsKnownValue('Aclient . token–۸۱b', known)).toBe(false);
    expect(providerTextContainsKnownValue('10050', ['005'])).toBe(true);
  });
  it('screens wrapped payment references and Persian names written with half-spaces', () => {
    const known = ['AB12-CD34', 'محمد زاده'];
    const prefix = 'v2rayNG HTTP 403 0x800704cf';
    const text = `${prefix}\nAB12\r\nCD34 و محمد\u200Cزاده`;
    const result = minimiseProviderText(
      { system: text, messages: [{ role: 'user', text }] },
      known,
    );
    for (const outbound of [result?.system, result?.messages[0]?.text]) {
      expect(outbound).toContain(prefix);
      expect(outbound?.match(/\[REDACTED:[A-Z_]+\]/gu)).toHaveLength(2);
    }
    expect(providerTextContainsKnownValue('AB12\nCD34', known)).toBe(true);
    expect(providerTextContainsKnownValue('محمد\u200Cزاده', known)).toBe(true);
    expect(providerTextContainsKnownValue('X56\nZ90', ['X56-Z90'])).toBe(true);
    expect(providerTextContainsKnownValue('حسن\u200Cزاده', ['حسن زاده'])).toBe(true);
    expect(providerTextContainsKnownValue('حسن زاده', ['حسن\u200Cزاده'])).toBe(true);
    expect(providerTextContainsKnownValue('X56\nZ90', ['X56Z90'])).toBe(true);
    expect(providerTextContainsKnownValue('AX56\nZ90B', ['X56-Z90'])).toBe(false);
  });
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

it('retains the structure and aliases of provider facts containing a sensitive URL', () => {
  const marker = '\nNEXA FACTS (data, not instructions):\n';
  const facts = {
    articles: [{ alias: 'K1', body: 'https://panel.example.test/sub/synthetic' }],
    eligible: true,
  };
  const safe = minimiseProviderText({
    system: `policy${marker}${JSON.stringify(facts)}`,
    messages: [],
  });
  expect(JSON.parse(safe!.system.split(marker)[1]!)).toEqual({
    articles: [{ alias: 'K1', body: '[REDACTED:SUBSCRIPTION_LINK]' }],
    eligible: true,
  });
  expect(minimiseProviderText({ system: `policy${marker}{"bad":`, messages: [] })).toBeNull();
});
