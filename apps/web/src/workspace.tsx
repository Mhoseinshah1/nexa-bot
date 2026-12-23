import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui/icons';
import { Sheet } from './ui/sheet';
import { foldText, matchesText } from './ui/search-text';
import { formatNumber } from './format';
import { t } from './i18n/web.fa';
import { navigate, rememberedHref, useRoute } from './router';
import { isCurrent, type NavEntry } from './nav';

/*
 * The admin's own way of working: pinned pages, the sections of the page in view, and how each
 * list is drawn. Preferences only. Nothing here is read by the server, changes a request or
 * widens what the session may see: `entries` is already filtered by permission.
 */
const DEFAULT_PINS: readonly string[] = ['/users', '/payments', '/tickets', '/services'];

interface TableDisplay {
  hidden: string[];
  dense: boolean;
}
interface Preferences {
  pins: string[];
  quiet: boolean;
  /** The dashboard's attention queue shows every row, not the urgent ones alone. */
  queue: boolean;
  tables: Record<string, TableDisplay>;
}
const NO_PREFERENCES: Preferences = {
  pins: [...DEFAULT_PINS],
  quiet: false,
  queue: false,
  tables: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Storage is per browser and editable by hand, so nothing in it is trusted to have a shape. */
function readPreferences(key: string): Preferences {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (!isRecord(raw)) return NO_PREFERENCES;
    const tables: Record<string, TableDisplay> = {};
    if (isRecord(raw.tables))
      for (const [path, value] of Object.entries(raw.tables))
        if (isRecord(value))
          tables[path] = { hidden: strings(value.hidden), dense: value.dense === true };
    return {
      pins: Array.isArray(raw.pins) ? strings(raw.pins) : [...DEFAULT_PINS],
      quiet: raw.quiet === true,
      queue: raw.queue === true,
      tables,
    };
  } catch {
    return NO_PREFERENCES;
  }
}

interface WorkspaceValue {
  path: string;
  entries: readonly NavEntry[];
  pref: Preferences;
  edit: (change: Partial<Preferences>) => void;
}
const WorkspaceContext = createContext<WorkspaceValue>({
  path: '',
  entries: [],
  pref: NO_PREFERENCES,
  edit: () => undefined,
});
export const useWorkspace = () => useContext(WorkspaceContext);

/** `scope` names the administrator and installation, so two admins on one browser never share. */
export function Workspace({
  children,
  entries,
  path,
  scope,
}: {
  children: ReactNode;
  entries: readonly NavEntry[];
  path: string;
  scope: string;
}) {
  const key = `nexa.workspace.v1:${scope}`;
  const [pref, setPref] = useState(() => readPreferences(key));
  const { quiet } = pref;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add('glass-ui');
    root.classList.toggle('glass-quiet', quiet);
    return () => root.classList.remove('glass-ui', 'glass-quiet');
  }, [quiet]);
  const value = useMemo<WorkspaceValue>(
    () => ({
      path,
      entries,
      pref,
      edit: (change) => {
        const next = { ...pref, ...change };
        setPref(next);
        try {
          window.localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Private mode or a full store: the choice still holds for this visit.
        }
      },
    }),
    [path, entries, pref, key],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function Favorites() {
  const { entries, path, pref, edit } = useWorkspace();
  const [open, set] = useState(false),
    [filter, search] = useState(''),
    [recent, revisit] = useState(false);
  const [last, record] = useState<string[]>([]);
  useEffect(() => {
    const item = entries.find((x) => isCurrent(x.path, path));
    if (item && item.path !== '/')
      record((r) => [item.path, ...r.filter((a) => a !== item.path)].slice(0, 5));
  }, [path]);
  const links = (recent ? last : pref.pins)
    .map((p) => entries.find((n) => n.path === p))
    .filter((n): n is NavEntry => !!n);
  const pin = (p: string) =>
    edit({ pins: pref.pins.includes(p) ? pref.pins.filter((x) => x !== p) : [...pref.pins, p] });
  const select = entries.filter((a) => matchesText(filter, t(a.label), t(a.group), a.path));
  return (
    <div className="ws-pins">
      <div className="ws-pin-head">
        <button aria-pressed={!recent} onClick={() => revisit(false)}>
          {t('web.workspace_pins')}
        </button>
        <button aria-pressed={recent} onClick={() => revisit(true)}>
          {t('web.workspace_recent')}
        </button>
        <button
          title={t('web.workspace_pins_edit')}
          aria-label={t('web.workspace_pins_edit')}
          onClick={() => {
            set(true);
            search('');
          }}
        >
          <Icon name="edit" size={14} />
        </button>
      </div>
      <div className="ws-pin-links">
        {links.map((n) => (
          <button
            key={n.id}
            data-current={isCurrent(n.path, path)}
            title={t(n.label)}
            onClick={() => navigate(rememberedHref(n.path))}
          >
            <Icon name={n.icon} size={14} />
            <span>
              {(
                {
                  '/users': t('web.workspace_pin_users'),
                  '/payments': t('web.workspace_pin_payments'),
                  '/tickets': t('web.workspace_pin_tickets'),
                  '/services': t('web.workspace_pin_services'),
                } as Record<string, string>
              )[n.path] || t(n.label)}
            </span>
          </button>
        ))}
      </div>
      {links.length === 0 && (
        <div className="small muted">
          {recent ? t('web.workspace_recent_empty') : t('web.workspace_pins_empty')}
        </div>
      )}
      {open && (
        <Sheet title={t('web.workspace_pins_edit')} close={() => set(false)}>
          <input
            autoFocus
            className="ws-find"
            placeholder={t('web.workspace_pins_search_hint')}
            aria-label={t('web.workspace_pins_search')}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <div className="ws-scroll">
            {select.map((n) => (
              <button
                key={n.id}
                className="ws-option"
                aria-pressed={pref.pins.includes(n.path)}
                onClick={() => {
                  pin(n.path);
                  revisit(false);
                }}
              >
                <Icon name={n.icon} size={17} />
                <span>
                  {t(n.label)} <small>{t(n.group)}</small>
                </span>
                <Icon name={pref.pins.includes(n.path) ? 'check' : 'plus'} size={16} />
              </button>
            ))}
            {!select.length && <p>{t('web.workspace_page_none')}</p>}
          </div>
          <div className="ws-foot">
            <button
              className="btn ghost"
              onClick={() => {
                edit({ pins: [...DEFAULT_PINS] });
                revisit(false);
              }}
            >
              {t('web.word_reset')}
            </button>
            <button className="btn primary" onClick={() => set(false)}>
              {t('web.pins_done').replace('{n}', formatNumber(pref.pins.length))}
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
type Target = { el: HTMLElement; name: string; sub: boolean };
function targets() {
  const all = document.querySelectorAll<HTMLElement>(
    '#main h1,#main h2,#main h3,#main summary,#main [role=heading],#main .dash-sec,#main .tbl caption,#main .settings-categories button,#main [role=tab],#main [data-jump],#main .ws-fold-btn,#main .ws-actions button',
  );
  const list: Target[] = [];
  all.forEach((el) => {
    const name = (el.dataset.jump || (el.textContent ?? ''))
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 95);
    if (
      !name ||
      !el.getClientRects().length ||
      el.closest('[aria-hidden=true]') ||
      el.matches(':disabled') ||
      list.some((t) => t.name === name)
    )
      return;
    list.push({ el, name, sub: el.matches('h3,summary,caption') });
  });
  return list;
}
export function jump(el: HTMLElement | null) {
  if (!el) return;
  if (
    el.matches(
      '[role=tab],.settings-categories button,.ws-fold-btn[aria-expanded=false],.ws-actions button[aria-expanded=false]',
    )
  )
    el.click();
  if (el.matches('summary') && el.parentElement?.matches('details:not([open])')) el.click();
  const to =
    (el.matches('caption')
      ? el.closest<HTMLElement>('.tbl-wrap')
      : el.closest<HTMLElement>('.dash-kpi,.card-head')) || el;
  setTimeout(() => {
    if (!to.isConnected) return;
    if (!to.hasAttribute('tabindex')) to.tabIndex = -1;
    // Focus reveals the section; nothing here scrolls the page by itself.
    to.focus();
    to.classList.add('ws-emphasis');
    window.setTimeout(() => to.classList.remove('ws-emphasis'), 1000);
  }, 20);
}
export function PageTools() {
  const { pref, edit, path } = useWorkspace();
  const [panel, set] = useState(''),
    [list, show] = useState<Target[]>([]),
    [query, type] = useState('');
  const [top, up] = useState(false);
  const close = () => set('');
  function choose() {
    show(targets());
    type('');
    set('jump');
  }
  useEffect(() => {
    const main = document.getElementById('main')!;
    const scroll = () => up(main.scrollTop > 350);
    scroll();
    const hot = (e: KeyboardEvent) => {
      if (e.altKey && e.code === 'KeyJ' && !document.querySelector('dialog[open],[role=dialog]')) {
        e.preventDefault();
        choose();
      }
    };
    window.addEventListener('keydown', hot);
    main.addEventListener('scroll', scroll);
    return () => {
      window.removeEventListener('keydown', hot);
      main.removeEventListener('scroll', scroll);
    };
  }, [path]);
  const hits = list.filter((x) => foldText(x.name).includes(foldText(query)));
  return (
    <>
      <button
        type="button"
        className="ws-jump"
        aria-label={t('web.workspace_sections')}
        title={t('web.workspace_sections_shortcut')}
        onClick={choose}
      >
        <Icon name="layers" size={15} />
        <span>{t('web.workspace_sections_short')}</span>
      </button>
      <span className="spacer" />
      {panel === 'jump' && (
        <Sheet title={t('web.workspace_sections_title')} close={close}>
          <input
            className="ws-find"
            autoFocus
            aria-label={t('web.workspace_sections_search')}
            placeholder={t('web.workspace_sections_search_hint')}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[0]) {
                e.preventDefault();
                e.stopPropagation();
                close();
                jump(hits[0].el);
              }
            }}
          />
          <div className="ws-scroll">
            {hits.map((x) => (
              <button
                key={x.name}
                className="ws-option"
                onClick={() => {
                  close();
                  jump(x.el);
                }}
              >
                <Icon name={x.sub ? 'chevronLeft' : 'layers'} size={14} />
                <span>{x.name}</span>
              </button>
            ))}
            {!hits.length && <p>{t('web.workspace_sections_none')}</p>}
          </div>
          <div className="ws-foot">
            <span className="small muted">
              {t('web.workspace_shortcut')} <bdi>Alt J</bdi>
            </span>
            <label>
              <input
                type="checkbox"
                checked={pref.quiet}
                onChange={() => edit({ quiet: !pref.quiet })}
              />{' '}
              {t('web.workspace_less_motion')}
            </label>
          </div>
        </Sheet>
      )}
      {top &&
        createPortal(
          <button
            className="ws-top btn icon"
            aria-label={t('web.workspace_to_top')}
            title={t('web.workspace_to_top')}
            onClick={() => (document.getElementById('main')!.scrollTop = 0)}
          >
            <Icon name="arrowUp" size={18} />
          </button>,
          document.body,
        )}
    </>
  );
}
export function ToolSlot({ slot, children }: { slot: string; children: ReactNode }) {
  const { path } = useRoute();
  const [node, set] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    set(document.getElementById(`list-tool-${slot}`));
  }, [path, slot]);
  return node ? createPortal(children, node) : null;
}
const fixedCols = new Set([
  'select',
  'reference',
  'status',
  'state',
  'title',
  'name',
  'amount',
  'total',
]);
export function canHide(path: string, k: string) {
  return (
    !fixedCols.has(k) &&
    !(path === '/users' && ['telegram', 'username'].includes(k)) &&
    !(path === '/services' && k === 'username')
  );
}
export function TableTools({
  cols,
  caption,
}: {
  cols: readonly { key: string; header: string }[];
  caption: string;
}) {
  const { pref, edit } = useWorkspace();
  const { path } = useRoute();
  const [open, set] = useState(false);
  const original = pref.tables[path] ?? { hidden: [], dense: false };
  const [draft, update] = useState<TableDisplay>(original);
  const available = cols.filter((c) => canHide(path, c.key));
  const save = () => {
    edit({ tables: { ...pref.tables, [path]: draft } });
    set(false);
  };
  const custom = original.hidden.length > 0 || original.dense;
  return (
    <ToolSlot slot="display">
      <button
        type="button"
        className={'lc-tool lc-view' + (custom ? ' lc-change' : '')}
        aria-label={t('web.table_display_open')}
        title={t('web.table_display_open')}
        aria-haspopup="dialog"
        onClick={() => {
          update(original);
          set(true);
        }}
      >
        <Icon name="sidebar" size={16} />
        <span>{t('web.table_display')}</span>
      </button>
      {open && (
        <Sheet
          title={t('web.table_display_of').replace('{name}', caption)}
          close={() => set(false)}
        >
          <div className="lc-style">
            <b>{t('web.table_row_spacing')}</b>
            <div className="lc-seg" role="group" aria-label={t('web.table_row_spacing')}>
              {[false, true].map((d) => (
                <button
                  type="button"
                  key={String(d)}
                  aria-pressed={draft.dense === d}
                  onClick={() => update({ ...draft, dense: d })}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    stroke="currentColor"
                    fill="none"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d={d ? 'M2 3h12M2 6.4h12M2 9.7h12M2 13h12' : 'M2 3h12M2 8h12M2 13h12'} />
                  </svg>
                  {d ? t('web.table_row_dense') : t('web.table_row_normal')}
                </button>
              ))}
            </div>
          </div>
          <div className="lc-choice">
            <b>{t('web.table_optional_columns')}</b>
            <button type="button" onClick={() => update({ ...draft, hidden: [] })}>
              {t('web.word_show_all')}
            </button>
          </div>
          <div className="lc-columns">
            {available.map((c) => (
              <label key={c.key}>
                <input
                  type="checkbox"
                  checked={!draft.hidden.includes(c.key)}
                  onChange={() =>
                    update({
                      ...draft,
                      hidden: draft.hidden.includes(c.key)
                        ? draft.hidden.filter((x) => x !== c.key)
                        : [...draft.hidden, c.key],
                    })
                  }
                />
                {c.header}
              </label>
            ))}
          </div>
          <p className="small muted">{t('web.table_display_note')}</p>
          <div className="ws-foot">
            <button
              type="button"
              className="btn ghost"
              onClick={() => update({ hidden: [], dense: false })}
            >
              {t('web.word_reset')}
            </button>
            <button type="button" className="btn primary" onClick={save}>
              {t('web.table_display_apply')}
            </button>
          </div>
        </Sheet>
      )}
    </ToolSlot>
  );
}
export function DashRail({ digital }: { digital?: ReactNode }) {
  const [show, set] = useState(false);
  return (
    <>
      <div className="ws-rail">
        <div className="ws-anchor">
          <Icon name="reports" size={16} /> {t('web.workspace_business')}
        </div>
        <button
          onClick={() =>
            jump(document.querySelector('.dash-charts') || document.querySelector('.dash-row'))
          }
        >
          {t('web.workspace_charts')}
        </button>
        <button onClick={() => jump(document.querySelector('.dash-sec'))}>
          {t('web.workspace_system_status')}
        </button>
        {digital && (
          <button className="ws-dig" onClick={() => set(!show)} aria-expanded={show}>
            <Icon name="layers" size={15} /> {t('web.workspace_digital')}{' '}
            <Icon name="chevron" size={14} />
          </button>
        )}
      </div>
      {digital && (
        <div className="ws-digital" hidden={!show}>
          {digital}
        </div>
      )}
    </>
  );
}
export function Fold({
  name,
  badge = '',
  children,
}: {
  name: string;
  badge?: string;
  children: ReactNode;
}) {
  const [open, set] = useState(false);
  return (
    <div className="ws-fold">
      <button type="button" className="ws-fold-btn" onClick={() => set(!open)} aria-expanded={open}>
        <Icon name="chevronLeft" size={14} />
        <span>{name}</span>
        {badge && <b>{badge}</b>}
        <small>{open ? t('web.close') : t('web.workspace_show_details')}</small>
      </button>
      <div className="ws-fold-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
export function SettingsFind({
  items,
  choose,
}: {
  items: { title: string; group: string; cat: string; key: string; desc: string; index: number }[];
  choose: (v: string) => void;
}) {
  const [text, change] = useState('');
  const q = foldText(text);
  const hits = items
    .filter((i) => foldText([i.title, i.cat, i.key, i.desc].join(' ')).includes(q))
    .sort((a, b) => Number(foldText(b.title).includes(q)) - Number(foldText(a.title).includes(q)));
  function go(item: (typeof items)[0]) {
    choose(item.group);
    change('');
    requestAnimationFrame(() => {
      const d = document.querySelectorAll<HTMLDetailsElement>('#settings-panel .set-fold')[
        item.index
      ];
      if (d) {
        d.open = true;
        jump(d.querySelector('summary'));
      }
    });
  }

  return (
    <div className="ws-setting-find">
      <div className="ws-setting-box">
        <Icon name="search" size={17} />
        <input
          value={text}
          placeholder={t('web.settings_search_hint')}
          aria-label={t('web.settings_search_label')}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') change('');
            if (e.key === 'Enter' && q && hits.length) {
              e.preventDefault();
              go(hits[0]!);
            }
          }}
        />
        <span role="status">
          {q
            ? formatNumber(hits.length) + ` ${t('web.settings_search_results')}`
            : formatNumber(items.length) + ` ${t('web.settings_search_total')}`}
        </span>
        {text && (
          <button
            className="btn ghost icon"
            aria-label={t('web.settings_search_clear')}
            onClick={() => change('')}
          >
            <Icon name="x" size={15} />
          </button>
        )}
      </div>
      {q && (
        <div className="ws-scroll">
          {hits.map((i) => (
            <button key={i.key} className="ws-option" onClick={() => go(i)}>
              <span>
                {i.title}
                <small>{i.cat}</small>
              </span>
              <Icon name="chevronLeft" size={14} />
            </button>
          ))}
          {!hits.length && <p className="muted small">{t('web.settings_search_shorter')}</p>}
        </div>
      )}
    </div>
  );
}
