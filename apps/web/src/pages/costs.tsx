import { Drawer } from '../ui/overlays';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  COST_BASES,
  COST_COMPONENTS,
  COST_EVIDENCE_KINDS,
  COST_SUBJECTS,
  CURRENCY_CODES,
  CURRENCY_EXPONENT,
  PRODUCT_PAGE_MAX,
  RULE_COST_COMPONENTS,
  costAmountSchema,
  type CostBasis,
  type CostComponent,
  type CostEvidenceKind,
  type CostRule,
  type CostSubject,
  type CurrencyCode,
  type OrderCost,
  type OrderCostObservation,
  type OrderCostStatus,
  type RuleCostComponent,
} from '@nexa/contracts';
import {
  ApiError,
  fetchCostRules,
  fetchOrderCost,
  fetchPanels,
  fetchProducts,
  recordCostObservation,
  recordCostRule,
} from '../api/client';
import { errorText } from '../error-text';
import { currencyLabel, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { latinDigits } from '../ui/jalali';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  CursorPager,
  DataTable,
  Empty,
  Field,
  Input,
  KV,
  Money,
  Select,
  StateSwitch,
  useDiscardGuard,
  useReportDirty,
  useToast,
  useUnsavedChanges,
  type Column,
} from '../ui/kit';
import { keepPageWhileTurning } from '../ui/paging';

const COMPONENTS: Readonly<Record<CostComponent, WebKey>> = {
  PROCUREMENT: 'web.cost_component_procurement',
  SUPPLIER: 'web.cost_component_supplier',
  PROVIDER: 'web.cost_component_provider',
  PAYMENT_FEE: 'web.cost_component_fee',
  COMPENSATION: 'web.cost_component_compensation',
};
const BASES: Readonly<Record<CostBasis, WebKey>> = {
  PER_ORDER: 'web.cost_basis_order',
  PER_GB: 'web.cost_basis_gb',
  PER_DAY: 'web.cost_basis_day',
};
const SUBJECTS: Readonly<Record<CostSubject, WebKey>> = {
  PRODUCT: 'web.cost_subject_product',
  PANEL: 'web.cost_subject_panel',
};
const EVIDENCE: Readonly<Record<CostEvidenceKind, WebKey>> = {
  INVOICE: 'web.cost_evidence_invoice',
  STATEMENT: 'web.cost_evidence_statement',
  PROVIDER_REPORT: 'web.cost_evidence_report',
};
const STATUSES: Readonly<Record<OrderCostStatus, WebKey>> = {
  NOT_CAPTURED: 'web.cost_status_not_captured',
  UNKNOWN: 'web.cost_status_unknown',
  PARTIAL: 'web.cost_status_partial',
  RECORDED: 'web.cost_status_recorded',
};

/** «2.5» of a currency with two decimals is `250`; more decimals than it has is no amount. */
export function minorOf(text: string, currency: CurrencyCode): string | null {
  const exponent = CURRENCY_EXPONENT[currency];
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(latinDigits(text.trim()).replace(/\u066B/gu, '.'));
  const fraction = match?.[2] ?? '';
  if (match?.[1] === undefined || fraction.length > exponent) return null;
  const minor = BigInt(match[1] + fraction.padEnd(exponent, '0')).toString();
  return costAmountSchema.safeParse(minor).success ? minor : null;
}

function Amount({ minor, currency }: { minor: string | null; currency: CurrencyCode }) {
  return minor === null ? (
    <span className="muted">{t('web.cost_unknown')}</span>
  ) : (
    <Money value={{ amountMinor: minor, currency }} />
  );
}

function Pick<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  disabled?: boolean;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <Select
        id={id}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          const chosen = options.find(([one]) => one === event.target.value);
          if (chosen !== undefined) onChange(chosen[0]);
        }}
      >
        {options.map(([one, text]) => (
          <option key={one} value={one}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const labelled = <Value extends string>(
  values: readonly Value[],
  labels: Readonly<Record<Value, WebKey>>,
) => values.map((value) => [value, t(labels[value])] as const);
const CURRENCIES = CURRENCY_CODES.map((code) => [code, currencyLabel(code)] as const);

function Text({
  label,
  value,
  onChange,
  hint,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} {...(hint === undefined ? {} : { hint })}>
      <Input
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

/** W12: what the owner says things cost. Every row stays: a change is a new one. */
export function CostRules({ mayEdit }: { mayEdit: boolean }) {
  const [adding, setAdding] = useState(false);
  const guard = useDiscardGuard();
  const [trail, setTrail] = useState<readonly string[]>([]);
  const cursor = trail.at(-1);
  const page = useQuery(
    keepPageWhileTurning({
      queryKey: ['costs', 'rules', cursor ?? null],
      queryFn: ({ signal }) => fetchCostRules(cursor, signal),
    }),
  );
  const rows = page.data?.items ?? [];
  const next = page.data?.nextCursor ?? null;
  const columns: Column<CostRule>[] = [
    {
      key: 'subject',
      header: t('web.cost_subject'),
      render: (row) => (
        <>
          {t(SUBJECTS[row.subject])}: {row.subjectTitle ?? row.subjectId}
        </>
      ),
      wrap: true,
    },
    {
      key: 'component',
      header: t('web.cost_component'),
      render: (row) => t(COMPONENTS[row.component]),
    },
    {
      key: 'amount',
      header: t('web.cost_amount'),
      render: (row) => (
        <>
          <Amount minor={row.amountMinor} currency={row.currency} /> {t(BASES[row.basis])}
        </>
      ),
    },
    {
      key: 'from',
      header: t('web.cost_effective_from'),
      render: (row) => formatTimestamp(row.effectiveFrom),
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) => (
        <Badge tone={row.inForce ? 'ok' : 'neutral'}>
          {t(row.inForce ? 'web.cost_in_force' : 'web.cost_not_in_force')}
        </Badge>
      ),
    },
  ];
  return (
    <div className="stack">
      {mayEdit && (
        <Drawer
          open={adding}
          title={t('web.cost_rule_add')}
          onClose={() => guard.confirmDiscard(() => setAdding(false))}
        >
          <RuleForm
            onDirty={guard.onDirtyChange}
            onSaved={() => {
              setAdding(false);
              setTrail([]);
            }}
          />
        </Drawer>
      )}
      {guard.dialog}
      <Card
        title={t('web.cost_rules')}
        hint={t('web.cost_rules_help')}
        actions={
          mayEdit ? (
            <Button icon="plus" variant="primary" onClick={() => setAdding(true)}>
              {t('web.cost_rule_add')}
            </Button>
          ) : undefined
        }
      >
        <StateSwitch
          query={page}
          denied={false}
          isEmpty={page.data !== undefined && rows.length === 0 && trail.length === 0}
          empty={<Empty title={t('web.cost_rules_empty')} />}
        >
          <DataTable
            stack
            caption={t('web.cost_rules')}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
          />
          <CursorPager
            order="newest-first"
            shown={rows.length}
            hasPrevious={trail.length > 0}
            hasNext={next !== null}
            onPrevious={() => setTrail((current) => current.slice(0, -1))}
            onNext={() => next !== null && setTrail((current) => [...current, next])}
          />
        </StateSwitch>
      </Card>
    </div>
  );
}

function RuleForm({
  onSaved,
  onDirty,
}: {
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const key = useSubmissionKey();
  const [subject, setSubject] = useState<CostSubject>('PRODUCT');
  const [subjectId, setSubjectId] = useState('');
  const [component, setComponent] = useState<RuleCostComponent>('PROCUREMENT');
  const [basis, setBasis] = useState<CostBasis>('PER_ORDER');
  const [currency, setCurrency] = useState<CurrencyCode>('IRT');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [withdraw, setWithdraw] = useState(false);
  const dirty = subjectId !== '' || amount !== '' || note !== '' || withdraw;
  useReportDirty(dirty, onDirty);
  useUnsavedChanges(dirty);
  const subjects = useQuery({
    queryKey: ['costs', 'subjects', subject],
    queryFn: async () => {
      if (subject === 'PANEL') {
        return (await fetchPanels()).panels.map(({ id, name }) => [id, name] as const);
      }
      // Two panels may sell a plan by one name, and a cost is stated for one of them.
      const panels = await fetchPanels().then(
        (page) => new Map(page.panels.map(({ id, name }) => [id, name])),
        () => new Map<string, string>(),
      );
      const options: (readonly [string, string])[] = [];
      let cursor: string | null = null;
      do {
        const page = await fetchProducts({
          limit: PRODUCT_PAGE_MAX,
          // A cost is stated for sales to come: not for a historical, withdrawn or deleted plan.
          sellable: true,
          ...(cursor === null ? {} : { cursor }),
        });
        for (const { id, title, panelId } of page.products) {
          const panel = panelId === null ? undefined : panels.get(panelId);
          options.push([id, panel === undefined ? title : `${title} (${panel})`]);
        }
        cursor = page.nextCursor;
      } while (cursor !== null);
      return options;
    },
  });
  const amountMinor = withdraw ? null : minorOf(amount, currency);
  const ready = subjectId !== '' && (withdraw || amountMinor !== null);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        subject,
        subjectId,
        component,
        basis,
        amountMinor,
        currency,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      };
      return recordCostRule({ ...body, idempotencyKey: key.current(body) });
    },
    onSuccess: () => {
      key.settle();
      setAmount('');
      setNote('');
      setWithdraw(false);
      notify({ tone: 'ok', message: t('web.cost_saved') });
      onSaved();
      void queries.invalidateQueries({ queryKey: ['costs', 'rules'] });
    },
    onError: (error) => {
      key.settleOn(error);
      notify({ tone: 'danger', message: errorText(error), error });
    },
  });
  return (
    <RuleShell>
      <form
        className="form-grid"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !save.isPending) save.mutate();
        }}
      >
        <Pick
          label={t('web.cost_subject_kind')}
          value={subject}
          options={labelled(COST_SUBJECTS, SUBJECTS)}
          onChange={(next) => {
            setSubject(next);
            setSubjectId('');
          }}
        />
        <StateSwitch query={subjects} denied={false}>
          <Pick
            label={t('web.cost_subject')}
            value={subjectId}
            options={[['', t('web.cost_subject_choose')], ...(subjects.data ?? [])]}
            onChange={setSubjectId}
          />
        </StateSwitch>
        <Pick
          label={t('web.cost_component')}
          value={component}
          options={labelled(RULE_COST_COMPONENTS, COMPONENTS)}
          onChange={setComponent}
        />
        <Pick
          label={t('web.cost_basis')}
          value={basis}
          options={labelled(COST_BASES, BASES)}
          onChange={setBasis}
        />
        <Text
          label={t('web.cost_amount')}
          hint={t('web.cost_amount_help')}
          value={amount}
          disabled={withdraw}
          onChange={setAmount}
        />
        <Pick
          label={t('web.cost_currency')}
          value={currency}
          options={CURRENCIES}
          onChange={setCurrency}
        />
        <Text label={t('web.cost_note')} value={note} onChange={setNote} />
        <Checkbox label={t('web.cost_withdraw')} checked={withdraw} onChange={setWithdraw} />
        <div className="full">
          <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
            {t('web.cost_rule_save')}
          </Button>
        </div>
      </form>
    </RuleShell>
  );
}
function RuleShell({ children }: { children: ReactNode }) {
  return (
    <div className="gp-cost">
      <p className="muted small">{t('web.cost_rule_new_help')}</p>
      {children}
    </div>
  );
}

/** One sale's cost: what was stated when it settled, and what was really charged since. */
export function OrderCostCard({ orderId, mayEdit }: { orderId: string; mayEdit: boolean }) {
  const [correcting, setCorrecting] = useState<OrderCostObservation | null>(null);
  const cost = useQuery({
    queryKey: ['costs', 'order', orderId],
    queryFn: () => fetchOrderCost(orderId),
  });
  const data = cost.data;
  // A service adopted or attached from elsewhere has an order and was never a sale.
  if (cost.error instanceof ApiError && cost.error.status === 404) return null;
  return (
    <Card title={t('web.cost_order_title')} hint={t('web.cost_order_help')}>
      <StateSwitch query={cost} denied={false}>
        {data !== undefined && (
          <div className="stack">
            <KV items={summary(data)} />
            <KV
              columns
              items={[
                [
                  t('web.cost_listed'),
                  <Amount minor={data.movements.listedMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_discount'),
                  <Amount minor={data.movements.discountMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_paid'),
                  <Amount minor={data.movements.paidMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_refunded'),
                  <Amount minor={data.movements.refundedMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_cashback'),
                  <Amount minor={data.movements.cashbackMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_commission'),
                  <Amount minor={data.movements.commissionMinor} currency={data.currency} />,
                ],
                [
                  t('web.cost_customer_fee'),
                  <Amount minor={data.movements.customerFeeMinor} currency={data.currency} />,
                ],
              ]}
            />
            {data.observations.length > 0 && (
              <DataTable
                stack
                caption={t('web.cost_observations')}
                columns={observationColumns(mayEdit ? setCorrecting : null)}
                rows={data.observations}
                rowKey={(row) => row.id}
              />
            )}
            {mayEdit && (
              <ObservationForm
                key={correcting?.id ?? 'new'}
                orderId={orderId}
                correcting={correcting}
                onDone={() => setCorrecting(null)}
              />
            )}
          </div>
        )}
      </StateSwitch>
    </Card>
  );
}

function summary(data: OrderCost): [string, ReactNode][] {
  return [
    [t('web.status'), t(STATUSES[data.status])],
    ...(data.profit === undefined
      ? []
      : ([
          [
            t('web.profit_gross'),
            <Amount minor={data.profit.grossMinor} currency={data.currency} />,
          ],
          [
            t('web.profit_operating'),
            <Amount minor={data.profit.netMinor} currency={data.currency} />,
          ],
        ] satisfies [string, ReactNode][])),
    ...data.effective.map(({ component, basis, convertedMinor }): [string, ReactNode] => [
      t(COMPONENTS[component]),
      <>
        <Amount minor={convertedMinor} currency={data.currency} />{' '}
        <Badge tone={basis === 'ACTUAL' ? 'ok' : 'neutral'}>
          {t(basis === 'ACTUAL' ? 'web.cost_actual' : 'web.cost_estimate')}
        </Badge>
      </>,
    ]),
  ];
}

function observationColumns(
  onCorrect: ((row: OrderCostObservation) => void) | null,
): Column<OrderCostObservation>[] {
  return [
    {
      key: 'component',
      header: t('web.cost_component'),
      render: (row) => t(COMPONENTS[row.component]),
    },
    {
      key: 'amount',
      header: t('web.cost_amount'),
      render: (row) =>
        row.amountMinor === null ? (
          t('web.cost_withdrawn')
        ) : (
          <Amount minor={row.amountMinor} currency={row.currency} />
        ),
    },
    {
      key: 'evidence',
      header: t('web.cost_evidence'),
      render: (row) => `${t(EVIDENCE[row.evidence])} · ${row.reference}`,
      wrap: true,
    },
    {
      key: 'at',
      header: t('web.cost_recorded_at'),
      render: (row) => formatTimestamp(row.recordedAt),
    },
    {
      key: 'state',
      header: t('web.status'),
      render: (row) =>
        !row.current ? (
          t('web.cost_replaced')
        ) : onCorrect === null || row.supplier?.mayCorrect === false ? (
          t('web.cost_in_force')
        ) : (
          <Button size="sm" onClick={() => onCorrect(row)}>
            {t('web.cost_correct')}
          </Button>
        ),
    },
  ];
}

function ObservationForm({
  orderId,
  correcting,
  onDone,
}: {
  orderId: string;
  correcting: OrderCostObservation | null;
  onDone: () => void;
}) {
  const queries = useQueryClient();
  const notify = useToast();
  const key = useSubmissionKey();
  const observation = useRef<{ idempotencyKey: string; observedAt: string } | null>(null);
  const [component, setComponent] = useState<CostComponent>(correcting?.component ?? 'PROCUREMENT');
  const [evidence, setEvidence] = useState<CostEvidenceKind>(correcting?.evidence ?? 'INVOICE');
  const [selectedCurrency, setCurrency] = useState<CurrencyCode>(correcting?.currency ?? 'IRT');
  const currency = correcting?.supplier?.currency ?? selectedCurrency;
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState(correcting?.reference ?? '');
  const [withdraw, setWithdraw] = useState(false);
  const amountMinor = withdraw ? null : minorOf(amount, currency);
  const ready = reference.trim() !== '' && (withdraw || amountMinor !== null);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        component,
        amountMinor,
        currency,
        evidence,
        reference: reference.trim(),
        ...(correcting === null ? {} : { supersedesId: correcting.id }),
      };
      const idempotencyKey = key.current({ orderId, ...body });
      if (observation.current?.idempotencyKey !== idempotencyKey) {
        observation.current = { idempotencyKey, observedAt: new Date().toISOString() };
      }
      return recordCostObservation(orderId, { ...body, ...observation.current });
    },
    onSuccess: () => {
      key.settle();
      setAmount('');
      setReference('');
      notify({ tone: 'ok', message: t('web.cost_saved') });
      onDone();
      void queries.invalidateQueries({ queryKey: ['costs', 'order', orderId] });
      void queries.invalidateQueries({ queryKey: ['supplier-report'] });
      void queries.invalidateQueries({ queryKey: ['reports'] });
    },
    onError: (error) => {
      key.settleOn(error);
      notify({ tone: 'danger', message: errorText(error), error });
    },
  });
  return (
    <form
      className="form-grid"
      aria-label={t(correcting === null ? 'web.cost_observe' : 'web.cost_correct')}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}
    >
      <div className="full">
        <Banner>
          {t(correcting === null ? 'web.cost_observe_help' : 'web.cost_correct_help')}
        </Banner>
      </div>
      {correcting === null && (
        <Pick
          label={t('web.cost_component')}
          value={component}
          options={labelled(COST_COMPONENTS, COMPONENTS)}
          onChange={setComponent}
        />
      )}
      <Text
        label={t('web.cost_amount')}
        hint={t('web.cost_amount_help')}
        value={amount}
        disabled={withdraw}
        onChange={setAmount}
      />
      <Pick
        label={t('web.cost_currency')}
        disabled={correcting?.supplier !== undefined}
        value={currency}
        options={CURRENCIES}
        onChange={setCurrency}
      />
      <Pick
        label={t('web.cost_evidence')}
        value={evidence}
        options={labelled(COST_EVIDENCE_KINDS, EVIDENCE)}
        onChange={setEvidence}
      />
      <Text label={t('web.cost_reference')} value={reference} onChange={setReference} />
      {correcting !== null && correcting.amountMinor !== null && (
        <Checkbox label={t('web.cost_withdraw_charge')} checked={withdraw} onChange={setWithdraw} />
      )}
      <div className="full">
        <Button type="submit" disabled={!ready || save.isPending}>
          {t(correcting === null ? 'web.cost_observe' : 'web.cost_correct')}
        </Button>
        {correcting !== null && (
          <Button variant="ghost" onClick={onDone}>
            {t('web.lucky_wheel_cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
