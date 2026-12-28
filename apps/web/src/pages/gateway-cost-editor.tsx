import { queryState, shownData } from '../view-state';
import { createContext, useContext, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  PAYMENT_GATEWAY_PROVIDERS,
  formatBasisPointsPercent,
  gatewayCostRatesSchema,
  parsePercentBasisPoints,
  type PaymentGatewayProvider,
} from '@nexa/contracts';
import { fetchPaymentGateways } from '../api/client';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { PAYMENT_GATEWAY_LABELS } from '../payment-labels';
import { Icon } from '../ui/icons';
import { Disclosure } from '../ui/kit';

export const MayReadGateways = createContext(false);
type EditorRate = { text: string; basis: 'INITIAL' | 'FINAL' };
type EditorRates = Partial<Record<PaymentGatewayProvider, EditorRate>>;

function start(value: unknown): EditorRates {
  const result = gatewayCostRatesSchema.safeParse(value);
  const fields: EditorRates = {};
  if (result.success) {
    for (const provider of PAYMENT_GATEWAY_PROVIDERS) {
      const row = result.data[provider];
      if (row)
        fields[provider] = { text: formatBasisPointsPercent(row.basisPoints), basis: row.basis };
    }
  }
  return fields;
}

/** Preserve every provider's draft, including rates behind the inactive disclosure.
 * Null points keep an invalid nonempty draft invalid until the user fixes it. The
 * settings registry rejects the whole draft before any mutation can be sent. */
export function GatewayCostRateEditor({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
}) {
  const mayRead = useContext(MayReadGateways);
  const query = useQuery({
    queryKey: ['payment-gateways'],
    queryFn: fetchPaymentGateways,
    enabled: mayRead,
  });
  const gates = mayRead ? shownData(query, queryState(query), query.data)?.gateways : undefined;
  const [fields, setFields] = useState<EditorRates>(() => start(value));
  const names = new Map(gates?.map((g) => [g.provider, g] as const));
  const top = gates
    ? gates
        .filter((g) => g.status === 'ACTIVE')
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((g) => g.provider)
    : [...PAYMENT_GATEWAY_PROVIDERS];
  const rest = PAYMENT_GATEWAY_PROVIDERS.filter((p) => !top.includes(p));
  const count = top.filter((p) => parsePercentBasisPoints(fields[p]?.text ?? '') !== null).length;
  function edit(provider: PaymentGatewayProvider, next: EditorRate) {
    const updated = { ...fields, [provider]: next };
    setFields(updated);
    const rules: Partial<
      Record<PaymentGatewayProvider, { basisPoints: number | null; basis: EditorRate['basis'] }>
    > = {};
    for (const id of PAYMENT_GATEWAY_PROVIDERS) {
      const row = updated[id];
      if (row?.text.trim())
        rules[id] = { basisPoints: parsePercentBasisPoints(row.text), basis: row.basis };
    }
    onChange(rules);
  }
  function line(provider: PaymentGatewayProvider) {
    const providerName = t(PAYMENT_GATEWAY_LABELS[provider]);
    const name = names.get(provider)?.displayName?.trim() || providerName;
    const field = fields[provider] ?? { text: '', basis: 'INITIAL' };
    const rate = field.text.trim() !== '' ? parsePercentBasisPoints(field.text) : null;
    const invalid = !!field.text.trim() && rate === null;
    const identity = name === providerName ? name : name + ' · ' + providerName;
    return (
      <div key={provider} className="fee-line" role="group" aria-label={identity}>
        <div className="fee-id">
          <span className="fee-icon">
            <Icon
              name={
                provider === 'MANUAL_TRANSFER'
                  ? 'bank'
                  : provider === 'TELEGRAM_STARS'
                    ? 'zap'
                    : 'wallet'
              }
              size={17}
            />
          </span>
          <div>
            <strong>{name}</strong>
            {name !== providerName && <small>{providerName}</small>}
          </div>
        </div>
        <div className="fee-rate">
          <label>
            <span>{t('web.fee_rate')}</span>
            <div className="fee-input" data-error={invalid}>
              <input
                inputMode="decimal"
                dir="ltr"
                type="text"
                disabled={disabled}
                placeholder="—"
                value={field.text}
                autoComplete="off"
                aria-label={t('web.fee_rate') + ' ' + identity}
                aria-invalid={invalid}
                aria-describedby={invalid ? 'fee-error-' + provider : undefined}
                onChange={(event) => edit(provider, { ...field, text: event.currentTarget.value })}
              />
              <b aria-hidden="true">{t('web.fee_percent_sign')}</b>
            </div>
          </label>
        </div>
        <label className="fee-basis">
          <span>{t('web.setting_gateway_cost_basis')}</span>
          <select
            aria-label={t('web.setting_gateway_cost_basis') + ' ' + identity}
            disabled={disabled}
            value={field.basis}
            onChange={(event) =>
              edit(provider, {
                ...field,
                basis: event.target.value === 'FINAL' ? 'FINAL' : 'INITIAL',
              })
            }
          >
            <option value="INITIAL">{t('web.setting_gateway_cost_initial')}</option>
            <option value="FINAL">{t('web.setting_gateway_cost_final')}</option>
          </select>
        </label>
        {invalid && (
          <span className="fee-error small danger" id={'fee-error-' + provider} role="alert">
            {t('web.fee_invalid')}
          </span>
        )}
      </div>
    );
  }
  if (mayRead && query.isPending) return <p className="muted small">{t('web.loading')}</p>;
  return (
    <div className="fee-bank">
      <div className="fee-intro">
        <strong>{gates ? t('web.fee_active') : t('web.setting_gateway_cost_provider')}</strong>
        <span role="status">
          {t('web.fee_count')
            .replace('{n}', formatNumber(count))
            .replace('{total}', formatNumber(top.length))}
        </span>
      </div>
      {mayRead && queryState(query) === 'error' && (
        <p className="warn small">{t('web.fee_status_unavailable')}</p>
      )}
      <p className="small muted">{t('web.fee_hint')}</p>
      <div className="fee-matrix">
        <div className="fee-head" aria-hidden="true">
          <span>{t('web.setting_gateway_cost_provider')}</span>
          <span>{t('web.fee_rate')}</span>
          <span>{t('web.setting_gateway_cost_basis')}</span>
        </div>
        {top.map(line)}
        {!top.length && <p className="muted small">{t('web.fee_none')}</p>}
        {!!rest.length && (
          <Disclosure
            className="fee-rest"
            summary={t('web.fee_more') + ' (' + formatNumber(rest.length) + ')'}
          >
            {rest.map(line)}
          </Disclosure>
        )}
      </div>
    </div>
  );
}
