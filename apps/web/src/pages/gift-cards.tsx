import { confirmedCount } from '../digits';
import { latinDigits } from '../ui/jalali';
import { useLoadedSearch } from '../ui/loaded-search';
import { Icon } from '../ui/icons';
import { GiftCardDownloads } from './gift-card-downloads';
import { PageMoreMenu } from '../ui/page-more-menu';
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  GIFT_CARD_BATCH_MAX_CODES,
  audienceDefinitionSchema,
  type AudienceDefinition,
  GIFT_CARD_LABEL_MAX_LENGTH,
  GIFT_CARD_PER_CUSTOMER_LIMIT_MAX,
  GIFT_CARD_REASON_MAX_LENGTH,
  type CurrencyCode,
  type GiftCardBatchState,
  type GiftCardBatchWire,
} from '@nexa/contracts';
import {
  createGiftCardBatch,
  fetchGiftCardHistory,
  reactivateGiftCardBatch,
  disableGiftCardBatch,
  fetchGiftCardBatches,
  fetchGiftCardDisablePreview,
} from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import { errorText } from '../error-text';
import { formatTimestamp } from '../format';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  CursorPager,
  DataTable,
  Field,
  Money,
  Num,
  PageHead,
  Progress,
  PermissionDeniedState,
  StateSwitch,
  useToast,
  type Column,
  type Tone,
} from '../ui/kit';
import { RecordLink, recordHref } from '../ui/record-ref';
import { Modal } from '../ui/overlays';
import { ListFreshness } from '../ui/list-search';
import { DateField } from '../ui/date-field';
import { ErrorRef } from '../ui/technical-details';
import { useUnsavedChanges } from '../ui/unsaved';
import {
  AudienceBuilder,
  EMPTY_AUDIENCE,
  wireAudience,
  type AudienceDraft,
} from './audience-builder';
import { fromLocalInput } from './incidents';

/**
 * «کارت‌های هدیه» — R10 D4: wallet top-up codes.
 *
 * A client of `/gift-card-batches` and nothing else decides here: the server charges
 * `gift_cards.view`, `.create`, `.export` and `.disable` itself, checks the confirmation, and
 * mints, hashes and seals the codes. The page never holds a code: the batch's codes are
 * downloaded once as a CSV through a URL, within 24 hours of the batch, and are then gone.
 *
 * Every count and total on the page is the server's; the one figure computed here is the face
 * total the operator confirms (amount × count), which the server recomputes and compares.
 */

const STATE_LABEL: Readonly<Record<GiftCardBatchState, WebKey>> = {
  ACTIVE: 'web.gift_cards_state_active',
  DISABLED: 'web.gift_cards_state_disabled',
};

const STATE_TONE: Readonly<Record<GiftCardBatchState, Tone>> = {
  ACTIVE: 'ok',
  DISABLED: 'neutral',
};

const QUERY_KEY = 'gift-card-batches';

export function GiftCardsPage({
  denied,
  mayCreate,
  mayAudience = false,
  mayPurchases = false,
  mayExport,
  mayDisable,
}: {
  /** `gift_cards.view`: without it the page issues no request at all. */
  denied: boolean;
  mayCreate: boolean;
  mayAudience?: boolean;
  mayPurchases?: boolean;
  mayExport: boolean;
  mayDisable: boolean;
}) {
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const cursor = cursors.length > 0 ? cursors[cursors.length - 1] : undefined;
  const list = useQuery(
    keepPageWhileTurning({
      queryKey: [QUERY_KEY, cursor ?? null],
      queryFn: () => fetchGiftCardBatches(cursor),
      enabled: !denied,
    }),
  );
  const [history, setHistory] = useState<GiftCardBatchWire | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<GiftCardBatchWire | null>(null);
  const [restoring, setRestoring] = useState<GiftCardBatchWire | null>(null);
  const [disabling, setDisabling] = useState<GiftCardBatchWire | null>(null);

  const rows = list.data?.batches ?? [];
  const search = useLoadedSearch(t('web.g3_gift_search'), rows, (row) => row.label, cursor ?? null);
  if (denied) {
    return (
      <>
        <PageHead title={t('web.gift_cards_title')} />
        <PermissionDeniedState />
      </>
    );
  }

  const enabled = list.data?.enabled ?? false;
  const currency = list.data?.walletCurrency ?? null;

  const nextCursor = list.data?.nextCursor ?? null;

  const columns: Column<GiftCardBatchWire>[] = [
    {
      key: 'label',
      header: t('web.gift_cards_col_label'),
      render: (row) => (
        <div className="g3-mark">
          <Icon name="gift" size={18} />
          <strong>{row.label}</strong>
          {row.restricted && <Badge>{t('web.gift_qualified')}</Badge>}
        </div>
      ),
      wrap: true,
    },
    {
      key: 'amount',
      header: t('web.gift_cards_col_amount'),
      render: (row) => <Money value={row.amount} />,
      align: 'end',
    },
    {
      key: 'usage',
      header: t('web.g3_usage'),
      render: (row) => (
        <div className="g3-use">
          <div>
            <span>
              {t('web.gift_cards_col_redeemed')}{' '}
              <strong>
                <Num value={row.redeemedCount} />
              </strong>
            </span>
            <span>
              {t('web.gift_cards_col_count')} <Num value={row.count} />
            </span>
          </div>
          <Progress label={t('web.g3_usage')} value={row.redeemedCount} max={row.count} tone="ok" />
          <span className="muted small">
            {t('web.gift_cards_col_remaining')} <Num value={row.unredeemedCount} />
          </span>
        </div>
      ),
    },
    {
      key: 'credited',
      header: t('web.gift_cards_col_credited'),
      render: (row) => <Money value={row.redeemedTotal} />,
      align: 'end',
    },
    {
      key: 'expires',
      header: t('web.gift_cards_col_expires'),
      render: (row) => formatTimestamp(row.expiresAt),
      wrap: 'tight',
    },
    {
      key: 'state',
      header: t('web.gift_cards_col_state'),
      render: (row) => <Badge tone={STATE_TONE[row.state]}>{t(STATE_LABEL[row.state])}</Badge>,
    },
    {
      key: 'actions',
      header: t('web.gift_cards_col_actions'),
      render: (row) => (
        <div className="btn-group gr-gift-row">
          {mayAudience && row.redeemedCount > 0 && (
            <Button size="sm" onClick={() => setHistory(row)}>
              {t('web.gift_history')}
            </Button>
          )}
          {mayExport && <GiftCardDownloads batch={row} />}
          {mayCreate &&
            mayDisable &&
            enabled &&
            row.state === 'DISABLED' &&
            row.disabledCount > 0 &&
            row.amount.currency === currency &&
            Date.parse(row.expiresAt) > Date.now() && (
              <Button size="sm" onClick={() => setRestoring(row)}>
                {t('web.gift_cards_reactivate')}
              </Button>
            )}
          {mayDisable && row.state === 'ACTIVE' && (
            <Button size="sm" variant="danger" onClick={() => setDisabling(row)}>
              {t('web.gift_cards_disable')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHead
        title={t('web.gift_cards_title')}
        actions={
          <>
            <ListFreshness query={list} />
            {/* Demo parity: the page head's more-menu. Its one item is a plain re-read of the
                list; nothing that creates, exports or redeems moved into it. */}
            <PageMoreMenu
              items={[
                {
                  key: 'reread',
                  label: t('web.nc_reread'),
                  icon: 'refresh' as const,
                  onSelect: () => {
                    void list.refetch();
                  },
                },
              ]}
            />
            {mayCreate ? (
              <Button
                variant="primary"
                icon="plus"
                disabled={!enabled || currency === null}
                onClick={() => setCreating(true)}
              >
                {t('web.gift_cards_new')}
              </Button>
            ) : undefined}
          </>
        }
      />
      {list.data !== undefined && !enabled && (
        <Banner tone="warn">{t('web.gift_cards_feature_off')}</Banner>
      )}
      {created !== null && (
        <Banner tone="ok" title={t('web.gift_cards_created_title')}>
          <p>{t('web.gift_cards_created_hint')}</p>
          {mayExport && <GiftCardDownloads batch={created} />}
        </Banner>
      )}
      <Card className="gr-gifts g3" actions={search.field} title={t('web.gift_cards_list_title')}>
        <StateSwitch
          query={list}
          isEmpty={rows.length === 0 && cursors.length === 0}
          empty={<p className="muted">{t('web.gift_cards_empty')}</p>}
        >
          {search.empty ?? (
            <DataTable
              stack
              caption={t('web.gift_cards_list_title')}
              columns={columns}
              rows={search.matches}
              rowKey={(row) => row.id}
            />
          )}
          {/* `GET /gift-card-batches` pages newest to oldest. */}
          <CursorPager
            order="newest-first"
            shown={search.matches.length}
            hasPrevious={cursors.length > 0}
            hasNext={nextCursor !== null}
            onPrevious={() => setCursors(cursors.slice(0, -1))}
            onNext={() => nextCursor !== null && setCursors([...cursors, nextCursor])}
          />
        </StateSwitch>
      </Card>
      {creating && currency !== null && (
        <CreateDialog
          mayAudience={mayAudience}
          mayPurchases={mayPurchases}
          currency={currency}
          onClose={() => setCreating(false)}
          onCreated={(batch) => {
            setCreating(false);
            setCreated(batch);
            setCursors([]);
          }}
        />
      )}
      {history && <GiftHistory batch={history} close={() => setHistory(null)} />}
      {restoring && <ReactivateDialog batch={restoring} onClose={() => setRestoring(null)} />}
      {disabling !== null && <DisableDialog batch={disabling} onClose={() => setDisabling(null)} />}
    </>
  );
}

/** The face total the operator confirms: amount × count, in minor units, or null when unset. */
function faceTotal(amount: string, count: string): bigint | null {
  if (!/^[1-9][0-9]{0,17}$/u.test(amount) || !/^[1-9][0-9]{0,3}$/u.test(count)) return null;
  return BigInt(amount) * BigInt(count);
}

function GiftHistory({ batch, close }: { batch: GiftCardBatchWire; close: () => void }) {
  const [pages, setPages] = useState<string[]>([]);
  const before = pages.at(-1);
  const result = useQuery({
    queryKey: ['gift-history', batch.id, before],
    queryFn: () => fetchGiftCardHistory(batch.id, before),
    retry: false,
  });
  const next = result.data?.next;
  return (
    <Modal open onClose={close} title={t('web.gift_history') + ' · ' + batch.label}>
      <StateSwitch query={result}>
        {result.data?.entries.map((entry) => (
          <p key={entry.id}>
            <RecordLink
              href={recordHref.customer(entry.customerId)}
              id={entry.customerId}
              code={null}
            />{' '}
            · {formatTimestamp(entry.redeemedAt)}
          </p>
        ))}
        <Button disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>
          {t('web.catalog_art_previous')}
        </Button>
        <Button disabled={!next} onClick={() => next && setPages([...pages, next])}>
          {t('web.catalog_art_next')}
        </Button>
      </StateSwitch>
    </Modal>
  );
}

function CreateDialog({
  currency,
  mayAudience,
  mayPurchases,
  onClose,
  onCreated,
}: {
  currency: CurrencyCode;
  mayAudience: boolean;
  mayPurchases: boolean;
  onClose: () => void;
  onCreated: (batch: GiftCardBatchWire) => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const [restricted, setRestricted] = useState(false);
  const [draft, setDraft] = useState<AudienceDraft>(EMPTY_AUDIENCE);
  const [period, setPeriod] =
    useState<NonNullable<AudienceDefinition['qualifyingSales']>['period']>('ALL');
  const [products, setProducts] = useState('');
  const [categories, setCategories] = useState('');
  const [resellers, setResellers] = useState(false);
  const ids = (text: string) => text.split(/[\s,]+/u).filter(Boolean);
  const audience = {
    ...draft,
    ...(resellers ? { resellersOnly: true } : {}),
    ...(mayPurchases
      ? { qualifyingSales: { period, productIds: ids(products), categoryIds: ids(categories) } }
      : {}),
  };
  const parsed = audienceDefinitionSchema.safeParse(wireAudience(audience));
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [count, setCount] = useState('');
  const [expires, setExpires] = useState('');
  const [limit, setLimit] = useState('');
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const dirty = restricted || label !== '' || amount !== '' || count !== '' || reason !== '';
  useUnsavedChanges(dirty);

  const total = faceTotal(amount, count);
  const countValue = Number(count);
  const typedCount = confirmedCount(typed, countValue);
  const expiresAt = fromLocalInput(expires);
  const limitValue = limit.trim() === '' ? null : Number(limit);
  const limitValid =
    limitValue === null ||
    (Number.isInteger(limitValue) &&
      limitValue >= 1 &&
      limitValue <= GIFT_CARD_PER_CUSTOMER_LIMIT_MAX);
  const ready =
    (!restricted || parsed.success) &&
    label.trim() !== '' &&
    total !== null &&
    countValue <= GIFT_CARD_BATCH_MAX_CODES &&
    expiresAt !== null &&
    limitValid &&
    reason.trim() !== '' &&
    typedCount !== null;

  const create = useMutation({
    mutationFn: () => {
      if (!ready || typedCount === null || total === null || expiresAt === null)
        throw new Error('form');
      const body = {
        label: label.trim(),
        ...(restricted && parsed.success ? { audience: parsed.data } : {}),
        amountMinor: amount,
        currency,
        count: countValue,
        expiresAt,
        perCustomerLimit: limitValue,
        reason: reason.trim(),
        expectedTotalMinor: total.toString(),
        typedCount,
      };
      return createGiftCardBatch({ ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: (response) => {
      submission.settle();
      toast({ tone: 'ok', message: t('web.gift_cards_created_title') });
      void client.invalidateQueries({ queryKey: [QUERY_KEY] });
      onCreated(response.batch);
    },
    onError: (error) => submission.settleOn(error),
  });

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (ready && !create.isPending) create.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t('web.gift_cards_new')}
      size="lg"
      foot={
        <div className="btn-group">
          <Button
            type="submit"
            form="gift-card-create"
            variant="primary"
            disabled={!ready || create.isPending}
          >
            {t('web.gift_cards_create_submit')}
          </Button>
          <Button onClick={onClose}>{t('web.gift_cards_cancel')}</Button>
        </div>
      }
    >
      <form id="gift-card-create" className="stack" onSubmit={onSubmit} autoComplete="off">
        <div className="form-grid">
          <Field label={t('web.gift_cards_label')} htmlFor="gc-label" required>
            <input
              id="gc-label"
              maxLength={GIFT_CARD_LABEL_MAX_LENGTH}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          </Field>
          <Field
            label={t('web.gift_cards_amount')}
            htmlFor="gc-amount"
            hint={t('web.gift_cards_amount_hint')}
            required
          >
            <input
              id="gc-amount"
              inputMode="numeric"
              dir="ltr"
              value={amount}
              onChange={(event) => setAmount(event.target.value.trim())}
            />
          </Field>
          <Field
            label={t('web.gift_cards_count')}
            htmlFor="gc-count"
            hint={t('web.gift_cards_count_hint')}
            required
          >
            <input
              id="gc-count"
              inputMode="numeric"
              dir="ltr"
              value={count}
              onChange={(event) => setCount(event.target.value.trim())}
            />
          </Field>
          <Field
            label={t('web.gift_cards_expires')}
            htmlFor="gc-expires"
            hint={t('web.gift_cards_expires_hint')}
            required
          >
            <DateField id="gc-expires" mode="datetime" value={expires} onChange={setExpires} />
          </Field>
          <Field
            label={t('web.gift_cards_limit')}
            htmlFor="gc-limit"
            hint={t('web.gift_cards_limit_hint')}
          >
            <input
              id="gc-limit"
              inputMode="numeric"
              dir="ltr"
              value={limit}
              onChange={(event) => setLimit(event.target.value.trim())}
            />
          </Field>
          <Field label={t('web.gift_cards_reason')} htmlFor="gc-reason" required>
            <input
              id="gc-reason"
              maxLength={GIFT_CARD_REASON_MAX_LENGTH}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        </div>
        {mayAudience && (
          <>
            <label>
              <input
                type="checkbox"
                checked={restricted}
                onChange={(event) => setRestricted(event.target.checked)}
              />
              {t('web.gift_qualified')}
            </label>
            {restricted && (
              <div className="stack">
                <Banner tone="info">
                  {t(mayPurchases ? 'web.gift_live' : 'web.gift_live_limited')}
                </Banner>
                <label>
                  <input
                    type="checkbox"
                    checked={resellers}
                    onChange={(event) => setResellers(event.target.checked)}
                  />
                  {t('web.gift_active_resellers')}
                </label>
                {mayPurchases && (
                  <>
                    <Field htmlFor="gc-period" label={t('web.gift_period')}>
                      <select
                        id="gc-period"
                        value={period}
                        onChange={(event) => setPeriod(event.target.value as typeof period)}
                      >
                        <option value="ALL">{t('web.gift_no_period')}</option>
                        <option value="TODAY">{t('web.gift_today')}</option>
                        {(['7', '30', '90'] as const).map((days) => (
                          <option key={days} value={days}>
                            {days} {t('web.gift_days')}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field htmlFor="gc-products" label={t('web.gift_products')}>
                      <input
                        dir="ltr"
                        id="gc-products"
                        value={products}
                        onChange={(e) => setProducts(e.target.value)}
                      />
                    </Field>
                    <Field htmlFor="gc-categories" label={t('web.gift_categories')}>
                      <input
                        dir="ltr"
                        id="gc-categories"
                        value={categories}
                        onChange={(e) => setCategories(e.target.value)}
                      />
                    </Field>
                  </>
                )}
                <AudienceBuilder
                  value={audience}
                  mayUsePurchaseFilters={mayPurchases}
                  hidePurchaseHistory={!mayPurchases}
                  onChange={(next) => {
                    const clean = { ...next } as AudienceDraft & {
                      resellersOnly?: boolean;
                      qualifyingSales?: unknown;
                    };
                    delete clean.resellersOnly;
                    delete clean.qualifyingSales;
                    setDraft(clean);
                  }}
                />
                {!parsed.success && <Banner tone="danger">{t('web.gift_bad_audience')}</Banner>}
              </div>
            )}
          </>
        )}
        {total !== null && (
          <Banner tone="warn" title={t('web.gift_cards_total_title')}>
            <p>
              <Num value={countValue} /> × <Money value={{ amountMinor: amount, currency }} /> ={' '}
              <strong>
                <Money value={{ amountMinor: total.toString(), currency }} />
              </strong>
            </p>
            <p className="small">{t('web.gift_cards_total_hint')}</p>
          </Banner>
        )}
        <Field
          label={t('web.gift_cards_type_count')}
          htmlFor="gc-typed"
          hint={t('web.gift_cards_type_count_hint')}
          required
        >
          <input
            id="gc-typed"
            inputMode="numeric"
            dir="ltr"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
        {create.error !== null && (
          <Banner tone="danger">
            {errorText(create.error)}
            <ErrorRef error={create.error} />
          </Banner>
        )}
      </form>
    </Modal>
  );
}

/** Disable: the counted dry run first, then a confirmation bound to that count. */
function ReactivateDialog({ batch, onClose }: { batch: GiftCardBatchWire; onClose: () => void }) {
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const typedCount = confirmedCount(typed, batch.disabledCount);
  const restore = useMutation({
    mutationFn: () => {
      if (typedCount === null || !batch.disabledAt) throw new Error('Missing disable stamp');
      const body = {
        reason: reason.trim(),
        disabledAt: batch.disabledAt,
        expectedUnredeemed: batch.disabledCount,
        typedCount,
        confirmed: true as const,
      };
      return reactivateGiftCardBatch(batch.id, {
        ...body,
        idempotencyKey: submission.current(body),
      });
    },
    onSuccess: () => {
      submission.settle();
      void client.invalidateQueries({ queryKey: [QUERY_KEY] });
      onClose();
    },
    onError: (error) => {
      submission.settleOn(error);
      void client.invalidateQueries({ queryKey: [QUERY_KEY] });
    },
  });
  return (
    <Modal
      open
      danger
      title={t('web.gift_cards_reactivate')}
      onClose={onClose}
      foot={
        <div className="btn-group">
          <Button
            disabled={restore.isPending || typedCount === null || !reason.trim()}
            onClick={() => restore.mutate()}
          >
            {t('web.gift_cards_reactivate')}
          </Button>
          <Button onClick={onClose}>{t('web.gift_cards_cancel')}</Button>
        </div>
      }
    >
      <div className="stack">
        <strong>{batch.label}</strong>
        <p>
          {t('web.gift_cards_reactivate_hint')} <Num value={batch.disabledCount} />
        </p>
        <Field label={t('web.gift_cards_type_count')} htmlFor="gc-resume-count" required>
          <input
            id="gc-resume-count"
            inputMode="numeric"
            value={typed}
            onChange={(event) => setTyped(latinDigits(event.target.value))}
          />
        </Field>
        <Field label={t('web.gift_cards_reason')} htmlFor="gc-resume-reason" required>
          <input
            id="gc-resume-reason"
            maxLength={GIFT_CARD_REASON_MAX_LENGTH}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {restore.error && (
          <Banner tone="danger">
            {errorText(restore.error)}
            <ErrorRef error={restore.error} />
          </Banner>
        )}
      </div>
    </Modal>
  );
}

function DisableDialog({ batch, onClose }: { batch: GiftCardBatchWire; onClose: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const submission = useSubmissionKey();
  const [reason, setReason] = useState('');
  const preview = useQuery({
    queryKey: ['gift-card-disable-preview', batch.id],
    queryFn: () => fetchGiftCardDisablePreview(batch.id),
  });
  const disable = useMutation({
    mutationFn: () => {
      if (preview.data === undefined) throw new Error('preview');
      const body = {
        reason: reason.trim(),
        expectedUnredeemed: preview.data.unredeemedCount,
        confirmed: true as const,
      };
      return disableGiftCardBatch(batch.id, { ...body, idempotencyKey: submission.current(body) });
    },
    onSuccess: (response) => {
      submission.settle();
      toast({
        tone: 'ok',
        message: response.changed
          ? t('web.gift_cards_disabled_done')
          : t('web.gift_cards_disabled_already'),
      });
      void client.invalidateQueries({ queryKey: [QUERY_KEY] });
      onClose();
    },
    onError: (error) => {
      submission.settleOn(error);
      void preview.refetch();
    },
  });
  return (
    <Modal
      open
      danger
      onClose={onClose}
      title={t('web.gift_cards_disable_title')}
      foot={
        <div className="btn-group">
          <Button
            variant="danger-solid"
            disabled={preview.data === undefined || reason.trim() === '' || disable.isPending}
            onClick={() => disable.mutate()}
          >
            {t('web.gift_cards_disable')}
          </Button>
          <Button onClick={onClose}>{t('web.gift_cards_cancel')}</Button>
        </div>
      }
    >
      <StateSwitch query={preview}>
        <div className="stack">
          <p>
            {t('web.gift_cards_disable_count')}{' '}
            <strong>
              {preview.data === undefined ? '—' : <Num value={preview.data.unredeemedCount} />}
            </strong>
          </p>
          <p className="muted small">{t('web.gift_cards_disable_hint')}</p>
          <Field label={t('web.gift_cards_reason')} htmlFor="gc-disable-reason" required>
            <input
              id="gc-disable-reason"
              maxLength={GIFT_CARD_REASON_MAX_LENGTH}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {disable.error !== null && (
            <Banner tone="danger">
              {errorText(disable.error)}
              <ErrorRef error={disable.error} />
            </Banner>
          )}
        </div>
      </StateSwitch>
    </Modal>
  );
}
