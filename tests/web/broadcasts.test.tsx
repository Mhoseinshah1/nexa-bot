import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  BROADCAST_ACTIONS,
  BROADCAST_BODY_DEFINITION,
  BROADCAST_LARGE_AUDIENCE,
  broadcastMessageButtonSchema,
} from '@nexa/contracts';
import { NAV, navPermitted } from '../../apps/web/src/app';
import {
  BroadcastDetailPage,
  BroadcastsPage,
  BROADCAST_ACTION_LABELS,
  BROADCAST_PLACEHOLDER_LABELS,
  defaultSample,
  renderBroadcastPreview,
  wireButton,
} from '../../apps/web/src/pages/broadcasts';
import { renderTemplateBody } from '@nexa/i18n';
import { renderPage, stubApi } from './harness';
import { t } from '../../apps/web/src/i18n/web.fa';
import { openFilterPanel, setDateField } from './ui-helpers';

/**
 * «ارسال همگانی» in the Web Admin (round N, B1): the list, the confirmation that binds to the
 * previewed count and set, the stronger confirmation for a very large send, and the report's
 * steering. Rendered through the real client and the real response schemas.
 */

const ID = '019280ab-cdef-7012-8345-6789abcdef01';
const TEHRAN = { timezone: 'Asia/Tehran', calendar: 'jalali' } as const;
const HASH = 'a'.repeat(64);
const FINGERPRINT = 'b'.repeat(32);

function broadcast(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID,
    title: 'Nowruz',
    state: 'DRAFT',
    pauseReason: null,
    contentKind: 'TEXT',
    body: 'سلام {firstName}',
    buttons: [],
    media: null,
    purpose: 'MARKETING',
    source: null,
    sourceVerifiedAt: null,
    pin: false,
    frozenAudienceId: null,
    audience: { version: 1, customerStatus: 'ACTIVE', purchase: 'PURCHASED' },
    audienceHash: HASH,
    audienceAsOf: null,
    recipientCount: null,
    fingerprint: null,
    scheduledAt: null,
    counts: {
      total: 0,
      pending: 0,
      sending: 0,
      sent: 0,
      unconfirmed: 0,
      failed: 0,
      unreachable: 0,
      skipped: 0,
      cancelled: 0,
      pinned: 0,
      pinFailed: 0,
    },
    progressPercent: null,
    version: 3,
    createdBy: { id: 'x', username: 'owner' },
    launchedBy: null,
    createdAt: '2026-09-20T10:00:00.000Z',
    launchedAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

function preview(customers: number): Record<string, unknown> {
  return {
    preview: {
      asOf: '2026-09-20T10:00:00.000Z',
      definition: { version: 1 },
      definitionHash: HASH,
      customers,
      reachable: customers,
      fingerprint: FINGERPRINT,
      sample: [],
    },
  };
}

const OPTIONS = {
  url: '/audience/options',
  body: { currency: 'IRT', resellerTiers: [], products: [], panels: [], tags: [] },
};

const RICH_FLAG = (enabled: boolean) => ({
  url: '/features',
  body: {
    flags: [
      {
        key: 'rich_messages',
        description: 'Inline-button screens as rich messages.',
        enabled,
        source: 'TENANT',
        blastRadius: 'LOCAL',
        version: 2,
        reason: null,
        updatedAt: '2026-09-01T00:00:00.000Z',
        updatedByAdminId: 'a1',
        configuration: [],
      },
    ],
  },
});

describe('broadcast in the Web Admin', () => {
  it('is reached on broadcasts.view', () => {
    const entry = NAV.find((candidate) => candidate.id === 'broadcasts');
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    expect(navPermitted(entry, ['broadcasts.view'])).toBe(true);
    expect(navPermitted(entry, ['users.view'])).toBe(false);
  });

  it('lists broadcasts with their state and progress', async () => {
    stubApi([
      {
        url: '/broadcasts',
        body: {
          broadcasts: [broadcast({ state: 'SENDING', progressPercent: 40, recipientCount: 10 })],
          nextCursor: null,
          presentation: TEHRAN,
        },
      },
    ]);
    renderPage(
      <BroadcastsPage
        route={{ path: '/broadcasts', query: new URLSearchParams() }}
        denied={false}
        maySend
      />,
    );
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Nowruz').closest('a')).toHaveAttribute(
      'href',
      `/broadcasts/${ID}`,
    );
    expect(within(table).getByText('در حال ارسال')).toBeInTheDocument();
    expect(within(table).getByText(/۴۰٪/u)).toBeInTheDocument();
  });

  it('renders the preview with the bot’s renderer and the placeholder catalogue', () => {
    expect(renderBroadcastPreview('سلام {firstName}\n@{username}', TEHRAN)).toBe(
      'سلام سارا\n@sample_user',
    );
    // A token outside the catalogue is left as written, never silently filled.
    expect(renderBroadcastPreview('{subscriptionUrl}', TEHRAN)).toBe('{subscriptionUrl}');
    expect(renderBroadcastPreview('🎁 سلام {icon:1234567890123456789:✅}', TEHRAN)).toBe(
      '🎁 سلام ✅',
    );
  });

  it('R4 A6: a chip for every catalogue token, and the preview draws the sample typed in the form', () => {
    expect(Object.keys(BROADCAST_PLACEHOLDER_LABELS).sort()).toEqual(
      BROADCAST_BODY_DEFINITION.placeholders.map((p) => p.token).sort(),
    );
    const sample = {
      ...defaultSample(),
      telegramId: '555',
      phone: '',
      servicesTotal: '3',
      servicesActive: '1',
    };
    const text = renderBroadcastPreview(
      'id {telegramId}\nتلفن [{phone}]\nکل {servicesTotal} فعال {servicesActive}\n{today}',
      TEHRAN,
      sample,
      new Date('2026-10-19T08:00:00Z'),
    );
    expect(text).toContain('id 555');
    expect(text).toContain('تلفن []');
    expect(text).toMatch(/کل (3|۳) فعال (1|۱)/u);
    expect(text).toMatch(/۱۴۰۵|1405/u);
    // An empty sample field is a recipient without that fact: its line drops.
    expect(renderBroadcastPreview('a\nid {telegramId}', TEHRAN, defaultSample())).toBe('a');
  });

  it('R4 A6: `{today}` is previewed in the TENANT zone and calendar, as the sender renders it', () => {
    // 22:00 UTC on 19 October is already 20 October in Tehran: zone and calendar both show.
    const now = new Date('2026-10-19T22:00:00Z');
    const utcGregorian = { timezone: 'UTC', calendar: 'gregorian' } as const;
    const tenant = renderBroadcastPreview('{today}', utcGregorian, defaultSample(), now);
    expect(tenant).toBe(
      renderTemplateBody(
        BROADCAST_BODY_DEFINITION,
        '{today}',
        { today: now },
        undefined,
        utcGregorian,
      ),
    );
    expect(tenant).toMatch(/2026|۲۰۲۶/u);
    expect(tenant).not.toMatch(/1405|۱۴۰۵/u);
    expect(tenant).not.toBe(renderBroadcastPreview('{today}', TEHRAN, defaultSample(), now));
  });

  it('R4 A6: link and in-bot action buttons are sent in the shapes the API accepts', () => {
    for (const action of BROADCAST_ACTIONS) {
      const wire = wireButton({
        kind: 'ACTION',
        label: t(BROADCAST_ACTION_LABELS[action]),
        url: 'https://',
        action,
      });
      expect(wire).toEqual({ label: t(BROADCAST_ACTION_LABELS[action]), action });
      expect(broadcastMessageButtonSchema.safeParse(wire).success).toBe(true);
    }
    const link = wireButton({
      kind: 'URL',
      label: ' سایت ',
      url: ' https://example.com ',
      action: 'CATALOG',
    });
    expect(link).toEqual({ label: 'سایت', url: 'https://example.com' });
    expect(broadcastMessageButtonSchema.safeParse(link).success).toBe(true);
    const decorated = wireButton({
      kind: 'URL',
      label: 'سایت',
      url: 'https://example.com',
      action: 'CATALOG',
      appearanceSlot: 'link',
      customEmojiId: '1234567890123456789',
      colour: 'success',
    });
    expect(broadcastMessageButtonSchema.parse(decorated)).toEqual({
      ...link,
      appearanceSlot: 'link',
      customEmojiId: '1234567890123456789',
      style: 'success',
    });
  });

  it.each([
    [640, 52],
    [640.4, 53],
    [460, 0],
  ])('reveals only the covered part of a focused message at y=%i', async (top, delta) => {
    stubApi([OPTIONS, { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } }]);
    renderPage(
      <main id="main" className="content">
        <BroadcastDetailPage id={ID} denied={false} maySend />
        <nav className="bottom-nav" />
      </main>,
    );
    await screen.findByRole('button', { name: 'شمارش دقیق گیرندگان' });
    const field = document.getElementById('bc-body')!;
    const content = document.getElementById('main')!;
    const bar = document.querySelector('.bottom-nav')!;
    const initial = 95;
    content.scrollTop = initial;
    bar.getBoundingClientRect = () => new DOMRect(0, 772, 390, 62);
    field.getBoundingClientRect = () => new DOMRect(0, top + initial - content.scrollTop, 300, 180);
    field.scrollIntoView = vi.fn();
    field.focus();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(field).toHaveFocus();
    expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      bar.getBoundingClientRect().top - 4,
    );
    expect(content.scrollTop).toBe(initial + delta);
    expect(field.scrollIntoView).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(0);
  });

  it('launches only after the count is taken and confirmed, binding to what was previewed', async () => {
    const api = stubApi([
      OPTIONS,
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
      { url: `/broadcasts/${ID}/preview`, body: preview(12) },
      { url: `/broadcasts/${ID}/launch`, body: { broadcast: broadcast({ state: 'SENDING' }) } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    fireEvent.click(await screen.findByRole('button', { name: 'شمارش دقیق گیرندگان' }));
    const send = await screen.findByRole('button', { name: 'ارسال همین حالا' });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/ارسال را تأیید می‌کنم/u));
    expect(send).not.toBeDisabled();
    fireEvent.click(send);
    // The last question is asked in a dialog; nothing is sent until it is answered.
    expect(api.calls.some((call) => call.url.endsWith('/launch'))).toBe(false);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'بله، ارسال شود' }),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.endsWith(`/broadcasts/${ID}/launch`))).toBe(true),
    );
    const launch = api.calls.find((call) => call.url.endsWith('/launch'));
    expect(launch?.body).toMatchObject({
      mode: 'NOW',
      expectedVersion: 3,
      expectedDefinitionHash: HASH,
      expectedRecipients: 12,
      expectedFingerprint: FINGERPRINT,
      typedCount: null,
      confirmed: true,
    });
  });

  it('asks a very large send to type its count back', async () => {
    stubApi([
      OPTIONS,
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
      { url: `/broadcasts/${ID}/preview`, body: preview(BROADCAST_LARGE_AUDIENCE + 5) },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    fireEvent.click(await screen.findByRole('button', { name: 'شمارش دقیق گیرندگان' }));
    const send = await screen.findByRole('button', { name: 'ارسال همین حالا' });
    fireEvent.click(screen.getByLabelText(/ارسال را تأیید می‌کنم/u));
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/تعداد گیرندگان را دقیقاً وارد کنید/u), {
      target: {
        value: String(BROADCAST_LARGE_AUDIENCE + 5)
          .split('')
          .join(','),
      },
    });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/تعداد گیرندگان را دقیقاً وارد کنید/u), {
      target: { value: String(BROADCAST_LARGE_AUDIENCE + 5) },
    });
    expect(send).not.toBeDisabled();
  });

  it('reports delivery and steers a sending broadcast; cancel asks first', async () => {
    const api = stubApi([
      {
        url: `/broadcasts/${ID}`,
        body: {
          broadcast: broadcast({
            state: 'SENDING',
            recipientCount: 10,
            fingerprint: FINGERPRINT,
            audienceAsOf: '2026-09-20T10:00:00.000Z',
            progressPercent: 50,
            counts: {
              total: 10,
              pending: 5,
              sending: 0,
              sent: 3,
              unconfirmed: 0,
              failed: 1,
              unreachable: 1,
              skipped: 0,
              cancelled: 0,
              pinned: 0,
              pinFailed: 0,
            },
          }),
        },
      },
      { url: `/broadcasts/${ID}/recipients`, body: { recipients: [], nextCursor: null } },
      {
        url: `/broadcasts/${ID}/pause`,
        body: { broadcast: broadcast({ state: 'PAUSED', pauseReason: 'OPERATOR' }) },
      },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    expect(await screen.findByText('گزارش تحویل')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'توقف موقت' }));
    await waitFor(() => expect(api.calls.some((call) => call.url.endsWith('/pause'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'لغو باقی‌ماندهٔ ارسال' }));
    expect(api.calls.some((call) => call.url.endsWith('/cancel'))).toBe(false);
    expect(screen.getByRole('button', { name: 'بله، لغو شود' })).toBeInTheDocument();
  });

  // Codex R5 on PR #117: a media change bumps the version and remounts the composer, so it
  // is refused while the composer holds unsaved edits rather than silently dropping them.
  it('blocks media changes while the composer holds unsaved edits', async () => {
    stubApi([
      OPTIONS,
      {
        url: `/broadcasts/${ID}`,
        body: {
          broadcast: broadcast({
            contentKind: 'PHOTO',
            body: '',
            media: {
              mimeType: 'image/png',
              fileName: 'offer.png',
              byteLength: 10,
              available: true,
            },
          }),
        },
      },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const picker = await screen.findByLabelText('انتخاب فایل');
    const remove = screen.getByRole('button', { name: 'حذف فایل' });
    expect(picker).not.toBeDisabled();
    expect(remove).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText('عنوان (فقط برای مدیران)'), {
      target: { value: 'Edited' },
    });
    expect(picker).toBeDisabled();
    expect(remove).toBeDisabled();
    expect(screen.getByText(/ابتدا تغییرات پیش‌نویس را ذخیره کنید/u)).toBeInTheDocument();
    // Undoing the edit is not dirty any more.
    fireEvent.change(screen.getByLabelText('عنوان (فقط برای مدیران)'), {
      target: { value: 'Nowruz' },
    });
    expect(picker).not.toBeDisabled();
  });

  // Codex R6 on PR #117: the recipients are read again with the detail while sending.
  it('asks for ten broadcasts a page', async () => {
    const api = stubApi([
      { url: '/broadcasts', body: { broadcasts: [], nextCursor: null, presentation: TEHRAN } },
    ]);
    renderPage(
      <BroadcastsPage
        route={{ path: '/broadcasts', query: new URLSearchParams() }}
        denied={false}
        maySend
      />,
    );
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(0));
    expect(new URL(api.calls[0]?.url ?? '', 'http://x').searchParams.get('limit')).toBe('10');
  });

  it('schedules through the date-time field, sending the moment it names', async () => {
    const api = stubApi([
      OPTIONS,
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
      { url: `/broadcasts/${ID}/preview`, body: preview(12) },
      { url: `/broadcasts/${ID}/launch`, body: { broadcast: broadcast({ state: 'SCHEDULED' }) } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    fireEvent.click(await screen.findByRole('button', { name: 'شمارش دقیق گیرندگان' }));
    fireEvent.change(await screen.findByLabelText(t('web.bc_mode')), {
      target: { value: 'SCHEDULE' },
    });
    setDateField(screen.getByLabelText(t('web.bc_schedule_at')), '2030-03-21T10:30');
    fireEvent.click(screen.getByLabelText(/ارسال را تأیید می‌کنم/u));
    fireEvent.click(screen.getByRole('button', { name: t('web.bc_schedule') }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: t('web.cb_bc_schedule_yes') }));
    await waitFor(() => expect(api.calls.some((call) => call.url.endsWith('/launch'))).toBe(true));
    const launch = api.calls.find((call) => call.url.endsWith('/launch'));
    expect(launch?.body).toMatchObject({
      mode: 'SCHEDULE',
      scheduledAt: new Date('2030-03-21T10:30').toISOString(),
    });
  });

  it('filters the recipients by state from the quick-filter chips, from the first page', async () => {
    const api = stubApi([
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast({ state: 'COMPLETED' }) } },
      { url: `/broadcasts/${ID}/recipients`, body: { recipients: [], nextCursor: null } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/recipients'))).toBe(true),
    );
    const first = api.calls.find((call) => call.url.includes('/recipients'));
    expect(new URL(first?.url ?? '', 'http://x').searchParams.get('limit')).toBe('10');
    const card = screen.getByRole('heading', { name: t('web.bc_recipients') }).closest('section');
    fireEvent.click(
      within(openFilterPanel(card as HTMLElement)).getByRole('button', {
        name: t('web.bc_r_failed'),
      }),
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('/recipients?limit=10&state=FAILED'))).toBe(
        true,
      ),
    );
  });

  it('refreshes the recipients while the broadcast is sending', async () => {
    const api = stubApi([
      {
        url: `/broadcasts/${ID}`,
        body: { broadcast: broadcast({ state: 'SENDING', recipientCount: 2 }) },
      },
      { url: `/broadcasts/${ID}/recipients`, body: { recipients: [], nextCursor: null } },
    ]);
    const reads = () => api.calls.filter((call) => call.url.includes('/recipients')).length;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
      await waitFor(() => expect(reads()).toBe(1));
      await vi.advanceTimersByTimeAsync(5_500);
      await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(2));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a draft that moved on while it was being edited (PR #245, Codex CX2 and review M1)', () => {
  const conflict = {
    error: {
      kind: 'CONFLICT',
      code: 'broadcast.version_conflict',
      message: 'The draft changed.',
      correlationId: 'test',
    },
  };

  /** The server's draft: v3 until a save is refused, v4 (another operator's text) after. */
  function moving() {
    let refused = false;
    const routes = [
      OPTIONS,
      {
        url: `/broadcasts/${ID}/draft`,
        status: 409,
        get body() {
          refused = true;
          return conflict;
        },
      },
      {
        url: `/broadcasts/${ID}`,
        get body() {
          return {
            broadcast: refused
              ? broadcast({ version: 4, body: 'متن همکار' })
              : broadcast({ version: 3 }),
          };
        },
      },
    ];
    return routes;
  }

  const drafts = () => document.querySelectorAll('#bc-body');

  it('keeps the operator’s text after a 409, with ONE editor, and asks before replacing it', async () => {
    const api = stubApi(moving());
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const reads = () =>
      api.calls.filter((call) => call.method === 'GET' && call.url.endsWith(`/broadcasts/${ID}`))
        .length;
    const body = (await screen.findByLabelText('متن پیام')) as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'متن من' } });
    const before = reads();
    fireEvent.click(screen.getByRole('button', { name: t('web.bc_save') }));
    // The 409 re-reads the draft (the onConflict the web foundation added).
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(
      (await screen.findAllByText(/این پیش‌نویس در این فاصله تغییر کرده است/)).length,
    ).toBeGreaterThan(0);
    // One editor, still holding what the operator typed.
    expect(drafts()).toHaveLength(1);
    expect((drafts()[0] as HTMLTextAreaElement).value).toBe('متن من');
    // Save waits for the choice; loading the latest replaces the text only when asked.
    expect(screen.getByRole('button', { name: t('web.bc_save') })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /بارگذاری نسخهٔ تازه/ }));
    await waitFor(() => expect((drafts()[0] as HTMLTextAreaElement).value).toBe('متن همکار'));
    expect(drafts()).toHaveLength(1);
  });

  it('keeps the operator’s text on the latest version when they choose to, and saves against it', async () => {
    const api = stubApi(moving());
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const body = (await screen.findByLabelText('متن پیام')) as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'متن من' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.bc_save') }));
    fireEvent.click(await screen.findByRole('button', { name: /نگه‌داشتن تغییرات من/ }));
    expect((drafts()[0] as HTMLTextAreaElement).value).toBe('متن من');
    fireEvent.click(screen.getByRole('button', { name: t('web.bc_save') }));
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/draft')),
      ).toHaveLength(2),
    );
    const second = api.calls.filter((call) => call.url.endsWith('/draft'))[1];
    expect(second?.body).toMatchObject({ expectedVersion: 4, body: 'متن من' });
  });

  it('R5C-2 B2: «افزودن جدول» inserts a table skeleton, and the preview draws it as a table', async () => {
    stubApi([
      OPTIONS,
      RICH_FLAG(true),
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
      { url: '/broadcasts', body: { broadcasts: [], nextCursor: null, presentation: TEHRAN } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const body = (await screen.findByLabelText('متن پیام')) as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'قیمت‌ها' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن جدول' }));
    await waitFor(() => expect(body.value).toBe(`قیمت‌ها\n${t('web.table_block_skeleton')}`));
    // The preview is a real table (header cells and a data row), not pipes in a code block.
    await waitFor(() => expect(document.querySelectorAll('.preview-table th')).toHaveLength(2));
    expect(document.querySelectorAll('.preview-table td')).toHaveLength(2);
  });

  describe('the preview follows the tenant’s rich-message switch', () => {
    const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    const open = async (enabled: boolean) => {
      stubApi([
        OPTIONS,
        RICH_FLAG(enabled),
        {
          url: `/broadcasts/${ID}`,
          body: {
            broadcast: broadcast({
              body: TABLE,
              buttons: [{ label: 'برو', url: 'https://example.test' }],
            }),
          },
        },
        { url: '/broadcasts', body: { broadcasts: [], nextCursor: null, presentation: TEHRAN } },
      ]);
      renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
      await screen.findByLabelText('متن پیام');
      await screen.findAllByText('برو');
    };

    it('on: the table is a table and the button sits inside the bubble', async () => {
      await open(true);
      await waitFor(() =>
        expect(document.querySelectorAll('.bc-preview-pane .preview-table th')).toHaveLength(2),
      );
      const bubble = document.querySelector('.bc-preview-pane .bc-bubble');
      expect(bubble?.querySelector('.bc-inline-button')).not.toBeNull();
    });

    it('off: plain `a | b` lines and the button under the bubble', async () => {
      await open(false);
      await waitFor(() =>
        expect(document.querySelector('.bc-preview-pane .preview-text')).not.toBeNull(),
      );
      expect(document.querySelectorAll('.preview-table')).toHaveLength(0);
      const pane = document.querySelector('.bc-preview-pane') as HTMLElement;
      expect(pane.querySelector('.preview-text')?.textContent).toBe('a | b\n1 | 2');
      expect(pane.querySelector('.bc-bubble .bc-inline-button')).toBeNull();
      expect(pane.querySelector('.bc-phone > .bc-inline-button')).not.toBeNull();
    });
  });

  it('normalizes pasted emoji without changing surrounding text or links', async () => {
    stubApi([OPTIONS, { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } }]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const editor = (await screen.findByLabelText('متن پیام')) as HTMLTextAreaElement;
    editor.select();
    const paste = '🎁 فارسی ![⚡️](tg://emoji?id=4996984691283199142)\n![x](https://example.test)';
    fireEvent.paste(editor, { clipboardData: { getData: () => paste } });
    expect(editor.value).toBe('🎁 فارسی {icon:4996984691283199142:⚡️}\n![x](https://example.test)');
  });

  it('sends no audience key at its default, so an older server accepts the save (review m3)', async () => {
    const api = stubApi([
      OPTIONS,
      { url: `/broadcasts/${ID}/draft`, body: { broadcast: broadcast({ version: 4 }) } },
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    fireEvent.change(await screen.findByLabelText('متن پیام'), { target: { value: 'تازه' } });
    fireEvent.click(screen.getByRole('button', { name: t('web.bc_save') }));
    await waitFor(() => expect(api.calls.some((call) => call.url.endsWith('/draft'))).toBe(true));
    const audience = (
      api.calls.find((call) => call.url.endsWith('/draft'))?.body as {
        audience: Record<string, unknown>;
      }
    ).audience;
    expect(Object.keys(audience)).not.toContain('botInstanceIds');
    expect(Object.keys(audience)).not.toContain('tags');
    expect(Object.keys(audience)).not.toContain('activeService');
  });

  it('re-reads the draft when a launch is refused as stale (409)', async () => {
    const api = stubApi([
      OPTIONS,
      { url: `/broadcasts/${ID}/preview`, body: preview(12) },
      { url: `/broadcasts/${ID}/launch`, status: 409, body: conflict },
      { url: `/broadcasts/${ID}`, body: { broadcast: broadcast() } },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const reads = () =>
      api.calls.filter((call) => call.method === 'GET' && call.url.endsWith(`/broadcasts/${ID}`))
        .length;
    fireEvent.click(await screen.findByRole('button', { name: 'شمارش دقیق گیرندگان' }));
    const send = await screen.findByRole('button', { name: 'ارسال همین حالا' });
    fireEvent.click(screen.getByLabelText(/ارسال را تأیید می‌کنم/u));
    fireEvent.click(send);
    const before = reads();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'بله، ارسال شود' }),
    );
    await waitFor(() => expect(api.calls.some((call) => call.url.endsWith('/launch'))).toBe(true));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});

/*
 * PR #285 review, A5: the media picker passed neither `selected` nor `onClear`, so after a
 * refused upload it still showed the file, and the native input still held it — picking
 * the same file again fired no change and nothing was tried.
 */
describe('the media picker after a refused upload', () => {
  const photo = () => broadcast({ contentKind: 'PHOTO' });
  const file = () => new File(['x'], 'nowruz.jpg', { type: 'image/jpeg' });
  const picker = () => screen.getByLabelText(t('web.bc_media_pick'));

  it('no longer shows the refused file, and tries the same file again when re-picked', async () => {
    const api = stubApi([
      { url: `/broadcasts/${ID}`, body: { broadcast: photo() } },
      OPTIONS,
      { url: '/audience/preview', method: 'POST', body: preview(1) },
      {
        url: `/broadcasts/${ID}/media`,
        method: 'POST',
        status: 422,
        body: {
          error: {
            kind: 'validation',
            code: 'request.invalid',
            message: 'refused',
            correlationId: 'test',
          },
        },
      },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const uploads = () =>
      api.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/media')).length;

    const first = await screen.findByLabelText(t('web.bc_media_pick'));
    fireEvent.change(first, { target: { files: [file()] } });
    await waitFor(() => expect(uploads()).toBe(1));
    await waitFor(() => expect(picker()).not.toBe(first));
    const card = picker().closest('.file-picker') as HTMLElement;
    expect(
      within(card).queryByText('nowruz.jpg'),
      'the refused file still reads as chosen',
    ).toBeNull();
    expect((picker() as HTMLInputElement).files?.length ?? 0).toBe(0);

    fireEvent.change(picker(), { target: { files: [file()] } });
    await waitFor(() => expect(uploads()).toBe(2));
  });

  it('clears a file the page itself refused before sending', async () => {
    const api = stubApi([
      { url: `/broadcasts/${ID}`, body: { broadcast: photo() } },
      OPTIONS,
      { url: '/audience/preview', method: 'POST', body: preview(1) },
    ]);
    renderPage(<BroadcastDetailPage id={ID} denied={false} maySend />);
    const first = await screen.findByLabelText(t('web.bc_media_pick'));
    fireEvent.change(first, {
      target: { files: [new File(['x'], 'nowruz.gif', { type: 'image/gif' })] },
    });
    expect(await screen.findByText(t('web.bc_error_media_refused'))).toBeInTheDocument();
    await waitFor(() => expect(picker()).not.toBe(first));
    const card = picker().closest('.file-picker') as HTMLElement;
    expect(within(card).queryByText('nowruz.gif')).toBeNull();
    expect(api.calls.some((call) => call.url.endsWith('/media'))).toBe(false);
  });
});
