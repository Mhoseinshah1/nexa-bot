import globe from '../assets/vpn-globe.webp';
import { DesignImage } from './design-image.js';
import { useState, type FormEvent } from 'react';
import {
  MINIAPP_ROUTES,
  miniAppCardInstructionSchema,
  miniAppGatewayAttemptSchema,
  miniAppOrderSchema,
  miniAppPaymentRoutesResponseSchema,
  miniAppWalletPayResponseSchema,
  type MiniAppOrder,
  type MiniAppPaymentRoutesResponse,
  type InlineButtonStyle,
} from '@nexa/contracts';
import { CATALOGUE_FA, formatDurationDays } from '@nexa/i18n';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { dateTime, money, trafficLimit } from '../format.js';
import { Sheet } from '../sheet.js';
import { botPhonePromptLink, openExternal, openTelegram } from '../telegram.js';
import { phoneGateDeps, phoneNotAcceptedText, withPhoneVerification } from '../phone.js';
import { Button, Card, Loading, Ltr, Row, errorText, useLoad } from '../ui.js';
import { ResellerSavings } from './reseller-savings.js';

/**
 * R12 F3 item 5: the custom-username rule, the bot's own lines (`bot.username.instructions`
 * without its opening request) — so both surfaces state the same rule the shared validator
 * enforces.
 */
const USERNAME_RULE: readonly string[] = CATALOGUE_FA['bot.username.instructions']
  .split('\n')
  .slice(1)
  .map((line) => line.replace(/^•\s*/u, ''));

/** What the customer chose to pay with: the wallet, or one route the server offered. */
type Method =
  | { readonly kind: 'WALLET' }
  | { readonly kind: 'ROUTE'; readonly route: MiniAppPaymentRoutesResponse['routes'][number] };

/**
 * پیش‌فاکتور و روش پرداخت: every figure from the order's frozen totals (the quote is
 * honoured, never re-priced), a discount code through the one pricing boundary, the
 * username step the panel asks for, and ONLY the payment routes the server returns for
 * this order — the design's five fixed tiles are never drawn as such.
 *
 * Not drawn: an extra-device line on a new purchase (an order has one line; extra devices
 * are their own order on an existing service), and a per-order terms checkbox (the terms
 * are the bot's one-time gate, enforced before this screen is reachable).
 */
export function Checkout({ orderId }: { orderId: string }) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(async () => {
    const order = await api.get(MINIAPP_ROUTES.order, { orderId }, miniAppOrderSchema);
    const isDigital = order.purpose === 'DIGITAL_PRODUCT';
    const payable = !isDigital && (order.state === 'DRAFT' || order.state === 'AWAITING_PAYMENT');
    const routes = payable
      ? await api.get(MINIAPP_ROUTES.orderRoutes, { orderId }, miniAppPaymentRoutesResponseSchema)
      : null;
    return { order, routes, isDigital };
  }, [api, orderId]);
  return (
    <main className="page payment-page checkout-page">
      <h1 className="title">{t('miniapp.checkout_title')}</h1>
      <Loading loaded={loaded} reload={reload}>
        {({ order, routes, isDigital }) =>
          isDigital ? (
            <Card>{t('miniapp.checkout_digital_unavailable')}</Card>
          ) : (
            <Invoice order={order} routes={routes} reload={reload} />
          )
        }
      </Loading>
    </main>
  );
}

function Invoice({
  order,
  routes,
  reload,
}: {
  order: MiniAppOrder;
  routes: MiniAppPaymentRoutesResponse | null;
  reload: () => void;
}) {
  const { api, me, replace } = useApp();
  const [method, setMethod] = useState<Method | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  // R12 F3 item 5: «لغو سفارش» asks before it cancels (the bot asks too).
  const [confirmCancel, setConfirmCancel] = useState(false);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const applyCode = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api.put(MINIAPP_ROUTES.orderDiscount, { orderId: order.id }, miniAppOrderSchema, {
        code: code.trim(),
      });
      setCode('');
      reload();
    });
  };
  const removeCode = () =>
    run(async () => {
      await api.put(MINIAPP_ROUTES.orderDiscount, { orderId: order.id }, miniAppOrderSchema, {
        code: null,
      });
      reload();
    });
  const chooseUsername = (body: { mode: 'AUTOMATIC' } | { mode: 'CUSTOM'; username: string }) =>
    run(async () => {
      await api.post(MINIAPP_ROUTES.orderUsername, { orderId: order.id }, miniAppOrderSchema, body);
      reload();
    });
  const cancel = () =>
    run(async () => {
      await api.post(MINIAPP_ROUTES.orderCancel, { orderId: order.id }, miniAppOrderSchema);
      reload();
    });

  const pay = () =>
    run(async () => {
      if (method === null) return;
      /*
       * NEXA v095 PR-4 C: a route with the verified-phone rule refuses an unverified customer
       * before any payment exists; the contact is asked for in place and the same request is
       * made again once the server reports the number verified.
       */
      const outcome = await withPhoneVerification(() => payWith(method), phoneGateDeps(api));
      if (outcome.kind === 'DONE') return;
      // NEXA v099: a number stored as not accepted — the bot's sentence, no contact dialog.
      if (outcome.kind === 'NOT_ACCEPTED') {
        setError(phoneNotAcceptedText());
        return;
      }
      if (outcome.kind === 'UNSUPPORTED' && me.botLink !== null) {
        openTelegram(botPhonePromptLink(me.botLink));
        setError(t('miniapp.phone_verification_open_bot'));
        return;
      }
      setError(
        outcome.kind === 'PENDING'
          ? t('miniapp.phone_verification_pending')
          : t('miniapp.phone_verification_required'),
      );
    });

  const payWith = async (method: Method): Promise<void> => {
    if (method.kind === 'WALLET') {
      const paid = await api.post(
        MINIAPP_ROUTES.orderPayWallet,
        { orderId: order.id },
        miniAppWalletPayResponseSchema,
      );
      replace({ name: 'pay', paymentId: paid.paymentId });
      return;
    }
    if (method.route.kind === 'CARD_TO_CARD') {
      const instruction = await api.post(
        MINIAPP_ROUTES.orderPayCard,
        { orderId: order.id },
        miniAppCardInstructionSchema,
      );
      replace({ name: 'card', instruction });
      return;
    }
    const attempt = await api.post(
      MINIAPP_ROUTES.orderPayGateway,
      { orderId: order.id },
      miniAppGatewayAttemptSchema,
      { provider: method.route.provider },
    );
    if (attempt.payUrl !== null) openExternal(attempt.payUrl);
    // R11 B5: a Stars attempt payable here opens its invoice on the status screen, which
    // then waits for the server — never for the invoice's own callback — to call it paid.
    replace({ name: 'pay', paymentId: attempt.paymentId, openInvoice: attempt.inAppInvoice });
  };

  const discounted = order.discount.amountMinor !== '0';
  const payable = routes !== null;
  return (
    <>
      <div className="checkout-layout">
        <Card className="checkout-summary">
          {order.artwork != null && (
            <span className="offer-thumbnail">
              <DesignImage
                slot="vpn"
                artwork={order.artwork}
                fallback={globe}
                width={56}
                height={56}
              />
            </span>
          )}
          <Row label={t('miniapp.checkout_order')} value={<Ltr>{order.code}</Ltr>} />
          <Row label={t('miniapp.checkout_plan')} value={order.title} />
          {order.trafficBytes !== null && (
            <Row label={t('miniapp.checkout_traffic')} value={trafficLimit(order.trafficBytes)} />
          )}
          {order.durationDays !== null && (
            <Row
              label={t('miniapp.checkout_duration')}
              value={formatDurationDays(order.durationDays)}
            />
          )}
          {order.username !== null && (
            <Row label={t('miniapp.checkout_username')} value={<Ltr>{order.username}</Ltr>} />
          )}
          {order.locations.length > 0 && (
            <p className="muted">{order.locations.join(t('miniapp.list_separator'))}</p>
          )}
          {order.description !== null && <p className="prose">{order.description}</p>}
          <ResellerSavings value={order.resellerSavings} />
          {discounted && (
            <Row label={t('miniapp.checkout_subtotal')} value={money(order.subtotal)} />
          )}
          {discounted && (
            <Row
              label={
                order.personalDiscountPercent === null
                  ? t('miniapp.checkout_discount')
                  : t('miniapp.checkout_personal_discount', {
                      percent: order.personalDiscountPercent,
                    })
              }
              value={money(order.discount)}
            />
          )}
          <div className="checkout-total">
            <Row
              label={t('miniapp.checkout_total')}
              value={<strong>{money(order.total)}</strong>}
            />
          </div>
          {order.cashback !== null && (
            <Row label={t('miniapp.checkout_cashback')} value={money(order.cashback)} />
          )}
          {order.expiresAt !== null && payable && (
            <p className="muted">
              {t('miniapp.checkout_expires', { at: dateTime(order.expiresAt) })}
            </p>
          )}
        </Card>

        <div className="checkout-controls">
          {order.usernameModes.length > 0 && (
            <Card>
              <h2>{t('miniapp.checkout_username')}</h2>
              {order.usernameModes.includes('AUTOMATIC') && (
                <Button disabled={busy} onClick={() => chooseUsername({ mode: 'AUTOMATIC' })}>
                  {t('miniapp.checkout_username_automatic')}
                </Button>
              )}
              {order.usernameModes.includes('CUSTOM') && (
                <form
                  className="inline-form stack-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void chooseUsername({ mode: 'CUSTOM', username });
                  }}
                >
                  <label className="field">
                    <span>{t('miniapp.checkout_username_custom_label')}</span>
                    <input
                      dir="ltr"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      maxLength={64}
                      autoComplete="off"
                    />
                  </label>
                  {/* R12 F3 item 5: the rule, in the bot's own lines, before the customer is refused. */}
                  <ul className="features muted" data-testid="username-rule">
                    {USERNAME_RULE.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <Button type="submit" disabled={busy || username.trim() === ''}>
                    {t('miniapp.checkout_username_save')}
                  </Button>
                </form>
              )}
            </Card>
          )}

          {order.discountEditable && (
            <Card>
              {order.discountApplied ? (
                <div className="row">
                  <span>{t('miniapp.checkout_discount_applied')}</span>
                  <Button disabled={busy} onClick={removeCode}>
                    {t('miniapp.checkout_discount_remove')}
                  </Button>
                </div>
              ) : (
                <form className="inline-form" onSubmit={applyCode}>
                  <label className="field">
                    <span>{t('miniapp.checkout_discount_code')}</span>
                    <input
                      dir="ltr"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      maxLength={64}
                      autoComplete="off"
                    />
                  </label>
                  <Button type="submit" disabled={busy || code.trim() === ''}>
                    {t('miniapp.checkout_discount_apply')}
                  </Button>
                </form>
              )}
            </Card>
          )}

          {routes === null ? (
            <p className="muted">{t('miniapp.checkout_not_payable')}</p>
          ) : (
            <Card className="checkout-methods">
              <h2 id="checkout-payment-methods">{t('miniapp.checkout_methods')}</h2>
              <div className="methods" role="radiogroup" aria-labelledby="checkout-payment-methods">
                <MethodTile
                  selected={method?.kind === 'WALLET'}
                  disabled={!routes.wallet.sufficient}
                  onSelect={() => setMethod({ kind: 'WALLET' })}
                  title={t('miniapp.checkout_wallet')}
                  buttonStyle={routes.wallet.buttonStyle}
                  detail={
                    routes.wallet.shortfall === null
                      ? t('miniapp.checkout_wallet_balance', {
                          amount: money(routes.wallet.balance),
                        })
                      : t('miniapp.checkout_wallet_short', {
                          amount: money(routes.wallet.shortfall),
                        })
                  }
                />
                {routes.routes.map((route) => (
                  <MethodTile
                    key={route.provider}
                    selected={method?.kind === 'ROUTE' && method.route.provider === route.provider}
                    onSelect={() => setMethod({ kind: 'ROUTE', route })}
                    buttonStyle={route.buttonStyle}
                    title={route.kind === 'CARD_TO_CARD' ? t('miniapp.checkout_card') : route.name}
                    detail={
                      route.paysInApp
                        ? t('miniapp.checkout_in_app_stars')
                        : route.paysInChat
                          ? t('miniapp.checkout_in_chat')
                          : null
                    }
                  />
                ))}
              </div>
              {routes.routes.length === 0 && (
                <p className="muted">{t('miniapp.checkout_no_routes')}</p>
              )}
              <div className="checkout-actions">
                <Button primary disabled={busy || method === null} onClick={pay}>
                  {t('miniapp.checkout_pay')}
                </Button>
                <Button disabled={busy} onClick={() => setConfirmCancel(true)}>
                  {t('miniapp.checkout_cancel')}
                </Button>
              </div>
            </Card>
          )}
          {error !== null && <p className="error">{error}</p>}
        </div>
      </div>
      {confirmCancel && (
        <Sheet title={t('miniapp.checkout_cancel_title')} onClose={() => setConfirmCancel(false)}>
          <p>{t('miniapp.checkout_cancel_question')}</p>
          <div className="sheet-actions">
            <Button onClick={() => setConfirmCancel(false)}>{t('miniapp.sheet_cancel')}</Button>
            <Button
              primary
              disabled={busy}
              onClick={() => {
                setConfirmCancel(false);
                void cancel();
              }}
            >
              {t('miniapp.checkout_cancel_yes')}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

function MethodTile({
  title,
  detail,
  selected,
  buttonStyle,
  disabled,
  onSelect,
}: {
  title: string;
  detail: string | null;
  selected: boolean;
  buttonStyle: InlineButtonStyle | undefined;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`method${selected ? ' method-on' : ''} method-${buttonStyle ?? 'default'}`}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="method-choice" aria-hidden="true" />
      <span className="method-copy">
        <strong>{title}</strong>
        {detail !== null && <span className="muted">{detail}</span>}
      </span>
    </button>
  );
}
