import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  saveCatalogArtSchema,
  type ArtShop,
  type CatalogArt,
} from '@nexa/contracts';
import { catalogArtImageUrl, fetchCatalogArt, saveCatalogArt } from '../api/client';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Card, Banner, ErrorRef, StateSwitch, useToast } from '../ui/kit';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { FilePicker } from '../ui/file-picker';
import { DraftImage, fileAsBase64 } from './appearance-image';
import { messageFor } from './settings';

type Props = { botId: string; shop: ArtShop; fallback: string | null };
export function CatalogArtwork({ botId, shop, fallback }: Props) {
  const query = useQuery({
    queryKey: ['catalog-art', botId, shop],
    queryFn: () => fetchCatalogArt(botId, shop),
    refetchOnWindowFocus: false,
  });
  return (
    <Card title={t(shop === 'vpn' ? 'web.catalog_art_vpn' : 'web.catalog_art_digital')}>
      <StateSwitch query={query}>
        {query.data && (
          <Editor
            key={query.data.version}
            data={query.data}
            botId={botId}
            shop={shop}
            fallback={fallback}
            reload={async () => {
              await query.refetch();
            }}
          />
        )}
      </StateSwitch>
    </Card>
  );
}
function Editor({
  botId,
  shop,
  fallback,
  data,
  reload,
}: Props & { data: CatalogArt; reload: () => Promise<void> }) {
  const [target, setTarget] = useState<'product' | 'category' | 'variant'>('product');
  const category = target === 'category';
  const variant = target === 'variant';
  const [ids, setIds] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [replace, setReplace] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [confirm, setConfirm] = useState<'apply' | 'delete' | null>(null);
  const submission = useSubmissionKey();
  const toast = useToast();
  const rows = data.entries.filter((row) => row.category === category && !!row.variant === variant);
  const selected = new Set(ids);
  const overLimit = ids.length > 10000;
  const existing = rows.filter((row) => selected.has(row.id) && row.digest).length;
  const save = useMutation({
    mutationFn: async (action: 'apply' | 'delete' | 'visibility') => {
      const image =
        action === 'apply' && file
          ? { mimeType: file.type, contentBase64: await fileAsBase64(file) }
          : null;
      const change =
        action === 'visibility'
          ? { kind: 'visibility', enabled: !data.enabled }
          : {
              kind: 'assign',
              category,
              ...(variant ? { variant: true } : {}),
              ids,
              replace: replace || action === 'delete',
              image,
            };
      const payload = { change, expectedVersion: data.version };
      return saveCatalogArt(
        botId,
        shop,
        saveCatalogArtSchema.parse({
          ...payload,
          idempotencyKey: submission.current({ botId, shop, ...payload }),
        }),
      );
    },
    onSuccess: async (result) => {
      submission.settle();
      toast({
        tone: 'ok',
        message: t('web.catalog_art_changed') + ' ' + formatNumber(result.changed),
      });
      await reload();
    },
    onError: (error) => submission.settleOn(error),
  });
  const invalid =
    file !== null &&
    (!['image/png', 'image/jpeg'].includes(file.type) ||
      file.size > MINIAPP_APPEARANCE_IMAGE_MAX_BYTES ||
      !file.size);
  const scope = t(
    variant
      ? 'web.catalog_art_variants'
      : category
        ? 'web.catalog_art_categories'
        : 'web.catalog_art_products',
  );
  const summary =
    scope +
    ' · ' +
    t('web.catalog_art_selected') +
    ' ' +
    formatNumber(ids.length) +
    ' · ' +
    t('web.catalog_art_existing') +
    ' ' +
    formatNumber(existing);
  return (
    <fieldset disabled={save.isPending} className="miniapp-appearance-image">
      <label>
        <input type="checkbox" checked={data.enabled} onChange={() => save.mutate('visibility')} />
        {t('web.catalog_art_visible')}
      </label>
      <div className="btn-group">
        {(['product', 'category', 'variant'] as const).map((kind) =>
          kind === 'variant' && shop !== 'digital' ? null : (
            <button
              key={kind}
              type="button"
              className="btn secondary"
              aria-pressed={kind === target}
              onClick={() => {
                if (kind === target) return;
                setTarget(kind);
                setIds([]);
                setPage(0);
                setReplace(false);
                setFile(null);
              }}
            >
              {t(
                kind === 'variant'
                  ? 'web.catalog_art_variants'
                  : kind === 'category'
                    ? 'web.catalog_art_categories'
                    : 'web.catalog_art_products',
              )}
            </button>
          ),
        )}
      </div>
      <h3>{scope}</h3>
      {overLimit && <Banner tone="danger">{t('web.catalog_art_limit')}</Banner>}
      {!category && (
        <label>
          <input
            type="checkbox"
            checked={rows.length > 0 && ids.length === rows.length}
            onChange={(event) => setIds(event.target.checked ? rows.map((row) => row.id) : [])}
          />
          {t(variant ? 'web.catalog_art_all_variants' : 'web.catalog_art_all')}
        </label>
      )}
      {rows.slice(page * 10, page * 10 + 10).map((row) => (
        <label key={row.id}>
          <input
            type={category ? 'radio' : 'checkbox'}
            name={shop + '-selection'}
            checked={selected.has(row.id)}
            onChange={(event) =>
              setIds(
                category
                  ? [row.id]
                  : event.target.checked
                    ? [...ids, row.id]
                    : ids.filter((id) => id !== row.id),
              )
            }
          />
          {row.title}
          {(row.digest || (data.enabled && !category && (row.inherited || fallback))) && (
            <img
              loading="lazy"
              width={60}
              height={60}
              src={
                row.digest || row.inherited
                  ? catalogArtImageUrl(botId, shop, (row.digest ?? row.inherited)!)
                  : (fallback ?? undefined)
              }
              alt=""
              title={row.digest ? row.title : t('web.catalog_art_inherited')}
            />
          )}
        </label>
      ))}
      {rows.length > 10 && (
        <div>
          <button
            type="button"
            className="btn secondary"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            {t('web.catalog_art_previous')}
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={(page + 1) * 10 >= rows.length}
            onClick={() => setPage(page + 1)}
          >
            {t('web.catalog_art_next')}
          </button>
        </div>
      )}
      <p>{summary}</p>
      <label>
        <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
        {t('web.catalog_art_replace')}
      </label>
      <label htmlFor={'catalog-image-' + shop}>{t('web.miniapp_appearance_choose_image')}</label>
      <FilePicker
        id={'catalog-image-' + shop}
        kind="image"
        accept="image/png,image/jpeg"
        selected={file}
        onClear={() => setFile(null)}
        onFiles={(files) => setFile(files[0] ?? null)}
        disabled={save.isPending}
      />
      {invalid ? (
        <Banner tone="danger">{t('web.miniapp_appearance_image_invalid')}</Banner>
      ) : (
        file && <DraftImage file={file} alt={scope} />
      )}
      <button
        type="button"
        className="btn primary"
        disabled={
          overLimit || !file || invalid || !ids.length || (!replace && ids.length === existing)
        }
        onClick={() => setConfirm('apply')}
      >
        {t('web.catalog_art_apply')}
      </button>
      <button
        type="button"
        className="btn secondary"
        disabled={overLimit || !existing}
        onClick={() => setConfirm('delete')}
      >
        {t('web.catalog_art_delete')}
      </button>
      {confirm && (
        <ConfirmDialog
          title={t(shop === 'vpn' ? 'web.catalog_art_vpn' : 'web.catalog_art_digital')}
          question={summary}
          detail={t(
            confirm === 'delete'
              ? 'web.catalog_art_delete'
              : replace
                ? 'web.catalog_art_replace'
                : 'web.catalog_art_keep',
          )}
          confirmLabel={t(
            confirm === 'delete' ? 'web.catalog_art_delete' : 'web.catalog_art_apply',
          )}
          cancelLabel={t('web.user_action_cancel')}
          onConfirm={() => {
            setConfirm(null);
            save.mutate(confirm);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
      {save.isError && (
        <Banner tone="danger">
          <p>{messageFor(save.error)}</p>
          <ErrorRef error={save.error} />
          <button type="button" className="btn secondary" onClick={() => void reload()}>
            {t('web.miniapp_appearance_reload')}
          </button>
        </Banner>
      )}
    </fieldset>
  );
}
