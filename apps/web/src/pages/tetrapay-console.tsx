import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  TETRAPAY_SANDBOX_PURPOSES,
  type TetraPayEnvironment,
  type TetraPayEvidence,
  type TetraPayPartialDecision,
  type TetraPaySandboxAttemptView,
} from '@nexa/contracts';
import {
  createTetraPaySandbox,
  decideTetraPayProduction,
  decideTetraPaySandbox,
  fetchTetraPayConsole,
  readTetraPayProduction,
  readTetraPaySandbox,
  setTetraPaySettings,
} from '../api/client';
import { formatMoneyText, formatTimestamp } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Card,
  ConfirmDialog,
  CopyButton,
  Disclosure,
  Field,
  KV,
  Ltr,
  Select,
  ToggleRow,
  useUnsavedChanges,
} from '../ui/kit';
import { CodeText, RecordLink, recordHref } from '../ui/record-ref';
import { ErrorCodeLabel, ErrorRef } from '../ui/technical-details';
import { messageFor } from './settings';

const QUERY_KEY = ['tetrapay-v1'];
const ENVIRONMENT = {
  PRODUCTION: 'web.tetrapay_production',
  SANDBOX: 'web.tetrapay_sandbox',
} as const;
const PURPOSE = {
  WALLET_TOPUP: 'web.tetrapay_wallet',
  PURCHASE: 'web.tetrapay_purchase',
  RENEWAL: 'web.tetrapay_renewal',
} as const;
const STATE = {
  CREATING: 'web.tetrapay_state_creating',
  OPEN: 'web.tetrapay_state_open',
  PAID: 'web.tetrapay_state_paid',
  EXPIRED: 'web.tetrapay_state_expired',
  PURGED: 'web.tetrapay_state_purged',
  REFUSED: 'web.tetrapay_state_refused',
  UNKNOWN: 'web.tetrapay_state_unknown',
} as const;
const STATUS = {
  created: 'web.tetrapay_status_created',
  pending: 'web.tetrapay_status_pending',
  paid: 'web.tetrapay_state_paid',
  expired: 'web.tetrapay_state_expired',
} as const;
const DECISION = {
  accept: 'web.tetrapay_partial_accept',
  reject: 'web.tetrapay_partial_reject',
} as const;

function rial(amountMinor: string | null): string {
  return amountMinor === null ? '—' : formatMoneyText({ amountMinor, currency: 'IRR' });
}

export function TetraPaySettlementFacts({ evidence }: { evidence: TetraPayEvidence }) {
  const figures = evidence.figures;
  const partial = evidence.underpaid;
  return (
    <KV
      items={[
        [t('web.tetrapay_provider_status'), t(STATUS[evidence.status])],
        ...(evidence.method === null
          ? []
          : [
              [
                t('web.tetrapay_method'),
                t(
                  evidence.method === 'online'
                    ? 'web.tetrapay_method_online'
                    : 'web.tetrapay_method_card',
                ),
              ] as [string, string],
            ]),
        ...(figures === null
          ? []
          : [
              [t('web.tetrapay_amount_rial'), rial(figures.amountRial)] as [string, string],
              [t('web.tetrapay_payable'), rial(figures.payableRial)] as [string, string],
              [t('web.tetrapay_received'), rial(figures.receivedRial)] as [string, string],
              [t('web.tetrapay_fee'), rial(figures.feeTotalRial)] as [string, string],
              [t('web.tetrapay_payer_fee'), rial(figures.feePayerRial)] as [string, string],
              [t('web.tetrapay_merchant_fee'), rial(figures.feeMerchantRial)] as [string, string],
              [t('web.tetrapay_net'), rial(figures.netRial)] as [string, string],
            ]),
        ...(partial === null
          ? []
          : [
              [t('web.tetrapay_received'), rial(partial.receivedRial)] as [string, string],
              [t('web.tetrapay_shortfall'), rial(partial.shortfallRial)] as [string, string],
              [t('web.tetrapay_partial_net'), rial(partial.netIfAcceptedRial)] as [string, string],
              [t('web.tetrapay_partial_fee'), rial(partial.feeIfAcceptedRial)] as [string, string],
              [t('web.tetrapay_decide_by'), formatTimestamp(partial.decideBy)] as [string, string],
            ]),
      ]}
    />
  );
}

export function TetraPayProductionStatus({ paymentId }: { paymentId: string }) {
  const status = useMutation({ mutationFn: () => readTetraPayProduction(paymentId) });
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={status.isPending}
        onClick={() => status.mutate()}
      >
        {t('web.tetrapay_read')}
      </button>
      {status.error && (
        <Banner tone="danger">
          {messageFor(status.error)} <ErrorRef error={status.error} />
        </Banner>
      )}
      {status.data?.kind === 'OBSERVED' && (
        <TetraPaySettlementFacts evidence={status.data.evidence} />
      )}
      {status.data !== undefined && status.data.kind !== 'OBSERVED' && (
        <ErrorCodeLabel code={status.data.code} />
      )}
    </>
  );
}

type Settings = { environment: TetraPayEnvironment; perPaymentWebhook: boolean };
type PartialAction = {
  environment: TetraPayEnvironment;
  id: string;
  decision: TetraPayPartialDecision;
};

export function TetraPayConsolePanel({ mayEdit }: { mayEdit: boolean }) {
  const cache = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: fetchTetraPayConsole });
  const [settingsDraft, setSettingsDraft] = useState<Settings | null>(null);
  const [settingsConfirm, setSettingsConfirm] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<PartialAction | null>(null);
  const [purpose, setPurpose] = useState<TetraPaySandboxAttemptView['purpose']>('WALLET_TOPUP');
  const [amountRial, setAmountRial] = useState('');
  const [bot, setBot] = useState<string | null>(null);
  const [allowPartial, setAllowPartial] = useState(false);
  const [latestRead, setLatestRead] = useState<TetraPaySandboxAttemptView | null>(null);
  const settingsKey = useSubmissionKey();
  const attemptKey = useSubmissionKey();
  const decisionKey = useSubmissionKey();

  function reload() {
    void cache.invalidateQueries({ queryKey: QUERY_KEY });
  }
  const settings = useMutation({
    mutationFn: (draft: Settings) =>
      setTetraPaySettings({ ...draft, idempotencyKey: settingsKey.current(draft) }),
    onSuccess: (data) => {
      cache.setQueryData(QUERY_KEY, data);
      settingsKey.settle();
      setSettingsDraft(null);
      setSettingsConfirm(false);
      void cache.invalidateQueries({ queryKey: ['payment-gateways'] });
    },
    onError: (error) => settingsKey.settleOn(error),
  });
  const create = useMutation({
    mutationFn: (draft: {
      purpose: typeof purpose;
      amountRial: string;
      botInstanceId: string;
      allowPartial: boolean;
    }) => createTetraPaySandbox({ ...draft, idempotencyKey: attemptKey.current(draft) }),
    onSuccess: () => {
      attemptKey.settle();
      reload();
    },
    onError: (error) => attemptKey.settleOn(error),
  });
  const read = useMutation({
    mutationFn: ({ id, operation }: { id: string; operation: 'status' | 'verify' }) =>
      readTetraPaySandbox(id, operation),
    onSuccess: (value, input) => {
      setLatestRead(input.operation === 'status' ? value : null);
      reload();
    },
  });
  const decision = useMutation({
    mutationFn: async (input: PartialAction) => {
      const key = decisionKey.current(input);
      if (input.environment === 'SANDBOX') {
        await decideTetraPaySandbox(input.id, input.decision, key);
      } else {
        await decideTetraPayProduction(input.id, input.decision, key);
      }
    },
    onSuccess: () => {
      decisionKey.settle();
      setPendingDecision(null);
      setLatestRead(null);
      reload();
    },
    onError: (error) => decisionKey.settleOn(error),
  });
  const data = query.data;
  const dirty =
    settingsDraft !== null &&
    (settingsDraft.environment !== data?.environment ||
      settingsDraft.perPaymentWebhook !== data?.perPaymentWebhook);
  useUnsavedChanges(mayEdit && dirty);
  if (query.isPending)
    return (
      <Card title={t('web.tetrapay_environment')}>
        <p>{t('web.loading')}</p>
      </Card>
    );
  if (data === undefined)
    return (
      <Banner tone="danger">
        {messageFor(query.error)} <ErrorRef error={query.error} />
      </Banner>
    );

  const draft = settingsDraft ?? {
    environment: data.environment,
    perPaymentWebhook: data.perPaymentWebhook,
  };
  const botId = bot ?? data.bots[0]?.id ?? '';
  const busy = settings.isPending || create.isPending || read.isPending || decision.isPending;
  const error = settings.error ?? create.error ?? read.error ?? decision.error;
  const decisionButtons = (
    environment: TetraPayEnvironment,
    id: string,
    mayAccept: boolean,
    retry?: TetraPayPartialDecision | null,
  ) => (
    <div className="row-actions">
      {mayAccept && retry !== 'reject' && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => setPendingDecision({ environment, id, decision: 'accept' })}
        >
          {t(DECISION.accept)}
        </button>
      )}
      {retry !== 'accept' && (
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => setPendingDecision({ environment, id, decision: 'reject' })}
        >
          {t(DECISION.reject)}
        </button>
      )}
    </div>
  );

  return (
    <>
      <Card title={t('web.tetrapay_environment')}>
        <Badge tone={data.environment === 'SANDBOX' ? 'warn' : 'ok'}>
          {t(ENVIRONMENT[data.environment])}
        </Badge>
        {(data.environment === 'SANDBOX' || draft.environment === 'SANDBOX') && (
          <Banner tone="warn">{t('web.tetrapay_sandbox_warning')}</Banner>
        )}
        {mayEdit && (
          <>
            <Field label={t('web.tetrapay_environment')} htmlFor="tetrapay-mode">
              <Select
                id="tetrapay-mode"
                disabled={busy}
                value={draft.environment}
                onChange={(e) =>
                  setSettingsDraft({
                    ...draft,
                    environment: e.target.value === 'SANDBOX' ? 'SANDBOX' : 'PRODUCTION',
                  })
                }
              >
                <option value="PRODUCTION">{t(ENVIRONMENT.PRODUCTION)}</option>
                <option value="SANDBOX">{t(ENVIRONMENT.SANDBOX)}</option>
              </Select>
            </Field>
            <ToggleRow
              title={t('web.tetrapay_per_payment_webhook')}
              description={t('web.tetrapay_per_payment_webhook_hint')}
              checked={draft.perPaymentWebhook}
              disabled={busy}
              onChange={(perPaymentWebhook) => setSettingsDraft({ ...draft, perPaymentWebhook })}
            />
            <button
              type="button"
              className="btn primary"
              disabled={!dirty || busy}
              onClick={() => setSettingsConfirm(true)}
            >
              {t('web.payment_gateway_save')}
            </button>
          </>
        )}
        {data.sandboxWebhookUrl !== null && (
          <KV
            items={[
              [
                t('web.tetrapay_sandbox_webhook'),
                <span key="sandbox-hook">
                  <Ltr>{data.sandboxWebhookUrl}</Ltr> <CopyButton value={data.sandboxWebhookUrl} />
                </span>,
              ],
            ]}
          />
        )}
      </Card>
      {error !== null && (
        <Banner tone="danger">
          {messageFor(error)} <ErrorRef error={error} />
        </Banner>
      )}
      {mayEdit && (data.environment === 'SANDBOX' || data.attempts.length > 0) && (
        <Card title={t('web.tetrapay_sandbox_runs')}>
          {data.environment === 'SANDBOX' && (
            <>
              <Field label={t('web.tetrapay_purpose')} htmlFor="tetrapay-purpose">
                <Select
                  id="tetrapay-purpose"
                  value={purpose}
                  onChange={(e) => {
                    const selected = TETRAPAY_SANDBOX_PURPOSES.find(
                      (item) => item === e.target.value,
                    );
                    if (selected !== undefined) setPurpose(selected);
                  }}
                >
                  {TETRAPAY_SANDBOX_PURPOSES.map((item) => (
                    <option key={item} value={item}>
                      {t(PURPOSE[item])}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('web.tetrapay_amount_rial')} htmlFor="tetrapay-amount">
                <input
                  id="tetrapay-amount"
                  className="input"
                  dir="ltr"
                  inputMode="numeric"
                  maxLength={18}
                  value={amountRial}
                  onChange={(e) => setAmountRial(e.target.value)}
                />
              </Field>
              <Field label={t('web.tetrapay_test_bot')} htmlFor="tetrapay-bot">
                <Select
                  id="tetrapay-bot"
                  dir="ltr"
                  value={botId}
                  onChange={(e) => setBot(e.target.value)}
                >
                  {data.bots.map(({ id, username }) => (
                    <option key={id} value={id}>
                      @{username}
                    </option>
                  ))}
                </Select>
              </Field>
              <ToggleRow
                title={t('web.tetrapay_allow_partial')}
                checked={allowPartial}
                disabled={busy}
                onChange={setAllowPartial}
              />
              <button
                type="button"
                className="btn primary"
                disabled={busy || !/^[1-9][0-9]{0,17}$/u.test(amountRial) || !botId}
                onClick={() =>
                  create.mutate({ purpose, amountRial, botInstanceId: botId, allowPartial })
                }
              >
                {t('web.tetrapay_create')}
              </button>
            </>
          )}
          {data.attempts.length === 0 && <p className="muted">{t('web.tetrapay_no_attempts')}</p>}
          {data.attempts.map((attempt) => {
            const current = latestRead?.id === attempt.id ? latestRead : attempt;
            const active = attempt.state === 'OPEN' || attempt.state === 'UNKNOWN';
            return (
              <Disclosure
                key={attempt.id}
                summary={
                  <span>
                    {t(PURPOSE[attempt.purpose])} · {rial(attempt.amountRial)} ·{' '}
                    {t(STATE[attempt.state])}
                  </span>
                }
              >
                <KV
                  items={[[t('web.tetrapay_retention'), formatTimestamp(attempt.retainedUntil)]]}
                />
                {current.errorCode !== null && <ErrorCodeLabel code={current.errorCode} />}
                {current.evidence !== null && (
                  <TetraPaySettlementFacts evidence={current.evidence} />
                )}
                {attempt.testCreditRial !== null && (
                  <KV items={[[t('web.tetrapay_test_credit'), rial(attempt.testCreditRial)]]} />
                )}
                {attempt.testEntitlement && (
                  <Banner tone="info">{t('web.tetrapay_test_entitlement')}</Banner>
                )}
                <div className="row-actions">
                  {attempt.paymentUrl !== null && (
                    <a className="btn" href={attempt.paymentUrl} target="_blank" rel="noreferrer">
                      {t('web.tetrapay_open_payment')}
                    </a>
                  )}
                  {attempt.botPaymentUrl !== null && (
                    <a
                      className="btn"
                      href={attempt.botPaymentUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t('web.tetrapay_open_bot')}
                    </a>
                  )}
                  {active && (
                    <>
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => read.mutate({ id: attempt.id, operation: 'status' })}
                      >
                        {t('web.tetrapay_read')}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => read.mutate({ id: attempt.id, operation: 'verify' })}
                      >
                        {t('web.tetrapay_verify')}
                      </button>
                    </>
                  )}
                </div>
                {active &&
                  attempt.evidence?.underpaid != null &&
                  decisionButtons('SANDBOX', attempt.id, true)}
              </Disclosure>
            );
          })}
        </Card>
      )}
      {data.productionUnderpayments.length > 0 && (
        <Card title={t('web.tetrapay_production_underpayments')}>
          {data.productionUnderpayments.map((item) => (
            <Disclosure
              key={item.paymentId}
              summary={
                <span>
                  {t(item.walletTopup ? 'web.tetrapay_wallet' : 'web.tetrapay_purchase')} ·{' '}
                  <CodeText code={item.paymentCode} />
                </span>
              }
            >
              <RecordLink
                href={recordHref.payment(item.paymentId)}
                id={item.paymentId}
                code={item.paymentCode}
              />
              <TetraPaySettlementFacts evidence={item.evidence} />
              {!item.walletTopup && (
                <Banner tone="warn">{t('web.tetrapay_order_underpaid')}</Banner>
              )}
              {item.responseCode === 'RETRY_ALLOWED' ? (
                decisionButtons('PRODUCTION', item.paymentId, item.canAccept, item.decision)
              ) : item.responseCode === 'UNKNOWN' ? (
                <Banner tone="warn">{t('web.tetrapay_state_unknown')}</Banner>
              ) : item.decision === null || item.responseCode === 'tetrapay.RATE_LIMITED' ? (
                decisionButtons('PRODUCTION', item.paymentId, item.canAccept)
              ) : (
                <Banner tone="info">{t('web.tetrapay_decision_recorded')}</Banner>
              )}
              {item.responseCode !== null &&
                !['OK', 'UNKNOWN', 'RETRY_ALLOWED'].includes(item.responseCode) && (
                  <ErrorCodeLabel code={item.responseCode} />
                )}
            </Disclosure>
          ))}
        </Card>
      )}
      {settingsConfirm && (
        <ConfirmDialog
          title={t('web.tetrapay_environment')}
          question={t('web.tetrapay_environment_confirm')}
          confirmLabel={t('web.payment_gateway_save')}
          cancelLabel={t('web.money_cancel')}
          confirmDisabled={busy}
          onConfirm={() => settings.mutate(draft)}
          onCancel={() => setSettingsConfirm(false)}
        />
      )}
      {pendingDecision !== null && (
        <ConfirmDialog
          title={t('web.tetrapay_partial')}
          question={t(
            pendingDecision.decision === 'accept'
              ? 'web.tetrapay_accept_confirm'
              : 'web.tetrapay_reject_confirm',
          )}
          confirmLabel={t(DECISION[pendingDecision.decision])}
          cancelLabel={t('web.money_cancel')}
          confirmDisabled={busy}
          onConfirm={() => decision.mutate(pendingDecision)}
          onCancel={() => setPendingDecision(null)}
        />
      )}
    </>
  );
}
