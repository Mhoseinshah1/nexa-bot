import { CatalogBrowser } from './catalog-browser';
import { useState, type ReactNode } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { DigitalCatalogEntity, DigitalCatalogResource } from '@nexa/contracts';
import { fetchDigitalCatalog } from '../../api/client';
import { t } from '../../i18n/web.fa';
import { Button, Card, PageHead, StateSwitch, useDiscardGuard, useToast } from '../../ui/kit';
import { CategoryEditor, ProductEditor } from './catalog-editors';
import { ChoiceInput, optionalChoice } from './controls';
import { digitalCatalogQueryKey, type EditorBase } from './editor';
import { FormEditor } from './form-editor';
import { formTitle, VariantEditor } from './variant-editor';

export { DIGITAL_CATALOG_PAGES } from './paths';

const labels = {
  categories: 'web.digital_categories',
  products: 'web.digital_product',
  variants: 'web.digital_variants',
  forms: 'web.digital_forms',
} as const;

const isCategory = (row: DigitalCatalogEntity) => 'parentId' in row;
const isProduct = (row: DigitalCatalogEntity) => 'categoryId' in row;
const isForm = (row: DigitalCatalogEntity) => 'fields' in row;
const isVariant = (row: DigitalCatalogEntity) => 'revision' in row;

function useCatalog(resource: DigitalCatalogResource, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [...digitalCatalogQueryKey, resource],
    queryFn: ({ pageParam }) => fetchDigitalCatalog(resource, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled,
  });
}

type CatalogQuery = ReturnType<typeof useCatalog>;

function More({ query }: { query: CatalogQuery }) {
  return (
    query.hasNextPage && (
      <Button type="button" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
        {t('web.digital_more')}
      </Button>
    )
  );
}

function records(query: Pick<CatalogQuery, 'data'>) {
  return query.data?.pages.flatMap((page) => page.items) ?? [];
}

type Row = DigitalCatalogEntity;
function labelOf(row: Row): string {
  return isForm(row) ? formTitle(row) : row.titleFa;
}

function ResourceSection<T extends Row>({
  title,
  query,
  mayEdit,
  guard,
  references,
  renderEditor,
}: {
  title: string;
  query: CatalogQuery;
  mayEdit: boolean;
  guard: (row: Row) => row is T;
  references?: ReactNode;
  renderEditor: (row: T | null, base: EditorBase) => ReactNode;
}) {
  const toast = useToast();
  const discard = useDiscardGuard();
  const [selection, select] = useState<{ row: T | null; generation: number } | null>(null);
  const items = records(query).filter(guard);
  function open(row: T | null) {
    select((current) => ({ row, generation: (current?.generation ?? 0) + 1 }));
  }
  const picked = selection?.row;
  const choices = items.map((item) => ({ value: item.id, label: labelOf(item) }));
  if (picked && !choices.some((choice) => choice.value === picked.id)) {
    choices.push({ value: picked.id, label: labelOf(picked) });
  }

  return (
    <Card title={title}>
      <StateSwitch query={query}>
        {items.length > 0 ? (
          <ChoiceInput
            label={t('web.digital_choose_record')}
            value={picked?.id ?? ''}
            choices={[optionalChoice, ...choices]}
            change={(id) =>
              discard.confirmDiscard(() => {
                const row = items.find((item) => item.id === id);
                if (row === undefined) select(null);
                else open(row);
              })
            }
          />
        ) : (
          <p>{t('web.digital_empty')}</p>
        )}
        <div className="row gap">
          {mayEdit && (
            <Button type="button" onClick={() => discard.confirmDiscard(() => open(null))}>
              {t('web.digital_add')}
            </Button>
          )}
          <More query={query} />
        </div>
        {selection !== null && (
          <>
            {references}
            <div key={selection.generation}>
              {renderEditor(selection.row, {
                mayEdit,
                onDirty: discard.onDirtyChange,
                onSaved: (saved) => {
                  if (guard(saved)) {
                    select((current) =>
                      current?.generation === selection.generation
                        ? { row: saved, generation: selection.generation + 1 }
                        : current,
                    );
                  }
                  toast({ tone: 'ok', message: t('web.digital_saved') });
                },
                onReload: async () => {
                  const result = await query.refetch();
                  if (result.isError) return;
                  const row = records(result)
                    .filter(guard)
                    .find((item) => item.id === picked?.id);
                  if (row !== undefined) open(row);
                  else select(null);
                },
              })}
            </div>
          </>
        )}
        {discard.dialog}
      </StateSwitch>
    </Card>
  );
}

export function DigitalCatalogPage({
  resource,
  title,
  mayEdit,
  denied,
  mayViewInventory = false,
  mayEditResellerOffers = false,
}: {
  mayViewInventory?: boolean;
  mayEditResellerOffers?: boolean;
  resource: 'categories' | 'products' | 'forms';
  title: string;
  mayEdit: boolean;
  denied: boolean;
}) {
  const productsPage = resource === 'products';
  const categories = useCatalog(
    'categories',
    !denied && (productsPage || resource === 'categories'),
  );
  const products = useCatalog('products', !denied && (productsPage || resource === 'categories'));
  const variants = useCatalog('variants', !denied && productsPage);
  const forms = useCatalog('forms', !denied && (productsPage || resource === 'forms'));
  const catalogCategories = records(categories).filter(isCategory);
  if (!denied && resource !== 'forms')
    return (
      <StateSwitch query={productsPage ? products : categories}>
        <CatalogBrowser
          title={title}
          resource={resource}
          mayEdit={mayEdit}
          mayViewInventory={mayViewInventory}
          mayEditResellerOffers={mayEditResellerOffers}
          categories={catalogCategories}
          products={records(products).filter(isProduct)}
          variants={records(variants).filter(isVariant)}
          forms={records(forms).filter(isForm)}
          more={
            <>
              <More query={categories} />
              <More query={products} />
              {productsPage && (
                <>
                  <More query={variants} />
                  <More query={forms} />
                </>
              )}
            </>
          }
        />
      </StateSwitch>
    );

  return (
    <>
      <PageHead title={title} />
      {denied ? (
        <StateSwitch query={categories} denied>
          {null}
        </StateSwitch>
      ) : (
        <>
          {resource === 'categories' && (
            <ResourceSection
              title={t(labels.categories)}
              query={categories}
              mayEdit={mayEdit}
              guard={isCategory}
              renderEditor={(row, base) => (
                <CategoryEditor {...base} row={row} categories={catalogCategories} />
              )}
            />
          )}
          {productsPage && (
            <>
              <ResourceSection
                title={t(labels.products)}
                query={products}
                mayEdit={mayEdit}
                guard={isProduct}
                references={
                  <StateSwitch query={categories}>
                    <More query={categories} />
                  </StateSwitch>
                }
                renderEditor={(row, base) => (
                  <ProductEditor {...base} row={row} categories={catalogCategories} />
                )}
              />
              <ResourceSection
                title={t(labels.variants)}
                query={variants}
                mayEdit={mayEdit}
                guard={isVariant}
                references={
                  <>
                    <StateSwitch query={products}>
                      <More query={products} />
                    </StateSwitch>
                    <StateSwitch query={forms}>
                      <More query={forms} />
                    </StateSwitch>
                  </>
                }
                renderEditor={(row, base) => (
                  <VariantEditor
                    mayEditResellerOffers={mayEditResellerOffers}
                    {...base}
                    row={row}
                    products={records(products).filter(isProduct)}
                    forms={records(forms).filter(isForm)}
                  />
                )}
              />
            </>
          )}
          {resource === 'forms' && (
            <ResourceSection
              title={t(labels.forms)}
              query={forms}
              mayEdit={mayEdit}
              guard={isForm}
              renderEditor={(row, base) => <FormEditor {...base} row={row} />}
            />
          )}
        </>
      )}
    </>
  );
}
