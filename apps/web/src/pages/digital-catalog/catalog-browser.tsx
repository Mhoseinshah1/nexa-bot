import { t } from '../../i18n/web.fa';
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchDigitalInventory } from '../../api/client';
import { useRoute, useLinkHandler, setQueries } from '../../router';
import {
  PageHead,
  Card,
  Badge,
  Button,
  Select,
  Money,
  useDiscardGuard,
  useToast,
} from '../../ui/kit';
import { Drawer } from '../../ui/overlays';
import { SearchField } from '../../ui/search-field';
import { matchesText } from '../../ui/search-text';
import { formatNumber } from '../../format';
import { DIGITAL_INVENTORY_QUERY_KEY } from '../digital-inventory';
import { Mark, Clear, digitalBase } from '../digital-parts';
import { CategoryEditor, ProductEditor } from './catalog-editors';
import { VariantEditor } from './variant-editor';
import {
  digitalCatalogQueryKey,
  type CategoryRow,
  type ProductRow,
  type VariantRow,
  type FormRow,
  type EditorBase,
} from './editor';

type Picked =
  | { kind: 'category'; row: CategoryRow | null; ref?: string | undefined }
  | { kind: 'product'; row: ProductRow | null; ref?: string | undefined }
  | { kind: 'variant'; row: VariantRow | null; ref?: string | undefined };
type Props = {
  resource: 'categories' | 'products';
  title: string;
  mayEdit: boolean;
  /** `digital.inventory.view`: without it no stock is asked for and none is shown. */
  mayViewInventory: boolean;
  mayEditResellerOffers?: boolean;
  categories: CategoryRow[];
  products: ProductRow[];
  variants: VariantRow[];
  forms: FormRow[];
  more: ReactNode;
};
const labels = {
  category: t('web.word_category'),
  product: t('web.word_product'),
  variant: t('web.digital_inventory_variant'),
};
const states = {
  PUBLISHED: t('web.digital_status_published'),
  DRAFT: t('web.digital_status_draft'),
  UNPUBLISHED: t('web.digital_status_publish_stopped'),
  ARCHIVED: t('web.word_archived'),
};
const bySort = (a: { sortOrder: number }, b: { sortOrder: number }) => a.sortOrder - b.sortOrder;
export function CatalogBrowser({
  resource,
  title,
  mayEdit,
  mayViewInventory,
  mayEditResellerOffers = false,
  categories,
  products,
  variants,
  forms,
  more,
}: Props) {
  const tree = resource === 'categories';
  const guard = useDiscardGuard(),
    toast = useToast(),
    client = useQueryClient();
  const route = useRoute(),
    follow = useLinkHandler();
  const [selected, open] = useState<Picked | null>(null);
  const [q, setQ] = useState(''),
    [status, setStatus] = useState('');
  const stock = useQuery({
    queryKey: DIGITAL_INVENTORY_QUERY_KEY,
    queryFn: fetchDigitalInventory,
    enabled: !tree && mayViewInventory,
  });
  const category = route.query.get('category') || '';
  const choose = (value: string) => setQueries(route, [['category', value]]);
  const clear = () => {
    setQ('');
    setStatus('');
    if (category) choose('');
  };
  const base: EditorBase = {
    mayEdit,
    onDirty: guard.onDirtyChange,
    onSaved: () => {
      open(null);
      void client.invalidateQueries({ queryKey: DIGITAL_INVENTORY_QUERY_KEY });
      toast({ tone: 'ok', message: t('web.digital_saved') });
    },
    onReload: async () => {
      await client.invalidateQueries({ queryKey: digitalCatalogQueryKey });
      open(null);
    },
  };
  const parent = (id: string) => categories.find((c) => c.id === id);
  function path(id: string) {
    const chain: CategoryRow[] = [];
    let cat = parent(id);
    while (cat && !chain.includes(cat)) {
      chain.unshift(cat);
      cat = cat.parentId ? parent(cat.parentId) : undefined;
    }
    return chain;
  }
  const titleOf = (id: string) =>
    path(id)
      .map((c) => c.titleFa)
      .join(' / ');
  const children = (id: string | null) => categories.filter((c) => c.parentId === id).sort(bySort);
  const ordered: CategoryRow[] = [];
  function visit(id: string | null) {
    for (const c of children(id)) {
      ordered.push(c);
      visit(c.id);
    }
  }
  visit(null);
  const hasCategory = (product: ProductRow, id: string) =>
    path(product.categoryId).some((c) => c.id === id);
  const branches = ordered.filter(
    (c) =>
      matchesText(q, titleOf(c.id), c.titleEn) ||
      ordered.some((x) => path(x.id).includes(c) && matchesText(q, x.titleFa, x.titleEn)),
  );
  const items = products
    .filter((p) => !category || hasCategory(p, category))
    .sort(bySort)
    .map((p) => {
      const linked = variants.filter((v) => v.productId === p.id);
      const hit = matchesText(q, p.titleFa, p.titleEn, titleOf(p.categoryId));
      return {
        p,
        hit,
        linked,
        shown: linked.filter(
          (v) =>
            (!status || v.status === status) &&
            (hit || matchesText(q, v.titleFa, v.titleEn, v.region, v.denomination)),
        ),
      };
    })
    .filter((r) => r.shown.length || (!r.linked.length && r.hit && !status));
  const data = tree ? branches : items;
  const action = mayEdit ? (
    <Button
      variant="primary"
      icon="plus"
      onClick={() =>
        open(tree ? { kind: 'category', row: null } : { kind: 'product', row: null, ref: category })
      }
    >
      {tree ? t('web.digital_category_add') : t('web.digital_product_add')}
    </Button>
  ) : undefined;
  return (
    <>
      <PageHead title={title} actions={action} />
      <div className="dg-catalog">
        <Card tight className="dg-card">
          <div className="dg-panel">
            <div className="dg-tools gl-searchrow">
              <SearchField
                value={q}
                onChange={setQ}
                label={tree ? t('web.digital_search_categories') : t('web.digital_search_products')}
              />
              {tree ? (
                <span className="dg-total">
                  {formatNumber(children(null).length)} {t('web.digital_root_categories')}{' '}
                  {formatNumber(categories.length - children(null).length)}{' '}
                  {t('web.digital_subcategory')}
                </span>
              ) : (
                <>
                  <Select
                    aria-label={t('web.digital_product_category')}
                    value={category}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="">{t('web.digital_category_all')}</option>
                    {ordered.map((c) => (
                      <option key={c.id} value={c.id}>
                        {titleOf(c.id)}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label={t('web.digital_variant_status')}
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    <option value="">{t('web.digital_status_all')}</option>
                    {Object.entries(states).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                  <span className="dg-total">
                    {formatNumber(items.length)} {t('web.digital_products_count_unit')}{' '}
                    {formatNumber(items.reduce((n, r) => n + r.shown.length, 0))}{' '}
                    {t('web.digital_inventory_variant')}
                  </span>
                </>
              )}
            </div>
            {tree && (
              <>
                <div className="dg-branch dg-head">
                  <span>{t('web.digital_category_tree')}</span>
                  <span>{t('web.word_order')}</span>
                  <span>{t('web.word_products')}</span>
                  <span>{t('web.word_actions')}</span>
                </div>
                {branches.map((c) => {
                  const count = products.filter((p) => hasCategory(p, c.id)).length;
                  const child = !!c.parentId;
                  return (
                    <div key={c.id} className="dg-branch">
                      <div className={`dg-cat-name dg-depth-${String(Math.min(c.depth, 2))}`}>
                        {!child && <Mark name="folder" />}
                        <div>
                          {child ? c.titleFa : <b>{c.titleFa}</b>}
                          {!!children(c.id).length && (
                            <small>
                              {formatNumber(children(c.id).length)} {t('web.digital_subcategory')}
                            </small>
                          )}
                        </div>
                      </div>
                      <span>
                        <span className="dg-inline">{t('web.word_order')}</span>
                        {formatNumber(c.sortOrder)}
                      </span>
                      <span>
                        <a
                          className="btn sm"
                          href={digitalBase + 'products?category=' + c.id}
                          onClick={follow}
                        >
                          {formatNumber(count)} {t('web.word_product')}
                        </a>
                      </span>
                      <div className="dg-acts">
                        <Button
                          size="sm"
                          icon={mayEdit ? 'edit' : 'eye'}
                          onClick={() => open({ kind: 'category', row: c })}
                        >
                          {mayEdit ? t('web.word_edit') : t('web.word_details')}
                        </Button>
                        {mayEdit && c.depth < 2 && (
                          <Button
                            size="sm"
                            icon="plus"
                            onClick={() => open({ kind: 'category', row: null, ref: c.id })}
                          >
                            {t('web.digital_subcategory')}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
            {!data.length && <Clear reset={clear} />}
          </div>
        </Card>
        {!tree &&
          items.map(({ p, shown, linked }) => (
            <Card
              key={p.id}
              className="dg-card"
              tight
              title={
                <div className="dg-cat-name">
                  <Mark name="products" />
                  <div>
                    {p.titleFa}
                    <small>
                      {titleOf(p.categoryId)} · {formatNumber(linked.length)}{' '}
                      {t('web.digital_inventory_variant')}
                    </small>
                  </div>
                </div>
              }
              actions={
                <div className="dg-acts">
                  <Button
                    size="sm"
                    icon={mayEdit ? 'edit' : 'eye'}
                    onClick={() => open({ kind: 'product', row: p })}
                  >
                    {mayEdit ? t('web.digital_product_edit') : t('web.digital_product_details')}
                  </Button>
                  {mayEdit && (
                    <Button
                      size="sm"
                      icon="plus"
                      onClick={() => open({ kind: 'variant', row: null, ref: p.id })}
                    >
                      {t('web.digital_variant_add')}
                    </Button>
                  )}
                </div>
              }
            >
              <div className="dg-panel">
                {!!shown.length && (
                  <div className="dg-variant dg-head">
                    <span>{t('web.digital_inventory_variant')}</span>
                    <span>{t('web.digital_variant_price')}</span>
                    <span>{t('web.digital_delivery_and_stock')}</span>
                    <span>{t('web.status')}</span>
                    <span>{t('web.word_actions')}</span>
                  </div>
                )}
                {shown.map((v) => {
                  const count = stock.data?.variants.find((x) => x.id === v.id)?.availableCount;
                  const manual = v.fulfillmentPlan.strategy === 'MANUAL';
                  return (
                    <div className="dg-variant" key={v.id}>
                      <div className="dg-variant-name">
                        <div>
                          <b>{v.titleFa}</b>
                          {v.region && <small>{v.region}</small>}
                        </div>
                      </div>
                      <span>
                        {mayEdit && v.policy.pricing ? (
                          t('web.dp_calculated')
                        ) : v.price.amountMinor === '0' ? (
                          '—'
                        ) : (
                          <Money value={v.price} />
                        )}
                      </span>
                      <span>
                        {manual ? (
                          t('web.digital_delivery_manual')
                        ) : count === undefined ? (
                          t('web.digital_delivery_from_stock')
                        ) : count ? (
                          <a
                            className="btn sm"
                            href={digitalBase + 'inventory?variant=' + v.id}
                            onClick={follow}
                          >
                            {formatNumber(count)} {t('web.word_code')}
                          </a>
                        ) : (
                          <a href={digitalBase + 'inventory?variant=' + v.id} onClick={follow}>
                            <Badge tone="danger">{t('web.digital_stock_out')}</Badge>
                          </a>
                        )}
                      </span>
                      <span>
                        <Badge
                          dot
                          tone={
                            v.status === 'PUBLISHED'
                              ? 'ok'
                              : v.status === 'DRAFT'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {states[v.status]}
                        </Badge>
                      </span>
                      <span>
                        <Button size="sm" onClick={() => open({ kind: 'variant', row: v })}>
                          {mayEdit ? t('web.word_manage') : t('web.word_details')}
                        </Button>
                      </span>
                    </div>
                  );
                })}
                {!shown.length && <div className="dg-no">{t('web.digital_variants_none')}</div>}
              </div>
            </Card>
          ))}
        {more}
      </div>
      {selected && (
        <Drawer
          open
          wide={selected.kind === 'variant'}
          title={
            (selected.row
              ? mayEdit
                ? `${t('web.word_manage')} `
                : `${t('web.word_details')} `
              : `${t('web.word_add')} `) +
            (selected.kind === 'category' && selected.ref
              ? t('web.digital_subcategory')
              : labels[selected.kind]) +
            (selected.row ? ' · ' + selected.row.titleFa : '')
          }
          onClose={() => guard.confirmDiscard(() => open(null))}
        >
          <div className="dg-editor">
            {selected.kind === 'category' ? (
              <CategoryEditor
                {...base}
                row={selected.row}
                categories={categories}
                defaultParent={selected.ref ?? null}
              />
            ) : selected.kind === 'product' ? (
              <ProductEditor
                {...base}
                row={selected.row}
                categories={categories}
                defaultCategory={selected.ref ?? ''}
              />
            ) : (
              <VariantEditor
                {...base}
                mayEditResellerOffers={mayEditResellerOffers}
                row={selected.row}
                products={products}
                forms={forms}
                defaultProduct={selected.ref ?? ''}
              />
            )}
          </div>
        </Drawer>
      )}
      {guard.dialog}
    </>
  );
}
