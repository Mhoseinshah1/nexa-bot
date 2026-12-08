import { SUPPORT_AI_DECISION_JSON_SCHEMA } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { generateProviderText } from '../../apps/api/src/modules/control/support-ai/application/provider-text-attempt.js';
import type {
  SupportAiAdapter,
  SupportAiRequest,
} from '../../apps/api/src/modules/control/support-ai/application/ports.js';

const credential = { apiKey: 'fixture-only', region: null } as const;
const request: SupportAiRequest = {
  system: 'tone synthetic@example.test',
  messages: [{ role: 'user', text: 'HTTP 403 on v2rayNG; vless://synthetic' }],
  model: 'gpt-4.1-mini',
  maxOutputTokens: 32,
  timeoutMs: 1000,
  jsonSchema: SUPPORT_AI_DECISION_JSON_SCHEMA,
  schemaName: 'support_decision',
};

function testAdapter() {
  const generate = vi.fn<SupportAiAdapter['generate']>().mockResolvedValue({
    outcome: 'TEMPORARY',
    code: 'fixture',
  });
  const adapter: SupportAiAdapter = {
    provider: 'OPENAI',
    capabilities: {
      structuredOutput: true,
      vision: false,
      imageMediaTypes: [],
      maxImageBytes: 0,
    },
    generate,
    testConnection: vi.fn(),
  };
  return { adapter, generate };
}

describe('final provider text attempt', () => {
  it('passes sanitised final text and the trusted schema to a mocked adapter', async () => {
    const { adapter, generate } = testAdapter();
    await expect(generateProviderText(adapter, credential, request)).resolves.toEqual({
      outcome: 'TEMPORARY',
      code: 'fixture',
    });
    expect(generate).toHaveBeenCalledOnce();
    const outbound = generate.mock.calls[0]?.[1];
    expect(outbound?.system).toBe('tone [REDACTED:EMAIL]');
    expect(outbound?.messages[0]?.text).toBe('HTTP 403 on v2rayNG; [REDACTED:SUBSCRIPTION_LINK]');
    expect(outbound?.jsonSchema).toBe(SUPPORT_AI_DECISION_JSON_SCHEMA);
  });

  it.each(['gpt-4o-2024-08-06', 'claude-sonnet-4-20250514'])(
    'preserves dated model routing identifiers (%s)',
    async (model) => {
      const { adapter, generate } = testAdapter();
      await generateProviderText(adapter, credential, { ...request, model });
      expect(generate.mock.calls[0]?.[1].model).toBe(model);
    },
  );

  it.each<Partial<SupportAiRequest>>([
    { schemaName: 'untrusted' },
    { jsonSchema: { description: 'synthetic@example.test' } },
    { model: 'sk-fixture1234567890' },
    { model: 'sk-fixture1234567890-2024-08-06' },
    { model: 'https://fake.example.test/arbitrary' },
    {
      messages: [
        {
          role: 'user',
          text: 'fixture',
          images: [{ mediaType: 'image/png', base64: 'iVBORw0KGgo=' }],
        },
      ],
    },
    { system: 'a'.repeat(96 * 1024 + 1) },
  ])('refuses invalid attempts before the adapter (%#)', async (override) => {
    const { adapter, generate } = testAdapter();
    await expect(
      generateProviderText(adapter, credential, { ...request, ...override }),
    ).resolves.toEqual({ outcome: 'TEMPORARY', code: 'support_ai.egress_blocked' });
    expect(generate).not.toHaveBeenCalled();
  });
});
