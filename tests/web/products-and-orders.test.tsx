import { PANEL_PAGE_MAX, SALES_CURRENCY_CODES } from '@nexa/contracts';
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { catalogueGap, ProductDetailPage, ProductsPage } from '../../apps/web/src/pages/products';
import { OrderDetailPage, OrdersPage } from '../../apps/web/src/pages/orders';
import { resolve } from '../../apps/web/src/app';
import { categoryListing, order, panel, product, renderPage, stubApi } from './harness';
import { openFilterPanel } from './ui-helpers';
import { t } from '../../apps/web/src/i18n/web.fa';
import { sourceFilterAbsent, rowHasBadge } from './source-helpers';

/**
 * Products and Orders, rendered against the shapes the server actually returns.
 *
 * Everything goes through the real API client, so every fixture is parsed by
 * `productSummarySchema` / `orderSummarySchema` — the same schemas the server validates
 * against. A fixture that drifted from the contract fails here rather than in production.
 *
 * Four assertions in this file MOVED here from `planned-and-absent.test.tsx` when Phase
 * 4B turned these two routes from planned pages into real ones: owner revisions 3, 6, 10
 * and 11. They were recorded as copy on pages no route renders any more, and an absence
 * asserted against an unreachable screen is a green test for nothing. Revision 6 is no
 * longer only copy — the snapshot is real behaviour — so it is asserted twice here.
 */

const PRODUCTS_ROUTE = { path: '/products', query: new URLSearchParams() };
const ORDERS_ROUTE = { path: '/orders', query: new URLSearchParams() };

const productList = (products: unknown[], nextCursor: string | null = null) => [
  { url: '/products', body: { products, nextCursor } },
  // The form's panel picker. Registered on every products fixture so a case that is
  // not about the picker does not fail on an unrouted request.
  { url: '/panels', body: { panels: [panel()], nextCursor: null } },
  // The category list, so the default product's category resolves to ACTIVE/VISIBLE and
  // the badge can say "in the catalogue" — it no longer does for a category it cannot read.
  { url: '/product-categories', body: { categories: [categoryListing()] } },
];

/** The facts of an ACTIVE, VISIBLE category — the one case where the category is no gap. */
const LISTED = { status: 'ACTIVE', visibility: 'VISIBLE' } as const;

const orderList = (orders: unknown[], nextCursor: string | null = null) => [
  { url: '/orders', body: { orders, nextCursor } },
];

// ---------------------------------------------------------------------------
// The catalogue gap — the reason this page exists in this shape
// ---------------------------------------------------------------------------

/** W2: the edit form shows one section at a time; a test opens the one it needs. */
const openTab = async (name: string) =>
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(name) }));

/** W3: the create form lives in a drawer opened by «محصول جدید». */
const openCreate = async () =>
  fireEvent.click(await screen.findByRole('button', { name: 'محصول جدید' }));

describe('whether a customer can see a product', () => {
  /**
   * The same 24-cell matrix the server's two copies are checked against.
   *
   * `catalog.test.ts` asserts the SQL predicate and the TypeScript one agree; this
   * asserts the Web Admin's third statement of the same rule agrees with both. Without
   * it the badge could quietly say "in the catalogue" for a product the bot will never
   * list, which is precisely the question an operator opens this page to answer.
   */
  it('agrees with the server for every combination of the four predicates', () => {
    for (const status of ['ACTIVE', 'INACTIVE'] as const) {
      for (const audience of ['EVERYONE', 'RESELLERS_ONLY', 'HIDDEN'] as const) {
        for (const priced of [true, false]) {
          for (const fulfillable of [true, false]) {
            const row = product({
              status,
              audience,
              priceAmount: priced ? '250000' : null,
              priceCurrency: priced ? 'IRT' : null,
              panelId: fulfillable ? '01a05e35-c9ad-7e93-bef3-1ed9b55292c8' : null,
            });
            // `audience === 'EVERYONE'`, not `!== 'HIDDEN'`: RESELLERS_ONLY is excluded
            // too, because Phase 4B has no reseller identity to check a customer
            // against. `catalog-visibility.ts` carries the argument; this is the third
            // of the three copies that have to agree.
            const visible = status === 'ACTIVE' && audience === 'EVERYONE' && priced && fulfillable;
            const label = `${status}/${audience}/priced=${String(priced)}/panel=${String(fulfillable)}`;
            expect(catalogueGap(row as never, LISTED) === null, label).toBe(visible);
          }
        }
      }
    }
  });

  it('names the FIRST thing wrong, in the server’s own order', () => {
    // An operator fixing them one at a time is told the next thing, and the first is
    // the one they most likely did on purpose.
    expect(
      catalogueGap(
        product({ status: 'INACTIVE', priceAmount: null, priceCurrency: null }) as never,
        LISTED,
      ),
    ).toBe('INACTIVE');
    expect(catalogueGap(product({ audience: 'HIDDEN', panelId: null }) as never, LISTED)).toBe(
      'UNLISTED',
    );
    // A separate badge from UNLISTED, deliberately: a HIDDEN product is still orderable
    // by anybody holding its reference and a RESELLERS_ONLY one is not.
    expect(
      catalogueGap(
        product({ audience: 'RESELLERS_ONLY', priceAmount: null, priceCurrency: null }) as never,
        LISTED,
      ),
    ).toBe('RESELLERS');
    expect(
      catalogueGap(
        product({ priceAmount: null, priceCurrency: null, panelId: null }) as never,
        LISTED,
      ),
    ).toBe('UNPRICED');
    expect(catalogueGap(product({ panelId: null }) as never, LISTED)).toBe('NO_PANEL');
  });
});

describe('whether the category lets a customer see a product', () => {
  /*
   * The Codex review of this branch found the badge contradicting its own row: the
   * category column said "uncategorised" and the catalogue column said "in catalogue",
   * because the gap read the product's four predicates and nothing about its category.
   * The server refuses an uncategorised product and one in an INACTIVE category, and
   * does not LIST one in a HIDDEN category — so neither may the badge.
   */
  it('names each way a category keeps an otherwise sellable product out', () => {
    expect(catalogueGap(product({ categoryId: null }) as never, 'UNKNOWN')).toBe('UNCATEGORISED');
    expect(catalogueGap(product() as never, { status: 'INACTIVE', visibility: 'VISIBLE' })).toBe(
      'CATEGORY_INACTIVE',
    );
    expect(catalogueGap(product() as never, { status: 'ACTIVE', visibility: 'HIDDEN' })).toBe(
      'CATEGORY_HIDDEN',
    );
    // A category the list could not answer for is SAID, never assumed to be fine.
    expect(catalogueGap(product() as never, 'UNKNOWN')).toBe('CATEGORY_UNKNOWN');
    expect(catalogueGap(product() as never, LISTED)).toBeNull();
  });

  it('shows no green badge beside an uncategorised warning on the same row', async () => {
    stubApi(productList([product({ categoryId: null })]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);

    expect(await screen.findByText(/در هیچ دسته‌ای نیست/)).toBeInTheDocument();
    expect(
      screen.queryByText('نمایش داده می‌شود'),
      'the row claims to be in the catalogue',
    ).toBeNull();
  });

  it('says a product in an inactive category is out, even with everything else right', async () => {
    stubApi([
      { url: '/products', body: { products: [product()], nextCursor: null } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
      {
        url: '/product-categories',
        body: { categories: [categoryListing({ status: 'INACTIVE' })] },
      },
    ]);
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);

    expect(await screen.findByText(/دستهٔ آن غیرفعال است/)).toBeInTheDocument();
    expect(screen.queryByText('نمایش داده می‌شود')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

describe('the product list', () => {
  /* PR #285 review, A1: one navigation for every filter, not one `setQuery` per chip. */
  it('«پاک کردن همه» drops every URL filter and the title together', async () => {
    stubApi(productList([product()]));
    const query = new URLSearchParams({
      status: 'ACTIVE',
      audience: 'EVERYONE',
      categoryId: 'none',
      title: 'پلن',
    });
    window.history.replaceState(null, '', `/products?${query.toString()}`);
    renderPage(<ProductsPage route={{ path: '/products', query }} mayEdit denied={false} />);
    expect(await screen.findByText('پلن یک‌ماهه')).toBeInTheDocument();

    const line = screen.getByRole('search', { name: t('web.products_title') });
    fireEvent.click(within(line).getByRole('button', { name: t('web.filters_clear_all') }));

    const applied = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/products');
    expect(applied.get('status'), 'the status filter survived').toBeNull();
    expect(applied.get('audience'), 'the audience filter survived').toBeNull();
    expect(applied.get('categoryId'), 'the category filter survived').toBeNull();
    expect(applied.get('title'), 'the title search survived').toBeNull();
  });

  it('renders a sellable product and says it is in the catalogue', async () => {
    stubApi(productList([product()]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);

    expect(await screen.findByText('پلن یک‌ماهه')).toBeInTheDocument();
    expect(screen.getByText('نمایش داده می‌شود')).toBeInTheDocument();
    // The traffic allowance in binary units, from the decimal STRING on the wire.
    expect(screen.getByText('گیگابایت')).toBeInTheDocument();
    expect(screen.getByText('50')).toBeInTheDocument();
  });

  it('shows a 10.25 GB allowance as 10.25 and a 1 TiB one as 1,024 — GB, never a switched unit (Package C)', async () => {
    stubApi(
      productList([
        product({ trafficBytes: '11005853696' }),
        product({
          id: '01900000-0000-7000-8000-00000000c1a0',
          title: 'پلن بزرگ',
          trafficBytes: '1099511627776',
        }),
      ]),
    );
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);

    expect(await screen.findByText('10.25')).toBeInTheDocument();
    expect(screen.getByText('1,024')).toBeInTheDocument();
    expect(screen.queryByText('ترابایت')).toBeNull();
    expect(screen.getAllByText('گیگابایت')).toHaveLength(2);
  });

  it('asks the server for ten products a page (W1.8)', async () => {
    const api = stubApi(productList([product()]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    expect(api.calls.find((call) => call.url.includes('/products?'))?.url).toContain('limit=10');
  });

  it('asks the server for the CURRENT view by default, and opens the archive as its own tab', async () => {
    const api = stubApi(productList([product()]));
    window.history.replaceState(null, '', '/products');
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    const url = api.calls.find((call) => call.url.includes('/products?'))?.url ?? '';
    expect(new URLSearchParams(url.split('?')[1]).get('view')).toBe('CURRENT');
    // Demo parity: the two views are real tabs («محصولات جاری» / «آرشیو»), not chips.
    const current = screen.getByRole('tab', { name: t('web.products_view_current') });
    expect(current).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: t('web.products_view_current') })).toBeNull();
    expect(screen.queryByText(t('web.products_archive_intro'))).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: t('web.products_view_archive') }));
    expect(new URLSearchParams(window.location.search).get('view')).toBe('archive');
  });

  it('the archive tab is a SERVER view: it asks for view=ARCHIVE and draws every row it is sent', async () => {
    const archived = product({
      id: '01900000-0000-7000-8000-00000000a7c1',
      title: 'محصول تاریخچه‌ای',
      status: 'INACTIVE',
      audience: 'HIDDEN',
      panelId: null,
      source: 'MIRZA',
    });
    const api = stubApi(productList([archived]));
    const query = new URLSearchParams({ view: 'archive' });
    renderPage(<ProductsPage route={{ path: '/products', query }} mayEdit denied={false} />);
    expect(await screen.findByText('محصول تاریخچه‌ای')).toBeInTheDocument();
    const urls = api.calls.filter((call) => call.url.includes('/products?')).map((c) => c.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(new URLSearchParams(u.split('?')[1]).get('view')).toBe('ARCHIVE');
    expect(screen.getByRole('tab', { name: t('web.products_view_archive') })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText(t('web.products_archive_intro'))).toBeInTheDocument();
  });

  it('says the archive is empty in its own words', async () => {
    stubApi(productList([]));
    const query = new URLSearchParams({ view: 'archive' });
    renderPage(<ProductsPage route={{ path: '/products', query }} mayEdit denied={false} />);
    expect(await screen.findByText(t('web.products_archive_empty'))).toBeInTheDocument();
  });

  it('takes a new product’s traffic in GB, and starts it unlimited, said by its own box', async () => {
    stubApi(productList([product()]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    await openCreate();
    const input = document.getElementById('product-traffic-create') as HTMLInputElement;
    // WP21: no byte field anywhere. Unlimited is a checkbox, not a zero in the box.
    expect(screen.queryByText('حجم (بایت)')).toBeNull();
    expect(input.disabled).toBe(true);
    const unlimited = screen.getAllByLabelText('بدون محدودیت حجم')[0] as HTMLInputElement;
    expect(unlimited.checked).toBe(true);
    fireEvent.click(unlimited);
    expect(input.disabled).toBe(false);
    expect(input.inputMode).toBe('decimal');
  });

  it('says WHY a product is not in the catalogue, one reason per row', async () => {
    stubApi(
      productList([
        product({ id: '019220ab-cdef-7012-8345-6789abcdef02', status: 'INACTIVE' }),
        product({ id: '019220ab-cdef-7012-8345-6789abcdef03', audience: 'HIDDEN' }),
        product({
          id: '019220ab-cdef-7012-8345-6789abcdef04',
          priceAmount: null,
          priceCurrency: null,
        }),
        product({ id: '019220ab-cdef-7012-8345-6789abcdef05', panelId: null }),
      ]),
    );
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);

    // Four DIFFERENT sentences. A single "not visible" would leave an operator to
    // discover which of the four it was by trial.
    expect(await screen.findByText(/غیرفعال است/)).toBeInTheDocument();
    expect(screen.getByText(/پنهان است/)).toBeInTheDocument();
    expect(screen.getByText(/قیمت ندارد/)).toBeInTheDocument();
    expect(screen.getByText(/به هیچ پنلی وصل نیست/)).toBeInTheDocument();
  });

  it('renders no price rather than a zero for an unpriced product', async () => {
    // `catalog.ts` is explicit that free is not a concept: an absent price means
    // unsellable. A rendered `0` would read as a giveaway.
    stubApi(productList([product({ priceAmount: null, priceCurrency: null })]));
    const { container } = renderPage(
      <ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />,
    );
    await screen.findByText('پلن یک‌ماهه');
    expect(container.textContent).not.toContain('۰ تومان');
    expect(container.querySelectorAll('.faint').length).toBeGreaterThan(0);
  });

  it('carries a price past 2^53 without losing a unit', async () => {
    // The wire form is a decimal string precisely because `Number` would round this.
    stubApi(productList([product({ priceAmount: '9007199254740993' })]));
    const { container } = renderPage(
      <ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />,
    );
    await screen.findByText('پلن یک‌ماهه');
    expect(container.textContent).toContain('9,007,199,254,740,993');
  });

  it('clears the search box when navigation drops the query', async () => {
    stubApi(productList([product()]));
    const searched = { path: '/products', query: new URLSearchParams({ title: 'پلن' }) };
    const { rerender } = renderPage(<ProductsPage route={searched} mayEdit denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    expect((screen.getByLabelText('عنوان محصول') as HTMLInputElement).value).toBe('پلن');

    // The sidebar link: same component instance, empty query. A `useState` initialiser
    // would leave the old criteria in the box above an unfiltered list.
    rerender(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    expect((screen.getByLabelText('عنوان محصول') as HTMLInputElement).value).toBe('');
  });

  it('offers no create form to an actor without catalog.edit, and names the permission', async () => {
    stubApi(productList([product()]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit={false} denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    // No «محصول جدید» either: the drawer's button is drawn only with catalog.edit.
    expect(screen.queryByRole('button', { name: 'محصول جدید' })).toBeNull();

    // A sentence rather than a disabled form: both make the same claim and only one
    // says which permission to ask for.
    expect(screen.getByText(/catalog\.edit/)).toBeInTheDocument();
    expect(screen.queryByLabelText('مخاطب')).toBeNull();
  });

  /** W5: the «آنچه در این نسخه نیست» card is gone, by the owner's polish list. */
  it('draws no «not in this version» note', async () => {
    stubApi(productList([product()]));
    const { container } = renderPage(
      <ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />,
    );
    await screen.findByText('پلن یک‌ماهه');
    const text = container.textContent ?? '';
    expect(text).not.toContain('آنچه در این نسخه نیست');
    expect(text).not.toContain('کم‌بارترین پنل');
  });
});

describe('the product form', () => {
  const formFor = (overrides: Record<string, unknown> = {}) => {
    const api = stubApi([
      { url: '/products/019220ab', body: { product: product(overrides) } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
      { url: '/products', body: { products: [product(overrides)], nextCursor: null } },
      {
        url: '/product-categories',
        body: {
          categories: [
            categoryListing(),
            categoryListing({ id: '01a05e35-c9ad-7e93-bef3-1ed9b55292cb', name: 'ویژه' }),
          ],
        },
      },
    ]);
    renderPage(
      <ProductDetailPage id="019220ab-cdef-7012-8345-6789abcdef01" mayEdit denied={false} />,
    );
    return api;
  };

  const lastWriteOf = (api: ReturnType<typeof stubApi>) =>
    (api.calls.filter((call) => call.method === 'POST').at(-1)?.body ?? {}) as Record<
      string,
      unknown
    >;

  it('reopens a saved 10.25 GB as 10.25, and sends it back as GB, never bytes (WP21)', async () => {
    const api = formFor({ trafficBytes: '11005853696' });
    await openTab('حجم و مدت');
    const input = document.getElementById('product-traffic-edit') as HTMLInputElement;
    expect(input.value).toBe('10.25');
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    await waitFor(() => expect(lastWriteOf(api)['trafficGb']).toBe('10.25'));
    expect(lastWriteOf(api)).not.toHaveProperty('trafficBytes');
  });

  it('says unlimited with its own box, sends null for it, and never reads 0 as unlimited', async () => {
    const api = formFor({ trafficBytes: '0' });
    await openTab('حجم و مدت');
    const unlimited = screen.getAllByLabelText('بدون محدودیت حجم')[0] as HTMLInputElement;
    expect(unlimited.checked).toBe(true);
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    await waitFor(() => expect(lastWriteOf(api)['trafficGb']).toBeNull());

    // A typed zero is a mistake the form names, not an unlimited plan.
    const writes = api.calls.filter((call) => call.method === 'POST').length;
    fireEvent.click(unlimited);
    const input = document.getElementById('product-traffic-edit') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    expect(await screen.findByText(/بزرگ‌تر از صفر به گیگابایت/)).toBeInTheDocument();
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(writes);
  });

  it('refuses a third decimal before anything is sent (WP21)', async () => {
    const api = formFor({ trafficBytes: '1073741824' });
    await openTab('حجم و مدت');
    const input = document.getElementById('product-traffic-edit') as HTMLInputElement;
    expect(input.value).toBe('1');
    fireEvent.change(input, { target: { value: '1.234' } });
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    expect(await screen.findByText(/بزرگ‌تر از صفر به گیگابایت/)).toBeInTheDocument();
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('sends the price PAIR together, and both halves absent when the box is empty', async () => {
    const api = formFor();
    await openTab('قیمت‌گذاری');
    const price = (await screen.findByLabelText('قیمت')) as HTMLInputElement;
    fireEvent.change(price, { target: { value: '' } });
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));

    await waitFor(() => {
      const write = api.calls.find((call) => call.method === 'POST');
      expect(write).toBeDefined();
      const body = write?.body as Record<string, unknown>;
      // Both null. An amount without a currency is the shape the schema, the service
      // and a CHECK constraint each refuse, and this is the layer that could mint one.
      expect(body['priceAmount']).toBeNull();
      expect(body['priceCurrency']).toBeNull();
    });
  });

  it('keeps the category an edit did not touch, rather than dropping it', async () => {
    /*
     * The contract REQUIRES `categoryId` on every write and the form never sent it, so
     * every create and every edit from the Web Admin was a 400 before the service saw
     * it. Found by the Codex review of this branch. The write replaces the whole
     * product, so an edit must carry the category it already has.
     */
    const api = formFor();
    await screen.findByLabelText('عنوان');
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));

    await waitFor(() => {
      const write = api.calls.find((call) => call.method === 'POST');
      expect(write, 'the edit was never sent').toBeDefined();
      expect((write?.body as Record<string, unknown>)['categoryId']).toBe(
        '01a05e35-c9ad-7e93-bef3-1ed9b55292ca',
      );
    });
  });

  it('sends the category chosen, and null for none', async () => {
    const api = formFor();
    await openTab('پنل و دسته‌بندی');
    // By id: the detail page also carries the separate "move to category" control.
    const select = document.getElementById('product-category-edit') as HTMLSelectElement;
    expect(select.tagName, 'the category field is not a select').toBe('SELECT');

    const lastWrite = () =>
      (api.calls.filter((call) => call.method === 'POST').at(-1)?.body ?? {}) as Record<
        string,
        unknown
      >;

    fireEvent.change(select, { target: { value: '01a05e35-c9ad-7e93-bef3-1ed9b55292cb' } });
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    await waitFor(() =>
      expect(lastWrite()['categoryId']).toBe('01a05e35-c9ad-7e93-bef3-1ed9b55292cb'),
    );

    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByText('ذخیرهٔ تغییرات'));
    // `null`, present — never an omitted field, which the contract refuses outright.
    await waitFor(() => expect(lastWrite()).toHaveProperty('categoryId', null));
  });

  it('refuses a zero price in the browser, naming the field', async () => {
    formFor();
    await openTab('قیمت‌گذاری');
    const price = (await screen.findByLabelText('قیمت')) as HTMLInputElement;
    fireEvent.change(price, { target: { value: '0' } });

    // Named here rather than left to the server's 400, which an operator reads as
    // "something is wrong" without saying which box.
    expect(
      await screen.findByText(/قیمت باید عددی صحیح و بزرگ‌تر از صفر باشد/),
    ).toBeInTheDocument();
    expect((screen.getByText('ذخیرهٔ تغییرات') as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks for the whole fleet, and falls back to a box when there is more of it', async () => {
    /*
     * The picker does not page. It ignored `nextCursor` and asked for the endpoint's
     * default of fifty, so a tenant's fifty-first panel could not be chosen for a
     * product — and nothing on screen said a choice was missing, which is what makes a
     * silent cap worse than a text box.
     *
     * Two halves. The request asks for the contract MAXIMUM...
     */
    const api = stubApi([
      { url: '/products/019220ab', body: { product: product() } },
      { url: '/panels', body: { panels: [panel()], nextCursor: 'more' } },
    ]);
    renderPage(
      <ProductDetailPage id="019220ab-cdef-7012-8345-6789abcdef01" mayEdit denied={false} />,
    );
    await openTab('پنل و دسته‌بندی');
    await waitFor(() => {
      expect(api.calls.some((call) => call.url.includes('/panels'))).toBe(true);
    });
    const asked = api.calls.find((call) => call.url.includes('/panels'));
    expect(asked?.url).toContain(`limit=${String(PANEL_PAGE_MAX)}`);

    /*
     * ...and when the answer says there is MORE than that, the field becomes the same
     * free-text input an operator without `panels.view` gets, with its own sentence.
     * Raising the limit moves the cliff from 50 to 200; only this removes it.
     */
    expect(await screen.findByText(/بیش از آن است که در یک فهرست بیاید/)).toBeInTheDocument();
    expect(screen.getByLabelText('پنل').tagName).toBe('INPUT');
  });

  it('offers a select when the fleet fits in one page', async () => {
    stubApi([
      { url: '/products/019220ab', body: { product: product() } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
    ]);
    renderPage(
      <ProductDetailPage id="019220ab-cdef-7012-8345-6789abcdef01" mayEdit denied={false} />,
    );
    // The complement of the case above, so the fallback cannot become the only shape
    // and go unnoticed.
    await openTab('پنل و دسته‌بندی');
    await waitFor(() => {
      expect(screen.getByLabelText('پنل').tagName).toBe('SELECT');
    });
  });

  it('offers ONLY the currencies a store can sell in', async () => {
    /*
     * It offered all five until the Codex review of this branch — USD, EUR and USDT
     * included, none of which any tenant can sell in. `CURRENCY_CODES` is wide because
     * a CONVERTED payment quote will need them; `SALES_CURRENCY_CODES` is what a shop
     * prices in, and the server now refuses everything outside it.
     *
     * Asserted as the EXACT option set. A test that only checked USD was gone would
     * pass a picker that had quietly dropped IRR as well, leaving a Rial installation
     * unable to price anything.
     */
    formFor();
    await openTab('قیمت‌گذاری');
    const select = (await screen.findByLabelText(/واحد پول/)) as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual([...SALES_CURRENCY_CODES]);
  });

  it('refuses an empty title', async () => {
    formFor();
    const title = (await screen.findByLabelText('عنوان')) as HTMLInputElement;
    fireEvent.change(title, { target: { value: '   ' } });
    expect(await screen.findByText('عنوان نمی‌تواند خالی باشد.')).toBeInTheDocument();
  });

  it('says a new product is created INACTIVE, where the button is', async () => {
    stubApi(productList([]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await openCreate();
    // The one thing about this form that surprises: creating does not publish. Said
    // ONCE — two sentences making the same point is how a page stops being read.
    expect(await screen.findByText(/غیرفعال ساخته می‌شود تا یک دکمه نتواند/)).toBeInTheDocument();
  });
});

describe('the product detail', () => {
  it('offers Activate for a withdrawn product and Deactivate for a live one', async () => {
    stubApi([
      { url: '/products/019220ab', body: { product: product({ status: 'INACTIVE' }) } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
    ]);
    renderPage(
      <ProductDetailPage id="019220ab-cdef-7012-8345-6789abcdef01" mayEdit denied={false} />,
    );
    expect(await screen.findByText('فعال کردن')).toBeInTheDocument();
    expect(screen.queryByText('غیرفعال کردن')).toBeNull();
  });

  it('says a withdrawal does not touch existing orders', async () => {
    stubApi([
      { url: '/products/019220ab', body: { product: product() } },
      { url: '/panels', body: { panels: [panel()], nextCursor: null } },
    ]);
    const { container } = renderPage(
      <ProductDetailPage id="019220ab-cdef-7012-8345-6789abcdef01" mayEdit denied={false} />,
    );
    await screen.findByText('غیرفعال کردن');
    // The sentence that stops a withdrawal being feared — and it is true because of
    // the order snapshot, which the orders suite asserts as behaviour.
    expect(container.textContent).toContain('نسخهٔ خودش از محصول را نگه داشته است');
  });
});

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

describe('the order list', () => {
  it('draws the server total beside the title; exact has no «حدود»', async () => {
    stubApi([
      {
        url: '/orders',
        body: { orders: [order()], nextCursor: null, total: { value: 42, estimated: false } },
      },
    ]);
    const { container } = renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await waitFor(() => {
      expect(container.querySelector('.page-head .count-chip')?.textContent).toBe('42');
    });
  });

  it('draws no count chip when the server sent no total', async () => {
    stubApi(orderList([order()]));
    const { container } = renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findAllByRole('row');
    expect(container.querySelector('.page-head .count-chip')).toBeNull();
  });

  it('renders the SNAPSHOT title, not a product lookup', async () => {
    stubApi(orderList([order({ lineTitle: 'نامی که دیگر وجود ندارد' })]));
    renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    // The legacy «محصول حذف‌شده» is what a screen that joined on today's product row
    // shows for anything since renamed. This screen cannot: it renders what was bought.
    expect(await screen.findByText('نامی که دیگر وجود ندارد')).toBeInTheDocument();
  });

  it('offers every frozen state as a filter, including the two nothing can reach yet', async () => {
    stubApi(orderList([order()]));
    renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    openFilterPanel();

    // `PAID` and `REFUNDED` need a payment. The filter offers them because an operator
    // who filters for "paid" and sees nothing has been told something true, while a
    // missing option leaves them wondering whether the product has the concept.
    for (const label of [
      'پیش‌نویس',
      'در انتظار پرداخت',
      'پرداخت‌شده',
      'لغوشده',
      'منقضی‌شده',
      'بازپرداخت‌شده',
    ]) {
      expect(screen.getAllByText(label).length, label).toBeGreaterThan(0);
    }
  });

  it('applies the one search in one navigation that keeps the state filter, and clears it', async () => {
    /*
     * Spec §10: ONE box where there were two internal-uuid boxes — the commonest dead end
     * this page had was pasting the Telegram id the customer list shows into a box that
     * wanted the internal one. The page's own use of `setQueries` is what is under test:
     * applying a search must not drop the state filter, and Clear must leave nothing of
     * the search applied.
     */
    stubApi(orderList([order()]));
    window.history.replaceState(null, '', '/orders?state=PAID');
    const first = renderPage(
      <OrdersPage
        route={{ path: '/orders', query: new URLSearchParams({ state: 'PAID' }) }}
        denied={false}
      />,
    );
    await screen.findByText('پلن یک‌ماهه');

    fireEvent.change(screen.getByLabelText('جست‌وجو'), { target: { value: '5551234567' } });
    // Read as a Telegram id, and said so before anything is sent.
    expect(screen.getByTestId('list-search-kind').textContent).toContain('شناسهٔ عددی تلگرام');
    fireEvent.click(screen.getByRole('button', { name: 'جست‌وجو' }));

    await waitFor(() => {
      const applied = new URLSearchParams(window.location.search);
      expect(applied.get('q')).toBe('5551234567');
      expect(applied.get('state'), 'the state filter was dropped').toBe('PAID');
    });

    /*
     * The page as the router renders it AFTER that navigation. The first render is
     * unmounted: it holds a static route prop that never sees the applied `q`, and the
     * search box now applies itself (roadmap B4), so a copy left mounted would re-apply
     * its typed text after Clear — an artifact of two pages on one URL, not the app.
     */
    first.unmount();
    const api = stubApi(orderList([order()]));
    renderPage(
      <OrdersPage
        route={{ path: '/orders', query: new URLSearchParams(window.location.search) }}
        denied={false}
      />,
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.url.includes('q=5551234567'))).toBe(true),
    );
    const clear = (await screen.findAllByText('پاک کردن'))[0] as HTMLButtonElement;
    fireEvent.click(clear);
    await waitFor(() => {
      expect(window.location.search).toBe('?state=PAID');
    });
  });

  it('names the customer by Telegram id, never by the internal uuid', async () => {
    const CUSTOMER = '019220ab-cdef-7012-8345-6789abcdef11';
    stubApi(
      orderList([
        order({
          customerId: CUSTOMER,
          customerTelegramUserId: '5551234567',
          customerUsername: 'ali_tehran',
        }),
      ]),
    );
    renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    const table = await screen.findByRole('table');
    const who = within(table).getByText('5551234567');
    // Still the customer's page, addressed by the uuid — which is the link, never the text.
    expect(who.closest('a')?.getAttribute('href')).toBe(`/users/${CUSTOMER}`);
    expect(within(table).getByText('@ali_tehran')).toBeInTheDocument();
    expect(table.textContent).not.toContain(CUSTOMER.slice(0, 8));
  });

  it('presses every control it has and still issues nothing but reads', async () => {
    const api = stubApi(orderList([order({ state: 'AWAITING_PAYMENT' })]));
    const { container } = renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findByText('پلن یک‌ماهه');

    /*
     * Asserted as REQUESTS, not as button labels.
     *
     * A label check is both too weak and too strong here: the state filter offers
     * «لغوشده», which contains the word "cancel", while a real mark-paid button could
     * be called anything at all. What cannot be argued with is the wire — this page has
     * no write route to call, so pressing everything it draws must leave the method
     * column reading GET all the way down. A mark-paid, cancel or refund control added
     * later fails this the moment it is wired to anything.
     */
    for (const button of container.querySelectorAll('button')) fireEvent.click(button);
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(0));
    expect(api.calls.map((call) => call.method)).toEqual(api.calls.map(() => 'GET'));
  });

  /** Owner revisions 3, 6 and 11, which used to be recorded on the planned orders page. */
  it('no longer draws the «two endings» and future-rules cards (W5)', async () => {
    stubApi(orderList([order()]));
    const { container } = renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findByText('پلن یک‌ماهه');
    const text = container.textContent ?? '';
    expect(text).not.toContain(/* former web.orders_scope_title */ 'دو پایان ممکن برای یک سفارش');
    expect(text).not.toContain('پروجکشن مشترک');
  });
});

describe('the order detail', () => {
  const detail = (overrides: Record<string, unknown> = {}, mayViewPayments = true) => {
    stubApi([{ url: '/orders/019230ab', body: { order: order(overrides) } }]);
    return renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={mayViewPayments}
        mayViewServices={false}
      />,
    );
  };

  it('reads a digital order without a panel or VPN service lookups', async () => {
    const api = stubApi([
      {
        url: '/orders/019230ab',
        body: {
          order: order({
            businessDomain: 'DIGITAL',
            purpose: 'DIGITAL_PRODUCT',
            panelId: null,
            productId: null,
            lineDurationDays: null,
            lineTrafficBytes: null,
            lineDeviceLimit: null,
            lineTitle: 'اشتراک آموزشی',
          }),
        },
      },
    ]);
    renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices
      />,
    );

    expect(await screen.findByText(t('web.purpose_digital_product'))).toBeInTheDocument();
    expect(screen.queryByText(t('web.purpose_custom_service'))).toBeNull();
    expect(
      api.calls.some((call) => /\/(?:services|pricing|panels)(?:[/?]|$)/u.test(call.url)),
    ).toBe(false);
  });

  it('shows the order line’s traffic in GB with its two decimals (Package C)', async () => {
    detail({ lineTrafficBytes: '11005853696' });
    expect(await screen.findByText('10.25')).toBeInTheDocument();
  });

  /*
   * The retry-and-reassign card is gone with the state it served, and so is every
   * route it called. What replaced it is a REFUNDED order, which this page renders
   * like any other terminal state — so the assertion that matters is the negative
   * one: no write reaches the orders surface from here at all.
   *
   * Asserted on the REQUESTS rather than on a missing button, because a control that
   * renders and posts nothing is the same defect in the other direction, and the
   * four cases this replaces were written for exactly that reason.
   */
  it('renders a refunded order and posts nothing', async () => {
    const api = stubApi([
      {
        url: '/orders/019230ab',
        body: {
          order: order({
            state: 'REFUNDED',
            settledAt: '2026-09-10T12:40:00.000Z',
          }),
        },
      },
    ]);
    renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices={false}
      />,
    );

    await screen.findByText('بازپرداخت‌شده');
    expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(0);
    expect(api.calls.some((call) => call.url.includes('/fulfil'))).toBe(false);
  });

  /*
   * WHAT THE ORDER PRODUCED.
   *
   * v0.2.8 rendered order `01a0c54b` as `REFUNDED` and said nothing else: not the
   * service row it had created, not the five PROVISION attempts against it, not
   * `ACTIVATION_INCOMPLETE`. Every one of those facts was already in the database.
   * These four cases are what stops the page going quiet about them again.
   */
  const SERVICE_ID = '019240ab-cdef-7012-8345-6789abcdef01';

  const failedService = {
    id: SERVICE_ID,
    customerId: '019210ab-cdef-7012-8345-6789abcdef01',
    orderId: '019230ab-cdef-7012-8345-6789abcdef01',
    panelId: '01a05e35-c9ad-7e93-bef3-1ed9b55292c8',
    productId: '019220ab-cdef-7012-8345-6789abcdef01',
    state: 'TERMINATED',
    providerUsername: 'nxuhdjwuc3m5',
    // The production shape: a name was reserved, the create never landed.
    providerUserId: null,
    hasSubscription: false,
    isTrial: false,
    expiresAt: null,
    trafficLimitBytes: '53687091200',
    trafficUsedBytes: '0',
    deviceLimit: null,
    usageSyncedAt: null,
    deliveryState: 'PENDING',
    deliveredAt: null,
    provisionedAt: null,
    terminatedAt: '2026-09-10T12:47:00.000Z',
    createdAt: '2026-09-10T12:40:00.000Z',
    updatedAt: '2026-09-10T12:47:00.000Z',
  };

  const failedOperation = {
    id: '019250ab-cdef-7012-8345-6789abcdef01',
    type: 'PROVISION',
    state: 'FAILED',
    attempts: 5,
    failureMessage: 'ACTIVATION_INCOMPLETE',
    scheduledAt: null,
    startedAt: '2026-09-10T12:46:00.000Z',
    completedAt: '2026-09-10T12:47:00.000Z',
    createdAt: '2026-09-10T12:40:00.000Z',
  };

  const withService = (
    orderOverrides: Record<string, unknown>,
    services: unknown[],
    operations: unknown[] = [],
  ) =>
    stubApi([
      { url: '/orders/019230ab', body: { order: order(orderOverrides) } },
      { url: '/services?', body: { services, nextCursor: null } },
      {
        url: `/services/${SERVICE_ID}/operations`,
        body: { operations, limit: 50, hasMore: false },
      },
    ]);

  it('shows the service the order produced, and the attempt that failed', async () => {
    const api = withService({ state: 'REFUNDED' }, [failedService], [failedOperation]);
    renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices
      />,
    );

    // The service, by the name the panel would have used.
    expect(await screen.findByText('nxuhdjwuc3m5')).toBeTruthy();
    // The operation, its attempt count and the INTERNAL reason — this is the
    // operator surface, and `ACTIVATION_INCOMPLETE` names a panel they can fix.
    const failure = await screen.findByText('ACTIVATION_INCOMPLETE');
    // The attempt count on the SAME row as the failure, so the assertion cannot be
    // satisfied by a stray digit elsewhere on the page.
    const row = failure.closest('tr');
    expect(row?.textContent ?? '').toContain('5');

    // It reached the service through the ORDER, not by guessing.
    const read = api.calls.find((call) => call.url.includes('/services?'));
    expect(read?.url).toContain('orderId=019230ab-cdef-7012-8345-6789abcdef01');
  });

  it('says a refunded order was refunded, and where the figure is', async () => {
    withService({ state: 'REFUNDED' }, [failedService], [failedOperation]);
    const { container } = renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices
      />,
    );
    await screen.findByText('nxuhdjwuc3m5');

    const text = container.textContent ?? '';
    expect(text).toContain('این سفارش بازگشت خورده است');
    // No claim about an amount this page did not read. It points at the two
    // records that hold it instead of rendering a number it computed.
    expect(text).toContain('کیف پول');
    /*
     * And it must not claim the WHOLE payment reached the wallet, which is Codex
     * C4 (P2) on PR #58. `refundUndeliverable` credits only what is left of the
     * payment: if an operator already returned part of it by bank transfer, only
     * the remainder is credited, and if they returned all of it, nothing is. The
     * banner used to say «تمام مبلغ ... به کیف پول مشتری بازگشت» under a refund
     * history that said otherwise a few rows below.
     */
    expect(text).not.toContain('تمام مبلغ');
    // It says the partial case out loud rather than staying silent about it.
    expect(text).toContain('باقیمانده');
  });

  it('asks for no service, and says why, without services.view', async () => {
    const api = stubApi([{ url: '/orders/019230ab', body: { order: order() } }]);
    renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices={false}
      />,
    );
    await screen.findByText('services.view', { exact: false });
    expect(api.calls.some((call) => call.url.includes('/services'))).toBe(false);
  });

  it('says an order produced no service rather than leaving the card blank', async () => {
    withService({ state: 'AWAITING_PAYMENT' }, []);
    const { container } = renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices
      />,
    );
    expect(await screen.findByText('هنوز سرویسی برای این سفارش ساخته نشده است.')).toBeTruthy();
    // And no operations table for a service that does not exist.
    expect(container.textContent ?? '').not.toContain('ACTIVATION_INCOMPLETE');
  });

  /**
   * A settled order with no service is not proof it was not a service purchase.
   *
   * Codex C5 (P2) on PR #58. A NEW_SERVICE order whose panel fails
   * `panelSales.consume` inside the settling transaction is refunded straight
   * from `AWAITING_PAYMENT` — `undeliverable.refund` never passes through `PAID`
   * and `planForSettledOrder` never inserts the service row. So the order settles,
   * carries no service, and IS a new-service purchase: exactly the failure this
   * card was added to explain, and the hint told the operator to look elsewhere.
   *
   * This branch strengthened `consume`, so the path got MORE reachable, not less.
   */
  it('does not tell an operator a refunded service purchase was not one', async () => {
    withService({ state: 'REFUNDED' }, []);
    const { container } = renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices
      />,
    );
    await screen.findByText('هنوز سرویسی برای این سفارش ساخته نشده است.');

    const text = container.textContent ?? '';
    // The claim that is false for this order.
    expect(text).not.toContain('سفارش از نوع خرید سرویس جدید نبوده است');
    // The settlement-time refusal is named as the other possibility.
    expect(text).toContain('پنل واجد شرایطی');
  });

  /*
   * Payments are a SEPARATE permission, and the absence is a decision rather than a
   * failed request.
   *
   * The embedded card used to query unconditionally, so an operator holding
   * `orders.view` and not `payments.view` logged a 403 every time they opened an order
   * they were entitled to read. The assertion is on the REQUEST, not just the missing
   * list: hiding the card while still asking is the half that would have stayed broken.
   */
  it('asks for no payments, and says why, without payments.view', async () => {
    const api = stubApi([{ url: '/orders/019230ab', body: { order: order() } }]);
    renderPage(
      <OrderDetailPage
        id="019230ab-cdef-7012-8345-6789abcdef01"
        denied={false}
        mayViewPayments={false}
        mayViewServices={false}
      />,
    );
    await screen.findByText('payments.view', { exact: false });
    expect(api.calls.some((call) => call.url.includes('/payments'))).toBe(false);
  });

  /*
   * REWRITTEN for 4C, not deleted.
   *
   * This case used to require the banner to say there was no way to take a payment at
   * all — true of 4B. A customer can now pay, so what the banner must still say is
   * narrower and more important: there is no «پرداخت شد» button HERE. An operator
   * asserting that money arrived is exactly what `settlementIsFunded` refuses to take
   * anyone's word for, and confirming a transfer happens on the payments page where the
   * evidence and the reviewer are recorded with it.
   */
  it('says the order is waiting and where it is paid, and draws no mark-paid button', async () => {
    const { container } = detail({
      state: 'AWAITING_PAYMENT',
      confirmedAt: '2026-09-10T12:35:00.000Z',
      settledAt: null,
    });
    expect(await screen.findByText('این سفارش منتظر پرداخت است')).toBeInTheDocument();
    const text = container.textContent ?? '';
    expect(text).toContain('صفحهٔ پرداخت‌ها');
    // W5: the sentence no longer narrates the absent button.
    expect(text).not.toContain('وجود ندارد');
    // And it does not, in fact, draw one.
    const labels = [...container.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(labels).not.toContain('پرداخت شد');
  });

  /**
   * A settled order says the MONEY arrived and nothing about a service.
   *
   * `orders_settled_at_check` binds `settled_at` to PAID, so a timestamp here is the
   * database's own statement that the order is financially settled. The assertion is a
   * prohibition as well as a presence: a later phase that starts claiming provisioning
   * on this page fails here rather than in front of a customer.
   */
  it('shows when the money arrived, and claims nothing beyond it', async () => {
    const { container } = detail({
      state: 'PAID',
      confirmedAt: '2026-09-10T12:35:00.000Z',
      settledAt: '2026-09-10T12:40:00.000Z',
    });
    await screen.findByText('زمان تسویه');
    const text = container.textContent ?? '';
    for (const claim of ['در حال آماده‌سازی', 'سرویس ساخته شد', 'در حال ساخت', 'تحویل شد']) {
      expect(text, `the order page claims "${claim}" and 4C provisions nothing`).not.toContain(
        claim,
      );
    }
  });

  it('shows the snapshot and the totals, and marks them as a snapshot', async () => {
    const { container } = detail();
    // Twice on purpose — the page head's subtitle and the snapshot card — so the
    // ALL-variant is the correct query rather than a looser one.
    expect((await screen.findAllByText('پلن یک‌ماهه')).length).toBeGreaterThan(1);
    expect(container.textContent).toContain('در لحظهٔ ثبت سفارش نگه داشته شده‌اند');
    // Subtotal, discount and total all rendered — a page that showed only the total
    // could not answer "why this number".
    expect(screen.getByText('جمع')).toBeInTheDocument();
    // The discount and the total are also key figures in the KPI row (redesign PR-1): twice each.
    expect(screen.getAllByText('تخفیف')).toHaveLength(2);
    expect(screen.getAllByText('مبلغ نهایی')).toHaveLength(2);
  });

  it('labels the product and customer links as navigation, not as the record', async () => {
    const { container } = detail();
    await screen.findAllByText('پلن یک‌ماهه');
    expect(container.textContent).toContain('آنچه خریداری شده از همین سفارش خوانده می‌شود');
  });
});

// ---------------------------------------------------------------------------
// Routing and permissions
// ---------------------------------------------------------------------------

describe('the two routes', () => {
  it('serves the real pages, not the planned placeholder', () => {
    stubApi([
      { url: '/products', body: { products: [], nextCursor: null } },
      { url: '/panels', body: { panels: [], nextCursor: null } },
      { url: '/orders', body: { orders: [], nextCursor: null } },
    ]);
    for (const path of ['/products', '/orders']) {
      const resolved = resolve({ path, query: new URLSearchParams() }, [
        'catalog.view',
        'catalog.edit',
        'orders.view',
      ]);
      const view = renderPage(resolved.element as ReactElement);
      expect(within(view.container).queryByText('چرا هنوز فعال نیست'), path).toBeNull();
      view.unmount();
    }
  });

  it('refuses the list to an actor holding no catalog or order permission', async () => {
    stubApi(productList([product()]));
    const resolved = resolve({ path: '/products', query: new URLSearchParams() }, []);
    const view = renderPage(resolved.element as ReactElement);
    // `denied` is computed from the permission, so the page asks the server nothing.
    await waitFor(() => {
      expect(within(view.container).queryByText('پلن یک‌ماهه')).toBeNull();
    });
  });
});

describe('rows imported from Mirza', () => {
  const NATIVE_PRODUCT = product({ id: '019220ab-cdef-7012-8345-6789abcdef0a', title: 'پلن بومی' });
  const IMPORTED_PRODUCT = product({
    id: '019220ab-cdef-7012-8345-6789abcdef0b',
    title: 'پلن میرزا',
    source: 'MIRZA',
  });
  const NATIVE_ORDER = order({
    id: '019230ab-cdef-7012-8345-6789abcdef0a',
    lineTitle: 'سفارش بومی',
  });
  const IMPORTED_ORDER = order({
    id: '019230ab-cdef-7012-8345-6789abcdef0b',
    lineTitle: 'سفارش میرزا',
    source: 'MIRZA',
  });

  it('marks no product as imported (Round 4 B2)', async () => {
    stubApi(productList([NATIVE_PRODUCT, IMPORTED_PRODUCT]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await screen.findByText('پلن میرزا');
    expect(rowHasBadge('پلن میرزا')).toBe(false);
    expect(rowHasBadge('پلن بومی')).toBe(false);
  });

  it('marks no order as imported (Round 4 B2)', async () => {
    stubApi(orderList([NATIVE_ORDER, IMPORTED_ORDER]));
    renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findByText('سفارش میرزا');
    expect(rowHasBadge('سفارش میرزا')).toBe(false);
    expect(rowHasBadge('سفارش بومی')).toBe(false);
  });

  it('has no products «منبع» filter (Round 4 B2)', async () => {
    stubApi(productList([NATIVE_PRODUCT, IMPORTED_PRODUCT]));
    renderPage(<ProductsPage route={PRODUCTS_ROUTE} mayEdit denied={false} />);
    await screen.findByText('پلن بومی');
    expect(sourceFilterAbsent()).toBe(true);
  });

  it('has no orders «منبع» filter (Round 4 B2)', async () => {
    stubApi(orderList([NATIVE_ORDER, IMPORTED_ORDER]));
    renderPage(<OrdersPage route={ORDERS_ROUTE} denied={false} />);
    await screen.findByText('سفارش بومی');
    expect(sourceFilterAbsent()).toBe(true);
  });
});
