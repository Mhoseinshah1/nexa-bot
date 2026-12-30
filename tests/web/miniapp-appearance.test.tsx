import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_MINIAPP_DESIGN, miniAppAppearanceSchema } from '@nexa/contracts';
import { MiniAppAppearancePage } from '../../apps/web/src/pages/miniapp-appearance';
import { renderPage, stubApi } from './harness';

const BOT = '01900000-0000-7000-8000-0000000000a1';
const bot = {
  id: BOT,
  username: 'nexa_test_bot',
  telegramBotId: '123456789',
  status: 'ACTIVE',
  tenant: {
    id: '01900000-0000-7000-8000-0000000000b1',
    slug: 'test',
    displayName: 'فروشگاه آزمایشی',
    kind: 'PRIMARY',
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  webhook: { registeredAt: null, url: null, secret: 'UNKNOWN' },
  commandMenu: 'UNKNOWN',
  readiness: { state: 'NOT_REGISTERED', causes: ['WEBHOOK_NEVER_REGISTERED'] },
};
const appearance = miniAppAppearanceSchema.parse({
  version: 3,
  design: DEFAULT_MINIAPP_DESIGN,
  images: { banner: null, vpn: null, digital: null },
});

function routes(
  next = appearance,
  saveReply = { ...next, changed: true },
  bots: (typeof bot)[] = [bot],
) {
  return [
    {
      url: '/bots',
      body: {
        bots,
        installation: { webhookRouteEnabled: true, webhookSecretConfigured: true },
      },
    },
    { url: `/miniapp-appearance/${BOT}`, method: 'GET', body: next },
    { url: `/miniapp-appearance/${BOT}`, method: 'POST', body: saveReply },
  ] as const;
}

describe('Mini App appearance', () => {
  it.each([
    ['control.image_processor_unavailable', null, /کمی بعد همین تصویر/u],
    ['commerce.media_invalid', 'TOO_LARGE', /حجم تصویر بیش از حد مجاز/u],
    ['commerce.media_invalid', 'IMAGE_DIMENSIONS_INVALID', /حداکثر 2048 پیکسل باشند/u],
    ['commerce.media_invalid', 'UNREADABLE', /تصویر خوانده نشد/u],
  ] as const)('shows a Persian catalogue remedy for %s %s', async (code, reason, message) => {
    const url = '/miniapp-appearance/' + BOT + '/catalog-art/digital';
    const entries = [{ id: BOT, category: false, title: 'محصول', digest: null }];
    stubApi([
      ...routes(),
      { method: 'GET', url: url + '?preview=1', body: { enabled: true, version: 4, entries } },
      {
        method: 'POST',
        url,
        status: reason ? 400 : 502,
        body: {
          error: {
            kind: reason ? 'VALIDATION' : 'UPSTREAM_UNAVAILABLE',
            code,
            message: 'Failure',
            correlationId: 'image-test',
            ...(reason ? { details: { reason, maxSide: 2048 } } : {}),
          },
        },
      },
    ]);
    renderPage(<MiniAppAppearancePage denied={false} mayEdit digitalArt />);
    fireEvent.click(await screen.findByRole('button', { name: 'تصاویر' }));
    fireEvent.click(await screen.findByLabelText('محصول'));
    fireEvent.change(document.getElementById('catalog-image-digital')!, {
      target: { files: [new File(['test'], 'test.png', { type: 'image/png' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'اعمال تصویر' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'اعمال تصویر' }).at(-1)!);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'اعمال تصویر' })).toBeEnabled();
  });

  it('shows inherited artwork without marking the variant as assigned and saves only variant IDs', async () => {
    const url = '/miniapp-appearance/' + BOT + '/catalog-art/digital';
    const entries = [
      { id: BOT, category: false, title: 'محصول', digest: 'a'.repeat(64) },
      {
        id: BOT,
        category: false,
        variant: true,
        title: 'محصول · نمونه',
        digest: null,
        inherited: 'a'.repeat(64),
      },
    ];
    const api = stubApi([
      ...routes(),
      { method: 'GET', url: url + '?preview=1', body: { enabled: true, version: 4, entries } },
      { method: 'POST', url, body: { changed: 1, version: 5 } },
    ]);
    renderPage(<MiniAppAppearancePage denied={false} mayEdit digitalArt />);
    fireEvent.click(await screen.findByRole('button', { name: 'تصاویر' }));
    fireEvent.click(await screen.findByRole('button', { name: 'گزینه‌های محصول' }));
    fireEvent.click(screen.getByLabelText('محصول · نمونه'));
    expect(screen.getByTitle('تصویر جایگزین').getAttribute('src')).toContain('a'.repeat(64));
    fireEvent.change(document.getElementById('catalog-image-digital')!, {
      target: { files: [new File(['test'], 'test.png', { type: 'image/png' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'اعمال تصویر' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'اعمال تصویر' }).at(-1)!);
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        change: { variant: true, category: false, replace: false, ids: [BOT] },
      }),
    );
  });

  it('confirms the whole catalogue selection across pages and defaults to missing images', async () => {
    const entries = Array.from({ length: 11 }, (_, i) => ({
      id: BOT.slice(0, -2) + String(i + 1).padStart(2, '0'),
      title: 'محصول ' + i,
      category: false,
      digest: i === 0 ? 'a'.repeat(64) : null,
    }));
    const url = '/miniapp-appearance/' + BOT + '/catalog-art/vpn';
    const api = stubApi([
      ...routes(),
      { method: 'GET', url, body: { enabled: true, version: 4, entries } },
      { method: 'POST', url, body: { changed: 10, version: 5 } },
    ]);
    renderPage(<MiniAppAppearancePage denied={false} mayEdit vpnArt />);
    fireEvent.click(await screen.findByRole('button', { name: 'تصاویر' }));
    fireEvent.click(await screen.findByLabelText('همهٔ محصولات در تمام صفحه‌ها'));
    fireEvent.click(screen.getByRole('button', { name: 'صفحهٔ بعد' }));
    expect(screen.getByLabelText('محصول 10')).toBeChecked();
    expect(screen.getByText(/تعداد انتخاب‌شده 11 · دارای تصویر اختصاصی 1/u)).toBeVisible();
    fireEvent.change(document.getElementById('catalog-image-vpn')!, {
      target: { files: [new File(['test'], 'test.png', { type: 'image/png' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'اعمال تصویر' }));
    expect(await screen.findByText('فقط موارد بدون تصویر')).toBeVisible();
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'اعمال تصویر' }).at(-1)!);
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        expectedVersion: 4,
        change: { replace: false, category: false, ids: entries.map((x) => x.id) },
      }),
    );
  });

  it('previews section ordering, style and independent VPN/Digital copy before save', async () => {
    stubApi(routes());
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);

    await screen.findByLabelText('عنوان بنر');
    const shopFields = await screen.findAllByLabelText('عنوان بخش');
    fireEvent.change(shopFields[0]!, { target: { value: 'اتصال امن' } });
    fireEvent.change(shopFields[1]!, { target: { value: 'کد دیجیتال' } });
    fireEvent.change(screen.getByLabelText('رنگ تأکیدی'), { target: { value: 'emerald' } });

    const list = screen.getByRole('list');
    const firstSection = within(list).getByText('سفارش‌های در انتظار');
    const moveDown = screen.getByRole('button', { name: 'انتقال به پایین سفارش‌های در انتظار' });
    fireEvent.click(moveDown);

    const preview = document.querySelector('.miniapp-design-preview');
    expect(preview).toHaveClass('accent-emerald');
    expect(preview?.textContent).toContain('اتصال امن');
    expect(preview?.textContent).toContain('کد دیجیتال');
    expect(within(list).getAllByRole('listitem')[1]).toHaveTextContent(
      firstSection.textContent ?? '',
    );
    expect(screen.getByRole('button', { name: 'ذخیره' })).toBeEnabled();
  });

  it('saves versioned image and design changes together; invalid files cannot be submitted', async () => {
    const api = stubApi(routes());
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);
    const title = await screen.findByLabelText('عنوان بنر');
    fireEvent.change(title, { target: { value: 'پیشنهاد ویژه' } });
    const picker = document.getElementById('miniapp-appearance-banner') as HTMLInputElement;
    const oversized = new File([new Uint8Array(192 * 1024 + 1)], 'too-large.png', {
      type: 'image/png',
    });
    fireEvent.change(picker, { target: { files: [oversized] } });
    expect(screen.getByRole('button', { name: 'ذخیره' })).toBeDisabled();
    const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'banner.png', {
      type: 'image/png',
    });
    fireEvent.change(picker, { target: { files: [image] } });
    expect(await screen.findAllByAltText('تصویر بنر')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.body).toMatchObject({
      expectedVersion: 3,
      design: { banner: { title: 'پیشنهاد ویژه' } },
    });
    expect(
      (write?.body as { images: { banner: { mimeType: string; contentBase64: string } } }).images
        .banner,
    ).toMatchObject({ mimeType: 'image/png' });
  });

  it('honors read-only permission by disabling all design controls', async () => {
    stubApi(routes());
    renderPage(<MiniAppAppearancePage denied={false} mayEdit={false} />);
    const title = await screen.findByLabelText('عنوان بنر');
    expect(title).toBeDisabled();
    expect(screen.getByRole('button', { name: 'ذخیره' })).toBeDisabled();
  });

  it('previews the independent storefront artwork without substituting it on the home card', async () => {
    stubApi(routes());
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);
    const previewPage = await screen.findByLabelText('صفحهٔ پیش‌نمایش');
    const picker = document.getElementById('miniapp-appearance-vpn-store') as HTMLInputElement;
    const label = 'تصویر افقی بالای فروشگاه VPN';
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'store.png', {
      type: 'image/png',
    });
    fireEvent.change(picker, { target: { files: [file] } });
    expect(await screen.findAllByAltText(label)).toHaveLength(1);
    fireEvent.change(previewPage, { target: { value: 'vpn' } });
    expect(await screen.findAllByAltText(label)).toHaveLength(2);
  });

  it('asks before switching bots when a local appearance draft would be discarded', async () => {
    const secondBot = { ...bot, id: '01900000-0000-7000-8000-0000000000a2', username: 'other_bot' };
    const secondAppearance = miniAppAppearanceSchema.parse({
      ...appearance,
      design: {
        ...DEFAULT_MINIAPP_DESIGN,
        banner: { title: 'دوم', text: '', action: { kind: 'NONE' } },
      },
    });
    stubApi([
      ...routes(appearance, { ...appearance, changed: true }, [bot, secondBot]).filter(
        (route) => route.url !== `/miniapp-appearance/${BOT}`,
      ),
      { url: `/miniapp-appearance/${BOT}`, method: 'GET', body: appearance },
      {
        url: `/miniapp-appearance/${secondBot.id}`,
        method: 'GET',
        body: secondAppearance,
      },
    ]);
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);

    fireEvent.change(await screen.findByLabelText('عنوان بنر'), {
      target: { value: 'پیشنهاد من' },
    });
    fireEvent.change(screen.getByLabelText('ربات'), { target: { value: secondBot.id } });
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByLabelText('عنوان بنر')).toHaveValue('پیشنهاد من');
    fireEvent.click(screen.getByRole('button', { name: 'ماندن و ادامهٔ ویرایش' }));
    expect(screen.getByLabelText('عنوان بنر')).toHaveValue('پیشنهاد من');

    fireEvent.change(screen.getByLabelText('ربات'), { target: { value: secondBot.id } });
    fireEvent.click(await screen.findByRole('button', { name: 'دورانداختن تغییرات' }));
    await waitFor(() => expect(screen.getByLabelText('عنوان بنر')).toHaveValue('دوم'));
  });

  it('shows an explicit remove action for a saved image and submits its removal', async () => {
    const withBanner = miniAppAppearanceSchema.parse({
      ...appearance,
      images: {
        ...appearance.images,
        banner: { mimeType: 'image/png', byteLength: 4, sha256: 'a'.repeat(64) },
      },
    });
    const api = stubApi(routes(withBanner));
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'تصاویر' }));
    fireEvent.click(await screen.findByRole('button', { name: 'حذف تصویر' }));
    expect(await screen.findByText('این تصویر پس از ذخیره حذف می‌شود.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.body).toMatchObject({ images: { banner: null } });
  });

  it('shows the localized no-change status when the server reports changed false', async () => {
    stubApi(routes(appearance, { ...appearance, changed: false }));
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);
    fireEvent.change(await screen.findByLabelText('عنوان بنر'), {
      target: { value: 'همان مقدار' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    expect(await screen.findByText('ثبت شد، اما مقداری تغییر نکرد.')).toBeInTheDocument();
  });

  it('keeps the typed draft on a version conflict until the operator explicitly reloads', async () => {
    stubApi([
      ...routes().filter((route) => !('method' in route) || route.method !== 'POST'),
      {
        url: `/miniapp-appearance/${BOT}`,
        method: 'POST',
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'control.version_conflict',
            message: 'The Mini App design changed since it was opened.',
            correlationId: 'miniapp-appearance-conflict',
          },
        },
      },
    ]);
    renderPage(<MiniAppAppearancePage denied={false} mayEdit />);
    const title = await screen.findByLabelText('عنوان بنر');
    fireEvent.change(title, { target: { value: 'پیشنهاد من' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));

    expect(await screen.findByText(/نسخهٔ تازه را بارگیری کنید/u)).toBeInTheDocument();
    expect(screen.getByText('control.version_conflict')).toBeInTheDocument();
    expect(screen.getByText('miniapp-appearance-conflict')).toBeInTheDocument();
    expect(screen.getByLabelText('عنوان بنر')).toHaveValue('پیشنهاد من');
    fireEvent.click(screen.getByRole('button', { name: 'بارگیری نسخهٔ تازه' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByLabelText('عنوان بنر')).toHaveValue('پیشنهاد من');
    fireEvent.click(screen.getByRole('button', { name: 'دورانداختن تغییرات' }));
    await waitFor(() => expect(screen.getByLabelText('عنوان بنر')).toHaveValue(''));
  });
});
