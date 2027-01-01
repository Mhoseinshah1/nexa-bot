import { titleText } from '../digits';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIGITAL_MANUAL_DELIVERY_HOURS_MAX,
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  DIGITAL_REFUND_REQUEST_STATES,
  type DigitalManualCommand,
  type DigitalManualDetail,
  type DigitalManualListQuery,
  type DigitalRefundRequest,
  type DigitalRefundRequestState,
} from '@nexa/contracts';
import {
  commandManualDelivery,
  decideDigitalRefundRequest,
  fetchDigitalRefundRequests,
  fetchManualDeliveries,
  fetchManualDelivery,
  fetchDeliverySupplierOptions,
} from '../api/client';
import { formatNumber, formatTimestamp } from '../format';
import { latinDigits } from '../ui/jalali';
import { t, type WebKey } from '../i18n/web.fa';
import { useLinkHandler } from '../router';
import { useSubmissionKey } from '../submission-key';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DataTable,
  Empty,
  ErrorRef,
  Field,
  Input,
  KV,
  PageHead,
  Select,
  StateSwitch,
  Textarea,
} from '../ui/kit';
import { Drawer } from '../ui/overlays';
import { CodeText } from '../ui/record-ref';
import { useConfirmedClose } from '../ui/unsaved';
import { messageFor } from './settings';

type ManualState = DigitalManualDetail['state'];
const STATES: Readonly<Record<ManualState, WebKey>> = {
  QUEUED: 'web.digital_delivery_queued',
  CLAIMED: 'web.digital_delivery_claimed',
  EXECUTING: 'web.digital_delivery_executing',
  RECONCILING: 'web.digital_delivery_reconciling',
  DELIVERED: 'web.digital_order_delivered',
  REFUND_REQUESTED: 'web.digital_order_refund_requested',
  REFUNDED: 'web.digital_delivery_refunded',
};
const TONES = { QUEUED: 'warn', RECONCILING: 'danger', DELIVERED: 'ok' } as const;
const toneOf = (state: ManualState) =>
  state in TONES ? TONES[state as keyof typeof TONES] : 'neutral';

function Failure({ error }: { readonly error: unknown }) {
  return (
    <Banner tone="danger">
      {messageFor(error)} <ErrorRef error={error} />
    </Banner>
  );
}

function OrderLink({ id, code }: { readonly id: string; readonly code: string | null }) {
  return (
    <a href={`/virtual-services/orders/${encodeURIComponent(id)}`} onClick={useLinkHandler()}>
      {code === null ? t('web.digital_payment_open_order') : <CodeText code={code} />}
    </a>
  );
}

function Pager({
  history,
  next,
  go,
}: {
  readonly history: readonly string[];
  readonly next: string | null;
  readonly go: (history: string[]) => void;
}) {
  if (history.length === 0 && next === null) return null;
  return (
    <div className="form-actions">
      <Button disabled={history.length === 0} onClick={() => go(history.slice(0, -1))}>
        {t('web.digital_payment_previous_page')}
      </Button>
      <Button
        disabled={next === null}
        onClick={() => {
          if (next !== null) go([...history, next]);
        }}
      >
        {t('web.digital_payment_next_page')}
      </Button>
    </div>
  );
}

/** Paid orders waiting for a person, the longest waiting first. */
export function DigitalDeliveriesPage({
  denied,
  mayReconcile,
  mayManage,
}: {
  readonly mayManage: boolean;
  readonly denied: boolean;
  /** `digital.reconcile`: settles work whose outcome is not known. */
  readonly mayReconcile: boolean;
}) {
  const [state, setState] = useState<DigitalManualListQuery['state']>('OPEN');
  const [history, setHistory] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const cursor = history.at(-1) ?? null;
  const result = useQuery({
    queryKey: ['digital-deliveries', state, cursor],
    queryFn: () => fetchManualDeliveries(state, cursor),
    enabled: !denied,
  });
  const totals = result.data?.totals;
  const open = (['QUEUED', 'CLAIMED', 'EXECUTING', 'RECONCILING'] as const).reduce(
    (sum, one) => sum + (totals?.[one] ?? 0),
    0,
  );
  const filters: [DigitalManualListQuery['state'], WebKey, number][] = [
    ['OPEN', 'web.digital_delivery_open', open],
    ...DIGITAL_MANUAL_FULFILLMENT_STATES.filter((one) => one !== 'REFUNDED').map(
      (one): [ManualState, WebKey, number] => [one, STATES[one], totals?.[one] ?? 0],
    ),
  ];
  return (
    <>
      <PageHead title={t('web.digital_deliveries')} />
      {!denied && (
        <div className="lc-seg gl-states" role="group" aria-label={t('web.status')}>
          {filters.map(([value, label, total]) => (
            <button
              key={value}
              type="button"
              aria-pressed={state === value}
              onClick={() => {
                setHistory([]);
                setState(value);
              }}
            >
              {t(label)} <small>{formatNumber(total)}</small>
            </button>
          ))}
        </div>
      )}
      <StateSwitch
        query={result}
        denied={denied}
        isEmpty={result.data?.items.length === 0}
        empty={<Empty title={t('web.digital_deliveries_empty')} />}
      >
        {result.data !== undefined && (
          <Card className="dg-card" tight>
            <DataTable
              caption={t('web.digital_deliveries')}
              rows={result.data.items}
              rowKey={(row) => row.id}
              columns={[
                {
                  key: 'product',
                  header: t('web.digital_payment_for'),
                  render: (row) => (
                    <>
                      <b>{titleText(row.productTitle)}</b> · {titleText(row.variantTitle)}
                    </>
                  ),
                },
                {
                  key: 'order',
                  header: t('web.digital_payment_order'),
                  render: (row) => <OrderLink id={row.orderId} code={row.orderCode} />,
                },
                {
                  key: 'state',
                  header: t('web.status'),
                  render: (row) => (
                    <Badge dot tone={toneOf(row.state)}>
                      {t(STATES[row.state])}
                    </Badge>
                  ),
                },
                {
                  key: 'deadline',
                  header: t('web.digital_delivery_deadline'),
                  render: (row) => <bdi dir="ltr">{formatTimestamp(row.deadline)}</bdi>,
                },
                {
                  key: 'open',
                  header: t('web.digital_delivery_work'),
                  render: (row) => (
                    <Button
                      size="sm"
                      aria-label={`${t('web.digital_delivery_work')} ${row.orderCode ?? row.productTitle}`}
                      onClick={() => setChosen(row.id)}
                    >
                      {t('web.digital_delivery_work')}
                    </Button>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </StateSwitch>
      <Pager history={history} next={result.data?.nextCursor ?? null} go={setHistory} />
      {chosen !== null && (
        <DeliveryDrawer
          key={chosen}
          id={chosen}
          mayReconcile={mayReconcile}
          mayManage={mayManage}
          onClose={() => setChosen(null)}
        />
      )}
    </>
  );
}

type Command = DigitalManualCommand extends infer One
  ? One extends unknown
    ? Omit<One, 'idempotencyKey'>
    : never
  : never;

function DeliveryDrawer({
  id,
  mayReconcile,
  mayManage,
  onClose,
}: {
  readonly mayManage: boolean;
  readonly id: string;
  readonly mayReconcile: boolean;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const [dirty, setDirty] = useState(false);
  const { requestClose, dialog } = useConfirmedClose(dirty, onClose);
  const submission = useSubmissionKey();
  const detail = useQuery({
    queryKey: ['digital-delivery', id],
    queryFn: () => fetchManualDelivery(id),
  });
  const refresh = async () => {
    setDirty(false);
    await Promise.all([
      client.invalidateQueries({ queryKey: ['digital-delivery', id] }),
      client.invalidateQueries({ queryKey: ['digital-deliveries'] }),
    ]);
  };
  const run = useMutation({
    mutationFn: (command: Command) =>
      commandManualDelivery(id, {
        ...command,
        idempotencyKey: submission.current(command),
      } as DigitalManualCommand),
    onSuccess: async () => {
      submission.settle();
      await refresh();
    },
    onError: (error) => submission.settleOn(error, { onConflict: () => void refresh() }),
  });
  return (
    <>
      <Drawer open wide title={t('web.digital_delivery_work')} onClose={requestClose}>
        <StateSwitch query={detail}>
          {detail.data !== undefined && (
            <div className="dg-editor">
              <DeliveryFacts detail={detail.data} />
              {run.isError && <Failure error={run.error} />}
              <DeliveryActions
                key={`${detail.data.state}:${String(detail.data.leaseVersion)}`}
                detail={detail.data}
                busy={run.isPending}
                mayReconcile={mayReconcile}
                mayManage={mayManage}
                run={(command) => run.mutate(command)}
                onTyping={() => setDirty(true)}
              />
              <DeliveryHistory detail={detail.data} />
            </div>
          )}
        </StateSwitch>
      </Drawer>
      {dialog}
    </>
  );
}

const inputRows = (inputs: Readonly<Record<string, unknown>>): [ReactNode, ReactNode][] =>
  Object.entries(inputs).map(([key, value]) => [
    key,
    <bdi key={key} dir="auto">
      {String(value)}
    </bdi>,
  ]);

function DeliveryFacts({ detail }: { readonly detail: DigitalManualDetail }) {
  return (
    <Card>
      <KV
        columns
        items={[
          [
            t('web.status'),
            <Badge key="s" dot tone={toneOf(detail.state)}>
              {t(STATES[detail.state])}
            </Badge>,
          ],
          [
            t('web.digital_payment_for'),
            titleText(`${detail.productTitle} · ${detail.variantTitle}`),
          ],
          [t('web.order_quantity'), formatNumber(detail.quantity)],
          [
            t('web.digital_payment_order'),
            <OrderLink key="o" id={detail.orderId} code={detail.orderCode} />,
          ],
          [t('web.order_settled_at'), formatTimestamp(detail.paidAt)],
          [t('web.digital_delivery_deadline'), formatTimestamp(detail.deadline)],
          ...inputRows(detail.publicInputs),
          ...inputRows(detail.privateInputs ?? {}),
        ]}
      />
      <p>{detail.instructionsFa}</p>
      {detail.hasPrivateInputs && detail.privateInputs === null && (
        <p className="muted">{t('web.digital_delivery_private_hidden')}</p>
      )}
      {detail.delivered !== null && (
        <p>
          {t('web.digital_delivery_done_by')
            .replace('{name}', detail.delivered.by)
            .replace('{at}', formatTimestamp(detail.delivered.at))}
          {detail.delivered.note !== null && ` · ${detail.delivered.note}`}
        </p>
      )}
    </Card>
  );
}

/** What can be done with this step now. Each state offers its own moves and no others. */
function DeliveryActions({
  detail,
  busy,
  mayReconcile,
  mayManage,
  run,
  onTyping,
}: {
  readonly mayManage: boolean;
  readonly detail: DigitalManualDetail;
  readonly busy: boolean;
  readonly mayReconcile: boolean;
  readonly run: (command: Command) => void;
  readonly onTyping: () => void;
}) {
  const { state, mine, leaseVersion, intent } = detail;
  const overdue = Date.parse(detail.deadline) <= Date.now();
  const undone =
    state === 'QUEUED' ||
    (state === 'RECONCILING' &&
      (intent === null
        ? detail.noIntentOutcome === 'CLOSED_NO_INTENT'
        : intent.state === 'NOT_EXECUTED'));
  return (
    <>
      {state === 'QUEUED' && !overdue && (
        <Button variant="primary" disabled={busy} onClick={() => run({ action: 'CLAIM' })}>
          {t('web.digital_delivery_claim')}
        </Button>
      )}
      {state === 'CLAIMED' && mine && mayManage && (
        <Card title={t('web.digital_delivery_yours')}>
          <SupplierStart
            stepId={detail.id}
            leaseVersion={leaseVersion}
            busy={busy}
            run={run}
            onTyping={onTyping}
          />
          <NoteForm
            id="release"
            label={'web.digital_delivery_release_reason'}
            submit={'web.digital_delivery_release'}
            confirm={'web.digital_delivery_nothing_done'}
            busy={busy}
            onTyping={onTyping}
            onSubmit={(reason) =>
              run({ action: 'RELEASE', leaseVersion, nothingDone: true, reason })
            }
          />
        </Card>
      )}
      {state === 'EXECUTING' && mine && intent !== null && (
        <Card title={t('web.digital_delivery_hand_over')}>
          <TextForm
            id="complete"
            label={'web.digital_delivery_text'}
            hint={'web.digital_delivery_text_hint'}
            submit={'web.digital_delivery_complete'}
            busy={busy}
            onTyping={onTyping}
            onSubmit={(delivery) =>
              run({ action: 'COMPLETE', leaseVersion, intentId: intent.id, delivery })
            }
          />
          <Button
            disabled={busy}
            onClick={() => run({ action: 'REPORT_UNCERTAIN', leaseVersion, intentId: intent.id })}
          >
            {t('web.digital_delivery_uncertain')}
          </Button>
        </Card>
      )}
      {state === 'RECONCILING' && intent?.state === 'UNCERTAIN' && (
        <Card title={t('web.digital_delivery_settle')}>
          {mayReconcile ? (
            <SettleForm
              busy={busy}
              onTyping={onTyping}
              onSubmit={(rest) => run({ action: 'RECONCILE', intentId: intent.id, ...rest })}
            />
          ) : (
            <p>{t('web.digital_delivery_settle_other')}</p>
          )}
        </Card>
      )}
      {state === 'RECONCILING' && intent === null && !undone && mayReconcile && (
        <Button
          disabled={busy}
          onClick={() =>
            run({ action: 'RECONCILE_UNSTARTED', leaseVersion, evidence: 'NO_COMMITTED_INTENT' })
          }
        >
          {t('web.digital_delivery_close_unstarted')}
        </Button>
      )}
      {(state === 'CLAIMED' || state === 'EXECUTING') && !mine && (
        <Banner slim>
          {t('web.digital_delivery_held').replace(
            '{at}',
            detail.leaseExpiresAt === null ? '—' : formatTimestamp(detail.leaseExpiresAt),
          )}
        </Banner>
      )}
      {undone && (
        <Card title={t('web.digital_delivery_other')}>
          <HoursForm busy={busy} onSubmit={(hours) => run({ action: 'REQUEUE', hours })} />
          <NoteForm
            id="give-up"
            label={'web.digital_delivery_give_up_reason'}
            submit={'web.digital_delivery_give_up'}
            danger
            busy={busy}
            onTyping={onTyping}
            onSubmit={(reason) => run({ action: 'GIVE_UP', reason })}
          />
        </Card>
      )}
    </>
  );
}

function SupplierStart({
  stepId,
  leaseVersion,
  busy,
  run,
  onTyping,
}: {
  readonly stepId: string;
  readonly leaseVersion: number;
  readonly busy: boolean;
  readonly run: (command: Command) => void;
  readonly onTyping: () => void;
}) {
  const [mappingId, setMappingId] = useState('');
  const [amount, setAmount] = useState('');
  const options = useQuery({
    queryKey: ['delivery-suppliers', stepId],
    queryFn: () => fetchDeliverySupplierOptions(stepId),
  });
  const selected = options.data?.items.find((item) => item.id === mappingId);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (mappingId === '') run({ action: 'START', leaseVersion });
        else if (selected !== undefined && /^(0|[1-9][0-9]{0,17})$/u.test(amount))
          run({
            action: 'START',
            leaseVersion,
            supplier: { mappingId, estimatedTotalMinor: amount },
          });
      }}
    >
      <StateSwitch query={options}>
        {options.data !== undefined && options.data.items.length > 0 && (
          <>
            <Field label={t('web.supplier_choose_optional')} htmlFor="supplier-start-mapping">
              <Select
                id="supplier-start-mapping"
                value={mappingId}
                onChange={(event) => {
                  setMappingId(event.target.value);
                  setAmount('');
                  onTyping();
                }}
              >
                <option value="">{t('web.supplier_none')}</option>
                {options.data.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.supplierName} · {item.sku} · {item.currency}
                  </option>
                ))}
              </Select>
            </Field>
            {selected !== undefined && (
              <Field
                label={`${t('web.supplier_estimated_minor')} (${selected.currency})`}
                htmlFor="supplier-start-amount"
              >
                <Input
                  id="supplier-start-amount"
                  dir="ltr"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => {
                    setAmount(latinDigits(event.target.value));
                    onTyping();
                  }}
                />
              </Field>
            )}
          </>
        )}
      </StateSwitch>
      <Button
        type="submit"
        variant="primary"
        disabled={
          busy ||
          (mappingId !== '' && (selected === undefined || !/^(0|[1-9][0-9]{0,17})$/u.test(amount)))
        }
      >
        {t('web.digital_delivery_start')}
      </Button>
    </form>
  );
}

function NoteForm({
  id,
  label,
  submit,
  confirm,
  danger,
  busy,
  onTyping,
  onSubmit,
}: {
  readonly id: string;
  readonly label: WebKey;
  readonly submit: WebKey;
  readonly confirm?: WebKey;
  readonly danger?: boolean;
  readonly busy: boolean;
  readonly onTyping: () => void;
  readonly onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const [sure, setSure] = useState(confirm === undefined);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(note.trim());
      }}
    >
      <Field label={t(label)} htmlFor={`digital-delivery-${id}`}>
        <Input
          id={`digital-delivery-${id}`}
          value={note}
          maxLength={300}
          onChange={(event) => {
            setNote(event.target.value);
            onTyping();
          }}
        />
      </Field>
      {confirm !== undefined && <Checkbox checked={sure} onChange={setSure} label={t(confirm)} />}
      <Button
        type="submit"
        variant={danger === true ? 'danger' : 'default'}
        disabled={busy || !sure || note.trim() === ''}
      >
        {t(submit)}
      </Button>
    </form>
  );
}

function TextForm({
  id,
  label,
  hint,
  submit,
  busy,
  onTyping,
  onSubmit,
}: {
  readonly id: string;
  readonly label: WebKey;
  readonly hint: WebKey;
  readonly submit: WebKey;
  readonly busy: boolean;
  readonly onTyping: () => void;
  readonly onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(text.trim());
      }}
    >
      <Field label={t(label)} htmlFor={`digital-delivery-${id}`} hint={t(hint)}>
        <Textarea
          id={`digital-delivery-${id}`}
          rows={5}
          maxLength={4000}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            onTyping();
          }}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={busy || text.trim() === ''}>
        {t(submit)}
      </Button>
    </form>
  );
}

function SettleForm({
  busy,
  onTyping,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onTyping: () => void;
  readonly onSubmit: (
    result:
      | { outcome: 'EXECUTED'; reason: string; delivery: string }
      | { outcome: 'NOT_EXECUTED'; reason: string },
  ) => void;
}) {
  const [reason, setReason] = useState('');
  const [delivery, setDelivery] = useState('');
  const words = reason.trim();
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    onTyping();
  };
  return (
    <form onSubmit={(event: FormEvent) => event.preventDefault()}>
      <Field label={t('web.digital_delivery_settle_reason')} htmlFor="digital-settle-reason">
        <Input
          id="digital-settle-reason"
          value={reason}
          maxLength={300}
          onChange={(event) => typed(setReason)(event.target.value)}
        />
      </Field>
      <Field
        label={t('web.digital_delivery_text')}
        htmlFor="digital-settle-delivery"
        hint={t('web.digital_delivery_settle_text_hint')}
      >
        <Textarea
          id="digital-settle-delivery"
          rows={3}
          maxLength={4000}
          value={delivery}
          onChange={(event) => typed(setDelivery)(event.target.value)}
        />
      </Field>
      <div className="form-actions">
        <Button
          variant="primary"
          disabled={busy || words === '' || delivery.trim() === ''}
          onClick={() =>
            onSubmit({ outcome: 'EXECUTED', reason: words, delivery: delivery.trim() })
          }
        >
          {t('web.digital_delivery_was_done')}
        </Button>
        <Button
          disabled={busy || words === '' || delivery.trim() !== ''}
          onClick={() => onSubmit({ outcome: 'NOT_EXECUTED', reason: words })}
        >
          {t('web.digital_delivery_was_not_done')}
        </Button>
      </div>
    </form>
  );
}

function HoursForm({
  busy,
  onSubmit,
}: {
  readonly busy: boolean;
  readonly onSubmit: (hours: number) => void;
}) {
  const [hours, setHours] = useState('24');
  const value = Number(hours);
  const valid = Number.isInteger(value) && value >= 1 && value <= DIGITAL_MANUAL_DELIVERY_HOURS_MAX;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      <Field label={t('web.digital_delivery_more_hours')} htmlFor="digital-delivery-hours">
        <Input
          id="digital-delivery-hours"
          type="number"
          dir="ltr"
          min={1}
          max={DIGITAL_MANUAL_DELIVERY_HOURS_MAX}
          value={hours}
          onChange={(event) => setHours(event.target.value)}
        />
      </Field>
      <Button type="submit" disabled={busy || !valid}>
        {t('web.digital_delivery_requeue')}
      </Button>
    </form>
  );
}

const CLAIMS: Readonly<Record<DigitalManualDetail['history'][number]['state'], WebKey>> = {
  ACTIVE: 'web.digital_claim_active',
  RELEASED_SAFE: 'web.digital_claim_released',
  LAPSED: 'web.digital_claim_lapsed',
  CONCLUDED: 'web.digital_claim_concluded',
};
function DeliveryHistory({ detail }: { readonly detail: DigitalManualDetail }) {
  if (detail.history.length === 0) return null;
  return (
    <Card title={t('web.digital_delivery_history')} tight>
      <DataTable
        caption={t('web.digital_delivery_history')}
        rows={detail.history}
        rowKey={(row) => String(row.version)}
        columns={[
          {
            key: 'operator',
            header: t('web.digital_delivery_operator'),
            render: (row) => row.operator,
          },
          { key: 'state', header: t('web.status'), render: (row) => t(CLAIMS[row.state]) },
          {
            key: 'at',
            header: t('web.digital_payment_recorded_at'),
            render: (row) => <bdi dir="ltr">{formatTimestamp(row.startedAt)}</bdi>,
          },
          {
            key: 'reason',
            header: t('web.digital_delivery_reason'),
            render: (row) => row.reason ?? '—',
          },
        ]}
      />
    </Card>
  );
}

const REQUEST_STATES: Readonly<Record<DigitalRefundRequestState, WebKey>> = {
  REQUESTED: 'web.digital_refund_waiting',
  ACCEPTED: 'web.digital_refund_accepted',
  DECLINED: 'web.digital_refund_declined',
};

/** What customers ask to have refunded. Accepting one owes the money; the order then records it. */
export function DigitalRefundRequestsPage({ denied }: { readonly denied: boolean }) {
  const [state, setState] = useState<DigitalRefundRequestState | null>('REQUESTED');
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1) ?? null;
  const result = useQuery({
    queryKey: ['digital-refund-requests', state, cursor],
    queryFn: () => fetchDigitalRefundRequests(state, cursor),
    enabled: !denied,
  });
  return (
    <>
      <PageHead title={t('web.digital_refund_requests')} />
      {!denied && (
        <div className="lc-seg gl-states" role="group" aria-label={t('web.status')}>
          {[...DIGITAL_REFUND_REQUEST_STATES, null].map((one) => (
            <button
              key={one ?? 'ALL'}
              type="button"
              aria-pressed={state === one}
              onClick={() => {
                setHistory([]);
                setState(one);
              }}
            >
              {t(one === null ? 'web.all' : REQUEST_STATES[one])}
            </button>
          ))}
        </div>
      )}
      <StateSwitch
        query={result}
        denied={denied}
        isEmpty={result.data?.items.length === 0}
        empty={<Empty title={t('web.digital_refund_requests_empty')} />}
      >
        <>
          {result.data?.items.map((request) => (
            <RefundRequest key={request.id} request={request} />
          ))}
        </>
      </StateSwitch>
      <Pager history={history} next={result.data?.nextCursor ?? null} go={setHistory} />
    </>
  );
}

function RefundRequest({ request }: { readonly request: DigitalRefundRequest }) {
  const [note, setNote] = useState('');
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const refresh = () => void client.invalidateQueries({ queryKey: ['digital-refund-requests'] });
  const decide = useMutation({
    mutationFn: decideDigitalRefundRequest,
    onSuccess: () => {
      submission.settle();
      refresh();
    },
    onError: (error) => submission.settleOn(error, { onConflict: refresh }),
  });
  const send = (decision: 'ACCEPT' | 'DECLINE') => {
    const words = note.trim();
    const body = { requestId: request.id, decision, ...(words === '' ? {} : { note: words }) };
    decide.mutate({ ...body, idempotencyKey: submission.current(body) });
  };
  const id = `digital-refund-note-${request.id}`;
  return (
    <Card title={titleText(request.productTitle)}>
      <KV
        columns
        items={[
          [
            t('web.digital_payment_order'),
            <OrderLink key="o" id={request.orderId} code={request.orderCode} />,
          ],
          [t('web.status'), t(REQUEST_STATES[request.state])],
          [t('web.digital_payment_recorded_at'), formatTimestamp(request.createdAt)],
          ...(request.decidedBy === null
            ? []
            : [[t('web.digital_refund_decided_by'), request.decidedBy] as [string, string]]),
        ]}
      />
      <p dir="auto">{request.reason}</p>
      {request.decisionNote !== null && (
        <p className="muted" dir="auto">
          {request.decisionNote}
        </p>
      )}
      {request.state === 'REQUESTED' && (
        <form onSubmit={(event) => event.preventDefault()}>
          <Field
            label={t('web.digital_refund_note')}
            htmlFor={id}
            hint={t('web.digital_refund_note_hint')}
          >
            <Input
              id={id}
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          {decide.isError && <Failure error={decide.error} />}
          <div className="form-actions">
            <Button variant="primary" disabled={decide.isPending} onClick={() => send('ACCEPT')}>
              {t('web.digital_refund_accept')}
            </Button>
            <Button
              disabled={decide.isPending || note.trim().length < 3}
              onClick={() => send('DECLINE')}
            >
              {t('web.digital_refund_decline')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
