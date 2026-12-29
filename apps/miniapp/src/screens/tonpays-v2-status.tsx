import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  MINIAPP_RECEIPT_IMAGE_TYPES,
  MINIAPP_RECEIPT_MAX_BYTES,
  MINIAPP_ROUTES,
  miniAppTonPaysV2ActionResultSchema,
  miniAppTonPaysV2ActionSchema,
  typedDigitsAsAscii,
  type MiniAppPaymentStatus,
  type MiniAppTonPaysV2Action,
  type MiniAppTonPaysV2Payment,
} from '@nexa/contracts';
import { newKey } from '../api.js';
import { useApp } from '../app.js';
import { dateTime, money } from '../format.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { base64Of } from '../receipt-file.js';
import { openExternal, openPaymentLink } from '../telegram.js';
import { CopyButton, Button, Card, Ltr, Row, errorText } from '../ui.js';

type TonPaysView = MiniAppTonPaysV2Payment;
type TonPaysStatus = NonNullable<TonPaysView['status']>;
type RefundDestination = Extract<MiniAppTonPaysV2Action, { kind: 'REFUND_DESTINATION' }>;

export function tonPaysV2Headline(status: TonPaysStatus): MiniAppKey {
  return `miniapp.tonpays_invoice_${status}`;
}

export function TonPaysV2Status({
  chatLink,
  paymentId,
  paymentState,
  view,
  reload,
  check,
}: {
  chatLink?: string | undefined;
  paymentId: string;
  paymentState: MiniAppPaymentStatus['state'];
  view: TonPaysView;
  reload: () => void;
  check: () => Promise<void>;
}) {
  const { api } = useApp();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'status'; text: string } | null>(null);
  const pendingRef = useRef<{ kind: MiniAppTonPaysV2Action['kind']; key: string } | null>(null);
  const params = { paymentId };
  const actions = view.kind === 'CUSTOM_TELEGRAM' ? undefined : view.actions;
  const expired = view.status === 'expired';
  const canSendPriorHostedReceipt = expired && paymentState !== 'CONFIRMED';
  const stillPayable =
    paymentState === 'PENDING' &&
    view.status !== 'approved' &&
    view.status !== 'rejected' &&
    view.status !== 'cancelled';
  const { verification } = view;
  const verifying = verification?.status === 'pending' && verification.url !== null;
  const cardVisible =
    stillPayable && verification?.status !== 'pending' && verification?.status !== 'blocked';
  const displayAmount =
    view.status === 'need_action_less' ? view.remainingAmountRial : view.finalAmountRial;
  const amountToCopy =
    (view.status === 'pending' ||
      view.status === 'need_action_less' ||
      (view.kind === 'CUSTOM_WEB' && view.status === null && view.destination !== null)) &&
    displayAmount !== null &&
    BigInt(displayAmount) > 0n
      ? displayAmount
      : null;

  const run = async (send: () => Promise<{ accepted: boolean }>): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await send();
      const key = result.accepted ? 'miniapp.tonpays_requested' : 'miniapp.tonpays_unavailable';
      setNotice({ kind: result.accepted ? 'status' : 'error', text: t(key) });
      reload();
      return true;
    } catch (failure) {
      setNotice({ kind: 'error', text: errorText(failure) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const action = async (input: MiniAppTonPaysV2Action): Promise<boolean> => {
    const key = pendingRef.current?.kind === input.kind ? pendingRef.current.key : newKey();
    pendingRef.current = { kind: input.kind, key };
    const answered = await run(() =>
      api.post(
        MINIAPP_ROUTES.paymentTonPaysV2Action,
        params,
        miniAppTonPaysV2ActionResultSchema,
        input,
        key,
      ),
    );
    if (answered) pendingRef.current = null;
    return answered;
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    if (file.size > MINIAPP_RECEIPT_MAX_BYTES) {
      setNotice({ kind: 'error', text: t('miniapp.card_receipt_refused_TOO_LARGE') });
      return;
    }
    await run(async () =>
      api.post(MINIAPP_ROUTES.paymentTonPaysV2Receipt, params, miniAppTonPaysV2ActionResultSchema, {
        mimeType: file.type,
        imageBase64: await base64Of(file),
      }),
    );
  };

  return (
    <Card className="tonpays-payment-panel">
      {view.finalAmountRial !== null && (
        <Row label={t('miniapp.tonpays_final_amount')} value={rial(view.finalAmountRial)} />
      )}
      {view.paidAmountRial !== null && (
        <Row label={t('miniapp.tonpays_paid_amount')} value={rial(view.paidAmountRial)} />
      )}
      {view.status === 'need_action_less' && view.remainingAmountRial !== null && (
        <Row label={t('miniapp.tonpays_remaining')} value={rial(view.remainingAmountRial)} />
      )}
      {view.overpaymentAmountRial !== null && BigInt(view.overpaymentAmountRial) > 0n && (
        <Row label={t('miniapp.tonpays_overpayment')} value={rial(view.overpaymentAmountRial)} />
      )}
      {view.rejectionCode !== null && <p>{t(`miniapp.tonpays_rejection_${view.rejectionCode}`)}</p>}
      {view.refundStatus !== null && (
        <Row
          label={t('miniapp.tonpays_refund')}
          value={t(`miniapp.tonpays_refund_${view.refundStatus}`)}
        />
      )}
      {view.kind === 'HOSTED' && (stillPayable || canSendPriorHostedReceipt) && (
        <>
          {!expired && view.webUrl !== null && view.telegramUrl !== null && (
            <p className="muted">{t('miniapp.tonpays_one_invoice')}</p>
          )}
          {view.webUrl !== null && (
            <Button primary onClick={() => openExternal(view.webUrl as string)}>
              {t(
                expired
                  ? 'miniapp.tonpays_open_late_web'
                  : view.telegramUrl === null
                    ? 'miniapp.pay_open_gateway'
                    : 'miniapp.tonpays_open_web',
              )}
            </Button>
          )}
          {view.telegramUrl !== null && (
            <Button
              onClick={() =>
                openPaymentLink(view.telegramUrl as string, () =>
                  setNotice({ kind: 'error', text: t('miniapp.pay_chat_unavailable') }),
                )
              }
            >
              {t(expired ? 'miniapp.tonpays_open_late_telegram' : 'miniapp.tonpays_open_telegram')}
            </Button>
          )}
        </>
      )}
      {view.kind === 'CUSTOM_TELEGRAM' && stillPayable && (
        <>
          <p>{t(chatLink ? 'miniapp.pay_in_chat' : 'miniapp.pay_chat_unavailable')}</p>
          {chatLink && (
            <Button
              onClick={() =>
                openPaymentLink(chatLink, () =>
                  setNotice({ kind: 'error', text: t('miniapp.pay_chat_unavailable') }),
                )
              }
            >
              {t('miniapp.pay_go_bot')}
            </Button>
          )}
        </>
      )}
      {view.kind === 'CUSTOM_WEB' && stillPayable && verifying && (
        <>
          <p>{t('miniapp.tonpays_verify_first')}</p>
          <Button primary onClick={() => openExternal(verification.url as string)}>
            {t('miniapp.tonpays_verify')}
          </Button>
          <p className="muted">
            {t('miniapp.tonpays_verify_attempts', { count: verification.attemptsLeft })}
          </p>
        </>
      )}
      {view.kind === 'CUSTOM_WEB' && stillPayable && verification?.status === 'blocked' && (
        <p role="alert">{t('miniapp.tonpays_verify_blocked')}</p>
      )}
      {view.refundUrl !== undefined && (
        <Button onClick={() => openExternal(view.refundUrl as string)}>
          {t('miniapp.tonpays_refund_page')}
        </Button>
      )}
      {view.kind === 'CUSTOM_WEB' && (
        <>
          {view.destination !== null && amountToCopy !== null && cardVisible && (
            <TransferInstructions destination={view.destination} amount={amountToCopy} />
          )}
          {view.actions.canChangeCard && cardVisible && view.destination !== null && (
            <>
              <p className="muted">{t('miniapp.change_card_warning')}</p>
              <Button disabled={busy} onClick={() => void action({ kind: 'CHANGE_CARD' })}>
                {t('miniapp.tonpays_change_card')}
              </Button>
            </>
          )}
          {!view.actions.canChangeCard && view.cardChangeAvailableAt !== null && stillPayable && (
            <CardCountdown at={view.cardChangeAvailableAt} />
          )}
          {view.actions.canSubmitReceipt && (
            <>
              <label className={busy ? 'btn btn-primary btn-busy' : 'btn btn-primary'}>
                {busy ? t('miniapp.card_receipt_sending') : t('miniapp.card_receipt_pick')}
                <input
                  className="visually-hidden"
                  type="file"
                  accept={MINIAPP_RECEIPT_IMAGE_TYPES.join(',')}
                  disabled={busy}
                  onChange={(event) => void upload(event)}
                />
              </label>
              <p className="muted">{t('miniapp.card_receipt_hint')}</p>
            </>
          )}
        </>
      )}
      {actions?.canCancel === true && (
        <Button disabled={busy} onClick={() => void action({ kind: 'CANCEL' })}>
          {t('miniapp.tonpays_cancel')}
        </Button>
      )}
      {actions?.canSetRefundDestination === true && (
        <RefundDestinationForm
          busy={busy}
          submit={action}
          discard={() => {
            if (pendingRef.current?.kind === 'REFUND_DESTINATION') pendingRef.current = null;
          }}
        />
      )}
      {(paymentState === 'PENDING' ||
        paymentState === 'UNKNOWN' ||
        paymentState === 'EXPIRED' ||
        (paymentState === 'FAILED' && view.status === 'rejected') ||
        (paymentState === 'CONFIRMED' && view.status === 'approved')) && (
        <Button onClick={() => void check()}>{t('miniapp.pay_check')}</Button>
      )}
      {paymentState !== 'PENDING' && view.refundStatus === 'unknown' && (
        <Button onClick={reload}>{t('miniapp.tonpays_refund_refresh')}</Button>
      )}
      {notice !== null && (
        <p
          className={notice.kind === 'error' ? 'error' : 'muted'}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}
    </Card>
  );
}

function CardCountdown({ at }: { at: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.ceil((Date.parse(at) - now) / 1000);
  return (
    <p className="muted">
      {seconds > 0
        ? t('miniapp.change_card_wait', { seconds })
        : t('miniapp.tonpays_change_available', { at: dateTime(at) })}
    </p>
  );
}

function TransferInstructions({
  destination,
  amount,
}: {
  destination: NonNullable<Extract<TonPaysView, { kind: 'CUSTOM_WEB' }>['destination']>;
  amount: string;
}) {
  return (
    <>
      <Row label={t('miniapp.card_number')} value={<Ltr>{destination.cardNumber}</Ltr>} />
      {destination.holderName !== null && (
        <p>{t('miniapp.card_holder', { holder: destination.holderName })}</p>
      )}
      {destination.bankName !== null && (
        <p>{t('miniapp.card_bank', { bank: destination.bankName })}</p>
      )}
      <CopyButton value={destination.cardNumber} label={t('miniapp.tonpays_copy_card')} />
      <CopyButton value={amount} label={t('miniapp.card_copy_rial')} />
    </>
  );
}

function RefundDestinationForm({
  busy,
  submit,
  discard,
}: {
  busy: boolean;
  submit: (input: RefundDestination) => Promise<boolean>;
  discard: () => void;
}) {
  const [cardNumber, setCardNumber] = useState('');
  const [cardName, setCardName] = useState('');
  const [review, setReview] = useState<RefundDestination | null>(null);
  const [error, setError] = useState(false);

  const inspect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = miniAppTonPaysV2ActionSchema.safeParse({
      kind: 'REFUND_DESTINATION',
      cardNumber: typedDigitsAsAscii(cardNumber).replace(/[-\s]/gu, ''),
      cardName,
      confirmed: true,
    });
    if (!parsed.success || parsed.data.kind !== 'REFUND_DESTINATION') {
      setError(true);
      return;
    }
    setError(false);
    setReview(parsed.data);
  };

  if (review !== null) {
    return (
      <section>
        <p>{t('miniapp.tonpays_refund_confirm_prompt')}</p>
        <Row label={t('miniapp.tonpays_refund_card')} value={<Ltr>{review.cardNumber}</Ltr>} />
        <Row label={t('miniapp.tonpays_refund_card_name')} value={review.cardName} />
        <Button
          primary
          disabled={busy}
          onClick={() => {
            void submit(review).then((answered) => {
              if (!answered) return;
              setReview(null);
              setCardNumber('');
              setCardName('');
            });
          }}
        >
          {t('miniapp.tonpays_refund_confirm')}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            discard();
            setReview(null);
          }}
        >
          {t('miniapp.tonpays_edit_refund_card')}
        </Button>
      </section>
    );
  }

  return (
    <form onSubmit={inspect} autoComplete="off">
      <label className="field">
        <span>{t('miniapp.tonpays_refund_card')}</span>
        <input
          type="text"
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          maxLength={24}
          value={cardNumber}
          disabled={busy}
          onChange={(event) => setCardNumber(event.target.value)}
        />
      </label>
      <label className="field">
        <span>{t('miniapp.tonpays_refund_card_name')}</span>
        <input
          type="text"
          autoComplete="off"
          maxLength={255}
          value={cardName}
          disabled={busy}
          onChange={(event) => setCardName(event.target.value)}
        />
      </label>
      {error && (
        <p className="error" role="alert">
          {t('miniapp.tonpays_refund_invalid_card')}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {t('miniapp.tonpays_refund_review')}
      </Button>
    </form>
  );
}

function rial(value: string): string {
  return money({ amountMinor: value, currency: 'IRR' });
}
