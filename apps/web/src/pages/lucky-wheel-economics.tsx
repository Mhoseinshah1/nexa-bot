import { titleText } from '../digits';
import { useId, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  luckyWheelBudgetSchema,
  type LuckyWheelBudget,
  type LuckyWheelConfig,
  type LuckyWheelCountUsage,
  type LuckyWheelMoneyUsage,
  type LuckyWheelPauseReason,
  type SalesCurrencyCode,
} from '@nexa/contracts';
import { fetchLuckyWheelEconomics } from '../api/client';
import { currencyLabel, formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { latinDigits } from '../ui/jalali';
import {
  Banner,
  Button,
  Card,
  DataTable,
  Field,
  Input,
  Money,
  Num,
  StateSwitch,
  type Column,
} from '../ui/kit';

export const ECONOMICS_KEY = ['lucky-wheel', 'economics'] as const;

const PAUSED: Readonly<Record<LuckyWheelPauseReason, WebKey>> = {
  PRIZE_QUOTA: 'web.lucky_wheel_paused_quota',
  PRIZE_DAILY_QUOTA: 'web.lucky_wheel_paused_daily_quota',
  PRIZE_MONTHLY_QUOTA: 'web.lucky_wheel_paused_monthly_quota',
  DAILY_BUDGET: 'web.lucky_wheel_paused_daily_budget',
  MONTHLY_BUDGET: 'web.lucky_wheel_paused_monthly_budget',
  VALUE_MISSING: 'web.lucky_wheel_paused_value',
};
const FIGURES = [
  ['limit', 'web.lucky_wheel_usage_limit'],
  ['reserved', 'web.lucky_wheel_usage_reserved'],
  ['delivered', 'web.lucky_wheel_usage_delivered'],
  ['released', 'web.lucky_wheel_usage_released'],
  ['remaining', 'web.lucky_wheel_usage_remaining'],
] as const satisfies readonly (readonly [keyof LuckyWheelCountUsage, WebKey])[];

interface UsageRow {
  readonly id: string;
  readonly name: string;
  readonly period: string;
  readonly usage: LuckyWheelCountUsage | LuckyWheelMoneyUsage;
}

/** W04: what the wheel may still promise, and the budget only the shop's owner sets. */
export function LuckyWheelEconomics({
  config,
  mayEdit,
  busy,
  onSave,
}: {
  config: LuckyWheelConfig;
  mayEdit: boolean;
  busy: boolean;
  onSave: (budget: LuckyWheelBudget | null) => void;
}) {
  const report = useQuery({ queryKey: ECONOMICS_KEY, queryFn: fetchLuckyWheelEconomics });
  const titles = new Map(config.published.map(({ id, title }) => [id, titleText(title)]));
  const nameOf = (id: string) => titles.get(id) ?? id;
  const data = report.data;
  return (
    <Card title={t('web.lucky_wheel_economics')} hint={t('web.lucky_wheel_economics_help')}>
      <StateSwitch query={report} denied={false}>
        {data !== undefined && (
          <div className="stack">
            {data.paused.length > 0 && (
              <Banner tone="warn" title={t('web.lucky_wheel_paused_now')}>
                {data.paused.map(({ prizeId, reason }) => (
                  <div key={prizeId}>
                    {nameOf(prizeId)}: {t(PAUSED[reason])}
                  </div>
                ))}
              </Banner>
            )}
            {config.budget === null && <Banner>{t('web.lucky_wheel_budget_none')}</Banner>}
            {mayEdit && (
              <BudgetForm
                key={config.version}
                budget={config.budget}
                currency={data.currency}
                busy={busy}
                onSave={onSave}
              />
            )}
            <UsageTable
              caption={t('web.lucky_wheel_usage_money')}
              currency={data.currency}
              rows={[
                {
                  id: 'today',
                  name: '',
                  period: t('web.lucky_wheel_usage_today'),
                  usage: data.today,
                },
                {
                  id: 'month',
                  name: '',
                  period: t('web.lucky_wheel_usage_month'),
                  usage: data.month,
                },
              ]}
            />
            {data.unvaluedThisMonth > 0 && (
              <Banner tone="warn">
                {t('web.lucky_wheel_unvalued').replace(
                  '{count}',
                  formatNumber(data.unvaluedThisMonth),
                )}
              </Banner>
            )}
            {data.prizes.length > 0 && (
              <UsageTable
                caption={t('web.lucky_wheel_usage_prizes')}
                named
                rows={data.prizes.flatMap((prize) =>
                  (
                    [
                      ['today', 'web.lucky_wheel_usage_today'],
                      ['month', 'web.lucky_wheel_usage_month'],
                      ['total', 'web.lucky_wheel_usage_total'],
                    ] as const
                  ).map(([period, label]) => ({
                    id: `${prize.prizeId}:${period}`,
                    name: nameOf(prize.prizeId),
                    period: t(label),
                    usage: prize[period],
                  })),
                )}
              />
            )}
          </div>
        )}
      </StateSwitch>
    </Card>
  );
}

function UsageTable({
  caption,
  rows,
  currency,
  named = false,
}: {
  caption: string;
  rows: UsageRow[];
  /** Money when given; counts otherwise. */
  currency?: SalesCurrencyCode;
  named?: boolean;
}) {
  const columns: Column<UsageRow>[] = [
    ...(named
      ? [
          {
            key: 'name',
            header: t('web.lucky_wheel_row_title'),
            render: (row: UsageRow) => row.name,
            wrap: true,
          },
        ]
      : []),
    { key: 'period', header: t('web.lucky_wheel_usage_period'), render: (row) => row.period },
    ...FIGURES.map(([key, label]): Column<UsageRow> => ({
      key,
      header: t(label),
      align: 'end',
      render: ({ usage }) => {
        const value = usage[key];
        if (value === null) return t('web.lucky_wheel_usage_unlimited');
        return typeof value === 'number' || currency === undefined ? (
          <Num value={Number(value)} />
        ) : (
          <Money value={{ amountMinor: value, currency }} />
        );
      },
    })),
  ];
  return (
    <DataTable stack caption={caption} columns={columns} rows={rows} rowKey={(row) => row.id} />
  );
}

function BudgetForm({
  budget,
  currency,
  busy,
  onSave,
}: {
  budget: LuckyWheelBudget | null;
  currency: SalesCurrencyCode;
  busy: boolean;
  onSave: (budget: LuckyWheelBudget | null) => void;
}) {
  const dailyId = useId();
  const monthlyId = useId();
  const [daily, setDaily] = useState(budget?.dailyMinor ?? '');
  const [monthly, setMonthly] = useState(budget?.monthlyMinor ?? '');
  const [invalid, setInvalid] = useState(false);
  const amount = (text: string) => (text.trim() === '' ? null : text.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { dailyMinor: amount(daily), monthlyMinor: amount(monthly), currency };
    if (next.dailyMinor === null && next.monthlyMinor === null) {
      setInvalid(false);
      onSave(null);
      return;
    }
    const parsed = luckyWheelBudgetSchema.safeParse(next);
    setInvalid(!parsed.success);
    if (parsed.success) onSave(parsed.data);
  }

  const field = (id: string, label: WebKey, value: string, change: (value: string) => void) => (
    <Field
      label={t(label).replace('{currency}', currencyLabel(currency))}
      hint={t('web.lucky_wheel_budget_hint')}
      htmlFor={id}
    >
      <Input
        id={id}
        dir="ltr"
        inputMode="numeric"
        value={value}
        onChange={(event) => change(latinDigits(event.target.value))}
      />
    </Field>
  );
  return (
    <form className="form-grid" onSubmit={submit}>
      {invalid && (
        <div className="full">
          <Banner tone="danger">{t('web.lucky_wheel_budget_invalid')}</Banner>
        </div>
      )}
      {field(dailyId, 'web.lucky_wheel_budget_daily', daily, setDaily)}
      {field(monthlyId, 'web.lucky_wheel_budget_monthly', monthly, setMonthly)}
      <div className="full">
        <Button type="submit" disabled={busy}>
          {t('web.lucky_wheel_budget_save')}
        </Button>
      </div>
    </form>
  );
}
