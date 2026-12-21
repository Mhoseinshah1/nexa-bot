import { Fragment, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MINIAPP_RECEIPT_MAX_BYTES,
  type MiniAppGatewayAttempt,
  type MiniAppPaymentStatus,
  type MoneyWire,
} from '@nexa/contracts';
import { errorText } from '../../error-text';
import { currencyLabel, formatMoneyText, formatNumber } from '../../format';
import { t, type WebKey } from '../../i18n/web.fa';
import {
  Badge,
  Banner,
  Button,
  CopyButton,
  Field,
  Input,
  StateSwitch,
  useToast,
} from '../../ui/kit';
import { FilePicker } from '../../ui/file-picker';
import {
  fetchPayment,
  fetchWallet,
  markTransferSent,
  newIdempotencyKey,
  quoteTopup,
  startTopup,
  uploadReceipt,
} from '../api';
import { parseAmount } from '../money-input';
import { RpCard } from '../view';

export const WALLET_KEY = ['reseller', 'wallet'] as const;

type TopupOutcome = Awaited<ReturnType<typeof startTopup>>;
type Quote = Awaited<ReturnType<typeof quoteTopup>>;

/** How often a gateway attempt is read again while its invoice is still being made. */
export const GATEWAY_ATTEMPT_POLL_MS = 3000;

/**
 * Whether the screen should keep reading the attempt: the payment is still open and the
 * provider's invoice — so its link — does not exist yet. An in-chat invoice has no link here.
 */
function stillCreating(status: MiniAppPaymentStatus | undefined): boolean {
  if (status === undefined) return true;
  return status.state === 'PENDING' && status.gateway !== null && !status.gateway.invoiceReady;
}

/** Reads a chosen receipt image as base64 (no `data:` prefix), refusing one over the limit. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const text = String(reader.result);
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * «شارژ کیف پول»: an amount, then the tenant's enabled methods (the quote answers with them and
 * the bot's own fees — this form has no fee logic), then the method's own next step: a gateway
 * page, or the card-to-card instruction with its receipt upload.
 */
export function TopupCard() {
  const wallet = useQuery({ queryKey: WALLET_KEY, queryFn: fetchWallet });
  const toast = useToast();
  const [custom, setCustom] = useState('');
  const [amount, setAmount] = useState<MoneyWire | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<TopupOutcome | null>(null);
  const topupKey = useRef(newIdempotencyKey());

  const currency = wallet.data?.balance.currency ?? null;
  const pickAmount = (next: MoneyWire | null) => {
    setAmount(next);
    setQuote(null);
    setProvider(null);
    setOutcome(null);
    topupKey.current = newIdempotencyKey();
  };

  const ask = useMutation({
    mutationFn: (value: MoneyWire) => quoteTopup(value),
    onSuccess: setQuote,
    onError: (error) => toast({ tone: 'danger', message: errorText(error), error }),
  });
  const start = useMutation({
    mutationFn: () => {
      if (amount === null || provider === null) throw new Error('No method chosen.');
      return startTopup(amount, provider, topupKey.current);
    },
    onSuccess: setOutcome,
    onError: (error) => toast({ tone: 'danger', message: errorText(error), error }),
  });

  const data = wallet.data;
  return (
    <RpCard
      title={t('web.rp_topup_title')}
      hint={
        data === undefined
          ? undefined
          : t('web.rp_topup_current').replace('{amount}', formatMoneyText(data.balance))
      }
    >
      <StateSwitch query={wallet}>
        {data !== undefined && currency !== null && (
          <div className="rp-stack">
            <Field label={t('web.rp_topup_amount')}>
              <div className="rp-chips" role="group" aria-label={t('web.rp_topup_amount')}>
                {data.presets.map((preset) => (
                  <button
                    key={preset.amountMinor}
                    type="button"
                    className={`rp-chip${amount?.amountMinor === preset.amountMinor ? ' on' : ''}`}
                    aria-pressed={amount?.amountMinor === preset.amountMinor}
                    onClick={() => {
                      setCustom('');
                      pickAmount(preset);
                    }}
                  >
                    {formatMoneyText(preset)}
                  </button>
                ))}
              </div>
            </Field>
            <Field
              label={t('web.rp_topup_custom')}
              htmlFor="rp-topup-custom"
              hint={t('web.rp_topup_custom_hint').replace('{unit}', currencyLabel(currency))}
            >
              <Input
                id="rp-topup-custom"
                dir="ltr"
                inputMode="decimal"
                value={custom}
                onChange={(event) => {
                  setCustom(event.target.value);
                  pickAmount(parseAmount(event.target.value, currency));
                }}
              />
            </Field>
            <div>
              <Button
                variant="primary"
                disabled={amount === null || ask.isPending}
                onClick={() => amount !== null && ask.mutate(amount)}
              >
                {t('web.rp_topup_continue')}
              </Button>
            </div>
            {quote?.outcome === 'BELOW_MINIMUM' && (
              <Banner tone="warn">
                {t('web.rp_topup_below_min').replace('{amount}', formatMoneyText(quote.minimum))}
              </Banner>
            )}
            {quote?.outcome === 'ABOVE_MAXIMUM' && (
              <Banner tone="warn">
                {t('web.rp_topup_above_max').replace('{amount}', formatMoneyText(quote.maximum))}
              </Banner>
            )}
            {quote?.outcome === 'ROUTES' && (
              <Methods
                quote={quote}
                provider={provider}
                onPick={(next) => {
                  setProvider(next);
                  setOutcome(null);
                  topupKey.current = newIdempotencyKey();
                }}
                busy={start.isPending}
                onPay={() => start.mutate()}
              />
            )}
            {outcome !== null && <TopupResult outcome={outcome} />}
          </div>
        )}
      </StateSwitch>
    </RpCard>
  );
}

function Methods({
  quote,
  provider,
  onPick,
  busy,
  onPay,
}: {
  quote: Extract<Quote, { outcome: 'ROUTES' }>;
  provider: string | null;
  onPick: (provider: string) => void;
  busy: boolean;
  onPay: () => void;
}) {
  if (quote.routes.length === 0) return <Banner tone="info">{t('web.rp_topup_no_routes')}</Banner>;
  return (
    <div className="rp-stack">
      <b>{t('web.rp_topup_methods')}</b>
      <div className="rp-options" role="radiogroup" aria-label={t('web.rp_topup_methods')}>
        {quote.routes.map((route) => (
          <button
            key={route.provider}
            type="button"
            role="radio"
            aria-checked={provider === route.provider}
            disabled={route.paysInChat}
            className={`rp-option${provider === route.provider ? ' on' : ''} rp-option-${route.buttonStyle ?? 'default'}`}
            onClick={() => onPick(route.provider)}
          >
            <span>
              <b>{route.name}</b>
              {route.paysInChat && <span className="muted small">{t('web.rp_topup_in_chat')}</span>}
            </span>
            {route.giftPercent > 0 && (
              <Badge tone="ok">
                {t('web.rp_topup_gift').replace('{n}', formatNumber(route.giftPercent))}
              </Badge>
            )}
          </button>
        ))}
      </div>
      <div>
        <Button variant="primary" disabled={provider === null || busy} onClick={onPay}>
          {t('web.rp_topup_pay')}
        </Button>
      </div>
    </div>
  );
}

function TopupResult({ outcome }: { outcome: TopupOutcome }) {
  if (outcome.kind === 'GATEWAY') return <GatewayResult attempt={outcome.attempt} />;
  return <CardInstruction instruction={outcome.instruction} />;
}

/**
 * A gateway top-up answers as soon as the attempt is opened, while the worker is still making
 * the provider's invoice (`invoiceReady: false`). Codex on #469: the screen re-reads the payment,
 * as the mini app's status screen does, until the link exists or the payment is no longer open,
 * instead of leaving the reseller at «در حال ساخت» until they press pay again.
 */
function GatewayResult({ attempt: first }: { attempt: MiniAppGatewayAttempt }) {
  const client = useQueryClient();
  const v2 = first.provider === 'TONPAYS_V2';
  const waiting = !first.paysInChat && !first.invoiceReady;
  const status = useQuery({
    queryKey: ['reseller', 'payment', first.paymentId],
    queryFn: () => fetchPayment(first.paymentId),
    enabled: waiting || v2,
    refetchInterval: (query) =>
      (!v2 || query.state.status !== 'error') && stillCreating(query.state.data)
        ? GATEWAY_ATTEMPT_POLL_MS
        : false,
  });
  const paymentState = status.data?.state ?? null;
  useEffect(() => {
    if (v2 && paymentState === 'CONFIRMED') {
      void client.invalidateQueries({ queryKey: WALLET_KEY });
    }
  }, [client, paymentState, v2]);

  const attempt = status.data?.gateway ?? first;
  if (v2) {
    const view = status.data?.tonPaysV2;
    return (
      <div className="rp-stack">
        {view?.kind === 'HOSTED' ? (
          <HostedTonPaysDetails view={view} paymentState={paymentState} />
        ) : status.isError ? (
          <Banner tone="warn">{errorText(status.error)}</Banner>
        ) : status.data === undefined && attempt.invoiceReady ? (
          <Banner tone="info">{t('web.rp_topup_v2_loading')}</Banner>
        ) : !attempt.invoiceReady && (status.data === undefined || paymentState === 'PENDING') ? (
          <Banner tone="info">{t('web.rp_topup_gateway_waiting')}</Banner>
        ) : (
          <Banner tone="info">{t('web.rp_topup_v2_unavailable')}</Banner>
        )}
        {paymentState !== 'CONFIRMED' && (
          <div>
            <Button disabled={status.isFetching} onClick={() => void status.refetch()}>
              {t('web.rp_topup_v2_refresh')}
            </Button>
          </div>
        )}
      </div>
    );
  }
  if (attempt.paysInChat) return <Banner tone="info">{t('web.rp_topup_gateway_chat')}</Banner>;
  if (attempt.invoiceReady && attempt.payUrl !== null) {
    return (
      <div className="rp-stack">
        <Banner tone="ok">{t('web.rp_topup_gateway_ready')}</Banner>
        <a className="btn primary" href={attempt.payUrl} target="_blank" rel="noopener noreferrer">
          {t('web.rp_topup_gateway_open')}
        </a>
      </div>
    );
  }
  if (status.data !== undefined && status.data.state !== 'PENDING') {
    return <Banner tone="warn">{t('web.rp_topup_gateway_closed')}</Banner>;
  }
  return <Banner tone="info">{t('web.rp_topup_gateway_waiting')}</Banner>;
}

type HostedTonPaysView = Extract<
  NonNullable<MiniAppPaymentStatus['tonPaysV2']>,
  { kind: 'HOSTED' }
>;

const HOSTED_STATUS_LABELS = {
  pending: 'web.rp_topup_v2_pending',
  processing: 'web.rp_topup_v2_processing',
  need_action_less: 'web.rp_topup_v2_need_action_less',
  need_action_more: 'web.rp_topup_v2_need_action_more',
  approved: 'web.rp_topup_v2_approved',
  rejected: 'web.rp_topup_v2_rejected',
  cancelled: 'web.rp_topup_v2_cancelled',
  expired: 'web.rp_topup_v2_expired',
} as const satisfies Record<NonNullable<HostedTonPaysView['status']>, WebKey>;

const HOSTED_REFUND_LABELS = {
  pending: 'web.rp_topup_v2_refund_pending',
  processing: 'web.rp_topup_v2_refund_processing',
  paid: 'web.rp_topup_v2_refund_paid',
  rejected: 'web.rp_topup_v2_refund_rejected',
  cancelled: 'web.rp_topup_v2_refund_cancelled',
  unknown: 'web.rp_topup_v2_refund_unknown',
} as const satisfies Record<NonNullable<HostedTonPaysView['refundStatus']>, WebKey>;

function HostedTonPaysDetails({
  view,
  paymentState,
}: {
  view: HostedTonPaysView;
  paymentState: MiniAppPaymentStatus['state'];
}) {
  const confirmed = paymentState === 'CONFIRMED';
  const expired = view.status === 'expired';
  const payable =
    paymentState === 'PENDING' &&
    view.status !== 'approved' &&
    view.status !== 'rejected' &&
    view.status !== 'cancelled';
  const showProviderLinks = payable || (expired && !confirmed);
  const rial = (amountMinor: string) => formatMoneyText({ amountMinor, currency: 'IRR' });
  const amounts = [
    ['web.rp_topup_v2_exact_rial', view.finalAmountRial],
    ['web.rp_topup_v2_received_rial', view.paidAmountRial],
    [
      'web.rp_topup_v2_remaining_rial',
      view.status === 'need_action_less' ? view.remainingAmountRial : null,
    ],
  ] as const;
  return (
    <>
      {confirmed ? (
        <Banner tone="ok">{t('web.rp_topup_v2_confirmed')}</Banner>
      ) : view.status !== null ? (
        <Banner tone="info">{t(HOSTED_STATUS_LABELS[view.status])}</Banner>
      ) : (
        <Banner tone="info">{t('web.rp_topup_gateway_waiting')}</Banner>
      )}
      {(amounts.some(([, amount]) => amount !== null) || view.refundStatus !== null) && (
        <dl className="rp-kv">
          {amounts.map(([label, amount]) =>
            amount === null ? null : (
              <Fragment key={label}>
                <dt>{t(label)}</dt>
                <dd dir="ltr">{rial(amount)}</dd>
              </Fragment>
            ),
          )}
          {view.refundStatus !== null && (
            <>
              <dt>{t('web.rp_topup_v2_refund')}</dt>
              <dd>{t(HOSTED_REFUND_LABELS[view.refundStatus])}</dd>
            </>
          )}
        </dl>
      )}
      {showProviderLinks && (view.webUrl !== null || view.telegramUrl !== null) && (
        <div className="rp-actions">
          {view.webUrl !== null && (
            <a className="btn primary" href={view.webUrl} target="_blank" rel="noopener noreferrer">
              {t(expired ? 'web.rp_topup_v2_late_web' : 'web.rp_topup_gateway_open')}
            </a>
          )}
          {view.telegramUrl !== null && (
            <a className="btn" href={view.telegramUrl} target="_blank" rel="noopener noreferrer">
              {t(expired ? 'web.rp_topup_v2_late_telegram' : 'web.rp_topup_v2_open_telegram')}
            </a>
          )}
        </div>
      )}
    </>
  );
}

function CardInstruction({
  instruction,
}: {
  instruction: Extract<TopupOutcome, { kind: 'CARD_TO_CARD' }>['instruction'];
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [receiptWindow, setReceiptWindow] = useState<number | null | undefined>(undefined);
  const [filed, setFiled] = useState(false);
  const [tooBig, setTooBig] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const keys = useRef({ sent: newIdempotencyKey(), receipt: newIdempotencyKey() });

  const sent = useMutation({
    mutationFn: () => markTransferSent(instruction.paymentId, keys.current.sent),
    onSuccess: (answer) => setReceiptWindow(answer.receiptWindowMinutes),
    onError: (error) => toast({ tone: 'danger', message: errorText(error), error }),
  });
  const receipt = useMutation({
    mutationFn: async () => {
      const chosen = file;
      if (chosen === null) throw new Error('No receipt chosen.');
      return uploadReceipt(
        instruction.paymentId,
        { imageBase64: await readBase64(chosen), mimeType: chosen.type || 'image/jpeg' },
        keys.current.receipt,
      );
    },
    onSuccess: () => {
      setFiled(true);
      void client.invalidateQueries({ queryKey: ['reseller', 'wallet'] });
    },
    onError: (error) => toast({ tone: 'danger', message: errorText(error), error }),
  });

  const destination = instruction.destination;
  return (
    <div className="rp-mini rp-stack" aria-label={t('web.rp_card_title')}>
      <b>{t('web.rp_card_title')}</b>
      <dl className="rp-kv">
        <dt>{t('web.rp_card_amount')}</dt>
        <dd>
          <span dir="ltr">{formatMoneyText(instruction.amount)}</span>
          <CopyButton value={instruction.copyAmount} />
        </dd>
        {destination !== null && (
          <>
            <dt>{t('web.rp_card_number')}</dt>
            <dd>
              <span dir="ltr" className="rp-mono">
                {destination.cardNumber}
              </span>
              <CopyButton value={destination.copyCardNumber} />
            </dd>
            {destination.holderName !== null && (
              <>
                <dt>{t('web.rp_card_holder')}</dt>
                <dd>{destination.holderName}</dd>
              </>
            )}
            {destination.bankName !== null && (
              <>
                <dt>{t('web.rp_card_bank')}</dt>
                <dd>{destination.bankName}</dd>
              </>
            )}
          </>
        )}
        <dt>{t('web.rp_card_reference')}</dt>
        <dd>
          <span dir="ltr" className="rp-mono">
            {instruction.reference}
          </span>
          <CopyButton value={instruction.reference} />
        </dd>
      </dl>
      {receiptWindow === undefined ? (
        <div>
          <Button variant="primary" disabled={sent.isPending} onClick={() => sent.mutate()}>
            {t('web.rp_card_sent')}
          </Button>
        </div>
      ) : (
        <>
          <Banner tone="ok">{t('web.rp_card_sent_done')}</Banner>
          {receiptWindow !== null && (
            <p className="muted small">
              {t('web.rp_card_receipt_window').replace('{n}', formatNumber(receiptWindow))}
            </p>
          )}
          {filed ? (
            <Banner tone="ok">{t('web.rp_card_receipt_done')}</Banner>
          ) : (
            <div className="rp-stack">
              <Field label={t('web.rp_card_receipt_label')} htmlFor="rp-receipt">
                <FilePicker
                  id="rp-receipt"
                  kind="image"
                  accept="image/*"
                  selected={file}
                  disabled={receipt.isPending}
                  onFiles={(files) => {
                    const chosen = files[0] ?? null;
                    const big = chosen !== null && chosen.size > MINIAPP_RECEIPT_MAX_BYTES;
                    setTooBig(big);
                    setFile(big ? null : chosen);
                  }}
                  onClear={() => {
                    setTooBig(false);
                    setFile(null);
                  }}
                />
              </Field>
              {tooBig && <Banner tone="warn">{t('web.rp_card_receipt_big')}</Banner>}
              <div>
                <Button disabled={receipt.isPending} onClick={() => receipt.mutate()}>
                  {t('web.rp_card_receipt_send')}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
