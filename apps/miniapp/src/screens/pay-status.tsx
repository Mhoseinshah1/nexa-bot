import { useEffect, useRef, useState } from 'react';
import {
  MINIAPP_ROUTES,
  miniAppGatewayAttemptSchema,
  miniAppPaymentStatusSchema,
  miniAppStarsInvoiceSchema,
  type MiniAppPaymentStatus,
} from '@nexa/contracts';
import { ApiError } from '../api.js';
import { useApp } from '../app.js';
import { dateTime, trafficLimit } from '../format.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { openPaymentLink, openStarsInvoice } from '../telegram.js';
import { Button, Card, Loading, Ltr, errorText, useLoad } from '../ui.js';
import { TonPaysV2Status, tonPaysV2Headline } from './tonpays-v2-status.js';

/** How often an open payment is read again while this screen is up. */
const POLL_MS = 5000;

/**
 * وضعیت پرداخت: what the reads the bot already has can say — the payment's own state, the
 * gateway attempt (and its page, once the provider made it), whether a receipt was filed,
 * the order and the actual service state. Telegram notifications remain independent.
 */
export function PayStatus({
  paymentId,
  openInvoice = false,
}: {
  paymentId: string;
  /** R11 B5: open the Stars invoice in place once, as the screen arrives from checkout. */
  openInvoice?: boolean;
}) {
  const { api, replace } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.payment, { paymentId }, miniAppPaymentStatusSchema),
    [api, paymentId],
    true,
  );
  const [error, setError] = useState<string | null>(null);
  /**
   * R11 B5: Telegram's invoice said `paid`. That is the CLIENT's word, never the payment's
   * state: the screen only says the payment is being confirmed and keeps reading the server,
   * which calls it paid once the bot's webhook recorded Telegram's charge.
   */
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // The check endpoint schedules a worker read, even for an already closed invoice.
  const [requested, setRequested] = useState<{ paymentId: string; baseline: string | null } | null>(
    null,
  );
  const lastRead = loaded.state === 'ready' ? (loaded.data.lastSuccessfulInquiryAt ?? null) : null;
  const waiting = requested?.paymentId === paymentId && requested.baseline === lastRead;
  useEffect(() => {
    if (!requested) return;
    if (!waiting) {
      setRequested(null);
      return;
    }
    const timer = window.setTimeout(() => setRequested(null), 120_000);
    return () => window.clearTimeout(timer);
  }, [requested, waiting]);
  const open =
    loaded.state === 'ready' &&
    (waiting ||
      loaded.data.state === 'PENDING' ||
      loaded.data.delivery?.state === 'PENDING' ||
      loaded.data.renewal?.state === 'PENDING' ||
      (loaded.data.tonPaysV2 !== undefined && loaded.data.state === 'UNKNOWN') ||
      loaded.data.tonPaysV2?.status === 'processing' ||
      (loaded.data.tonPaysV2?.kind === 'CUSTOM_WEB' &&
        loaded.data.tonPaysV2.status === 'expired' &&
        loaded.data.tonPaysV2.actions.canSubmitReceipt) ||
      loaded.data.tonPaysV2?.refundStatus === 'pending' ||
      loaded.data.tonPaysV2?.refundStatus === 'processing');
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(reload, POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, reload]);

  const payWithStars = async () => {
    setError(null);
    setBusy(true);
    try {
      const invoice = await api.post(
        MINIAPP_ROUTES.paymentStarsInvoice,
        { paymentId },
        miniAppStarsInvoiceSchema,
      );
      const status = await openStarsInvoice(invoice.invoiceLink);
      if (status === 'paid' || status === 'pending') {
        setConfirming(true);
      } else if (status === 'unsupported') {
        setError(t('miniapp.pay_stars_unsupported'));
      } else {
        // `cancelled` or `failed`: nothing was charged, and nothing changes on the server —
        // the order stays payable, here or from the chat invoice.
        setError(t('miniapp.pay_stars_not_completed'));
      }
      reload();
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.code === 'miniapp.route_unavailable'
          ? t('miniapp.wallet_route_unavailable')
          : errorText(failure),
      );
    } finally {
      setBusy(false);
    }
  };

  // Arriving from checkout with a Stars attempt payable here: open its invoice once.
  const autoOpened = useRef(false);
  const autoOpen =
    openInvoice &&
    loaded.state === 'ready' &&
    loaded.data.state === 'PENDING' &&
    loaded.data.gateway?.inAppInvoice === true;
  useEffect(() => {
    if (!autoOpen || autoOpened.current) return;
    autoOpened.current = true;
    void payWithStars();
    // `payWithStars` is a fresh closure each render; the ref makes this run once.
  }, [autoOpen]);

  const check = async () => {
    setError(null);
    try {
      await api.post(MINIAPP_ROUTES.paymentCheck, { paymentId }, miniAppGatewayAttemptSchema);
      if (loaded.state === 'ready' && loaded.data.tonPaysV2)
        setRequested({ paymentId, baseline: lastRead });
      reload();
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  return (
    <main className="page payment-page">
      <h1 className="title">{t('miniapp.pay_title')}</h1>
      <Loading loaded={loaded} reload={reload}>
        {(status) => (
          <>
            <Card className="payment-status-panel">
              <p className="lead payment-status-head" data-state={status.state}>
                <span aria-hidden="true" />
                {t(headline(status, confirming))}
              </p>
              {status.state === 'PENDING' && status.instruction && (
                <Button
                  primary
                  onClick={() => {
                    if (status.instruction)
                      replace({ name: 'card', instruction: status.instruction });
                  }}
                >
                  {t('miniapp.resume_card')}
                </Button>
              )}
              {status.trackingCode && (
                <p>
                  {t('miniapp.tonpays_tracking')} <Ltr>{status.trackingCode}</Ltr>
                </p>
              )}
              {status.tonPaysV2 && status.gateway?.expiresAt && (
                <p>{t('miniapp.card_deadline', { at: dateTime(status.gateway.expiresAt) })}</p>
              )}
              {waiting && <p role="status">{t('miniapp.tonpays_requested')}</p>}
              {status.lastSuccessfulInquiryAt && (
                <p className="muted">
                  {t('miniapp.tonpays_last_read', { at: dateTime(status.lastSuccessfulInquiryAt) })}
                </p>
              )}
              {status.order !== null && (
                <p className="muted">
                  {t('miniapp.checkout_order')} <Ltr>{status.order.code}</Ltr>
                  {t('miniapp.list_separator')}
                  {status.order.title}
                  {t('miniapp.list_separator')}
                  {t(`miniapp.pay_order_state_${status.order.state}`)}
                </p>
              )}
              {status.gateway !== null &&
                status.gateway.provider !== 'TONPAYS_V2' &&
                status.state === 'PENDING' && (
                  <>
                    {status.gateway.inAppInvoice && !confirming && (
                      <Button primary disabled={busy} onClick={() => void payWithStars()}>
                        {t('miniapp.pay_stars_open')}
                      </Button>
                    )}
                    {status.gateway.paysInChat ? (
                      <>
                        <p>
                          {t(
                            status.chatLink
                              ? 'miniapp.pay_in_chat'
                              : 'miniapp.pay_chat_unavailable',
                          )}
                        </p>
                        {status.chatLink && (
                          <Button
                            onClick={() =>
                              openPaymentLink(status.chatLink as string, () =>
                                setError(t('miniapp.pay_chat_unavailable')),
                              )
                            }
                          >
                            {t('miniapp.pay_go_bot')}
                          </Button>
                        )}
                      </>
                    ) : status.gateway.payUrl !== null ? (
                      <Button
                        primary
                        onClick={() =>
                          openPaymentLink(status.gateway?.payUrl as string, () =>
                            setError(t('miniapp.error')),
                          )
                        }
                      >
                        {t('miniapp.pay_open_gateway')}
                      </Button>
                    ) : (
                      <p className="muted">{t('miniapp.pay_preparing')}</p>
                    )}
                    <Button onClick={() => void check()}>{t('miniapp.pay_check')}</Button>
                  </>
                )}
              {status.renewal?.state === 'PENDING' && (
                <p className="muted">{t('miniapp.pay_renewal_pending')}</p>
              )}
              {status.renewal?.state === 'SUCCEEDED' && (
                <p>
                  {t('miniapp.pay_renewal_traffic', {
                    traffic: trafficLimit(status.renewal.purchasedTrafficBytes),
                  })}
                </p>
              )}
              {status.state === 'CONFIRMED' &&
                status.order !== null &&
                status.delivery === undefined &&
                status.renewal === undefined && (
                  <p className="muted">{t('miniapp.pay_delivery')}</p>
                )}
              {status.delivery !== undefined && (
                <Delivery status={status.delivery} refresh={reload} />
              )}
              {error !== null && <p className="error">{error}</p>}
            </Card>
            {status.tonPaysV2 !== undefined && (
              <TonPaysV2Status
                chatLink={status.chatLink}
                key={paymentId}
                paymentId={paymentId}
                paymentState={status.state}
                view={status.tonPaysV2}
                reload={reload}
                check={check}
              />
            )}
            {status.gateway?.provider === 'TONPAYS_V2' &&
              status.tonPaysV2 === undefined &&
              status.state === 'PENDING' && <p className="muted">{t('miniapp.pay_preparing')}</p>}
            {status.state === 'FAILED' &&
              status.tonPaysV2?.status === 'rejected' &&
              status.tonPaysV2.rejectionCode === 'other' &&
              (status.order === null ? (
                <Button onClick={() => replace({ name: 'wallet' })}>
                  {t('miniapp.home_topup')}
                </Button>
              ) : (
                (status.order.state === 'DRAFT' || status.order.state === 'AWAITING_PAYMENT') && (
                  <Button
                    onClick={() => {
                      if (status.order) replace({ name: 'checkout', orderId: status.order.id });
                    }}
                  >
                    {t('miniapp.retry')}
                  </Button>
                )
              ))}
            <Button onClick={() => replace({ name: 'home' })}>{t('miniapp.pay_home')}</Button>
          </>
        )}
      </Loading>
    </main>
  );
}

function Delivery({
  status,
  refresh,
}: {
  status: NonNullable<MiniAppPaymentStatus['delivery']>;
  refresh: () => void;
}) {
  const { replace } = useApp();
  return (
    <div aria-live="polite">
      <p>{t(`miniapp.pay_delivery_${status.state}`)}</p>
      {status.state === 'READY' ? (
        <Button primary onClick={() => replace({ name: 'service', serviceId: status.serviceId })}>
          {t('miniapp.pay_open_service')}
        </Button>
      ) : status.state !== 'UNAVAILABLE' ? (
        <Button onClick={refresh}>{t('miniapp.pay_check_delivery')}</Button>
      ) : null}
    </div>
  );
}

function headline(status: MiniAppPaymentStatus, confirming: boolean): MiniAppKey {
  if (status.state === 'CONFIRMED') return 'miniapp.pay_confirmed';
  if (status.tonPaysV2?.status !== undefined && status.tonPaysV2.status !== null) {
    if (status.tonPaysV2.status === 'need_action_less' && status.state !== 'PENDING')
      return 'miniapp.tonpays_short_review';
    return tonPaysV2Headline(status.tonPaysV2.status);
  }
  if (status.state !== 'PENDING') return 'miniapp.pay_closed';
  // R11 B5: the invoice said `paid`, the server has not settled it yet.
  if (confirming) return 'miniapp.pay_stars_confirming';
  if (status.method === 'MANUAL_TRANSFER') {
    return status.receiptFiled ? 'miniapp.pay_receipt_review' : 'miniapp.pay_transfer_open';
  }
  return 'miniapp.pay_waiting';
}
