import { formatNumber } from '../format';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PANEL_PAGE_MAX,
  PRODUCT_PAGE_MAX,
  RESELLER_DEFAULT_CREDIT_LIMIT_MINOR,
  RESELLER_ENTITLEMENT_DIMENSIONS,
  RESELLER_GRANTABLE_OPERATIONS,
  RESELLER_GRANT_KINDS,
  RESELLER_PRICING_MODES,
  RESELLER_TIER_GRANTS_MAX,
  RESELLER_TIER_NAME_MAX,
  SALES_CURRENCY_CODES,
  uuidV7Schema,
  type CurrencyCode,
  type ResellerEntitlementDimension,
  type ResellerGrantKind,
  type ResellerPricingMode,
  type ResellerTierGrant,
  type ResellerTierSummaryResponse,
  type ResellerTierWriteRequest,
} from '@nexa/contracts';
import {
  createResellerTier,
  fetchPanels,
  fetchProductCategories,
  fetchProducts,
  fetchResellerTiers,
  replaceResellerTierGrants,
  updateResellerTier,
} from '../api/client';
import { useSubmissionKey, type SubmissionKey } from '../submission-key';
import { queryState } from '../view-state';
import { t, type WebKey } from '../i18n/web.fa';
import { useLinkHandler } from '../router';
import { TierTargetEditor } from './reseller-tier-target';
import { messageFor } from './settings';
import { PURPOSE_LABELS } from './discounts';
import { PricingText, TIER_PRICING_LABELS, percentOf } from './resellers';
import {
  usePagedRows,
  Badge,
  Banner,
  Card,
  Checkbox,
  Copyable,
  DataTable,
  Empty,
  Field,
  Num,
  PageHead,
  StateSwitch,
  Button,
  RowActions,
  useDiscardGuard,
  useReportDirty,
  useUnsavedChanges,
  useToast,
  type Column,
} from '../ui/kit';
import { ListFreshness } from '../ui/list-search';
import { Icon } from '../ui/icons';
import { SaveBar } from './editor-layout';
import { Drawer } from '../ui/overlays';
import { TierHistoryCard } from './reseller-standing';
import { ResellerAddonPrices } from './reseller-addon-prices';
import { TierPricesEditor } from './reseller-tier-prices';
import { ErrorRef } from '../ui/technical-details';

/**
 * Reseller tiers and what each one grants (WP9-B, `docs/wp9-reseller-audit.md` R2, R5).
 *
 * A tier is a name and a pricing policy, edited in place and never
 * deleted while referenced — there is no delete here because the server has none. Its
 * GRANTS are the entitlements, and they fail CLOSED per kind: a kind with no row grants
 * nothing of that kind, so a new tier lets its resellers buy nothing until an operator
 * says what. This page draws that absence as a refusal, in red, rather than as an empty
 * cell an operator might read as "unrestricted".
 *
 * A reseller may buy only when four things hold together: the operation is granted, the
 * product or its category is, the product's panel is, and the bot the purchase arrives
 * through is. The editor says which of the four a tier still blocks.
 *
 * `resellers.view` reads; `resellers.edit` writes a tier or replaces its grants. The
 * pickers read the catalogue (`catalog.view`) and the fleet (`panels.view`) the same way
 * the discount page does — a select ONLY when the list is complete and readable, a typed
 * id otherwise. Bots have no list endpoint in the Web Admin, so a bot is always an id.
 */

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

export const GRANT_KIND_LABELS: Readonly<Record<ResellerGrantKind, WebKey>> = {
  PRODUCT: 'web.reseller_grant_kind_product',
  CATEGORY: 'web.reseller_grant_kind_category',
  PANEL: 'web.reseller_grant_kind_panel',
  BOT: 'web.reseller_grant_kind_bot',
  OPERATION: 'web.reseller_grant_kind_operation',
};

const GRANT_KIND_HINTS: Readonly<Record<ResellerGrantKind, WebKey>> = {
  PRODUCT: 'web.reseller_grant_hint_product',
  CATEGORY: 'web.reseller_grant_hint_category',
  PANEL: 'web.reseller_grant_hint_panel',
  BOT: 'web.reseller_grant_hint_bot',
  OPERATION: 'web.reseller_grant_hint_operation',
};

export const DIMENSION_LABELS: Readonly<Record<ResellerEntitlementDimension, WebKey>> = {
  OPERATION: 'web.reseller_dimension_operation',
  CATALOGUE: 'web.reseller_dimension_catalogue',
  PANEL: 'web.reseller_dimension_panel',
  BOT: 'web.reseller_dimension_bot',
};

// ---------------------------------------------------------------------------
// Grants: the editor's state, the body it sends, and what it still blocks
// ---------------------------------------------------------------------------

/** Nothing of the kind, every subject of it, or the ones named. */
export type GrantMode = 'NONE' | 'ALL' | 'SOME';

export interface KindGrants {
  readonly mode: GrantMode;
  /** The chosen subjects, when they are picked from a list. */
  readonly subjects: readonly string[];
  /** The chosen subjects, when they are typed: one id per line. */
  readonly typed: string;
}

export type GrantsState = Readonly<Record<ResellerGrantKind, KindGrants>>;

/**
 * The editor's state from what the server holds.
 *
 * A null subject is "every subject of this kind", and it wins over any named one beside
 * it — the entitlement evaluator reads it that way too. No row is `NONE`, never "all".
 */
export function grantsStateOf(grants: readonly ResellerTierGrant[]): GrantsState {
  const entry = (kind: ResellerGrantKind): KindGrants => {
    const rows = grants.filter((grant) => grant.kind === kind);
    const subjects = rows.flatMap((grant) => (grant.subject === null ? [] : [grant.subject]));
    if (rows.some((grant) => grant.subject === null)) {
      return { mode: 'ALL', subjects: [], typed: '' };
    }
    if (subjects.length === 0) return { mode: 'NONE', subjects: [], typed: '' };
    return { mode: 'SOME', subjects, typed: subjects.join('\n') };
  };
  return {
    PRODUCT: entry('PRODUCT'),
    CATEGORY: entry('CATEGORY'),
    PANEL: entry('PANEL'),
    BOT: entry('BOT'),
    OPERATION: entry('OPERATION'),
  };
}

function isValidSubject(kind: ResellerGrantKind, subject: string): boolean {
  return kind === 'OPERATION'
    ? (RESELLER_GRANTABLE_OPERATIONS as readonly string[]).includes(subject)
    : uuidV7Schema.safeParse(subject).success;
}

/**
 * The grants body, or what is wrong with it.
 *
 * `typedKinds` names the kinds whose subjects were TYPED because no complete list could
 * be offered; the others were ticked. Deterministic — kinds in the contract's order,
 * subjects sorted and unique — so the same set is the same payload and therefore the
 * same idempotency fingerprint, whatever order it was ticked in.
 *
 * `NONE` sends nothing for its kind, and that is the refusal: the server reads "no row"
 * as "grants nothing". `ALL` sends one row with a null subject.
 */
export function grantsBodyFrom(
  state: GrantsState,
  typedKinds: ReadonlySet<ResellerGrantKind>,
): { grants: ResellerTierGrant[] } | { problem: WebKey } {
  const grants: ResellerTierGrant[] = [];
  for (const kind of RESELLER_GRANT_KINDS) {
    const entry = state[kind];
    if (entry.mode === 'NONE') continue;
    if (entry.mode === 'ALL') {
      grants.push({ kind, subject: null });
      continue;
    }
    const raw = typedKinds.has(kind)
      ? entry.typed.split(/[\s,]+/u).filter((part) => part !== '')
      : [...entry.subjects];
    if (raw.length === 0) return { problem: 'web.reseller_grants_problem_empty' };
    if (raw.some((subject) => !isValidSubject(kind, subject))) {
      return { problem: 'web.reseller_grants_problem_id' };
    }
    for (const subject of [...new Set(raw)].sort()) grants.push({ kind, subject });
  }
  if (grants.length > RESELLER_TIER_GRANTS_MAX) {
    return { problem: 'web.reseller_grants_problem_too_many' };
  }
  return { grants };
}

/**
 * The entitlement dimensions a set of grants still refuses outright.
 *
 * The four the server checks together (R5): the operation; the product OR its category;
 * the panel; the bot. A dimension none of whose kinds grants anything refuses every
 * purchase, so a tier with any dimension here sells nothing at all.
 */
export function blockedDimensions(
  modes: Readonly<Record<ResellerGrantKind, GrantMode>>,
): ResellerEntitlementDimension[] {
  const none = (kind: ResellerGrantKind) => modes[kind] === 'NONE';
  const blocked: Record<ResellerEntitlementDimension, boolean> = {
    OPERATION: none('OPERATION'),
    CATALOGUE: none('PRODUCT') && none('CATEGORY'),
    PANEL: none('PANEL'),
    BOT: none('BOT'),
  };
  return RESELLER_ENTITLEMENT_DIMENSIONS.filter((dimension) => blocked[dimension]);
}

function modesOf(state: GrantsState): Record<ResellerGrantKind, GrantMode> {
  return {
    PRODUCT: state.PRODUCT.mode,
    CATEGORY: state.CATEGORY.mode,
    PANEL: state.PANEL.mode,
    BOT: state.BOT.mode,
    OPERATION: state.OPERATION.mode,
  };
}

/** The badge a kind wears: red for nothing, green for everything, a count otherwise. */
export function KindBadge({ entry, count }: { entry: GrantMode; count: number }) {
  if (entry === 'NONE') return <Badge tone="danger">{t('web.reseller_grant_none')}</Badge>;
  if (entry === 'ALL') return <Badge tone="ok">{t('web.reseller_grant_all')}</Badge>;
  return (
    <Badge tone="info">
      <Num value={count} /> {t('web.reseller_grant_some_unit')}
    </Badge>
  );
}

function BlockedBanner({ blocked }: { blocked: readonly ResellerEntitlementDimension[] }) {
  if (blocked.length === 0) return null;
  return (
    <Banner tone="warn" title={t('web.reseller_grants_blocked_title')}>
      {blocked.map((dimension) => t(DIMENSION_LABELS[dimension])).join(t('web.list_separator'))}
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// The pickers' options
// ---------------------------------------------------------------------------

export interface Option {
  readonly id: string;
  readonly label: string;
}

/** Per kind: the complete list to tick from, or null when the subjects must be typed. */
export type GrantOptions = Readonly<Record<ResellerGrantKind, readonly Option[] | null>>;

/**
 * The catalogue and the fleet, read only when the editor is open and the actor may read
 * them. A select ONLY when the list is complete — a picker that silently omits the
 * hundred-and-first product is worse than a box asking for an id — so a `nextCursor`, a
 * refusal or a failure all fall back to typing, and the field says why.
 */
export function useGrantOptions(enabled: { catalogue: boolean; panels: boolean }): {
  options: GrantOptions;
  names: ReadonlyMap<string, string>;
} {
  const products = useQuery({
    queryKey: ['products', 'for-pricing'],
    queryFn: () => fetchProducts({ limit: PRODUCT_PAGE_MAX }),
    enabled: enabled.catalogue,
  });
  const categories = useQuery({
    queryKey: ['product-categories'],
    queryFn: () => fetchProductCategories(),
    enabled: enabled.catalogue,
  });
  const panels = useQuery({
    queryKey: ['panels', 'for-grants'],
    queryFn: () => fetchPanels({ limit: PANEL_PAGE_MAX }),
    enabled: enabled.panels,
  });

  const productRows = products.data?.products ?? [];
  const categoryRows = categories.data?.categories ?? [];
  const panelRows = panels.data?.panels ?? [];

  const complete = (query: Parameters<typeof queryState>[0], next: string | null | undefined) =>
    queryState(query) === 'ready' && (next ?? null) === null;

  return {
    options: {
      OPERATION: RESELLER_GRANTABLE_OPERATIONS.map((purpose) => ({
        id: purpose,
        label: t(PURPOSE_LABELS[purpose]),
      })),
      PRODUCT:
        enabled.catalogue && complete(products, products.data?.nextCursor)
          ? productRows.map((row) => ({ id: row.id, label: row.title }))
          : null,
      CATEGORY:
        enabled.catalogue && queryState(categories) === 'ready'
          ? categoryRows.map((row) => ({
              id: row.id,
              label: row.emoji === null ? row.name : `${row.emoji} ${row.name}`,
            }))
          : null,
      PANEL:
        enabled.panels && complete(panels, panels.data?.nextCursor)
          ? panelRows.map((row) => ({ id: row.id, label: row.name }))
          : null,
      // No bot list exists on the Web Admin's API, so a bot is always typed.
      BOT: null,
    },
    names: new Map<string, string>([
      ...productRows.map((row): [string, string] => [row.id, row.title]),
      ...categoryRows.map((row): [string, string] => [row.id, row.name]),
      ...panelRows.map((row): [string, string] => [row.id, row.name]),
      ...RESELLER_GRANTABLE_OPERATIONS.map((purpose): [string, string] => [
        purpose,
        t(PURPOSE_LABELS[purpose]),
      ]),
    ]),
  };
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function ResellerTiersPage({
  denied,
  mayEdit,
  mayViewCatalog,
  mayViewPanels,
  mayViewAudit,
}: {
  /** No `resellers.view`: no list, and no form (edit opens from a row). */
  denied: boolean;
  /** `resellers.edit`. */
  mayEdit: boolean;
  /** `catalog.view` — whether the product and category pickers may ask for their lists. */
  mayViewCatalog: boolean;
  /** `panels.view` — whether the panel picker may ask for the fleet. */
  mayViewPanels: boolean;
  /** `audit.view` — the tier's change history (WP14 D3). */
  mayViewAudit: boolean;
}) {
  const [creating, create] = useState(false);
  const createKey = useSubmissionKey();
  const onLink = useLinkHandler();
  const tiers = useQuery({
    queryKey: ['reseller-tiers'],
    queryFn: () => fetchResellerTiers(),
    enabled: !denied,
  });
  const rows = tiers.data?.tiers ?? [];
  /** W1.8: the tiers, ten a page (the whole roster is one answer). */
  const tierPage = usePagedRows(rows);

  /** Which tier's form, and which tier's grants, are open — by id, so a refetch shows. */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** Opening another tier's edit drops the open form's draft: asked first. */
  const discard = useDiscardGuard();
  /** The edit drawer's own guard: closing it over unsaved changes asks first. */
  const editGuard = useDiscardGuard();
  /** The drawers' submission keys, held while the drawers mount and unmount. */
  const editKey = useSubmissionKey();
  const grantsKey = useSubmissionKey();
  const [grantsId, setGrantsId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  /** Round 4 PR-G: whose product-prices drawer is open; closing over edits asks first. */
  const [pricesId, setPricesId] = useState<string | null>(null);
  const pricesGuard = useDiscardGuard();
  const addonPricesGuard = useDiscardGuard();
  const pricesKey = useSubmissionKey();
  const pricing = rows.find((row) => row.id === pricesId);
  const editing = rows.find((row) => row.id === editingId);
  const granting = rows.find((row) => row.id === grantsId);

  const { options, names } = useGrantOptions({
    catalogue: granting !== undefined && mayViewCatalog,
    panels: granting !== undefined && mayViewPanels,
  });

  const columns: readonly Column<ResellerTierSummaryResponse>[] = [
    {
      key: 'name',
      header: t('web.reseller_tier_name'),
      // The row is the way in (onRowActivate): the edit drawer, or the read-only grants without the edit key.
      render: (row) => <strong>{row.name}</strong>,
    },
    {
      key: 'pricing',
      header: t('web.reseller_pricing'),
      render: (row) =>
        row.discountPercentage !== null ? (
          <span>
            {t('web.reseller_discount_percent').replace(
              '{n}',
              formatNumber(row.discountPercentage),
            )}
          </span>
        ) : (
          <PricingText
            label={TIER_PRICING_LABELS[row.pricingMode]}
            percent={row.discountPercentage}
          />
        ),
    },
    {
      key: 'count',
      header: t('web.word_reseller'),
      align: 'end',
      render: (row) => <span>{formatNumber(row.resellerCount)}</span>,
    },
    {
      key: 'grants',
      header: t('web.reseller_tier_sales_access'),
      render: (row) => <GrantsSummary grants={row.grants} compact={true} />,
    },
    {
      key: 'actions',
      header: t('web.rule_actions'),
      align: 'end',
      render: (row) => (
        <RowActions>
          {mayEdit && (
            <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditingId(row.id)}>
              {t('web.rule_edit')}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="shield" onClick={() => setGrantsId(row.id)}>
            {t('web.reseller_grants_open')}
          </Button>
          <Button size="sm" variant="ghost" icon="tag" onClick={() => setPricesId(row.id)}>
            {t('web.tier_prices_open')}
          </Button>
          <Button size="sm" variant="ghost" icon="clock" onClick={() => setHistoryId(row.id)}>
            {t('web.history_open')}
          </Button>
        </RowActions>
      ),
    },
  ];

  return (
    <>
      <PageHead
        title={t('web.reseller_tiers_title')}
        actions={
          <>
            <ListFreshness query={tiers} hidden={denied} />
            <a className="btn" href="/resellers" onClick={onLink}>
              <Icon name="resellers" />
              {t('web.nav_resellers')}
            </a>
            <a className="btn" href="/reseller-plans" onClick={onLink}>
              <Icon name="target" />
              {t('web.nav_reseller_plans')}
            </a>
            {mayEdit && !denied && (
              <Button variant="primary" icon="plus" onClick={() => create(true)}>
                {t('web.reseller_tier_add')}
              </Button>
            )}
          </>
        }
      />

      {/* Demo parity: the rules this page keeps are a section with a heading, not a collapsed fold. */}

      <Card className="tiers-list">
        <StateSwitch
          query={tiers}
          denied={denied}
          isEmpty={rows.length === 0}
          empty={
            <Empty
              title={t('web.reseller_tiers_empty')}
              hint={t('web.reseller_tiers_empty_hint')}
              icon="layers"
            />
          }
        >
          <DataTable
            stack="labelled"
            caption={t('web.reseller_tiers_list_title')}
            columns={columns}
            rows={tierPage.rows}
            rowKey={(row) => row.id}
            rowClassName={(row) =>
              row.id === grantsId || row.id === editingId ? 'selected' : undefined
            }
            onRowActivate={(row) => (mayEdit ? setEditingId(row.id) : setGrantsId(row.id))}
          />
          {tierPage.pager}
        </StateSwitch>
      </Card>

      {/*
        W2: a tier's edit, grants and history each open in a side drawer — never revealed
        further down the page. The create form stays on the page. Closing the edit drawer
        over unsaved changes asks first; closing the grants drawer discards its draft, as
        its own "close" always did.
      */}
      <Drawer
        open={granting !== undefined}
        onClose={() => setGrantsId(null)}
        title={`${t('web.reseller_grants_open')} — ${granting?.name ?? ''}`}
        wide
      >
        {granting !== undefined &&
          (mayEdit ? (
            // KEYED BY THE TIER: the editor's state is initialised from the tier now open.
            <GrantsEditor
              held={grantsKey}
              key={granting.id}
              tier={granting}
              options={options}
              names={names}
              onClose={() => setGrantsId(null)}
            />
          ) : (
            <GrantsReadOnly tier={granting} names={names} onClose={() => setGrantsId(null)} />
          ))}
      </Drawer>

      <Drawer
        open={pricing !== undefined}
        onClose={() =>
          pricesGuard.confirmDiscard(() => addonPricesGuard.confirmDiscard(() => setPricesId(null)))
        }
        title={`${t('web.tier_prices_open')} — ${pricing?.name ?? ''}`}
        wide
      >
        {pricing !== undefined && (
          <div className="stack">
            <TierPricesEditor
              key={pricing.id}
              tier={pricing}
              mayEdit={mayEdit}
              mayViewCatalog={mayViewCatalog}
              held={pricesKey}
              onDirtyChange={pricesGuard.onDirtyChange}
            />
            {mayViewCatalog && (
              <ResellerAddonPrices
                key={`addons-${pricing.id}`}
                target={{ kind: 'tier', id: pricing.id }}
                mayEdit={mayEdit}
                onDirtyChange={addonPricesGuard.onDirtyChange}
              />
            )}
          </div>
        )}
      </Drawer>

      <Drawer
        open={!denied && historyId !== null}
        onClose={() => setHistoryId(null)}
        title={`${t('web.history_open')} — ${rows.find((row) => row.id === historyId)?.name ?? ''}`}
        wide
      >
        {historyId !== null && (
          <TierHistoryCard key={historyId} tierId={historyId} mayViewAudit={mayViewAudit} />
        )}
      </Drawer>

      <Drawer
        open={mayEdit && editing !== undefined}
        onClose={() => editGuard.confirmDiscard(() => setEditingId(null))}
        title={`${t('web.reseller_tier_edit_title')} — ${editing?.name ?? ''}`}
      >
        {editing !== undefined && (
          <TierForm
            held={editKey}
            key={editing.id}
            tier={editing}
            onDone={() => setEditingId(null)}
            onDirtyChange={editGuard.onDirtyChange}
          />
        )}
      </Drawer>

      {denied ? null : !mayEdit ? (
        <Card title={t('web.reseller_tier_new_title')}>
          <Banner tone="info">{t('web.reseller_tier_edit_denied')}</Banner>
        </Card>
      ) : (
        <Drawer
          title={t('web.reseller_tier_add')}
          open={creating}
          onClose={() => discard.confirmDiscard(() => create(false))}
        >
          {creating && (
            <TierForm
              held={createKey}
              onDone={() => create(false)}
              onDirtyChange={discard.onDirtyChange}
            />
          )}
        </Drawer>
      )}
      {discard.dialog}
      {editGuard.dialog}
      {pricesGuard.dialog}
      {addonPricesGuard.dialog}
    </>
  );
}

/** Every kind, in one cell: what the tier grants of it, and whether it sells at all. */
function GrantsSummary({
  grants,
  compact,
}: {
  grants: readonly ResellerTierGrant[];
  compact?: boolean;
}) {
  const state = grantsStateOf(grants);
  const blocked = blockedDimensions(modesOf(state));
  if (compact) {
    const all = ['PRODUCT', 'PANEL', 'BOT', 'OPERATION'].every((k) =>
      grants.some((g) => g.kind === k && g.subject === null),
    );
    return (
      <Badge tone={blocked.length ? 'warn' : all ? 'ok' : 'neutral'}>
        {blocked.length
          ? t('web.reseller_tier_no_grants')
          : all
            ? t('web.reseller_tier_full')
            : t('web.reseller_tier_limited')}
      </Badge>
    );
  }
  return (
    <div className="small tiers-grants">
      {RESELLER_GRANT_KINDS.map((kind) => (
        <div key={kind} className="nowrap">
          <span className="muted">{t(GRANT_KIND_LABELS[kind])}:</span>{' '}
          <KindBadge entry={state[kind].mode} count={state[kind].subjects.length} />
        </div>
      ))}
      {blocked.length > 0 && <div className="danger">{t('web.reseller_grants_sells_nothing')}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grants — read-only, for `resellers.view` alone
// ---------------------------------------------------------------------------

function SubjectName({ id, names }: { id: string; names: ReadonlyMap<string, string> }) {
  const name = names.get(id);
  return name === undefined ? <Copyable value={id} /> : <Copyable value={id} display={name} />;
}

function GrantsReadOnly({
  tier,
  names,
  onClose,
}: {
  tier: ResellerTierSummaryResponse;
  names: ReadonlyMap<string, string>;
  onClose: () => void;
}) {
  const state = grantsStateOf(tier.grants);
  return (
    <Card
      title={`${t('web.reseller_grants_title')} — ${tier.name}`}
      actions={
        <button type="button" className="btn sm" onClick={onClose}>
          {t('web.reseller_grants_close')}
        </button>
      }
    >
      <BlockedBanner blocked={blockedDimensions(modesOf(state))} />
      {RESELLER_GRANT_KINDS.map((kind) => (
        <div key={kind} className="form-section">
          <strong>{t(GRANT_KIND_LABELS[kind])}</strong>{' '}
          <KindBadge entry={state[kind].mode} count={state[kind].subjects.length} />
          {state[kind].mode === 'NONE' && (
            <p className="muted small">{t('web.reseller_grant_none_hint')}</p>
          )}
          {state[kind].mode === 'SOME' && (
            <ul>
              {state[kind].subjects.map((subject) => (
                <li key={subject}>
                  <SubjectName id={subject} names={names} />
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <Banner tone="info">{t('web.reseller_tier_edit_denied')}</Banner>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Grants — the editor
// ---------------------------------------------------------------------------

export function GrantsEditor({
  held,
  tier,
  options,
  names,
  onClose,
}: {
  tier: ResellerTierSummaryResponse;
  options: GrantOptions;
  names: ReadonlyMap<string, string>;
  onClose: () => void;
  /**
   * The submission key, held by the always-mounted parent: this form lives in a dialog or
   * drawer that unmounts on close, and a retry after a 5xx must keep its key.
   */
  held?: SubmissionKey | undefined;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const own = useSubmissionKey();
  const submission = held ?? own;
  const [state, setState] = useState<GrantsState>(() => grantsStateOf(tier.grants));
  const setKind = (kind: ResellerGrantKind, next: KindGrants) =>
    setState((current) => ({ ...current, [kind]: next }));

  const typedKinds = new Set(RESELLER_GRANT_KINDS.filter((kind) => options[kind] === null));
  const checked = grantsBodyFrom(state, typedKinds);
  const problem = 'problem' in checked ? checked.problem : null;
  const blocked = blockedDimensions(modesOf(state));

  const save = useMutation({
    mutationFn: () => {
      if ('problem' in checked) throw new Error('unreachable: guarded by the submit button');
      const idempotencyKey = submission.current({ id: tier.id, grants: checked.grants });
      return replaceResellerTierGrants({ id: tier.id, grants: checked.grants, idempotencyKey });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.reseller_grants_saved') });
      void queries.invalidateQueries({ queryKey: ['reseller-tiers'] });
      void queries.invalidateQueries({ queryKey: ['reseller-tier-history'] });
      // Round N: a reseller's effective policy inherits the tier's grants it does not override.
      void queries.invalidateQueries({ queryKey: ['reseller-policy'] });
    },
    onError: (error) => submission.settleOn(error),
  });

  return (
    <Card
      title={`${t('web.reseller_grants_title')} — ${tier.name}`}
      hint={t('web.reseller_grants_hint')}
      actions={
        <button type="button" className="btn sm" onClick={onClose}>
          {t('web.reseller_grants_close')}
        </button>
      }
    >
      <BlockedBanner blocked={blocked} />

      {RESELLER_GRANT_KINDS.map((kind) => (
        <KindEditor
          key={kind}
          kind={kind}
          entry={state[kind]}
          options={options[kind]}
          names={names}
          onChange={(next) => setKind(kind, next)}
        />
      ))}

      {problem !== null && <Banner tone="warn">{t(problem)}</Banner>}
      <div className="form-actions">
        <Button
          variant="primary"
          size="sm"
          icon="check"
          disabled={problem !== null || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('web.reseller_grants_save')}
        </Button>
      </div>
      <p className="muted small">{t('web.reseller_grants_replace_note')}</p>
      {save.error !== null && (
        <Banner tone="danger">
          {messageFor(save.error)}
          <ErrorRef error={save.error} />
        </Banner>
      )}
    </Card>
  );
}

export function KindEditor({
  kind,
  entry,
  options,
  names,
  onChange,
}: {
  kind: ResellerGrantKind;
  entry: KindGrants;
  /** The complete list to tick from, or null when the subjects are typed. */
  options: readonly Option[] | null;
  names: ReadonlyMap<string, string>;
  onChange: (next: KindGrants) => void;
}) {
  const id = `grants-${kind.toLowerCase()}`;
  /*
   * Stored subjects the list no longer offers — an archived panel, a product on a later
   * page — stay on screen, ticked, so saving does not silently drop a grant the operator
   * never saw.
   */
  const choices: readonly Option[] =
    options === null
      ? []
      : [
          ...options,
          ...entry.subjects
            .filter((subject) => !options.some((option) => option.id === subject))
            .map((subject) => ({ id: subject, label: names.get(subject) ?? subject })),
        ];

  return (
    <fieldset className="field">
      <legend>
        {t(GRANT_KIND_LABELS[kind])}{' '}
        <KindBadge
          entry={entry.mode}
          count={
            options === null
              ? entry.typed.split(/[\s,]+/u).filter((part) => part !== '').length
              : entry.subjects.length
          }
        />
      </legend>
      <p className="muted small">{t(GRANT_KIND_HINTS[kind])}</p>

      {(['NONE', 'ALL', 'SOME'] as const).map((mode) => (
        <label key={mode} className="nowrap">
          <input
            type="radio"
            name={id}
            value={mode}
            checked={entry.mode === mode}
            onChange={() => onChange({ ...entry, mode })}
          />{' '}
          {t(
            mode === 'NONE'
              ? 'web.reseller_grant_mode_none'
              : mode === 'ALL'
                ? 'web.reseller_grant_mode_all'
                : 'web.reseller_grant_mode_some',
          )}
        </label>
      ))}

      {entry.mode === 'NONE' && <p className="danger small">{t('web.reseller_grant_none_hint')}</p>}

      {entry.mode === 'SOME' &&
        (options === null ? (
          <Field
            label={t('web.reseller_grant_typed')}
            hint={t(
              kind === 'BOT' ? 'web.reseller_grant_typed_bot' : 'web.reseller_grant_typed_hint',
            )}
            htmlFor={`${id}-typed`}
          >
            <textarea
              id={`${id}-typed`}
              dir="ltr"
              rows={3}
              value={entry.typed}
              onChange={(event) => onChange({ ...entry, typed: event.target.value })}
            />
          </Field>
        ) : (
          <div>
            {choices.map((option) => (
              <label key={option.id} className="nowrap">
                <input
                  type="checkbox"
                  checked={entry.subjects.includes(option.id)}
                  onChange={(event) =>
                    onChange({
                      ...entry,
                      subjects: event.target.checked
                        ? [...entry.subjects, option.id]
                        : entry.subjects.filter((subject) => subject !== option.id),
                    })
                  }
                />{' '}
                {option.label}
              </label>
            ))}
            {choices.length === 0 && (
              <p className="muted small">{t('web.reseller_grant_no_choices')}</p>
            )}
          </div>
        ))}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Create and edit a tier
// ---------------------------------------------------------------------------

export interface TierFormState {
  name: string;
  pricingMode: ResellerPricingMode;
  percent: string;
  /**
   * Not shown. The currency the (always zero) credit limit is written in: the tier's stored
   * one on an edit, so a save does not rewrite it for nothing.
   */
  limitCurrency: CurrencyCode;
  /** Round 4 PR-G: sell an unpriced product at list; read only by a price-table tier. */
  unpricedListFallback: boolean;
}

const BLANK_TIER: TierFormState = {
  name: '',
  pricingMode: 'LIST_PRICE',
  percent: '',
  limitCurrency: SALES_CURRENCY_CODES[0],
  unpricedListFallback: false,
};

function tierStateOf(tier: ResellerTierSummaryResponse): TierFormState {
  return {
    name: tier.name,
    pricingMode: tier.pricingMode,
    percent: tier.discountPercentage === null ? '' : String(tier.discountPercentage),
    limitCurrency: tier.creditLimit.currency,
    unpricedListFallback: tier.unpricedListFallback,
  };
}

/**
 * The tier write body, or the field that is wrong — the contract's own refinements.
 *
 * The credit limit is always zero: reseller credit was removed (owner decision, 2026-10-01:
 * no reseller debt, no credit purchases), and the contract refuses anything else.
 */
export function tierBodyFrom(
  state: TierFormState,
): { body: Omit<ResellerTierWriteRequest, 'idempotencyKey'> } | { problem: WebKey } {
  const name = state.name.trim();
  if (name === '' || name.length > RESELLER_TIER_NAME_MAX) {
    return { problem: 'web.reseller_tier_problem_name' };
  }
  let discountPercentage: number | null = null;
  if (state.pricingMode === 'PERCENTAGE_DISCOUNT') {
    discountPercentage = percentOf(state.percent);
    if (discountPercentage === null) return { problem: 'web.reseller_problem_percent' };
  }
  return {
    body: {
      name,
      pricingMode: state.pricingMode,
      discountPercentage,
      creditLimit: {
        amount: RESELLER_DEFAULT_CREDIT_LIMIT_MINOR.toString(),
        currency: state.limitCurrency,
      },
      unpricedListFallback: state.unpricedListFallback,
    },
  };
}

function TierForm({
  held,
  tier,
  onDone,
  onDirtyChange,
}: {
  tier?: ResellerTierSummaryResponse;
  onDone: () => void;
  /** Told whether the form holds unsaved edits, so the page asks before replacing it. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * The submission key, held by the always-mounted parent: this form lives in a dialog or
   * drawer that unmounts on close, and a retry after a 5xx must keep its key.
   */
  held?: SubmissionKey | undefined;
}) {
  const [attempted, attempt] = useState(false);
  const mode = tier === undefined ? 'create' : 'edit';
  const prefix = `tier-${mode}`;
  const notify = useToast();
  const queries = useQueryClient();
  const own = useSubmissionKey();
  const submission = held ?? own;
  const [state, setState] = useState<TierFormState>(
    tier === undefined ? BLANK_TIER : tierStateOf(tier),
  );
  const dirty =
    JSON.stringify(state) !== JSON.stringify(tier === undefined ? BLANK_TIER : tierStateOf(tier));
  useUnsavedChanges(dirty);
  useReportDirty(dirty, onDirtyChange);
  const set = <K extends keyof TierFormState>(key: K, value: TierFormState[K]) =>
    setState((current) => ({ ...current, [key]: value }));

  const checked = tierBodyFrom(state);
  const problem = 'problem' in checked ? checked.problem : null;

  const save = useMutation({
    mutationFn: () => {
      if ('problem' in checked) throw new Error('unreachable: guarded by the submit button');
      const idempotencyKey = submission.current({ id: tier?.id ?? null, ...checked.body });
      return tier === undefined
        ? createResellerTier({ ...checked.body, idempotencyKey })
        : updateResellerTier({ ...checked.body, id: tier.id, idempotencyKey });
    },
    onSuccess: () => {
      submission.settle();
      notify({
        tone: 'ok',
        message: mode === 'create' ? t('web.reseller_tier_created') : t('web.reseller_tier_saved'),
      });
      if (mode === 'create') setState(BLANK_TIER);
      void queries.invalidateQueries({ queryKey: ['reseller-tiers'] });
      void queries.invalidateQueries({ queryKey: ['reseller-tier-history'] });
      // A reseller's row names its tier.
      void queries.invalidateQueries({ queryKey: ['resellers'] });
      void queries.invalidateQueries({ queryKey: ['customer-reseller'] });
      onDone();
    },
    onError: (error) => submission.settleOn(error),
  });

  return (
    <Card className="tiers-form">
      <Field label={t('web.reseller_tier_name')} htmlFor={`${prefix}-name`}>
        <input
          id={`${prefix}-name`}
          value={state.name}
          maxLength={RESELLER_TIER_NAME_MAX}
          onChange={(event) => set('name', event.target.value)}
        />
      </Field>
      <Field label={t('web.reseller_pricing')} htmlFor={`${prefix}-pricing`}>
        <select
          id={`${prefix}-pricing`}
          value={state.pricingMode}
          onChange={(event) => set('pricingMode', event.target.value as ResellerPricingMode)}
        >
          {RESELLER_PRICING_MODES.map((one) => (
            <option key={one} value={one}>
              {t(TIER_PRICING_LABELS[one])}
            </option>
          ))}
        </select>
      </Field>
      {state.pricingMode === 'PERCENTAGE_DISCOUNT' && (
        <Field
          label={t('web.reseller_percent')}
          hint={t('web.reseller_percent_hint')}
          htmlFor={`${prefix}-percent`}
        >
          <input
            id={`${prefix}-percent`}
            dir="ltr"
            inputMode="numeric"
            value={state.percent}
            onChange={(event) => set('percent', event.target.value.trim())}
          />
        </Field>
      )}
      {state.pricingMode === 'FIXED_PRICE_TABLE' && (
        <>
          <p className="muted small">{t('web.reseller_tier_fixed_hint')}</p>
          <Checkbox
            label={t('web.reseller_tier_unpriced_fallback')}
            checked={state.unpricedListFallback}
            onChange={(next) => set('unpricedListFallback', next)}
          />
          <p className="muted small">{t('web.reseller_tier_unpriced_fallback_hint')}</p>
        </>
      )}
      {attempted && problem !== null && <Banner tone="warn">{t(problem)}</Banner>}
      {mode === 'edit' && tier !== undefined && <TierTargetEditor tierId={tier.id} />}
      <SaveBar dirty={dirty}>
        {mode === 'create' && (
          <span className="muted small tiers-form-hint">{t('web.reseller_tier_grants_later')}</span>
        )}
        {mode === 'edit' && (
          <Button size="sm" disabled={save.isPending} onClick={onDone}>
            {t('web.rule_cancel_edit')}
          </Button>
        )}
        <Button
          variant="primary"
          size="sm"
          icon="check"
          disabled={save.isPending}
          onClick={() => {
            attempt(true);
            if (problem === null) save.mutate();
          }}
        >
          {mode === 'create' ? t('web.reseller_tier_save_new') : t('web.rule_save')}
        </Button>
      </SaveBar>
      {save.error !== null && (
        <Banner tone="danger">
          {messageFor(save.error)}
          <ErrorRef error={save.error} />
        </Banner>
      )}
    </Card>
  );
}
