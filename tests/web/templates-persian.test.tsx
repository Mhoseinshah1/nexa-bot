import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
  templateDefinition,
  templateViewSchema,
  type TemplateKey,
} from '@nexa/contracts';
import { ContentPage } from '../../apps/web/src/pages/content';
import { t } from '../../apps/web/src/i18n/web.fa';
import { PLACEHOLDER_LABELS_FA, TEMPLATE_COPY_FA } from '../../apps/web/src/i18n/templates.fa';
import { renderPage, setting, stubApi } from './harness';

/**
 * The template screen, in Persian (WP-A3).
 *
 * Fixtures are built from the REAL catalogue declaration of each key and parsed by the
 * frozen schema, so the English descriptions these cases assert are absent are the ones
 * the server really sends.
 */
const view = (key: TemplateKey, body: string, over: Record<string, unknown> = {}) => {
  const definition = templateDefinition(key);
  return templateViewSchema.parse({
    key,
    locale: 'fa',
    description: definition.description,
    format: definition.format,
    maxLength: definition.maxLength ?? 4096,
    body,
    defaultBody: body,
    overrideBody: null,
    source: 'DEFAULT',
    overrideSuppressed: false,
    version: null,
    revision: null,
    updatedAt: null,
    updatedByAdminId: null,
    placeholders: definition.placeholders.map((placeholder) => ({ ...placeholder })),
    ...over,
  });
};

const BALANCE = 'bot.wallet.balance';
const CANCELLED = 'bot.order.cancelled';
const LINKED = 'bot.admin.linked';

const balance = () => view(BALANCE, 'موجودی کیف پول شما: {balance}');
const cancelled = () => view(CANCELLED, 'سفارش لغو شد.');
const linked = () => view(LINKED, 'دسترسی تلگرام برای {username} ثبت شد.');

const nameOf = (key: TemplateKey) => TEMPLATE_COPY_FA[key]?.[0] ?? '';
const descriptionOf = (key: TemplateKey) => TEMPLATE_COPY_FA[key]?.[1] ?? '';
const editor = (key: string) => document.getElementById(`body-${key}`) as HTMLTextAreaElement;
/**
 * Whether the search or a filter hid this template from the list. The editor column shows
 * one card at a time, so the LIST ITEM is what a search finds or hides; every card stays
 * mounted (see the draft case below).
 */
const hidden = (key: string) =>
  // B5: a row the filters leave out is not drawn at all, which reads as hidden just the same.
  document.getElementById(`template-item-${key}`) === null ||
  document.getElementById(`template-item-${key}`)?.closest('[hidden]') !== null;
/** Opens a template's card in the editor column, as an operator picks it from the list. */
const open = (key: string) =>
  fireEvent.click(document.getElementById(`template-item-${key}`) as HTMLElement);
const search = () => document.getElementById('templates-search') as HTMLInputElement;

async function renderAll() {
  const api = stubApi([
    { url: '/templates', body: { templates: [balance(), cancelled(), linked()] } },
  ]);
  renderPage(<ContentPage mayEdit denied={false} />);
  await screen.findByRole('button', { name: new RegExp(nameOf(BALANCE)) });
  open(BALANCE);
  await screen.findByRole('heading', { name: nameOf(BALANCE) });
  return api;
}

describe('a template card', () => {
  it('normalizes pasted emoji and inserts saved emoji into a welcome draft at the selection', async () => {
    const key = 'bot.start.welcome';
    const start = 'سلام {firstName} ';
    const body = `${start}{icon:4996984691283199142:⚡️}\n{icon:5445284980978621387:✨}`;
    const api = stubApi([
      { url: '/templates', body: { templates: [view(key, start)] } },
      {
        url: '/settings',
        body: {
          settings: [
            setting({
              key: CUSTOM_EMOJI_LIBRARY_SETTING_KEY,
              value: [{ id: '5445284980978621387', name: 'درخشش', fallback: '✨' }],
            }),
          ],
        },
      },
      {
        url: `/templates/${key}`,
        method: 'POST',
        body: {
          template: view(key, start, {
            body,
            overrideBody: body,
            source: 'TENANT',
            revision: 1,
            version: 1,
          }),
          changed: true,
          revision: 1,
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} mayViewAppearance />);
    await screen.findByRole('button', { name: new RegExp(nameOf(key)) });
    open(key);
    const field = editor(key);
    expect(api.calls.some(({ url }) => url.endsWith('/settings'))).toBe(false);
    field.setSelectionRange(start.length, start.length);
    fireEvent.paste(field, {
      clipboardData: { getData: () => '![⚡️](tg://emoji?id=4996984691283199142)\n' },
    });
    await waitFor(() => expect(field.value).toBe(`${start}{icon:4996984691283199142:⚡️}\n`));
    const disclosure = screen.getByText(t('web.emoji_library_title')).closest('details')!;
    disclosure.open = true;
    fireEvent(disclosure, new Event('toggle'));
    const choice = await screen.findByRole('button', { name: /درخشش/u });
    field.setSelectionRange(field.value.length, field.value.length);
    fireEvent.click(choice);
    await waitFor(() => expect(field.value).toBe(body));
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await waitFor(() =>
      expect(
        api.calls.find(({ method, url }) => method === 'POST' && url.endsWith(`/templates/${key}`))
          ?.body,
      ).toMatchObject({ body }),
    );
  });

  it('R5C-2 B2: «افزودن جدول» puts a table skeleton in the body, on lines of its own', async () => {
    await renderAll();
    const body = editor(BALANCE);
    fireEvent.change(body, { target: { value: 'موجودی' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن جدول' }));
    await waitFor(() => expect(body.value).toBe(`موجودی\n${t('web.table_block_skeleton')}`));
    expect(screen.getAllByText(t('web.table_block_hint')).length).toBeGreaterThan(0);
  });

  it('is titled with its Persian name, and keeps the raw key only as a detail', async () => {
    await renderAll();

    expect(screen.getByRole('heading', { name: nameOf(BALANCE) })).toBeInTheDocument();
    expect(screen.getByText(descriptionOf(BALANCE))).toBeInTheDocument();
    // The raw key is still there, as the technical detail, not the title. (The list beside
    // the editor names it too, under the Persian name.)
    const card = screen.getByRole('heading', { name: nameOf(BALANCE) }).closest('section.card');
    expect(within(card as HTMLElement).getByText(BALANCE).tagName).toBe('CODE');
    expect(screen.queryByRole('heading', { name: BALANCE })).toBeNull();
    // And the English catalogue description is not what the operator reads.
    expect(screen.queryByText(templateDefinition(BALANCE).description)).toBeNull();
  });

  it('explains each placeholder in Persian and leaves the token itself untouched', async () => {
    await renderAll();

    // The helper is Persian; the token is exactly the one the body must contain.
    expect(screen.getAllByText(PLACEHOLDER_LABELS_FA.balance as string).length).toBeGreaterThan(0);
    expect(screen.getAllByText('{balance}').length).toBeGreaterThan(0);
    expect(editor(BALANCE).value).toBe('موجودی کیف پول شما: {balance}');
    const english = templateDefinition(BALANCE).placeholders[0]?.description ?? '';
    expect(screen.queryByText(english)).toBeNull();
    // A token that means something narrower in this message says so — on that message's card,
    // which is mounted once its row is opened (B5).
    open(LINKED);
    expect((await screen.findAllByText('نام کاربری ادمین')).length).toBeGreaterThan(0);
  });

  /**
   * The acceptance line of WP-A3: no random English on the normal screen. What may stay
   * Latin is the raw key, the `{tokens}` and the body — all in code, an isolate or an
   * editor — and the protocol name HTML.
   */
  it('shows no English words on the page beyond keys, tokens and bodies', async () => {
    const { container } = (() => {
      stubApi([{ url: '/templates', body: { templates: [balance(), cancelled(), linked()] } }]);
      return renderPage(<ContentPage mayEdit denied={false} />);
    })();
    await screen.findByRole('button', { name: new RegExp(nameOf(BALANCE)) });

    const copy = container.cloneNode(true) as HTMLElement;
    for (const technical of copy.querySelectorAll('code, .ltr, textarea, input, pre')) {
      technical.remove();
    }
    const words = (copy.textContent ?? '').match(/[A-Za-z]{2,}/g) ?? [];
    expect(words.filter((word) => word !== 'HTML')).toEqual([]);
  });

  it('falls back to the key and its catalogue description for a key with no Persian name', async () => {
    const unnamed = templateViewSchema.parse({
      ...balance(),
      key: 'bot.not_yet_named',
      description: 'A key another package added.',
    });
    stubApi([{ url: '/templates', body: { templates: [unnamed] } }]);
    renderPage(<ContentPage mayEdit denied={false} />);

    expect(await screen.findByRole('heading', { name: 'bot.not_yet_named' })).toBeInTheDocument();
    expect(screen.getByText('A key another package added.')).toBeInTheDocument();
    // The editor still works: the screen degraded, it did not break.
    expect(editor('bot.not_yet_named').value).toBe('موجودی کیف پول شما: {balance}');
  });
});

describe('searching and filtering the templates', () => {
  it('finds a template by its Persian name', async () => {
    await renderAll();

    fireEvent.change(search(), { target: { value: nameOf(CANCELLED) } });
    expect(hidden(CANCELLED)).toBe(false);
    expect(hidden(BALANCE)).toBe(true);
    expect(hidden(LINKED)).toBe(true);
  });

  it('finds a template by its raw key', async () => {
    await renderAll();

    fireEvent.change(search(), { target: { value: LINKED } });
    expect(hidden(LINKED)).toBe(false);
    expect(hidden(BALANCE)).toBe(true);
    expect(hidden(CANCELLED)).toBe(true);
  });

  it('says when nothing matches, and clears back to everything', async () => {
    await renderAll();

    fireEvent.change(search(), { target: { value: 'no-template-is-called-this' } });
    expect(screen.getByText(t('web.templates_no_match'))).toBeInTheDocument();
    expect(hidden(BALANCE)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: t('web.templates_clear_filters') }));
    expect(search().value).toBe('');
    expect(hidden(BALANCE)).toBe(false);
    expect(hidden(CANCELLED)).toBe(false);
    expect(hidden(LINKED)).toBe(false);
  });

  it('narrows to one section', async () => {
    await renderAll();

    fireEvent.change(document.getElementById('templates-group') as HTMLSelectElement, {
      target: { value: 'wallet' },
    });
    expect(hidden(BALANCE)).toBe(false);
    expect(hidden(CANCELLED)).toBe(true);
    expect(hidden(LINKED)).toBe(true);
  });

  it('narrows to the customised templates', async () => {
    stubApi([
      {
        url: '/templates',
        body: {
          templates: [
            balance(),
            view(CANCELLED, 'سفارش لغو شد.', {
              overrideBody: 'سفارش شما لغو شد.',
              body: 'سفارش شما لغو شد.',
              source: 'TENANT',
              version: 1,
              revision: 1,
            }),
          ],
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('button', { name: new RegExp(nameOf(BALANCE)) });

    fireEvent.click(screen.getByRole('button', { name: t('web.templates_filter_custom') }));
    expect(hidden(CANCELLED)).toBe(false);
    expect(hidden(BALANCE)).toBe(true);
  });

  /**
   * Codex review #1 (C1): with overrides switched off the server answers `source: 'DEFAULT'`
   * and the default as `body`, but keeps the stored override in `overrideBody` — which is
   * what the editor shows. Such a template is customised, and its override is searchable.
   */
  it('treats a stored but suppressed override as customised, and searches its text', async () => {
    stubApi([
      {
        url: '/templates',
        body: {
          templates: [
            balance(),
            view(CANCELLED, 'سفارش لغو شد.', {
              overrideBody: 'درخواست لغو شما پذیرفته شد.',
              source: 'DEFAULT',
              overrideSuppressed: true,
              version: 1,
              revision: 1,
            }),
          ],
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('button', { name: new RegExp(nameOf(BALANCE)) });
    expect(editor(CANCELLED).value).toBe('درخواست لغو شما پذیرفته شد.');

    fireEvent.click(screen.getByRole('button', { name: t('web.templates_filter_custom') }));
    expect(hidden(CANCELLED)).toBe(false);
    expect(hidden(BALANCE)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: t('web.templates_filter_default') }));
    expect(hidden(CANCELLED)).toBe(true);
    expect(hidden(BALANCE)).toBe(false);

    // Words that appear only in the override, never in `body` (the default).
    fireEvent.click(screen.getByRole('button', { name: t('web.all') }));
    fireEvent.change(search(), { target: { value: 'درخواست لغو شما' } });
    expect(hidden(CANCELLED)).toBe(false);
    expect(hidden(BALANCE)).toBe(true);
  });

  /**
   * A filter HIDES a card; it must not unmount it. The draft lives in the card's own
   * state, so unmounting it on a search would silently discard what the operator typed.
   */
  it('keeps an unsaved draft while a search hides its card', async () => {
    await renderAll();

    fireEvent.change(editor(BALANCE), { target: { value: 'متن تازه {balance}' } });
    fireEvent.change(search(), { target: { value: LINKED } });
    expect(hidden(BALANCE)).toBe(true);

    fireEvent.change(search(), { target: { value: '' } });
    expect(editor(BALANCE).value).toBe('متن تازه {balance}');
  });
});

describe('a refusal on the template screen', () => {
  it('says in Persian which placeholder a refused save broke', async () => {
    stubApi([
      { url: '/templates', body: { templates: [balance()] } },
      {
        url: `/templates/${BALANCE}`,
        status: 400,
        body: {
          error: {
            kind: 'validation',
            code: 'control.template_invalid',
            message: `This body is not valid for ${BALANCE}.`,
            details: {
              key: BALANCE,
              issues: [
                {
                  kind: 'MISSING_REQUIRED_PLACEHOLDER',
                  token: 'balance',
                  detail: `${BALANCE} requires {balance}: The derived balance.`,
                },
              ],
            },
            correlationId: 'test',
          },
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('heading', { name: nameOf(BALANCE) });

    fireEvent.change(editor(BALANCE), { target: { value: 'موجودی شما' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));

    expect(await screen.findByText(t('web.template_invalid'))).toBeInTheDocument();
    const issue = screen.getByText(new RegExp(t('web.template_issue_missing')));
    expect(issue.textContent).toContain('{balance}');
    expect(issue.textContent).toContain(PLACEHOLDER_LABELS_FA.balance);
    // Neither English sentence reaches the operator.
    expect(screen.queryByText(/This body is not valid/)).toBeNull();
    expect(screen.queryByText(/requires \{balance\}/)).toBeNull();
  });

  it('says in Persian which sample value a refused preview could not use', async () => {
    stubApi([
      { url: '/templates', body: { templates: [balance()] } },
      {
        url: `/templates/${BALANCE}/preview`,
        status: 400,
        body: {
          error: {
            kind: 'validation',
            code: 'control.invalid_value',
            message: 'The sample values do not match the declared placeholder types.',
            details: {
              key: BALANCE,
              issues: [
                '{balance} is declared MONEY and needs minor units and a currency, such as 1250000 IRR; received "abc".',
              ],
            },
            correlationId: 'test',
          },
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('heading', { name: nameOf(BALANCE) });

    fireEvent.change(document.getElementById(`sample-${BALANCE}-balance`) as HTMLInputElement, {
      target: { value: 'abc' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('web.preview') }));

    expect(await screen.findByText(t('web.template_samples_invalid'))).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(new RegExp(t('web.template_sample_invalid'))).textContent).toContain(
        t('web.sample_money'),
      );
    });
    expect(screen.queryByText(/is declared MONEY/)).toBeNull();
  });
});

describe('R6: a stored text that lacks a token the key now requires', () => {
  const CARD = 'bot.payment.gateway_card_invoice';
  const render = async (overrideBody: string | null) => {
    stubApi([
      {
        url: '/templates',
        body: {
          templates: [
            view(CARD, 'پیش‌فرض {transferAmount}', {
              overrideBody,
              body: overrideBody ?? 'پیش‌فرض {transferAmount}',
            }),
          ],
        },
      },
    ]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('button', { name: new RegExp(nameOf(CARD)) });
    open(CARD);
    await screen.findByRole('heading', { name: nameOf(CARD) });
  };

  it('says «این متن {amountRial} ندارد» (R8 A2) and leaves the text as it is', async () => {
    await render('فاکتور قدیمی مدیر: {payable} {cardNumber} {reference} {expiresAt}');
    const hints = (await screen.findAllByTestId('override-lacks-token')).map(
      (hint) => hint.textContent ?? '',
    );
    // R8 A2: the rial amount, the grouped card and the deadline's time are what the key now
    // requires; {transferAmount} no longer is.
    expect(hints.some((text) => text.includes('این متن {amountRial} ندارد'))).toBe(true);
    expect(hints.some((text) => text.includes('{transferAmount}'))).toBe(false);
    // Nothing was rewritten: the editor still holds exactly the owner's words.
    expect(editor(CARD).value).toBe(
      'فاکتور قدیمی مدیر: {payable} {cardNumber} {reference} {expiresAt}',
    );
  });

  it('is silent for an override that has the token and for the default text', async () => {
    await render(
      templateDefinition(CARD)
        .placeholders.filter((placeholder) => placeholder.required)
        .map((placeholder) => `{${placeholder.token}}`)
        .join(' '),
    );
    expect(screen.queryByTestId('override-lacks-token')).toBeNull();
  });

  it('is silent for the default text', async () => {
    await render(null);
    expect(screen.queryByTestId('override-lacks-token')).toBeNull();
  });
});

describe('R6: the /start greeting preview is a labelled sample customer', () => {
  const WELCOME = 'bot.start.welcome';
  it('prefills a sample customer and says plainly it is a preview', async () => {
    const definition = templateDefinition(WELCOME);
    stubApi([{ url: '/templates', body: { templates: [view(WELCOME, '{firstName} عزیز')] } }]);
    renderPage(<ContentPage mayEdit denied={false} />);
    await screen.findByRole('button', { name: new RegExp(nameOf(WELCOME)) });
    open(WELCOME);
    await screen.findByRole('heading', { name: nameOf(WELCOME) });
    expect(screen.getByTestId('preview-sample-customer').textContent).toContain(
      t('web.preview_sample_badge'),
    );
    for (const placeholder of definition.placeholders) {
      const input = document.getElementById(
        `sample-${WELCOME}-${placeholder.token}`,
      ) as HTMLInputElement;
      expect(input.value, placeholder.token).not.toBe('');
    }
    expect((document.getElementById(`sample-${WELCOME}-firstName`) as HTMLInputElement).value).toBe(
      'علی',
    );
  });

  it('other templates have no sample customer', async () => {
    await renderAll();
    expect(screen.queryByTestId('preview-sample-customer')).toBeNull();
  });
});
