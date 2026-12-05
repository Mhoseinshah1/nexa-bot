import { describe, expect, it } from 'vitest';
import {
  PLACEHOLDER_TOKEN_PATTERN,
  TEMPLATE_BODY_MAX_LENGTH,
  TERMS_BODY_MAX_LENGTH,
  TERMS_TEMPLATE_MAX_LENGTH,
  TERMS_TITLE_MAX_LENGTH,
  money,
  placeholderTokensIn,
  templateDefinition,
  validateTemplateBody,
  validateTemplateValues,
  type TemplateDefinition,
} from '@nexa/contracts';
import { CATALOGUE_FA, escapeTelegramHtml, renderTemplateBody } from '@nexa/i18n';

const kinds = (body: string, key: 'bot.ping.reply' | 'bot.unknown_command' = 'bot.ping.reply') =>
  validateTemplateBody(templateDefinition(key), body).map((issue) => issue.kind);

/**
 * A declaration that is not in the registry.
 *
 * Used to exercise placeholder types no registered key uses yet. The type
 * vocabulary is a Phase 0 contract; registering a real key just to test MONEY
 * would put a template in the catalogue with nothing to send it.
 */
const synthetic: TemplateDefinition = {
  key: 'test.synthetic',
  description: 'Not registered. Exists only in this file.',
  format: 'PLAIN_TEXT',
  placeholders: [
    { token: 'price', type: 'MONEY', description: 'An amount.', required: true, repeatable: false },
    {
      token: 'gigabytes',
      type: 'BYTES',
      description: 'A size.',
      required: false,
      repeatable: false,
    },
    {
      token: 'days',
      type: 'DURATION_DAYS',
      description: 'A duration.',
      required: false,
      repeatable: true,
    },
  ],
};

describe('placeholder syntax', () => {
  it('treats an ASCII identifier in braces as a token', () => {
    expect(placeholderTokensIn('hello {first_name} and {x1}')).toEqual(['first_name', 'x1']);
  });

  it('leaves non-identifier braces alone, so a Persian caption survives', () => {
    // `اشتراک رایگان {تست}` is a live legacy button caption in which the braces
    // are decoration. A substitution engine that treated every {…} as a
    // variable would erase it (C-TXT-009).
    expect(placeholderTokensIn('اشتراک رایگان {تست}')).toEqual([]);
    expect(placeholderTokensIn('{1}')).toEqual([]);
    expect(placeholderTokensIn('{ spaced }')).toEqual([]);
  });

  it('agrees with the exported pattern', () => {
    expect(PLACEHOLDER_TOKEN_PATTERN.test('first_name')).toBe(true);
    expect(PLACEHOLDER_TOKEN_PATTERN.test('1name')).toBe(false);
    expect(PLACEHOLDER_TOKEN_PATTERN.test('تست')).toBe(false);
  });
});

describe('validateTemplateBody', () => {
  it('accepts direct emoji in welcome text without relaxing placeholder or keyboard validation', () => {
    const marker = '{icon:4996984691283199142:⚡️}';
    for (const key of ['bot.start.welcome', 'bot.start.welcome_back'] as const) {
      const definition = templateDefinition(key);
      expect(validateTemplateBody(definition, `سلام {firstName} ${marker}\n${marker}`)).toEqual([]);
      expect(validateTemplateBody(definition, `${marker} {unknown}`)).toMatchObject([
        { kind: 'UNKNOWN_PLACEHOLDER', token: 'unknown' },
      ]);
      expect(validateTemplateBody(definition, 'سلام {icon:not-a-number:⚡️}')).toMatchObject([
        { kind: 'UNKNOWN_ICON' },
      ]);
    }
    expect(
      validateTemplateBody(templateDefinition('bot.menu.wallet'), `کیف پول ${marker}`),
    ).toMatchObject([{ kind: 'UNKNOWN_ICON' }]);
  });

  it('accepts direct emoji in HTML text and refuses it inside quoted tag syntax', () => {
    const key = 'bot.payment.transfer_instructions';
    const definition = templateDefinition(key);
    const marker = '{icon:4996984691283199142:⚡️}';
    const body = CATALOGUE_FA[key];
    expect(validateTemplateBody(definition, `${body}\n<b>${marker}</b>`)).toEqual([]);
    expect(validateTemplateBody(definition, `${body}\n<code>${marker}</code>`)).toMatchObject([
      { kind: 'UNKNOWN_ICON' },
    ]);
    expect(
      validateTemplateBody(
        definition,
        `${body}\n<pre><code class="language-x>y">${marker}</code></pre>`,
      ),
    ).toMatchObject([{ kind: 'UNKNOWN_ICON' }]);
    expect(
      validateTemplateBody(
        definition,
        `${body}\n<a href="https://example.test/>${marker}">راهنما</a>`,
      ),
    ).toMatchObject([{ kind: 'UNKNOWN_ICON' }]);
  });

  it('accepts a body that uses exactly what the key declares', () => {
    expect(
      validateTemplateBody(templateDefinition('bot.ping.reply'), 'سلام {correlationId}'),
    ).toEqual([]);
  });

  it('rejects a token the key does not declare, rather than shipping it literally', () => {
    // A mistyped {correlationI} would otherwise reach customers as the four
    // characters "{cor…}" — visible, permanent, and reported as a bug by them.
    expect(kinds('سلام {correlationI}')).toContain('UNKNOWN_PLACEHOLDER');
  });

  it('rejects dropping a required placeholder', () => {
    expect(kinds('سلام')).toContain('MISSING_REQUIRED_PLACEHOLDER');
  });

  it('accepts a body that predates an OPTIONAL placeholder the key later gained', () => {
    /*
     * The upgrade path, asserted rather than assumed. Found by the Codex review of the
     * WP3 branch.
     *
     * An override is raw persisted source and nothing rewrites it, so an installation
     * that overrode `bot.admin.service` before WP3 holds a body with no `{history}`.
     * Had that token been declared REQUIRED, the operator could still READ their body
     * and never save it again: every attempt refused as MISSING_REQUIRED_PLACEHOLDER,
     * for a token they never wrote. That is the write-only-settings failure the
     * research records, arriving through an upgrade instead of through a screen.
     *
     * The body used here is the one this catalogue shipped BEFORE the placeholder, so
     * the case fails the moment `history` is marked required again.
     */
    const beforeWp3 =
      'مشتری: {customer}\nنام کاربری روی پنل: {username}\nپنل: {panel}\n' +
      'پلن: {product}\nوضعیت: {state}\nتحویل به مشتری: {delivery}\n' +
      'مصرف: {usedTrafficBytes} از {totalTrafficBytes}\nآخرین خواندن مصرف: {syncedAt}\n' +
      'انقضا: {expiresAt}\nآخرین عملیات: {operation}';

    expect(validateTemplateBody(templateDefinition('bot.admin.service'), beforeWp3)).toEqual([]);
  });

  it('rejects repeating a placeholder the key declares single-use', () => {
    expect(kinds('{correlationId} {correlationId}')).toContain('REPEATED_PLACEHOLDER');
  });

  it('rejects an empty or whitespace-only body', () => {
    expect(kinds('   ')).toContain('EMPTY');
  });

  it('rejects a body longer than a Telegram message can carry', () => {
    const body = `{correlationId}${'ا'.repeat(TEMPLATE_BODY_MAX_LENGTH)}`;
    expect(kinds(body)).toContain('TOO_LONG');
  });

  it('bounds the terms frames so the longest title and body still fit one message', () => {
    // Codex 4172817732. Every byte of the frame plus the longest substituted values must
    // fit Telegram's 4,096, the two tokens themselves not credited.
    expect(TERMS_TEMPLATE_MAX_LENGTH + TERMS_TITLE_MAX_LENGTH + TERMS_BODY_MAX_LENGTH).toBe(
      TEMPLATE_BODY_MAX_LENGTH,
    );
    for (const key of ['bot.terms.required', 'bot.terms.updated'] as const) {
      const definition = templateDefinition(key);
      expect(definition.maxLength).toBe(TERMS_TEMPLATE_MAX_LENGTH);
      const frame = (length: number) => {
        const head = '{title}\n{body}\n';
        return head + 'ا'.repeat(length - head.length);
      };
      expect(validateTemplateBody(definition, frame(TERMS_TEMPLATE_MAX_LENGTH))).toEqual([]);
      expect(
        validateTemplateBody(definition, frame(TERMS_TEMPLATE_MAX_LENGTH + 1)).map((i) => i.kind),
      ).toEqual(['TOO_LONG']);
      // The shipped default is within its own ceiling.
      const rendered = renderTemplateBody(definition, CATALOGUE_FA[key], {
        title: 'ع'.repeat(TERMS_TITLE_MAX_LENGTH),
        body: 'ب'.repeat(TERMS_BODY_MAX_LENGTH),
      });
      expect(CATALOGUE_FA[key].length).toBeLessThanOrEqual(TERMS_TEMPLATE_MAX_LENGTH);
      expect(rendered.length).toBeLessThanOrEqual(TEMPLATE_BODY_MAX_LENGTH);
    }
  });

  it('validates per key, never against a global vocabulary', () => {
    // {correlationId} is declared for the ping reply and for nothing else. The
    // legacy {time} means "now" in one template and "service duration" in
    // another; a shared vocabulary would have to be wrong in one of them.
    expect(kinds('{correlationId}', 'bot.unknown_command')).toContain('UNKNOWN_PLACEHOLDER');
  });
});

describe('validateTemplateValues', () => {
  it('refuses a bare number where MONEY is declared', () => {
    // The legacy {price} is a bare number whose unit is typed into the
    // surrounding copy, which is how one card-to-card template says تومان where
    // its twin says ریال for the same token. A number cannot satisfy MONEY here.
    const problems = validateTemplateValues(synthetic, { price: 15000 });
    expect(problems.join(' ')).toContain('{price}');
    expect(problems.join(' ')).toContain('Money');
  });

  it('accepts a Money value for a MONEY placeholder', () => {
    expect(validateTemplateValues(synthetic, { price: money(15000, 'IRT') })).toEqual([]);
  });

  it('accepts a number or a bigint for the numeric placeholder types', () => {
    expect(
      validateTemplateValues(synthetic, { price: money(0, 'IRT'), gigabytes: 5n, days: 30 }),
    ).toEqual([]);
  });

  it('rejects a repeated token unless the declaration says repeatable', () => {
    expect(
      validateTemplateBody(synthetic, '{price} {price} {days} {days}').map((i) => i.kind),
    ).toEqual(['REPEATED_PLACEHOLDER']);
  });

  it('requires a Date for a DATETIME placeholder', () => {
    const problems = validateTemplateValues(templateDefinition('ops.notification.test'), {
      requestedBy: 'مدیر',
      at: '2026-01-01' as unknown as Date,
    });
    expect(problems.join(' ')).toContain('{at}');
  });

  it('reports a missing required value', () => {
    const problems = validateTemplateValues(templateDefinition('ops.notification.test'), {
      requestedBy: 'مدیر',
    });
    expect(problems.join(' ')).toContain('{at}');
  });

  it('accepts values of the declared types', () => {
    expect(
      validateTemplateValues(templateDefinition('ops.notification.test'), {
        requestedBy: 'مدیر',
        at: new Date(0),
      }),
    ).toEqual([]);
  });
});

describe('renderTemplateBody', () => {
  it('substitutes only declared tokens', () => {
    const rendered = renderTemplateBody(
      templateDefinition('bot.ping.reply'),
      '{correlationId} {تست} {other}',
      { correlationId: 'abc' },
    );
    expect(rendered).toBe('abc {تست} {other}');
  });

  it('escapes interpolated values in an HTML-format template', () => {
    // The body's markup is the administrator's; the value is an event message
    // and must not be able to close a tag. An unescaped `<` fails the parse,
    // and the notification that fails is the one telling somebody about it.
    // `bot.service.subscription` is the one HTML-format key a value reaches: the link is
    // rendered in <code>. (The operational event was HTML until Round 4 PR-D made it plain
    // text, so that no value in the operations log needs escaping.)
    const rendered = renderTemplateBody(
      templateDefinition('bot.service.subscription'),
      '<code>{subscriptionUrl}</code>',
      { subscriptionUrl: 'https://x.example/sub?a=<b>down</b>&c=d' },
    );
    expect(rendered).toBe('<code>https://x.example/sub?a=&lt;b&gt;down&lt;/b&gt;&amp;c=d</code>');
  });

  it('does not escape in a plain-text template', () => {
    const rendered = renderTemplateBody(
      templateDefinition('ops.notification.test'),
      '{requestedBy}',
      { requestedBy: 'a < b' },
    );
    expect(rendered).toBe('a < b');
  });

  it('renders money through the single formatter, so no unit is typed by hand', () => {
    const rendered = renderTemplateBody(synthetic, 'مبلغ: {price}', {
      price: money(1500000, 'IRT'),
    });
    expect(rendered).toBe('مبلغ: 1,500,000 تومان');
  });

  it('escapes exactly the five characters Telegram treats as markup', () => {
    expect(escapeTelegramHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});
