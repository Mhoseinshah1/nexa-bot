import { titleText, typedFigure } from '../digits';
import { useRoute, setQueries } from '../router';
import { Drawer } from '../ui/overlays';
import { useConfirmedClose } from '../ui/unsaved';
import { formatNumber } from '../format';
import { latinDigits } from '../ui/jalali';
import { StockTable, type StockItem } from './digital-parts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_STOCK_MAX_ROWS,
  DIGITAL_STOCK_MAX_UPLOAD_BYTES,
  digitalInventoryPreviewSchema,
  type DigitalInventoryPreview,
} from '@nexa/contracts';
import {
  ApiError,
  confirmDigitalInventory,
  fetchDigitalInventory,
  previewDigitalInventory,
} from '../api/client';
import { errorText } from '../error-text';
import { t } from '../i18n/web.fa';
import { DateField } from '../ui/date-field';
import {
  Banner,
  Button,
  Card,
  Empty,
  ErrorRef,
  Field,
  Input,
  Num,
  PageHead,
  PermissionDeniedState,
  Select,
  StateSwitch,
  Textarea,
} from '../ui/kit';
import { useUnsavedChanges } from '../ui/unsaved';
import { fromLocalInput } from './incidents';

export const DIGITAL_INVENTORY_QUERY_KEY = ['digital-inventory'];

export function DigitalInventoryPage({
  denied,
  mayIngest,
}: {
  denied: boolean;
  mayIngest: boolean;
}) {
  const stock = useQuery({
    queryKey: DIGITAL_INVENTORY_QUERY_KEY,
    queryFn: fetchDigitalInventory,
    enabled: !denied,
  });
  if (denied) return <PermissionDeniedState />;

  return (
    <>
      <PageHead title={t('web.digital_inventory_title')} />
      <StateSwitch
        query={stock}
        isEmpty={stock.data?.variants.length === 0}
        empty={<Empty title={t('web.digital_inventory_no_variants')} />}
      >
        {stock.data === undefined ? null : (
          <StockView variants={stock.data.variants} mayIngest={mayIngest} />
        )}
      </StateSwitch>
    </>
  );
}

function StockView({
  variants,
  mayIngest,
}: {
  variants: readonly StockItem[];
  mayIngest: boolean;
}) {
  const route = useRoute();
  const [active, setActive] = useState(
    () => variants.find((x) => x.id === route.query.get('variant'))?.id || '',
  );
  const [dirty, setDirty] = useState(false);
  const { requestClose, dialog } = useConfirmedClose(dirty, () => {
    setActive('');
    setDirty(false);
    if (route.query.has('variant')) setQueries(route, [['variant', null]]);
  });
  return (
    <>
      <Card className="dg-card" tight>
        <StockTable items={variants} manage={mayIngest ? (v) => setActive(v.id) : undefined} />
      </Card>
      {mayIngest && active && (
        <Drawer open title={t('web.digital_stock_add_title')} onClose={requestClose}>
          <div className="dg-editor">
            <IntakeForm variants={variants} start={active} updateDirty={setDirty} />
          </div>
        </Drawer>
      )}
      {dialog}
    </>
  );
}

function isIndexProgress(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.details?.['reason'] === 'INVENTORY_INDEX_PROGRESS'
  );
}

function IntakeForm({
  variants,
  start,
  updateDirty,
}: {
  start: string;
  updateDirty: (dirty: boolean) => void;
  variants: readonly StockItem[];
}) {
  const queryClient = useQueryClient();
  const [variantId, setVariantId] = useState(start);
  const [codes, setCodes] = useState('');
  const [expires, setExpires] = useState('');
  const [preview, setPreview] = useState<DigitalInventoryPreview | null>(null);
  const [typedCount, setTypedCount] = useState('');
  const [busy, setBusy] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const activeCheck = useRef<AbortController | null>(null);
  useEffect(() => () => activeCheck.current?.abort(), []);
  const [failure, setFailure] = useState<
    { kind: 'INPUT' } | { kind: 'API'; error: unknown } | null
  >(null);
  const [inserted, setInserted] = useState<number | null>(null);
  useUnsavedChanges(codes !== '' || preview !== null);

  function resetResult() {
    setPreview(null);
    setTypedCount('');
    setFailure(null);
    setInserted(null);
  }

  async function check(event: FormEvent) {
    event.preventDefault();
    resetResult();
    const expiresAt = expires === '' ? null : fromLocalInput(expires);
    const input = digitalInventoryPreviewSchema.safeParse({
      variantId,
      codes: codes
        .split(/\r?\n/u)
        .map((code) => code.trim())
        .filter(Boolean),
      expiresAt,
    });
    if (
      !input.success ||
      (expires !== '' && !expiresAt) ||
      new TextEncoder().encode(codes).length > DIGITAL_STOCK_MAX_UPLOAD_BYTES
    ) {
      setFailure({ kind: 'INPUT' });
      return;
    }
    const controller = new AbortController();
    activeCheck.current = controller;
    setBusy(true);
    try {
      // The server commits one page at a time. Bound automatic retries, even for
      // an exceptionally large inventory or a repeatedly stale server response.
      for (let page = 1; page <= 10 && !controller.signal.aborted; page++) {
        try {
          const result = await previewDigitalInventory(input.data, controller.signal);
          if (!controller.signal.aborted) setPreview(result);
          break;
        } catch (error) {
          if (controller.signal.aborted) break;
          if (page === 10 || !isIndexProgress(error)) {
            setFailure({ kind: 'API', error });
            break;
          }
          setIndexing(true);
        }
      }
    } finally {
      activeCheck.current = null;
      setIndexing(false);
      setBusy(false);
    }
  }

  async function commit(event: FormEvent) {
    event.preventDefault();
    if (
      preview === null ||
      String(preview.newCount) !== typedFigure(typedCount) ||
      preview.newCount === 0
    )
      return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await confirmDigitalInventory({
        previewId: preview.previewId,
        typedCount: preview.newCount,
      });
      setCodes('');
      updateDirty(false);
      setExpires('');
      setPreview(null);
      setTypedCount('');
      setInserted(result.insertedCount);
      await queryClient.invalidateQueries({ queryKey: DIGITAL_INVENTORY_QUERY_KEY });
    } catch (error) {
      setFailure({ kind: 'API', error });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      {variantId !== '' && (
        <div className="dg-now">
          <span>{t('web.digital_inventory_available')}</span>
          <b>
            {formatNumber(variants.find((v) => v.id === variantId)?.availableCount || 0)}{' '}
            {t('web.word_code')}
          </b>
        </div>
      )}
      {indexing && (
        <div role="status">
          {t('web.digital_inventory_indexing_progress')}{' '}
          <Button type="button" onClick={() => activeCheck.current?.abort()}>
            {t('web.digital_inventory_indexing_cancel')}
          </Button>
        </div>
      )}
      {failure?.kind === 'INPUT' ? (
        <Banner tone="danger">{t('web.digital_inventory_invalid')}</Banner>
      ) : null}
      {failure?.kind === 'API' ? (
        <Banner tone="danger">
          {isIndexProgress(failure.error)
            ? t('web.digital_inventory_indexing')
            : errorText(failure.error)}
          <ErrorRef error={failure.error} />
        </Banner>
      ) : null}
      {inserted === null ? null : (
        <Banner tone="ok">
          {t('web.digital_inventory_success')} <Num value={inserted} />
        </Banner>
      )}
      <form className="form-grid" onSubmit={(event) => void check(event)}>
        <Field label={t('web.digital_inventory_variant')} htmlFor="digital-stock-variant" required>
          <Select
            id="digital-stock-variant"
            value={variantId}
            disabled={busy}
            required
            onChange={(event) => {
              setVariantId(event.target.value);
              resetResult();
            }}
          >
            <option value="">{t('web.digital_inventory_choose')}</option>
            {variants.map((variant) => (
              <option key={variant.id} value={variant.id}>
                {titleText(variant.productTitle)} / {titleText(variant.title)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.digital_inventory_expiry')} htmlFor="digital-stock-expiry">
          <DateField
            id="digital-stock-expiry"
            mode="datetime"
            value={expires}
            disabled={busy}
            onChange={(value) => {
              setExpires(value);
              resetResult();
            }}
          />
        </Field>
        <Field
          label={t('web.digital_inventory_codes')}
          htmlFor="digital-stock-codes"
          hint={t('web.digital_inventory_codes_hint')}
          required
        >
          <Textarea
            id="digital-stock-codes"
            dir="ltr"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={DIGITAL_STOCK_MAX_UPLOAD_BYTES}
            value={codes}
            rows={5}
            disabled={busy}
            required
            onChange={(event) => {
              setCodes(event.target.value);
              updateDirty(!!event.target.value);
              resetResult();
            }}
          />
        </Field>
        <Button type="submit" disabled={busy}>
          {t('web.digital_inventory_preview')}
        </Button>
      </form>
      {preview === null ? null : (
        <form className="form-grid" onSubmit={(event) => void commit(event)}>
          <div className="dg-stock-preview" role="status">
            <div>
              {t('web.word_new')} <b>{formatNumber(preview.newCount)}</b>
            </div>
            <div>
              {t('web.digital_stock_duplicate')} <b>{formatNumber(preview.duplicateCount)}</b>
            </div>
            <div>
              {t('web.digital_stock_after')}{' '}
              <b>
                {formatNumber(
                  (variants.find((v) => v.id === variantId)?.availableCount || 0) +
                    preview.newCount,
                )}
              </b>
            </div>
          </div>
          {preview.newCount === 0 ? null : (
            <>
              <Field
                label={t('web.digital_inventory_typed_count')}
                htmlFor="digital-stock-count"
                required
              >
                <Input
                  id="digital-stock-count"
                  dir="ltr"
                  value={typedCount}
                  inputMode="numeric"
                  maxLength={String(DIGITAL_STOCK_MAX_ROWS).length}
                  disabled={busy}
                  required
                  onChange={(event) => {
                    setTypedCount(latinDigits(event.target.value));
                  }}
                />
              </Field>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || typedFigure(typedCount) !== String(preview.newCount)}
              >
                {t('web.digital_inventory_commit')}
              </Button>
            </>
          )}
        </form>
      )}
    </Card>
  );
}
