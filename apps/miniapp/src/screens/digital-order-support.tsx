import { useId, useState } from 'react';
import {
  MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE,
  miniAppDigitalOrderSupportSchema,
  publicCodeFromSearch,
} from '@nexa/contracts';
import { SUPPORT_PAYMENT_STATE_LABELS_FA, SUPPORT_REFUND_STATE_LABELS_FA } from '@nexa/i18n';
import { ApiError } from '../api.js';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { openTelegram } from '../telegram.js';
import { Button, Card, Loading, Ltr, Row, useLoad } from '../ui.js';

// The support tab accepts a public reference. Order detail can supply its own reference directly.
export function DigitalOrderSupportPanel({ orderCode }: { readonly orderCode?: string }) {
  const code = orderCode === undefined ? null : publicCodeFromSearch(orderCode);
  return code === null ? <OrderCodeLookup /> : <OrderSupport key={code} code={code} />;
}

function OrderCodeLookup() {
  const [reference, setReference] = useState('');
  const [lookup, setLookup] = useState<{ code: string; attempt: number } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  return (
    <>
      <Card>
        <form
          className="compose"
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = publicCodeFromSearch(reference);
            setInvalid(parsed === null);
            setLookup((previous) =>
              parsed === null ? null : { code: parsed, attempt: (previous?.attempt ?? 0) + 1 },
            );
          }}
        >
          <label className="field">
            {t('miniapp.digital_support_code')}
            <input
              dir="ltr"
              value={reference}
              maxLength={32}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : undefined}
              onChange={(event) => {
                setReference(event.target.value);
                setInvalid(false);
                setLookup(null);
              }}
            />
          </label>
          {invalid && (
            <p id={errorId} className="error" role="alert">
              {t('miniapp.digital_support_invalid_code')}
            </p>
          )}
          <Button type="submit" primary disabled={reference.trim() === ''}>
            {t('miniapp.digital_support_lookup')}
          </Button>
        </form>
      </Card>
      {lookup !== null && (
        <OrderSupport key={`${lookup.code}:${lookup.attempt}`} code={lookup.code} />
      )}
    </>
  );
}

function OrderSupport({ code }: { readonly code: string }) {
  const { api, navigate } = useApp();
  const { loaded, reload } = useLoad(async () => {
    try {
      return await api.get(
        MINIAPP_DIGITAL_ORDER_SUPPORT_ROUTE,
        { orderCode: code },
        miniAppDigitalOrderSupportSchema,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }, [api, code]);

  return (
    <Loading loaded={loaded} reload={reload}>
      {(support) => {
        if (support === null) {
          return (
            <p className="muted" role="status">
              {t('miniapp.digital_support_not_found')}
            </p>
          );
        }
        const { mode, order, supportUrl } = support;
        return (
          <Card>
            <Row label={t('miniapp.digital_support_code')} value={<Ltr>{support.orderCode}</Ltr>} />
            <Row label={t('miniapp.digital_support_product')} value={order.productTitle} />
            <Row label={t('miniapp.digital_support_variant')} value={order.variantTitle} />
            {order.region !== null && (
              <Row label={t('miniapp.digital_support_region')} value={order.region} />
            )}
            <Row label={t('miniapp.digital_support_quantity')} value={order.quantity} />
            <Row
              label={t('miniapp.digital_support_order_status')}
              value={t(`miniapp.pay_order_state_${order.orderState}`)}
            />
            {order.paymentStates.length > 0 && (
              <Row
                label={t('miniapp.digital_support_payment_status')}
                value={order.paymentStates
                  .map((state) => SUPPORT_PAYMENT_STATE_LABELS_FA[state])
                  .join(t('miniapp.list_separator'))}
              />
            )}
            {order.fulfillmentState !== null && (
              <Row
                label={t('miniapp.digital_support_fulfillment_status')}
                value={t(
                  order.fulfillmentState === 'DELIVERED'
                    ? 'miniapp.digital_support_delivered'
                    : 'miniapp.digital_support_refund_requested',
                )}
              />
            )}
            {order.refundStates.length > 0 && (
              <Row
                label={t('miniapp.digital_support_refund_status')}
                value={order.refundStates
                  .map((state) => SUPPORT_REFUND_STATE_LABELS_FA[state])
                  .join(t('miniapp.list_separator'))}
              />
            )}
            {supportUrl === null ? (
              <p className="muted">
                {t(
                  mode === 'DISABLED'
                    ? 'miniapp.digital_support_disabled'
                    : 'miniapp.digital_support_no_contact',
                )}
              </p>
            ) : (
              <>
                <p className="muted">{t('miniapp.digital_support_contact_hint')}</p>
                <Button onClick={() => openTelegram(supportUrl)}>
                  {t('miniapp.support_contact')}
                </Button>
              </>
            )}
            {mode === 'HUMAN_HANDOFF_ONLY' && (
              <Button primary onClick={() => navigate({ name: 'ticket-new', orderCode: code })}>
                {t('miniapp.support_new_ticket')}
              </Button>
            )}
          </Card>
        );
      }}
    </Loading>
  );
}
