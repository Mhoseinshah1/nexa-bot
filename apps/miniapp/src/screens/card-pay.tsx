import { useEffect, useState, type ChangeEvent } from 'react';
import {
  MINIAPP_RECEIPT_IMAGE_TYPES,
  MINIAPP_RECEIPT_MAX_BYTES,
  MINIAPP_ROUTES,
  miniAppReceiptResponseSchema,
  miniAppPaymentStatusSchema,
  type MiniAppCardInstruction,
} from '@nexa/contracts';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { dateTime, money } from '../format.js';
import { CopyButton, Card, Ltr, Row, errorText } from '../ui.js';
import { base64Of } from '../receipt-file.js';

/**
 * کارت به کارت و رسید: the card and the EXACT amount the payment was issued for (its
 * payable, fee included, shown as one figure with no fee breakdown), the tracking code and
 * the deadline — from the payment's own destination snapshot — then the receipt image, uploaded here and filed by the bot's own
 * receipt service (owner correction 2026-10-25).
 *
 * The design's «کارت دیگر» (switch card) arrives with its own endpoint; it is not drawn.
 * The countdown is the deadline as a time, not a ticking clock the server did not send.
 */
export function CardPay({ instruction }: { instruction: MiniAppCardInstruction }) {
  const { api, replace } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The invoice may have changed in chat. Preserve the file picker when the
  // same transfer is still payable and let the server decide any late receipt.
  useEffect(() => {
    if (busy) return;
    const { paymentId, expiresAt } = instruction;
    let live = true;
    const status = () => replace({ name: 'pay', paymentId });
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const current = await api.get(
          MINIAPP_ROUTES.payment,
          { paymentId },
          miniAppPaymentStatusSchema,
        );
        if (!live) return;
        if (current.state !== 'PENDING' || current.receiptFiled || !current.instruction) status();
        else if (JSON.stringify(current.instruction) !== JSON.stringify(instruction))
          replace({ name: 'card', instruction: current.instruction });
      } catch {
        if (live) status();
      }
    };
    document.addEventListener('visibilitychange', check);
    const timer =
      expiresAt === null
        ? undefined
        : window.setTimeout(status, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [api, busy, instruction, replace]);
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    setError(null);
    // The server decides by the bytes; this only spares an upload that cannot pass.
    if (file.size > MINIAPP_RECEIPT_MAX_BYTES) {
      setError(t('miniapp.card_receipt_refused_TOO_LARGE'));
      return;
    }
    setBusy(true);
    try {
      const imageBase64 = await base64Of(file);
      await api.post(
        MINIAPP_ROUTES.paymentReceipt,
        { paymentId: instruction.paymentId },
        miniAppReceiptResponseSchema,
        { mimeType: file.type, imageBase64 },
      );
      replace({ name: 'pay', paymentId: instruction.paymentId });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const destination = instruction.destination;
  return (
    <main className="page payment-page">
      <h1 className="title">{t('miniapp.card_title')}</h1>
      <ol className="steps">
        <li className="step step-on" aria-current="step">
          {t('miniapp.card_step_transfer')}
        </li>
        <li className="step">{t('miniapp.card_step_receipt')}</li>
        <li className="step">{t('miniapp.card_step_review')}</li>
      </ol>
      <Card className="transfer-amount">
        {/*
         * v0.8.2 hotfix: the amount in RIAL with Toman in brackets, as the bot's card invoice
         * (R8 A2) — the figure a banking app takes, and the one the copy button carries. An
         * amount in neither currency (none is a sales currency) keeps its own figure.
         * R10 B6: and, as on that invoice, ONE amount — no principal and fee apart and never
         * «کارمزد», even on a route that charges a customer fee.
         */}
        <Row
          label={t('miniapp.card_amount')}
          value={
            <strong>
              {instruction.amountRial === null
                ? money(instruction.amount)
                : t('miniapp.card_amount_rial', { amount: instruction.amountRial })}
            </strong>
          }
        />
        {instruction.amountRial !== null && instruction.amountToman !== null && (
          <p className="muted">
            {t('miniapp.card_amount_toman', { amount: instruction.amountToman })}
          </p>
        )}
        <CopyButton
          value={instruction.copyAmount}
          label={t(
            instruction.amountRial === null ? 'miniapp.card_copy' : 'miniapp.card_copy_rial',
          )}
        />
      </Card>
      {destination === null ? (
        <Card>
          <p>{t('miniapp.card_no_destination')}</p>
        </Card>
      ) : (
        <Card className="transfer-card">
          <Row label={t('miniapp.card_number')} value={<Ltr>{destination.cardNumber}</Ltr>} />
          {destination.holderName !== null && (
            <p className="muted">{t('miniapp.card_holder', { holder: destination.holderName })}</p>
          )}
          {destination.bankName !== null && (
            <p className="muted">{t('miniapp.card_bank', { bank: destination.bankName })}</p>
          )}
          <CopyButton value={destination.copyCardNumber} label={t('miniapp.card_copy')} />
        </Card>
      )}
      <Card>
        <Row label={t('miniapp.card_reference')} value={<Ltr>{instruction.reference}</Ltr>} />
        {instruction.expiresAt !== null && (
          <p className="muted">
            {t('miniapp.card_deadline', { at: dateTime(instruction.expiresAt) })}
          </p>
        )}
      </Card>
      <Card className="receipt-panel">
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
        {error !== null && <p className="error">{error}</p>}
      </Card>
    </main>
  );
}
