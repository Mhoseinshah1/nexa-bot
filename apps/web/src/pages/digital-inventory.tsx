import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_STOCK_MAX_ROWS,
  DIGITAL_STOCK_MAX_UPLOAD_BYTES,
  digitalInventoryPreviewSchema,
  type DigitalInventoryPreview,
} from '@nexa/contracts';
import {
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
          <>
            <Card>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('web.digital_inventory_product')}</th>
                    <th scope="col">{t('web.digital_inventory_variant')}</th>
                    <th scope="col">{t('web.digital_inventory_available')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stock.data.variants.map((variant) => (
                    <tr key={variant.id}>
                      <td>{variant.productTitle}</td>
                      <td>{variant.title}</td>
                      <td>
                        <Num value={variant.availableCount} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            {mayIngest && stock.data.variants.length > 0 ? (
              <IntakeForm variants={stock.data.variants} />
            ) : null}
          </>
        )}
      </StateSwitch>
    </>
  );
}

function IntakeForm({
  variants,
}: {
  variants: Awaited<ReturnType<typeof fetchDigitalInventory>>['variants'];
}) {
  const queryClient = useQueryClient();
  const [variantId, setVariantId] = useState('');
  const [codes, setCodes] = useState('');
  const [expires, setExpires] = useState('');
  const [preview, setPreview] = useState<DigitalInventoryPreview | null>(null);
  const [typedCount, setTypedCount] = useState('');
  const [busy, setBusy] = useState(false);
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
    setBusy(true);
    try {
      setPreview(await previewDigitalInventory(input.data));
    } catch (error) {
      setFailure({ kind: 'API', error });
    } finally {
      setBusy(false);
    }
  }

  async function commit(event: FormEvent) {
    event.preventDefault();
    if (preview === null || String(preview.newCount) !== typedCount || preview.newCount === 0)
      return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await confirmDigitalInventory({
        previewId: preview.previewId,
        typedCount: preview.newCount,
      });
      setCodes('');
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
      {failure?.kind === 'INPUT' ? (
        <Banner tone="danger">{t('web.digital_inventory_invalid')}</Banner>
      ) : null}
      {failure?.kind === 'API' ? (
        <Banner tone="danger">
          {errorText(failure.error)}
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
                {variant.productTitle} / {variant.title}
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
          <div role="status">
            {t('web.digital_inventory_new_count')} <Num value={preview.newCount} />
            {' · '}
            {t('web.digital_inventory_duplicate_count')} <Num value={preview.duplicateCount} />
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
                    setTypedCount(event.target.value);
                  }}
                />
              </Field>
              <Button type="submit" disabled={busy || typedCount !== String(preview.newCount)}>
                {t('web.digital_inventory_commit')}
              </Button>
            </>
          )}
        </form>
      )}
    </Card>
  );
}
