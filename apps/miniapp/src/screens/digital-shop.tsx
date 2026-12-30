import '../styles/digital-shop.css';
import digitalBox from '../assets/digital-box.webp';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  DIGITAL_SHOP_ROUTES,
  MINIAPP_RECEIPT_IMAGE_TYPES,
  MINIAPP_RECEIPT_MAX_BYTES,
  digitalOrderConfirmationSchema,
  digitalShopCatalogSchema,
  digitalShopDeliverySchema,
  digitalShopDoneSchema,
  digitalShopMethodsSchema,
  digitalShopOrderDetailSchema,
  digitalShopOrderListSchema,
  digitalShopPayResponseSchema,
  digitalShopProductSchema,
  digitalShopRevealSchema,
  digitalWarrantyAskedSchema,
  miniAppStarsInvoiceSchema,
  type DigitalFormField,
  type DigitalPaymentMethod,
  type DigitalShopCatalog,
  type DigitalShopOrder,
  type DigitalShopOrderDetail,
  type DigitalShopPrice,
  type DigitalShopVariant,
  type DigitalWarrantyReason,
} from '@nexa/contracts';
import { newKey } from '../api.js';
import { useApp } from '../app.js';
import { dateTime, money } from '../format.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { base64Of } from '../receipt-file.js';
import { ShopSwitch } from './shop-switch.js';
import { DesignImage } from './design-image.js';
import { openExternal, openStarsInvoice, openTelegram } from '../telegram.js';
import {
  Button,
  Card,
  Loading,
  Ltr,
  Row,
  errorText,
  useLoad,
  useReloadWhenVisible,
  appendPage,
  CopyButton,
} from '../ui.js';

/**
 * فروشگاه دیجیتال: the same screens in the Mini App and at the shop's web address. What differs —
 * the price's unit and the ways to pay — is what the server answers for this session.
 */

const priceText = (price: DigitalShopPrice) =>
  price.kind === 'STARS' ? t('miniapp.digital_stars', { count: price.stars }) : money(price.money);

const METHOD: Readonly<Record<DigitalPaymentMethod, MiniAppKey>> = {
  MANUAL_TRANSFER: 'miniapp.digital_method_card',
  TONPAYS: 'miniapp.digital_method_tonpays',
  TELEGRAM_STARS: 'miniapp.digital_method_stars',
  TONPAYS_TELEGRAM: 'miniapp.digital_method_card',
  TONPAYS_V2: 'miniapp.digital_method_tonpays',
  NOWPAYMENTS: 'miniapp.digital_method_crypto',
  CENTRALPAY: 'miniapp.digital_method_centralpay',
  TETRAPAY: 'miniapp.digital_method_tetrapay',
  RIALIT: 'miniapp.digital_method_rialit',
  CUSTOM: 'miniapp.digital_method_online',
  WALLET: 'miniapp.digital_method_wallet',
};

export function orderStateKey(order: DigitalShopOrder): MiniAppKey {
  if (order.refunded) return 'miniapp.digital_state_refunded';
  switch (order.fulfillment) {
    case 'DELIVERED':
      return 'miniapp.digital_state_delivered';
    case 'PARTIALLY_DELIVERED':
      return 'miniapp.digital_state_partial';
    case 'AWAITING_DELIVERY':
      return 'miniapp.digital_state_preparing';
    case 'REFUND_REQUESTED':
      return 'miniapp.digital_state_refunding';
    case null:
      break;
  }
  switch (order.state) {
    case 'AWAITING_PAYMENT':
      return 'miniapp.digital_state_awaiting';
    case 'EXPIRED':
      return 'miniapp.digital_state_expired';
    case 'PAID':
      return 'miniapp.digital_state_paid';
    default:
      return 'miniapp.digital_state_cancelled';
  }
}

export function DigitalShop() {
  const { api, me, navigate, outside } = useApp();
  const design = me?.appearance?.design.digital;
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<Readonly<DigitalShopCatalog['products']>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const { loaded, reload } = useLoad(
    () => {
      const query = new URLSearchParams();
      if (q !== '') query.set('q', q);
      if (categoryId !== null) query.set('categoryId', categoryId);
      if (cursor !== null) query.set('cursor', cursor);
      return api.get(DIGITAL_SHOP_ROUTES.catalog, {}, digitalShopCatalogSchema, query.toString());
    },
    [api, q, categoryId, cursor],
    true,
  );
  const restart = () => {
    setEarlier([]);
    setCursor(null);
  };
  return (
    <main className="page ds-page">
      <div className="section-head ds-heading">
        <h1 className="title">{design?.title || t('miniapp.digital_title')}</h1>
        <button type="button" className="link" onClick={() => navigate({ name: 'digital-orders' })}>
          {t('miniapp.digital_orders')}
        </button>
      </div>
      <ShopSwitch current="digital" />
      <div className="ds-banner">
        <DesignImage
          slot="digital-store"
          fallbackSlot="digital"
          fallback={digitalBox}
          width={420}
          height={180}
        />
      </div>
      {design?.text && <p className="shop-description">{design.text}</p>}
      <form
        className="inline-form ds-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          restart();
          setQ(typed.trim());
        }}
      >
        <label className="field">
          <span>{t('miniapp.digital_search')}</span>
          <input
            type="search"
            placeholder={t('miniapp.digital_search')}
            value={typed}
            maxLength={80}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <Button type="submit" small>
          {t('miniapp.digital_search_go')}
        </Button>
      </form>
      <Loading loaded={loaded} reload={reload}>
        {(page) => {
          if (!page.open) return <p className="muted">{t('miniapp.digital_closed')}</p>;
          const shown = appendPage(earlier, page.products);
          const level = page.categories.filter(({ parentId }) => parentId === categoryId);
          const current = page.categories.find(({ id }) => id === categoryId);
          return (
            <section className="section ds-catalog">
              {(level.length > 0 || current !== undefined) && (
                <div className="chips ds-categories">
                  {current !== undefined && (
                    <button
                      type="button"
                      className="chip chip-on"
                      onClick={() => {
                        restart();
                        setCategoryId(current.parentId);
                      }}
                    >
                      {t('miniapp.digital_category_out', { title: current.title })}
                    </button>
                  )}
                  {level.map(({ id, title }) => (
                    <button
                      key={id}
                      type="button"
                      className="chip"
                      onClick={() => {
                        restart();
                        setCategoryId(id);
                      }}
                    >
                      {title}
                    </button>
                  ))}
                </div>
              )}
              {shown.length === 0 && (
                <p className="muted">
                  {t(q === '' ? 'miniapp.digital_empty' : 'miniapp.digital_none_found')}
                </p>
              )}
              <div className="ds-products">
                {shown.map((product) => {
                  const category = page.categories.find(({ id }) => id === product.categoryId);
                  return (
                    <article key={product.id} className="ds-product">
                      {product.artwork !== null && (
                        <div className="ds-product-art" aria-hidden="true">
                          <DesignImage
                            slot="digital"
                            artwork={product.artwork}
                            fallback={digitalBox}
                            width={120}
                            height={120}
                          />
                        </div>
                      )}
                      <div className="ds-product-body">
                        {category !== undefined && (
                          <small className="muted">{category.title}</small>
                        )}
                        <strong className="ds-product-title">{product.title}</strong>
                        {!product.available && (
                          <span className="ds-availability">{t('miniapp.digital_sold_out')}</span>
                        )}
                        <strong className="price">{priceText(product.fromPrice)}</strong>
                        <Button
                          primary
                          small
                          onClick={() =>
                            navigate({ name: 'digital-product', productId: product.id })
                          }
                        >
                          {t('miniapp.digital_view')}
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
              {page.nextCursor !== null && (
                <Button
                  onClick={() => {
                    setEarlier(shown);
                    setCursor(page.nextCursor);
                  }}
                >
                  {t('miniapp.store_more')}
                </Button>
              )}
            </section>
          );
        }}
      </Loading>
      {outside && <p className="muted">{t('miniapp.digital_web_note')}</p>}
    </main>
  );
}

type Answer = string | number | boolean;

/** Whether a field is asked now: one that hangs on another's answer waits for it. */
export function fieldApplies(
  field: DigitalFormField,
  answers: Readonly<Record<string, Answer>>,
): boolean {
  return (
    field.requiresWhen === null || answers[field.requiresWhen.key] === field.requiresWhen.equals
  );
}

export function DigitalProduct({ productId }: { productId: string }) {
  const { api, replace } = useApp();
  const { loaded, reload } = useLoad(
    () =>
      api.get(DIGITAL_SHOP_ROUTES.product, { productId }, digitalShopProductSchema, 'compare=1'),
    [api, productId],
  );
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <main className="page ds-detail">
      <Loading loaded={loaded} reload={reload}>
        {(product) => {
          const variant =
            product.variants.find(({ id }) => id === picked) ??
            product.variants.find(({ available }) => available) ??
            product.variants[0];
          return (
            <>
              {product.artwork !== null && (
                <div className="ds-detail-art" aria-hidden="true">
                  <DesignImage
                    slot="digital"
                    artwork={
                      variant?.imageDigest
                        ? [variant.imageDigest, ...(product.artwork ?? [])]
                        : product.artwork
                    }
                    fallback={digitalBox}
                    width={120}
                    height={120}
                  />
                </div>
              )}
              <div className="ds-detail-intro">
                <h1 className="title">{product.title}</h1>
                {product.description !== null && <p className="prose">{product.description}</p>}
              </div>
              {product.variants.length > 1 && (
                <div
                  className="ds-variants"
                  role="radiogroup"
                  aria-label={t('miniapp.digital_variant')}
                >
                  {product.variants.map((one) => (
                    <button
                      key={one.id}
                      type="button"
                      role="radio"
                      aria-checked={one.id === variant?.id}
                      className={one.id === variant?.id ? 'ds-variant ds-variant-on' : 'ds-variant'}
                      onClick={() => setPicked(one.id)}
                    >
                      <strong>{one.title}</strong>
                      <span>
                        {one.available ? priceText(one.price) : t('miniapp.digital_sold_out')}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {variant !== undefined && (
                <Order
                  key={variant.id}
                  variant={variant}
                  onPlaced={(orderId) => replace({ name: 'digital-order', orderId })}
                />
              )}
            </>
          );
        }}
      </Loading>
    </main>
  );
}

function Order({
  variant,
  onPlaced,
}: {
  variant: DigitalShopVariant;
  onPlaced: (orderId: string) => void;
}) {
  const { api } = useApp();
  const [quantity, setQuantity] = useState(variant.minQuantity);
  const [answers, setAnswers] = useState<Readonly<Record<string, Answer>>>({});
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per press: an unanswered request repeated is the same order.
  const [key, setKey] = useState(newKey);
  const asked = (variant.form?.fields ?? []).filter((field) => fieldApplies(field, answers));
  // The quantity is asked once, above; a form that names it gets the same number.
  const fields = asked.filter(({ kind }) => kind !== 'QUANTITY');
  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      const inputs = Object.fromEntries(
        asked.flatMap(({ key: name, kind }) => {
          const given = kind === 'QUANTITY' ? quantity : answers[name];
          const value = typeof given === 'string' ? given.trim() : given;
          return value === undefined || value === '' ? [] : [[name, value]];
        }),
      );
      const { orderId } = await api.post(
        DIGITAL_SHOP_ROUTES.confirm,
        {},
        digitalOrderConfirmationSchema,
        {
          variantId: variant.id,
          expectedRevision: variant.revision,
          quantity,
          expectedForm:
            variant.form === null ? null : { id: variant.form.id, version: variant.form.version },
          termsTextHash: variant.termsTextHash,
          inputs,
        },
        key,
      );
      onPlaced(orderId);
    } catch (failure) {
      setError(errorText(failure));
      setKey(newKey());
    } finally {
      setBusy(false);
    }
  };
  const set = (name: string, value: Answer) => setAnswers((now) => ({ ...now, [name]: value }));
  return (
    <form
      className="section"
      onSubmit={(event) => {
        event.preventDefault();
        void place();
      }}
    >
      <Card className="ds-facts">
        <Row
          label={t('miniapp.digital_price')}
          value={
            <>
              <strong>{priceText(variant.price)}</strong>
              {variant.retailComparison &&
                variant.price.kind === 'MONEY' &&
                BigInt(variant.retailComparison.amountMinor) >
                  BigInt(variant.price.money.amountMinor) && (
                  <small>
                    {t('miniapp.digital_retail_comparison')}{' '}
                    <s>{money(variant.retailComparison)}</s> · {t('miniapp.digital_price_saving')}{' '}
                    {money({
                      ...variant.retailComparison,
                      amountMinor: (
                        BigInt(variant.retailComparison.amountMinor) -
                        BigInt(variant.price.money.amountMinor)
                      ).toString(),
                    })}
                  </small>
                )}
            </>
          }
        />
        {variant.region !== null && (
          <Row label={t('miniapp.digital_region')} value={variant.region} />
        )}
        {variant.denomination !== null && (
          <Row label={t('miniapp.digital_denomination')} value={variant.denomination} />
        )}
        {variant.durationDays !== null && (
          <Row
            label={t('miniapp.digital_duration')}
            value={t('miniapp.digital_days', { days: variant.durationDays })}
          />
        )}
        {variant.warrantyDays !== null && (
          <Row
            label={t('miniapp.digital_warranty')}
            value={t('miniapp.digital_days', { days: variant.warrantyDays })}
          />
        )}
        <p className="muted">
          {t(variant.instant ? 'miniapp.digital_instant' : 'miniapp.digital_by_hand')}
        </p>
      </Card>
      {!variant.available ? (
        <p className="muted">{t('miniapp.digital_sold_out')}</p>
      ) : (
        <Card>
          {variant.maxQuantity > variant.minQuantity && (
            <label className="field">
              <span>{t('miniapp.digital_quantity')}</span>
              <input
                type="number"
                dir="ltr"
                required
                min={variant.minQuantity}
                max={variant.maxQuantity}
                value={quantity}
                onChange={(event) => setQuantity(event.target.valueAsNumber || variant.minQuantity)}
              />
            </label>
          )}
          {fields.map((field) => (
            <Field key={field.key} field={field} value={answers[field.key]} onChange={set} />
          ))}
          <p className="prose">{variant.terms}</p>
          <label className="row row-check">
            <input
              type="checkbox"
              required
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            <span className="row-value">{t('miniapp.digital_accept_terms')}</span>
          </label>
          {error !== null && <p className="error">{error}</p>}
          <Button type="submit" primary disabled={busy || !accepted}>
            {t('miniapp.digital_place')}
          </Button>
        </Card>
      )}
    </form>
  );
}

function Field({
  field,
  value,
  onChange,
}: {
  field: DigitalFormField;
  value: Answer | undefined;
  onChange: (key: string, value: Answer) => void;
}) {
  const text = typeof value === 'string' || typeof value === 'number' ? value : '';
  if (field.kind === 'ACKNOWLEDGMENT') {
    return (
      <label className="row row-check">
        <input
          type="checkbox"
          required={field.required}
          checked={value === true}
          onChange={(event) => onChange(field.key, event.target.checked)}
        />
        <span className="row-value">{field.titleFa}</span>
      </label>
    );
  }
  const common = {
    required: field.required,
    value: text,
    'aria-describedby': field.helpFa === null ? undefined : `help-${field.key}`,
  };
  return (
    <label className="field">
      <span>{field.titleFa}</span>
      {field.options.length > 0 ? (
        <select {...common} onChange={(event) => onChange(field.key, event.target.value)}>
          <option value="">{t('miniapp.digital_choose')}</option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.titleFa}
            </option>
          ))}
        </select>
      ) : field.kind === 'LONG_TEXT' ? (
        <textarea
          {...common}
          maxLength={1000}
          onChange={(event) => onChange(field.key, event.target.value)}
        />
      ) : (
        <input
          {...common}
          type={field.kind === 'NUMBER' ? 'number' : field.kind === 'EMAIL' ? 'email' : 'text'}
          dir={field.kind === 'SHORT_TEXT' ? 'auto' : 'ltr'}
          maxLength={200}
          onChange={(event) =>
            onChange(
              field.key,
              field.kind === 'NUMBER' && event.target.value !== ''
                ? event.target.valueAsNumber
                : event.target.value,
            )
          }
        />
      )}
      {field.helpFa !== null && (
        <small className="muted" id={`help-${field.key}`}>
          {field.helpFa}
        </small>
      )}
    </label>
  );
}

export function DigitalOrders() {
  const { api, navigate } = useApp();
  const [earlier, setEarlier] = useState<readonly DigitalShopOrder[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const { loaded, reload } = useLoad(
    () =>
      api.get(
        DIGITAL_SHOP_ROUTES.orders,
        {},
        digitalShopOrderListSchema,
        cursor === null ? undefined : new URLSearchParams({ cursor }).toString(),
      ),
    [api, cursor],
    true,
  );
  return (
    <main className="page ds-orders">
      <h1 className="title">{t('miniapp.digital_orders')}</h1>
      <Loading loaded={loaded} reload={reload}>
        {(page) => {
          const shown = appendPage(earlier, page.items);
          return (
            <section className="section">
              {shown.length === 0 && <p className="muted">{t('miniapp.digital_no_orders')}</p>}
              {shown.map((order) => (
                <Card key={order.id} className="ds-order-card">
                  <div className="ds-order-header">
                    {order.artwork !== null && (
                      <div className="ds-order-art" aria-hidden="true">
                        <DesignImage
                          slot="digital"
                          fallback={digitalBox}
                          width={56}
                          height={56}
                          artwork={order.artwork}
                        />
                      </div>
                    )}
                    <div className="ds-order-name">
                      <strong>{order.productTitle}</strong>
                      <small className="muted">{order.variantTitle}</small>
                    </div>
                    <span className="badge">{t(orderStateKey(order))}</span>
                  </div>
                  <div className="ds-order-footer">
                    <span className="muted">{dateTime(order.createdAt)}</span>
                    <strong>{priceText(order.price)}</strong>
                    <Button
                      small
                      onClick={() => navigate({ name: 'digital-order', orderId: order.id })}
                    >
                      {t('miniapp.digital_view')}
                    </Button>
                  </div>
                </Card>
              ))}
              {page.nextCursor !== null && (
                <Button
                  onClick={() => {
                    setEarlier(shown);
                    setCursor(page.nextCursor);
                  }}
                >
                  {t('miniapp.store_more')}
                </Button>
              )}
            </section>
          );
        }}
      </Loading>
    </main>
  );
}

export function DigitalOrder({ orderId }: { orderId: string }) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(
    () =>
      api.get(
        DIGITAL_SHOP_ROUTES.order,
        { orderId },
        digitalShopOrderDetailSchema,
        'reviewStatus=1',
      ),
    [api, orderId],
  );
  useReloadWhenVisible(reload);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void work()
      .then(reload, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <main className="page ds-order-detail">
      <Loading loaded={loaded} reload={reload}>
        {(detail) => {
          const { order } = detail;
          const waiting = order.state === 'AWAITING_PAYMENT';
          return (
            <>
              <div className="ds-detail-intro">
                {order.artwork != null && (
                  <div className="ds-order-art">
                    <DesignImage
                      slot="digital"
                      fallback={digitalBox}
                      width={56}
                      height={56}
                      artwork={order.artwork}
                    />
                  </div>
                )}
                <h1 className="title">{order.productTitle}</h1>
              </div>
              <Card className="ds-order-summary">
                <Row
                  label={t('miniapp.digital_status')}
                  value={<span className="badge">{t(orderStateKey(order))}</span>}
                />
                {order.code !== null && (
                  <Row label={t('miniapp.digital_code')} value={<Ltr>{order.code}</Ltr>} />
                )}
                <Row label={t('miniapp.digital_variant')} value={order.variantTitle} />
                <Row label={t('miniapp.digital_quantity')} value={order.quantity} />
                <Row label={t('miniapp.digital_total')} value={priceText(order.price)} />
                {waiting && order.expiresAt !== null && (
                  <p className="muted">
                    {t('miniapp.digital_deadline', { at: dateTime(order.expiresAt) })}
                  </p>
                )}
              </Card>
              {error !== null && <p className="error">{error}</p>}
              {waiting && <Pay detail={detail} busy={busy} act={act} reload={reload} />}
              {order.fulfillment === 'AWAITING_DELIVERY' && (
                <p className="muted">{t('miniapp.digital_preparing_note')}</p>
              )}
              <Delivery detail={detail} />
              {detail.refundRequest !== null && (
                <Card>
                  <Row
                    label={t('miniapp.digital_refund_request')}
                    value={t(
                      detail.refundRequest.state === 'REQUESTED'
                        ? 'miniapp.digital_refund_waiting'
                        : detail.refundRequest.state === 'ACCEPTED'
                          ? 'miniapp.digital_refund_accepted'
                          : 'miniapp.digital_refund_declined',
                    )}
                  />
                  {detail.refundRequest.decisionNote !== null && (
                    <p className="muted">{detail.refundRequest.decisionNote}</p>
                  )}
                </Card>
              )}
              {detail.subscription?.endsAt != null && (
                <p className="muted">
                  {t('miniapp.digital_subscription_until', {
                    at: dateTime(detail.subscription.endsAt),
                  })}
                </p>
              )}
              {detail.warrantyUntil != null && (
                <p className="muted">
                  {t('miniapp.digital_warranty_until', { at: dateTime(detail.warrantyUntil) })}
                </p>
              )}
              {detail.terms !== '' && (
                <Card>
                  <details>
                    <summary>{t('miniapp.digital_terms_at_purchase')}</summary>
                    <p className="prose">{detail.terms}</p>
                  </details>
                </Card>
              )}
              {detail.mayRequestRefund && <AskRefund orderId={order.id} busy={busy} act={act} />}
              {detail.mayClaimWarranty === true && <WarrantyRequest orderId={order.id} />}
              <OrderSupport />
            </>
          );
        }}
      </Loading>
    </main>
  );
}

const WARRANTY_REASONS: readonly { value: DigitalWarrantyReason; label: MiniAppKey }[] = [
  { value: 'broken', label: 'miniapp.digital_warranty_broken' },
  { value: 'stopped', label: 'miniapp.digital_warranty_stopped' },
  { value: 'other', label: 'miniapp.digital_warranty_other' },
];

/** A warranty request uses the customer's real order and creates or returns its open ticket. */
function WarrantyRequest({ orderId }: { orderId: string }) {
  const { api, navigate, outside } = useApp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<DigitalWarrantyReason | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (reason === '' || busy) return;
    const trimmed = note.trim();
    const fingerprint = JSON.stringify([orderId, reason, trimmed]);
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, key: newKey() };
    const key = request.current.key;
    setBusy(true);
    setError(null);
    try {
      const answer = await api.post(
        DIGITAL_SHOP_ROUTES.warranty,
        { orderId },
        digitalWarrantyAskedSchema,
        { reason, ...(trimmed === '' ? {} : { note: trimmed }), idempotencyKey: key },
        key,
      );
      if (outside) setSent(true);
      else navigate({ name: 'ticket', ticketId: answer.ticketId });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (sent) return <p role="status">{t('miniapp.digital_warranty_sent')}</p>;
  if (!open)
    return <Button onClick={() => setOpen(true)}>{t('miniapp.digital_warranty_claim')}</Button>;
  return (
    <Card>
      <form className="section" onSubmit={(event) => void submit(event)}>
        <label className="field">
          <span>{t('miniapp.digital_warranty_reason')}</span>
          <select
            value={reason}
            required
            disabled={busy}
            onChange={(event) => setReason(event.target.value as DigitalWarrantyReason | '')}
          >
            <option value="">{t('miniapp.digital_choose')}</option>
            {WARRANTY_REASONS.map((one) => (
              <option key={one.value} value={one.value}>
                {t(one.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('miniapp.digital_warranty_note')}</span>
          <textarea
            value={note}
            maxLength={1000}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        {error !== null && <p className="error">{error}</p>}
        <Button type="submit" primary disabled={busy || reason === ''}>
          {t('miniapp.digital_warranty_send')}
        </Button>
      </form>
    </Card>
  );
}

/** Help with an order: the app's own support inside Telegram, the bot from the shop's web address. */
function OrderSupport() {
  const { me, outside, navigate } = useApp();
  const { botLink } = me;
  if (outside && botLink === null) return null;
  return (
    <Button
      onClick={() =>
        outside && botLink !== null ? openTelegram(botLink) : navigate({ name: 'support' })
      }
    >
      {t('miniapp.service_support')}
    </Button>
  );
}

function Pay({
  detail,
  busy,
  act,
  reload,
}: {
  detail: DigitalShopOrderDetail;
  busy: boolean;
  act: (work: () => Promise<unknown>) => void;
  reload: () => void;
}) {
  const { api } = useApp();
  const { order, payment } = detail;
  const orderId = order.id;
  const live = payment !== null && ['PENDING', 'UNKNOWN'].includes(payment.state) ? payment : null;
  const [failed, setFailed] = useState<string | null>(null);

  const openStars = async () => {
    const { invoiceLink } = await api.post(
      DIGITAL_SHOP_ROUTES.starsInvoice,
      { orderId },
      miniAppStarsInvoiceSchema,
    );
    if ((await openStarsInvoice(invoiceLink)) === 'unsupported') {
      setFailed(t('miniapp.digital_stars_in_chat'));
    }
  };
  const upload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    setFailed(null);
    if (file.size > MINIAPP_RECEIPT_MAX_BYTES) {
      setFailed(t('miniapp.card_receipt_refused_TOO_LARGE'));
      return;
    }
    act(async () =>
      api.post(DIGITAL_SHOP_ROUTES.receipt, { orderId }, digitalShopDoneSchema, {
        mimeType: file.type,
        imageBase64: await base64Of(file),
      }),
    );
  };
  const cancel = (
    <Button
      small
      disabled={busy}
      onClick={() =>
        act(() => api.post(DIGITAL_SHOP_ROUTES.cancel, { orderId }, digitalShopDoneSchema))
      }
    >
      {t('miniapp.digital_cancel')}
    </Button>
  );

  const review =
    live?.underReview === true || live?.state === 'UNKNOWN' || live?.receiptFiled === true;
  if (!review && live?.method === 'TELEGRAM_STARS') {
    return (
      <Card>
        {live.gateway?.inAppInvoice === true ? (
          <Button primary disabled={busy} onClick={() => act(openStars)}>
            {t('miniapp.digital_pay_stars')}
          </Button>
        ) : (
          <p>{t('miniapp.digital_stars_in_chat')}</p>
        )}
        {failed !== null && <p className="muted">{failed}</p>}
        {cancel}
      </Card>
    );
  }
  return (
    <>
      {live !== null && (
        <Card>
          <Row label={t('miniapp.digital_method')} value={t(METHOD[live.method])} />
          {review ? (
            <p>{t('miniapp.digital_under_review')}</p>
          ) : live.transfer !== null ? (
            <>
              <Row
                label={t('miniapp.card_amount')}
                value={
                  live.transfer.amountRial === null
                    ? money(live.transfer.amount)
                    : t('miniapp.card_amount_rial', { amount: live.transfer.amountRial })
                }
              />
              {live.transfer.destination !== null && (
                <>
                  <Row
                    label={t('miniapp.card_number')}
                    value={<Ltr>{live.transfer.destination.cardNumber}</Ltr>}
                  />
                  {live.transfer.destination.holderName !== null && (
                    <p className="muted">
                      {t('miniapp.card_holder', { holder: live.transfer.destination.holderName })}
                    </p>
                  )}
                </>
              )}
              <Row
                label={t('miniapp.card_reference')}
                value={<Ltr>{live.transfer.reference}</Ltr>}
              />
              <label className={busy ? 'btn btn-primary btn-busy' : 'btn btn-primary'}>
                {busy ? t('miniapp.card_receipt_sending') : t('miniapp.card_receipt_pick')}
                <input
                  className="visually-hidden"
                  type="file"
                  accept={MINIAPP_RECEIPT_IMAGE_TYPES.join(',')}
                  disabled={busy}
                  onChange={upload}
                />
              </label>
            </>
          ) : live.gateway?.payUrl != null ? (
            <PayLink url={live.gateway.payUrl} />
          ) : (
            <p className="muted">{t('miniapp.digital_invoice_preparing')}</p>
          )}
          {failed !== null && <p className="error">{failed}</p>}
          {live.gateway !== null && (
            <Button
              small
              disabled={busy}
              onClick={() =>
                act(() => api.post(DIGITAL_SHOP_ROUTES.check, { orderId }, digitalShopDoneSchema))
              }
            >
              {t('miniapp.digital_check')}
            </Button>
          )}
          <Button small onClick={reload}>
            {t('miniapp.digital_refresh')}
          </Button>
        </Card>
      )}
      {order.channel === 'EXTERNAL_WEB' && !review && (
        <Methods orderId={orderId} current={live?.method ?? null} busy={busy} act={act} />
      )}
      {!review && cancel}
    </>
  );
}

function PayLink({ url }: { url: string }) {
  return (
    <Button primary onClick={() => openExternal(url)}>
      {t('miniapp.digital_open_gateway')}
    </Button>
  );
}

function Methods({
  orderId,
  current,
  busy,
  act,
}: {
  orderId: string;
  current: DigitalPaymentMethod | null;
  busy: boolean;
  act: (work: () => Promise<unknown>) => void;
}) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(DIGITAL_SHOP_ROUTES.methods, { orderId }, digitalShopMethodsSchema),
    [api, orderId],
  );
  return (
    <Loading loaded={loaded} reload={reload}>
      {({ items }) => {
        const others = items.filter(({ method }) => method !== current);
        return others.length === 0 ? null : (
          <section className="section">
            <h2>
              {t(
                current === null ? 'miniapp.digital_choose_method' : 'miniapp.digital_other_method',
              )}
            </h2>
            {others.map(({ method, displayName, instructions, feeBasisPoints }) => (
              <Card key={method}>
                <Button
                  primary={current === null}
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      api.post(DIGITAL_SHOP_ROUTES.pay, { orderId }, digitalShopPayResponseSchema, {
                        method,
                      }),
                    )
                  }
                >
                  {displayName ?? t(METHOD[method])}
                </Button>
                {feeBasisPoints > 0 && (
                  <p className="muted">
                    {t('miniapp.digital_fee', { percent: String(feeBasisPoints / 100) })}
                  </p>
                )}
                {instructions !== null && <p className="muted">{instructions}</p>}
              </Card>
            ))}
          </section>
        );
      }}
    </Loading>
  );
}

function Delivery({ detail }: { detail: DigitalShopOrderDetail }) {
  const { api } = useApp();
  const { order, codes, handDelivered } = detail;
  const [shown, setShown] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);
  if (codes.length === 0 && !handDelivered) return null;
  const reveal = (name: string, read: () => Promise<string>) => {
    setError(null);
    read().then(
      (text) => setShown((now) => ({ ...now, [name]: text })),
      (failure: unknown) => setError(errorText(failure)),
    );
  };
  const items = [
    ...codes.map(({ allocationId }, index) => ({
      name: allocationId,
      label: t('miniapp.digital_item', { number: index + 1 }),
      read: async () =>
        (
          await api.post(
            DIGITAL_SHOP_ROUTES.revealCode,
            { orderId: order.id, allocationId },
            digitalShopRevealSchema,
          )
        ).code,
    })),
    ...(handDelivered
      ? [
          {
            name: 'delivery',
            label: t('miniapp.digital_delivery'),
            read: async () =>
              (
                await api.post(
                  DIGITAL_SHOP_ROUTES.revealDelivery,
                  { orderId: order.id },
                  digitalShopDeliverySchema,
                )
              ).text,
          },
        ]
      : []),
  ];
  return (
    <Card>
      <h2>{t('miniapp.digital_delivered_title')}</h2>
      {items.map(({ name, label, read }) => {
        const text = shown[name];
        return (
          <div key={name} className="section">
            {text === undefined ? (
              <Button small onClick={() => reveal(name, read)}>
                {t('miniapp.digital_show', { label })}
              </Button>
            ) : (
              <>
                <p className="secret prose" dir="auto">
                  {text}
                </p>
                <CopyButton small value={text} label={t('miniapp.card_copy')} />
              </>
            )}
          </div>
        );
      })}
      <p className="muted">{t('miniapp.digital_keep_private')}</p>
      {error !== null && <p className="error">{error}</p>}
    </Card>
  );
}

function AskRefund({
  orderId,
  busy,
  act,
}: {
  orderId: string;
  busy: boolean;
  act: (work: () => Promise<unknown>) => void;
}) {
  const { api } = useApp();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) {
    return (
      <Button small onClick={() => setOpen(true)}>
        {t('miniapp.digital_refund_ask')}
      </Button>
    );
  }
  return (
    <form
      className="section"
      onSubmit={(event) => {
        event.preventDefault();
        act(() =>
          api.post(DIGITAL_SHOP_ROUTES.refund, { orderId }, digitalShopDoneSchema, {
            reason: reason.trim(),
          }),
        );
      }}
    >
      <label className="field">
        <span>{t('miniapp.digital_refund_reason')}</span>
        <textarea
          required
          minLength={3}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button type="submit" primary disabled={busy || reason.trim().length < 3}>
        {t('miniapp.digital_refund_send')}
      </Button>
    </form>
  );
}
