import { t } from '../i18n/web.fa';
import { formatNumber } from '../format';
import { useEffect, useRef, useState } from 'react';
import { foldText } from './search-text';
import { setQueries, useRoute, batchQueryChanges } from '../router';
import { Icon } from './icons';
import { Drawer } from './overlays';
import type { ListFilterBarProps, ListFilter } from './filter-bar';

type Choice = [string, string];
const lists: Record<string, { param: string; choices: Choice[]; keys: string[] }> = {
  '/users': {
    param: 'status',
    choices: [
      ['', t('web.word_all')],
      ['ACTIVE', t('web.word_active')],
      ['BLOCKED', t('web.word_blocked')],
    ],
    keys: ['tag', 'sort', 'status'],
  },
  '/orders': {
    param: 'state',
    choices: [
      ['', t('web.word_all')],
      ['AWAITING_PAYMENT', t('web.list_order_awaiting')],
      ['PAID', t('web.list_order_paid')],
      ['CANCELLED', t('web.list_order_cancelled')],
    ],
    keys: ['state', 'chronology'],
  },
  '/tickets': {
    param: 'status',
    choices: [
      ['', t('web.word_all')],
      ['support', t('web.list_ticket_awaiting_reply')],
      ['me', t('web.list_ticket_mine')],
      ['CLOSED', t('web.list_ticket_closed')],
    ],
    keys: ['assigned', 'category', 'status', 'dates', 'feedback'],
  },
  '/payments': {
    param: 'queue',
    choices: [
      ['', t('web.word_all')],
      ['NEEDS_ACTION', t('web.list_payment_needs_action')],
      ['RECEIPT_REVIEW', t('web.list_payment_receipts')],
      ['UNKNOWN', t('web.word_unknown')],
    ],
    keys: ['range', 'method', 'state', 'queue', 'gateway', 'disposition', 'chronology'],
  },
  '/services': {
    param: 'lifecycle',
    choices: [],
    keys: [
      'expiring',
      'panelId',
      'locationKey',
      'state',
      'deliveryState',
      'productId',
      'chronology',
    ],
  },
};
function Facet({ filter }: { filter: ListFilter }) {
  const active = filter.active != null;
  return (
    <section className={'lc-facet' + (active ? ' lc-in-use' : '')}>
      <header>
        <span>{filter.label}</span>
        {active && (
          <button type="button" className="lc-link" onClick={filter.onClear}>
            {t('web.word_clear')}
          </button>
        )}
      </header>
      <div className="lc-inputs">{filter.control}</div>
    </section>
  );
}
export function ListControls({
  search,
  filters,
  savedViews,
  label,
  onClearAll,
  primary,
}: ListFilterBarProps) {
  const route = useRoute();
  const { path, query: q } = route;
  const [open, show] = useState(false);
  const [query, find] = useState('');
  const listing = lists[path];
  const service = path === '/services',
    user = path === '/users',
    ticket = path === '/tickets';
  const ticketCustomer = ticket ? filters.find((a) => a.key === 'customer') : undefined;
  const hasSearch = !!(search || ticketCustomer);
  const active = filters.filter((f) => f.active !== null);
  const clear = onClearAll ?? (() => batchQueryChanges(() => active.forEach((f) => f.onClear())));
  const shown = filters.filter((f) => f !== ticketCustomer && !(user && f.key === 'status'));
  if (listing)
    shown.sort(
      (a, b) => (listing.keys.indexOf(a.key) + 1 || 50) - (listing.keys.indexOf(b.key) + 1 || 50),
    );
  const needle = foldText(query);
  const found = shown.filter((f) => foldText(f.label + (f.active || '')).includes(needle));
  const quick = listing?.choices || [];
  const val = ticket
    ? q.get('assigned') === 'me' && !q.has('status') && !q.has('awaiting')
      ? 'me'
      : q.get('awaiting') === 'support'
        ? 'support'
        : (q.get('status') ?? (q.has('assigned') ? 'other' : ''))
    : (q.get(listing?.param || '') ?? '');
  const pick = (key: string) => {
    if (ticket) {
      setQueries(route, [
        ['status', key === 'CLOSED' ? 'CLOSED' : null],
        ['awaiting', key === 'support' ? 'support' : null],
        ['assigned', key === 'me' ? 'me' : null],
        ['cursor', null],
      ]);
    } else if (listing)
      setQueries(route, [
        [listing.param, key || null],
        ['cursor', null],
      ]);
  };
  const single = !listing && filters.length === 1 && filters[0]?.wide !== true;
  const pickInline = single ? filters[0] : null;
  const pending = active.filter(
    (f) =>
      f !== ticketCustomer &&
      f !== pickInline &&
      !(
        service &&
        f.key === 'expiring' &&
        q.get('expiring') === '72' &&
        (!q.has('lifecycle') || q.get('lifecycle') === 'LIVE')
      ) &&
      !(listing && f.key === listing.param && quick.some((c) => c[0] === val)) &&
      !(ticket && f.key === 'assigned' && val === 'me'),
  );
  const hasAny = !!active.length || q.has('q');
  const count = shown.filter((f) => f.active !== null).length;
  const inner = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const inlineName = shown.length > 1 ? t('web.list_tag_and_sort') : t('web.list_sort');
  // Focus returns to «فیلترها» however the panel was closed.
  const closePanel = () => {
    show(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (!user || !open) return;
    const stop = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePanel();
      }
    };
    document.addEventListener('keydown', stop);
    return () => document.removeEventListener('keydown', stop);
  }, [user, open]);
  useEffect(() => {
    if (open) inner.current?.closest('.drawer-body')?.scrollTo(0, 0);
  }, [query]);

  return (
    <div
      className={
        'lc-filters' +
        (listing ? ' lc-list' : '') +
        (hasSearch ? ' with-search' : '') +
        (quick.length || primary ? ' with-quick' : '') +
        (single ? ' is-simple' : '')
      }
      data-list={path}
      role="search"
      aria-label={label}
    >
      <div className="lc-line">
        {hasSearch && (
          <div className={'lc-search' + (ticket ? ' lc-ticket-search' : '')}>
            {ticketCustomer ? (
              <>
                <Icon name="search" size={16} />
                {ticketCustomer.control}
                {ticketCustomer.active && (
                  <button
                    className="lc-query-x"
                    type="button"
                    onClick={ticketCustomer.onClear}
                    aria-label={t('web.list_customer_search_clear')}
                  >
                    <Icon name="x" size={15} />
                  </button>
                )}
              </>
            ) : (
              search
            )}
          </div>
        )}
        {(listing !== undefined || primary) && (
          <div className="lc-quick">
            {primary || (
              <div
                role="group"
                aria-label={
                  ticket
                    ? t('web.list_ticket_queue')
                    : user
                      ? t('web.list_customer_status')
                      : path === '/payments'
                        ? t('web.list_payment_queue')
                        : t('web.list_order_state')
                }
                className="lc-seg"
              >
                {quick.map(([k, name]) => (
                  <button type="button" key={k} aria-pressed={val === k} onClick={() => pick(k)}>
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {pickInline && (
          <div className="lc-inline">
            <span className="lc-inline-name">{pickInline.label}</span>
            {pickInline.control}
          </div>
        )}
        <div className="lc-actions">
          {!single && shown.length > 0 && (
            <button
              className={'lc-tool lc-advanced' + (pending.length ? ' lc-change' : '')}
              type="button"
              ref={trigger}
              aria-expanded={open}
              aria-haspopup={user ? undefined : 'dialog'}
              title={user ? inlineName : t('web.list_more_filters')}
              onClick={() => {
                find('');
                show(!open);
              }}
            >
              <Icon name="sliders" size={16} />
              <span>{user ? inlineName : t('web.filters')}</span>
              {pending.length > 0 && <b>{formatNumber(pending.length)}</b>}
            </button>
          )}
          {savedViews && <div className="lc-bookmark">{savedViews}</div>}
          {listing && !ticket && (
            <>
              <span id="list-tool-display" />
              <span id="list-tool-export" />
            </>
          )}
        </div>
      </div>
      {user && open && (
        <div className="lc-user-options">
          {shown.map((f) => (
            <Facet key={f.key} filter={f} />
          ))}
          <div className="lc-actions">
            {hasAny && (
              <button type="button" className="btn ghost sm" onClick={clear}>
                {t('web.filters_clear_all')}
              </button>
            )}
            <button type="button" className="btn sm" onClick={closePanel}>
              {t('web.close')}
            </button>
          </div>
        </div>
      )}
      {(!user || !open) && pending.length > 0 && (
        <div className="lc-applied">
          {pending.map((f) => (
            <button
              type="button"
              key={f.key}
              className="lc-chip"
              onClick={f.onClear}
              aria-label={t('web.filter_remove_named')
                .replace('{name}', f.label)
                .replace('{value}', f.active ?? '')}
            >
              <span>{f.label}</span>
              <bdi>{f.active}</bdi>
              <Icon name="x" size={13} />
            </button>
          ))}
          {hasAny && (pending.length > 1 || active.length > 1 || q.has('q')) && (
            <button type="button" className="lc-link" onClick={clear}>
              {t('web.filters_clear_all')}
            </button>
          )}
        </div>
      )}
      {!user && (
        <Drawer
          open={open}
          onClose={closePanel}
          title={t('web.list_filters_title')}
          foot={
            <div className="lc-done">
              <button
                className="btn ghost"
                type="button"
                disabled={!hasAny}
                onClick={() => {
                  find('');
                  clear();
                }}
              >
                {t('web.filters_clear_all')}
              </button>
              <button type="button" className="btn primary" onClick={closePanel}>
                {count > 0
                  ? t('web.filters_show_with_count').replace('{n}', formatNumber(count))
                  : t('web.filters_show_result')}
              </button>
            </div>
          }
        >
          <div ref={inner} className="lc-body">
            {shown.length > 5 && (
              <div className="lc-find">
                <Icon name="search" size={16} />
                <input
                  aria-label={t('web.list_filter_search')}
                  placeholder={t('web.list_filter_search_hint')}
                  value={query}
                  onChange={(e) => find(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="lc-query-x"
                    aria-label={t('web.list_filter_search_clear')}
                    onClick={() => find('')}
                  >
                    <Icon name="x" size={15} />
                  </button>
                )}
              </div>
            )}
            {shown.map((f) => (
              <div key={f.key} hidden={!found.includes(f)}>
                <Facet filter={f} />
              </div>
            ))}
            {!found.length && <p className="muted small">{t('web.list_filter_none')}</p>}
          </div>
        </Drawer>
      )}
    </div>
  );
}
