import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { keepPageWhileTurning, useKeptTotal } from '../ui/paging';
import {
  customerListOrder,
  customerPurchaseFilterSchema,
  CURRENCY_CODES,
  type CustomerPurchaseFilter,
  customerSortSchema,
  uuidV7Schema,
  type CustomerSort,
  type CustomerStatus,
  type CustomerSummaryResponse,
} from '@nexa/contracts';
import { fetchCustomers } from '../api/client';
import { formatTimestamp } from '../format';
import { mayRequest, queryState } from '../view-state';
import { t } from '../i18n/web.fa';
import { setQueries, setQuery, useLinkHandler, type Route } from '../router';
import { ListFreshness, ListSearchBox, appliedListSearch } from '../ui/list-search';
import { ListFilterBar, type ListFilter } from '../ui/filter-bar';
import { ListExportBar, useRowSelection, type ExportColumn } from '../ui/row-export';
import { SavedViewsMenu } from '../ui/saved-views-menu';
import { routeViewRegistration, type ViewPreset } from '../ui/saved-views';
import { UsersViews } from './customer-purchases';
import { ChipGroup, useListClearAll } from './commerce-parts';
import { StatusBadge, avatarTint, displayName, initialOf } from './customer-parts';
import { TagCatalogueModal, tagCatalogueQuery, useTagCatalogue } from './customer-360-crm';
import { NAV_PREFETCH_FRESH_MS, type PageQuery } from '../nav-prefetch';
import {
  Banner,
  Button,
  Card,
  CursorPager,
  DataTable,
  Empty,
  LIST_PAGE_SIZE,
  Ltr,
  Input,
  PageHead,
  Select,
  StateSwitch,
  type Column,
} from '../ui/kit';

/**
 * Customers — the first product surface this codebase genuinely operates.
 *
 * What this page does NOT draw is as deliberate as what it does. There is no
 * discount and no reseller COLUMN on the list. Discounts are rules on their own
 * page, not a customer attribute; a reseller is a row of its own (WP9-B), drawn
 * as a card on the customer's detail page — a column on this list would be a
 * second read per row for a fact most customers do not have. A `0` for either
 * would be the legacy statistics screen counting configured panels as
 * connected.
 *
 * The clause above used to name SERVICES too, and had been false since 4D: the
 * detail page now draws this customer's orders and this customer's services,
 * each as a paged view of the very list `/orders` and `/services` page, filtered
 * by `customerId`. Neither is a count and neither is a "recent N" — see
 * `CustomerOrdersCard` for why that distinction is the whole design.
 *
 * The wallet IS drawn, as of 4C, and its balance is DERIVED — summed from the
 * ledger on every read. There is no stored balance for this page to disagree
 * with, which is the whole architecture rather than a rendering detail.
 *
 * Every column below renders a field the server actually sent, and
 * `customerSummarySchema` makes that structural rather than careful: a field
 * this page wanted and the server does not have would not typecheck.
 */

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/**
 * The list's query, built in ONE place for the page and for the sidebar's prefetch
 * (`nav-prefetch.ts`), so a prefetched first page is the very entry the page reads.
 */
export function customersQuery(input: {
  readonly appliedSearch: string;
  readonly appliedStatus: CustomerStatus | null;
  readonly sort?: CustomerSort;
  readonly appliedTag: string | null;
  readonly purchaseFilter?: CustomerPurchaseFilter;
  /** The search is SENT only for an actor holding `users.search`; see the page. */
  readonly searching: boolean;
  readonly cursor: string | undefined;
}): PageQuery<Awaited<ReturnType<typeof fetchCustomers>>> {
  const { appliedSearch, appliedStatus, appliedTag, searching, cursor, sort, purchaseFilter } =
    input;
  // Joined on `|`, which a status literal cannot contain; the search text is LAST, so
  // whatever it contains, no two (status, tag, search) triples produce the same signature.
  const order = customerListOrder(appliedStatus, sort);
  const searchSignature = [
    order,
    appliedStatus ?? '',
    appliedTag ?? '',
    JSON.stringify(purchaseFilter ?? null),
    appliedSearch,
  ].join('|');
  return {
    // The search is part of the key. Sharing one key across filters would serve
    // the previous result under the new heading for a frame, which is the sort
    // of thing an operator acts on before it corrects itself.
    queryKey: ['customers', searchSignature, cursor ?? null],
    queryFn: () =>
      fetchCustomers({
        limit: LIST_PAGE_SIZE,
        ...(purchaseFilter === undefined ? {} : { purchaseFilter }),
        ...(sort === undefined ? {} : { sort }),
        ...(cursor === undefined ? {} : { cursor }),
        // Only for an actor holding `users.search`: the server charges it for `q`, and a
        // search left in the URL by somebody else must not turn the list into a 403.
        ...(searching ? { q: appliedSearch } : {}),
        ...(appliedStatus === null ? {} : { status: appliedStatus }),
        ...(appliedTag === null ? {} : { tag: appliedTag }),
      }),
    staleTime: NAV_PREFETCH_FRESH_MS,
  };
}

/** What `/users` asks on arrival from the sidebar: no filter, no search, the first page. */
export function customersFirstScreen(): readonly PageQuery[] {
  return [
    customersQuery({
      appliedSearch: '',
      appliedStatus: null,
      appliedTag: null,
      searching: false,
      cursor: undefined,
    }),
    tagCatalogueQuery(),
  ];
}

/** Every URL key the customer list filters on, its search included (clear-all, saved views). */
const USER_FILTER_KEYS = ['q', 'status', 'tag', 'sort', 'purchaseFilter'] as const;

/** The saved-filters menu's suggestions (W1.4), exactly the demo's for this list. */
export const USER_PRESETS: readonly ViewPreset[] = [
  { id: 'blocked', name: 'web.users_view_blocked', state: { status: 'BLOCKED' } },
];

export function UsersPage({
  route,
  maySearch,
  mayManageTags = false,
  mayViewPurchases = false,
  mayFilterPurchases = false,
  denied,
}: {
  route: Route;
  /**
   * `users.search` — NOT `users.view`, which `denied` carries.
   *
   * The two are separate server permissions and the list is useful without the
   * second: an operator with `users.view` alone still gets every page.
   */
  maySearch: boolean;
  /** `users.tags.manage`: offer the tenant's tag catalogue editor (program §8). */
  mayManageTags?: boolean;
  /** The owner's figures (`/reports`): offer the second view, what customers bought. */
  mayViewPurchases?: boolean;
  mayFilterPurchases?: boolean;
  denied: boolean;
}) {
  const onLink = useLinkHandler();
  const [managingTags, setManagingTags] = useState(false);

  /*
   * ONE search box (spec §10), in the URL as `q`. The server reads a Telegram id, an
   * internal id, an `@username` or a name prefix from it by shape; see `ListSearchBox`.
   */
  const appliedSearch = appliedListSearch(route);
  const appliedStatus = statusFromQuery(route.query.get('status'));
  const sort = customerSortSchema.optional().catch(undefined).parse(route.query.get('sort'));
  /*
   * Program §8: the tag FILTER, by the tag's id — a label is editable text and a filter on it
   * would change meaning on a rename. Like the status filter it is not a search: the server
   * charges `users.view` for it, and `q` stays the list's one search box. A value that is not
   * an id is dropped here rather than sent to be refused.
   */
  const appliedTag = tagFromQuery(route.query.get('tag'));
  const purchaseFilter = mayFilterPurchases
    ? parsePurchaseFilter(route.query.get('purchaseFilter'))
    : undefined;
  const catalogue = useTagCatalogue(!denied);

  /*
   * The cursor stack, and the SEARCH it belongs to.
   *
   * Keyset paging goes forward on its own and can only go back to a cursor it
   * has already held, so each page's starting cursor is pushed and popped. The
   * search is stored WITH the trail for the reason `/panels` stores its mode:
   * the sidebar's own «کاربران» link navigates to `/users` and drops the query
   * while re-rendering this same component, so a trail cleared only inside the
   * form's submit handler would survive into a different list — and a cursor
   * minted under one filter strands every row before it under another, silently.
   *
   * Joined on `|`, which a status literal cannot contain; the search text is LAST, so
   * whatever it contains, no two (status, search) pairs produce the same signature.
   */
  const order = customerListOrder(appliedStatus, sort);
  const searchSignature = [
    order,
    appliedStatus ?? '',
    appliedTag ?? '',
    JSON.stringify(purchaseFilter ?? null),
    appliedSearch,
  ].join('|');
  const [trail, setTrail] = useState<{ signature: string; cursors: readonly string[] }>({
    signature: searchSignature,
    cursors: [],
  });
  /*
   * A different filter starts a new trail — RESET here, not merely ignored. Ignoring it
   * let the old trail come back when the filter did: page forward, filter, clear the
   * filter, and the list reopened on page two of the unfiltered list (review of #242).
   * Setting state while rendering is React's pattern for state derived from a prop.
   */
  if (trail.signature !== searchSignature) setTrail({ signature: searchSignature, cursors: [] });
  const cursors = trail.signature === searchSignature ? trail.cursors : [];
  const cursor = cursors.length > 0 ? cursors[cursors.length - 1] : undefined;
  const pushCursor = (next: string) =>
    setTrail({ signature: searchSignature, cursors: [...cursors, next] });
  const popCursor = () => setTrail({ signature: searchSignature, cursors: cursors.slice(0, -1) });

  /*
   * `searching` is about the ROWS — whether the empty state should read "nothing
   * matched your search" or "no customers yet" — so it is the applied URL and
   * nothing else — and only a search this actor may actually send.
   */
  const searching = appliedSearch !== '' && maySearch;

  const customers = useQuery(
    keepPageWhileTurning({
      ...customersQuery({
        appliedSearch,
        appliedStatus,
        appliedTag,
        ...(purchaseFilter === undefined ? {} : { purchaseFilter }),
        ...(sort === undefined ? {} : { sort }),
        searching,
        cursor,
      }),
      enabled: !denied,
    }),
  );

  const total = useKeptTotal(
    customers.data?.total,
    [
      appliedStatus ?? '',
      appliedTag ?? '',
      JSON.stringify(purchaseFilter ?? null),
      appliedSearch,
      searching,
    ].join('|'),
  );
  const rows = customers.data?.customers ?? [];
  const nextCursor = customers.data?.nextCursor ?? null;

  // R12 F3 item 8: the ticked rows of this page, exported as the columns below print them.
  const userKey = useCallback((row: CustomerSummaryResponse) => row.id, []);
  const selection = useRowSelection(rows, userKey);
  const exportColumns: readonly ExportColumn<CustomerSummaryResponse>[] = [
    { header: t('web.user_telegram_id'), value: (row) => row.telegramUserId },
    {
      header: t('web.user_username'),
      value: (row) => (row.username === null ? '' : `@${row.username}`),
    },
    { header: t('web.user_name'), value: (row) => displayName(row) ?? '' },
    {
      header: t('web.status'),
      value: (row) =>
        t(row.status === 'ACTIVE' ? 'web.user_status_active' : 'web.user_status_blocked'),
    },
    { header: t('web.user_first_seen'), value: (row) => formatTimestamp(row.firstSeenAt) },
    { header: t('web.user_last_seen'), value: (row) => formatTimestamp(row.lastSeenAt) },
  ];

  const columns: readonly Column<CustomerSummaryResponse>[] = [
    {
      key: 'select',
      header: t('web.export_select'),
      render: (row) => (
        <input
          type="checkbox"
          aria-label={t('web.export_select_row')}
          checked={selection.selected.has(userKey(row))}
          onChange={() => selection.toggle(userKey(row))}
        />
      ),
    },
    {
      /*
       * Demo parity: the Telegram id, the @username and the name are three columns. The row
       * opens from exactly ONE of them — the name; a customer without one is opened from the
       * @username, and one with neither from the Telegram id, which is the identity a support
       * conversation quotes.
       */
      key: 'telegram',
      header: t('web.user_telegram_id'),
      render: (row) =>
        displayName(row) === null && row.username === null ? (
          <a href={`/users/${encodeURIComponent(row.id)}`} onClick={onLink} className="strong">
            <Ltr>{row.telegramUserId}</Ltr>
          </a>
        ) : (
          <Ltr>{row.telegramUserId}</Ltr>
        ),
    },
    {
      key: 'username',
      header: t('web.user_username'),
      render: (row) =>
        row.username === null ? (
          <span className="muted">—</span>
        ) : displayName(row) === null ? (
          <a href={`/users/${encodeURIComponent(row.id)}`} onClick={onLink} className="strong">
            <Ltr>{`@${row.username}`}</Ltr>
          </a>
        ) : (
          <Ltr>{`@${row.username}`}</Ltr>
        ),
    },
    {
      key: 'name',
      header: t('web.user_name'),
      render: (row) => {
        const name = displayName(row);
        if (name === null) return <span className="muted">—</span>;
        return (
          <span className="who">
            <span className={`avatar ${avatarTint(name)}`} aria-hidden="true">
              {initialOf(name)}
            </span>
            <a href={`/users/${encodeURIComponent(row.id)}`} onClick={onLink} className="strong">
              {name}
            </a>
          </span>
        );
      },
    },
    {
      key: 'status',
      header: t('web.status'),
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: 'firstSeen',
      header: t('web.user_first_seen'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.firstSeenAt)}</span>,
    },
    {
      key: 'lastSeen',
      header: t('web.user_last_seen'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.lastSeenAt)}</span>,
    },
  ];

  /*
   * The toolbar is hidden while the list cannot answer — the rule the panels
   * toolbar and the alerts toolbar follow: a control that mints a new query key
   * is a fresh request against a question the server has just refused. Each
   * row carries the attribute itself, rather than one wrapper around both, so
   * the card can draw them flush with its edges as the reference's lists are.
   */
  const { searchKey, clearAll } = useListClearAll(route, USER_FILTER_KEYS);
  const toolbarHidden = !mayRequest(customers, denied);

  /*
   * The status filter is NOT gated on `users.search`: the server charges that permission for
   * the search box, not for narrowing the tenant's own list to its blocked half. The tag
   * filter is offered once the catalogue has answered, and only when there is a tag to pick.
   */
  const tags = catalogue.data?.tags ?? [];
  const tagLabel = (tag: (typeof tags)[number]) =>
    tag.archivedAt === null
      ? tag.label
      : t('web.users_filter_tag_archived').replace('{label}', tag.label);
  const appliedTagRow = tags.find((tag) => tag.id === appliedTag);
  const sortLabels = {
    newest: t('web.users_sort_newest'),
    oldest: t('web.users_sort_oldest'),
    activity: t('web.users_sort_activity'),
  };
  const userFilters: ListFilter[] = [
    {
      key: 'sort',
      label: t('web.users_sort'),
      active: sort === undefined ? null : sortLabels[sort],
      onClear: () => setQuery(route, 'sort', null),
      control: (
        <Select
          size="sm"
          aria-label={t('web.users_sort')}
          value={sort ?? ''}
          onChange={(event) => setQuery(route, 'sort', event.target.value || null)}
        >
          <option value="">
            {appliedStatus === 'BLOCKED' ? t('web.users_sort_blocked') : sortLabels.newest}
          </option>
          {customerSortSchema.options
            .filter(
              (option) => option !== 'newest' || appliedStatus === 'BLOCKED' || sort === option,
            )
            .map((option) => (
              <option key={option} value={option}>
                {sortLabels[option]}
              </option>
            ))}
        </Select>
      ),
    },
    {
      key: 'status',
      label: t('web.status'),
      active:
        appliedStatus === null
          ? null
          : t(appliedStatus === 'ACTIVE' ? 'web.user_status_active' : 'web.user_status_blocked'),
      onClear: () =>
        setQueries(route, [
          ['status', null],
          ['cursor', null],
        ]),
      control: (
        <ChipGroup
          label={t('web.status')}
          value={appliedStatus ?? 'ALL'}
          onChange={(next) => setQuery(route, 'status', next === 'ALL' ? null : next)}
          items={[
            { id: 'ALL' as const, label: t('web.users_filter_all') },
            { id: 'ACTIVE' as const, label: t('web.user_status_active') },
            { id: 'BLOCKED' as const, label: t('web.user_status_blocked') },
          ]}
        />
      ),
    },
  ];
  if (tags.length > 0 || appliedTag !== null) {
    userFilters.push({
      key: 'tag',
      label: t('web.users_filter_tag'),
      active:
        appliedTag === null
          ? null
          : appliedTagRow === undefined
            ? appliedTag
            : tagLabel(appliedTagRow),
      onClear: () =>
        setQueries(route, [
          ['tag', null],
          ['cursor', null],
        ]),
      control: (
        <Select
          size="sm"
          aria-label={t('web.users_filter_tag')}
          value={appliedTag ?? ''}
          onChange={(event) =>
            setQuery(route, 'tag', event.target.value === '' ? null : event.target.value)
          }
        >
          <option value="">{t('web.users_filter_tag_all')}</option>
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tagLabel(tag)}
            </option>
          ))}
        </Select>
      ),
    });
  }

  if (mayFilterPurchases) {
    userFilters.push({
      key: 'purchaseFilter',
      label: t('web.users_purchase_filter'),
      active: purchaseFilter === undefined ? null : t('web.users_purchase_applied'),
      onClear: () => setQuery(route, 'purchaseFilter', null),
      wide: true,
      control: (
        <PurchaseFilterForm
          key={JSON.stringify(purchaseFilter)}
          initial={purchaseFilter}
          onApply={(value) => setQuery(route, 'purchaseFilter', JSON.stringify(value))}
        />
      ),
    });
  }

  return (
    <>
      <PageHead
        title={t('web.users_title')}
        // PR-10: the server's cached exact total, when available;
        // absent when it could not produce one in time, and then no chip is drawn.
        count={total?.value}
        countEstimated={total?.estimated}
        actions={
          <>
            <ListFreshness query={customers} hidden={toolbarHidden} />
            {mayManageTags && (
              <Button size="sm" icon="tag" onClick={() => setManagingTags(true)}>
                {t('web.crm_tags_manage')}
              </Button>
            )}
          </>
        }
      />
      {mayViewPurchases && <UsersViews route={route} value="list" />}
      <TagCatalogueModal
        open={mayManageTags && managingTags}
        onClose={() => setManagingTags(false)}
      />

      <Card className="ca-list">
        {/*
          No search box for an actor without `users.search`, and a sentence rather than a
          disabled box. The server refuses the search and serves the list, so this states
          the boundary that exists and names the permission — the half an operator needs in
          order to ask for it.
        */}
        {!maySearch && (
          <div className="toolbar" hidden={toolbarHidden}>
            <Banner tone="info">{t('web.users_search_denied')}</Banner>
          </div>
        )}
        <div hidden={toolbarHidden}>
          <ListFilterBar
            first="search"
            label={t('web.users_title')}
            search={
              maySearch ? (
                <ListSearchBox
                  key={searchKey}
                  slim
                  route={route}
                  id="users-search"
                  hint={t('web.users_search_hint')}
                  hidden={toolbarHidden}
                  // Issue 13: typing or pasting searches by itself, debounced; the button stays.
                  autoApply
                />
              ) : undefined
            }
            filters={userFilters}
            onClearAll={clearAll}
            savedViews={
              <SavedViewsMenu
                registration={routeViewRegistration(route, 'users', USER_FILTER_KEYS, USER_PRESETS)}
              />
            }
          />
        </div>

        <StateSwitch
          query={customers}
          denied={denied}
          isEmpty={rows.length === 0}
          empty={
            searching ? (
              <Empty
                title={t('web.users_search_empty')}
                hint={t('web.users_search_empty_hint')}
                icon="inbox"
              />
            ) : (
              <Empty title={t('web.users_empty')} hint={t('web.users_empty_hint')} icon="users" />
            )
          }
        >
          <DataTable
            displayOptions
            pageSelection={selection}
            caption={t('web.users_title')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
            sticky
            toolbar={
              <ListExportBar
                selection={selection}
                columns={exportColumns}
                filename="users"
                allowed={!denied}
              />
            }
          />
        </StateSwitch>

        {/*
          What the two activity columns ARE (issue 12). `first_seen_at` / `last_seen_at` are
          written by `CustomerService.resolveFromUpdate` on every message and button press a
          customer sends a customer bot — not only `/start`, and never by an operator's action —
          and otherwise only by the legacy importer, which stamps BOTH columns of an imported
          row with the import's time (the last one moves at their first bot activity). "Contact" read as a phone call or a support request; this says which
          events count.
        */}

        {/* A sibling of `StateSwitch`, so it must not claim rows the error card
            replaced — see the panels pager for the defect this shape fixes. */}
        {!denied && queryState(customers) === 'ready' && (
          <CursorPager
            order={
              order === 'activity'
                ? 'sequence'
                : order === 'oldest'
                  ? 'oldest-first'
                  : 'newest-first'
            }
            shown={rows.length}
            hasPrevious={cursors.length > 0}
            hasNext={nextCursor !== null}
            onPrevious={popCursor}
            onNext={() => nextCursor !== null && pushCursor(nextCursor)}
          />
        )}
      </Card>
    </>
  );
}

function tagFromQuery(raw: string | null): string | null {
  return raw !== null && uuidV7Schema.safeParse(raw).success ? raw.toLowerCase() : null;
}

function statusFromQuery(raw: string | null): CustomerStatus | null {
  return raw === 'ACTIVE' || raw === 'BLOCKED' ? raw : null;
}

/*
 * The customer's own page is Customer 360 (`customer-360.tsx`, spec §11). Re-exported here
 * so the route and every test that reaches it through `pages/users` keep one entry point.
 */
export { UserDetailPage } from './customer-360';

function parsePurchaseFilter(raw: string | null): CustomerPurchaseFilter | undefined {
  if (raw === null) return undefined;
  try {
    const result = customerPurchaseFilterSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function PurchaseFilterForm({
  initial,
  onApply,
}: {
  initial: CustomerPurchaseFilter | undefined;
  onApply: (value: CustomerPurchaseFilter) => void;
}) {
  const [from, setFrom] = useState(initial?.from?.slice(0, 10) ?? '');
  const [before, setBefore] = useState(initial?.before?.slice(0, 10) ?? '');
  const [minCount, setMinCount] = useState(initial?.minCount?.toString() ?? '');
  const [maxCount, setMaxCount] = useState(initial?.maxCount?.toString() ?? '');
  const [currency, setCurrency] = useState<string>(initial?.currency ?? '');
  const [minMinor, setMinMinor] = useState(initial?.minMinor ?? '');
  const [maxMinor, setMaxMinor] = useState(initial?.maxMinor ?? '');
  const [invalid, setInvalid] = useState(false);
  const apply = () => {
    const count = (value: string) =>
      value === '' ? null : /^\d+$/u.test(value) ? Number(value) : NaN;
    const date = (value: string) => (value === '' ? null : `${value}T00:00:00.000Z`);
    const result = customerPurchaseFilterSchema.safeParse({
      from: date(from),
      before: date(before),
      minCount: count(minCount),
      maxCount: count(maxCount),
      currency: currency || null,
      minMinor: minMinor || null,
      maxMinor: maxMinor || null,
    });
    setInvalid(!result.success);
    if (result.success) onApply(result.data);
  };
  return (
    <div>
      <label>
        {t('web.users_purchase_from')}
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        {t('web.users_purchase_before')}
        <Input type="date" value={before} onChange={(e) => setBefore(e.target.value)} />
      </label>
      <label>
        {t('web.users_purchase_count_min')}
        <Input inputMode="numeric" value={minCount} onChange={(e) => setMinCount(e.target.value)} />
      </label>
      <label>
        {t('web.users_purchase_count_max')}
        <Input inputMode="numeric" value={maxCount} onChange={(e) => setMaxCount(e.target.value)} />
      </label>
      <label>
        {t('web.users_purchase_currency')}
        <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
          <option value="">—</option>
          {CURRENCY_CODES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </label>
      <label>
        {t('web.users_purchase_amount_min')}
        <Input inputMode="numeric" value={minMinor} onChange={(e) => setMinMinor(e.target.value)} />
      </label>
      <label>
        {t('web.users_purchase_amount_max')}
        <Input inputMode="numeric" value={maxMinor} onChange={(e) => setMaxMinor(e.target.value)} />
      </label>
      {invalid && <p role="alert">{t('web.users_purchase_invalid')}</p>}
      <Button size="sm" onClick={apply}>
        {t('web.users_purchase_apply')}
      </Button>
    </div>
  );
}
