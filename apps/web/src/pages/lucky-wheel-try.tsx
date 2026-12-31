import { titleText } from '../digits';
import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  luckyWheelScenariosFor,
  type LuckyWheelAwardStatus,
  type LuckyWheelPrize,
  type LuckyWheelTestResult,
  type LuckyWheelTestScenario,
} from '@nexa/contracts';
import { testLuckyWheel } from '../api/client';
import { errorText } from '../error-text';
import { t, type WebKey } from '../i18n/web.fa';
import { Banner, Button, Card, Field, KV, Select, useToast } from '../ui/kit';

const SCENARIOS: Readonly<Record<LuckyWheelTestScenario, WebKey>> = {
  SUCCESS: 'web.lucky_wheel_scenario_success',
  PROVIDER_FAILURE: 'web.lucky_wheel_scenario_failure',
  UNKNOWN_RESULT: 'web.lucky_wheel_scenario_unknown',
  BUDGET_EXHAUSTED: 'web.lucky_wheel_scenario_budget',
  QUOTA_EXHAUSTED: 'web.lucky_wheel_scenario_quota',
  NO_ELIGIBLE_SERVICE: 'web.lucky_wheel_scenario_no_service',
};
const STATUSES: Readonly<Record<LuckyWheelAwardStatus, WebKey>> = {
  AWAITING_SERVICE: 'web.lucky_wheel_status_awaiting',
  DELIVERING: 'web.lucky_wheel_status_delivering',
  DELIVERED: 'web.lucky_wheel_status_delivered',
  NEEDS_ATTENTION: 'web.lucky_wheel_status_attention',
  FORFEITED: 'web.lucky_wheel_status_forfeited',
};
const EFFECTS: Readonly<Record<LuckyWheelTestResult['reservation'], WebKey>> = {
  NONE: 'web.lucky_wheel_try_effect_none',
  RESERVED: 'web.lucky_wheel_try_effect_reserved',
  DELIVERED: 'web.lucky_wheel_try_effect_delivered',
};

/** W05: one published prize tried without anybody winning it. */
export function LuckyWheelTry({
  prizes,
  version,
}: {
  prizes: readonly LuckyWheelPrize[];
  version: number;
}) {
  const prizeField = useId();
  const scenarioField = useId();
  const notify = useToast();
  const [prizeId, setPrizeId] = useState('');
  const [scenario, setScenario] = useState<LuckyWheelTestScenario>('SUCCESS');
  const prize = prizes.find(({ id }) => id === prizeId);
  const possible =
    prize === undefined ? (['SUCCESS'] as const) : luckyWheelScenariosFor(prize.kind);
  const run = useMutation({
    mutationFn: () =>
      testLuckyWheel({
        token: crypto.randomUUID(),
        version,
        prizeId: prize?.id ?? null,
        scenario,
      }),
    onError: (error) => notify({ tone: 'danger', message: errorText(error), error }),
  });
  const result = run.data;
  return (
    <Card title={t('web.lucky_wheel_try')} hint={t('web.lucky_wheel_try_help')}>
      <div className="form-grid">
        <Field label={t('web.lucky_wheel_try_prize')} htmlFor={prizeField}>
          <Select
            id={prizeField}
            value={prize?.id ?? ''}
            onChange={(event) => {
              setPrizeId(event.target.value);
              setScenario('SUCCESS');
              run.reset();
            }}
          >
            <option value="">{t('web.lucky_wheel_try_random')}</option>
            {prizes.map(({ id, title }) => (
              <option key={id} value={id}>
                {titleText(title)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('web.lucky_wheel_try_scenario')} htmlFor={scenarioField}>
          <Select
            id={scenarioField}
            value={scenario}
            disabled={possible.length === 1}
            onChange={(event) => {
              const chosen = possible.find((one) => one === event.target.value);
              if (chosen !== undefined) setScenario(chosen);
              run.reset();
            }}
          >
            {possible.map((one) => (
              <option key={one} value={one}>
                {t(SCENARIOS[one])}
              </option>
            ))}
          </Select>
        </Field>
        <div className="full">
          <Button disabled={run.isPending} onClick={() => run.mutate()}>
            {t('web.lucky_wheel_try_run')}
          </Button>
        </div>
      </div>
      {result !== undefined && (
        <Banner title={t('web.lucky_wheel_try_result')}>
          <KV
            items={[
              [t('web.lucky_wheel_row_title'), titleText(result.prize.title)],
              [
                t('web.lucky_wheel_try_state'),
                t(result.status === null ? 'web.lucky_wheel_try_paused' : STATUSES[result.status]),
              ],
              [t('web.lucky_wheel_try_effect'), t(EFFECTS[result.reservation])],
              [
                t('web.lucky_wheel_try_customer'),
                result.customerText
                  .split('\n')
                  .map((line, index) => <div key={`${String(index)}:${line}`}>{line}</div>),
              ],
            ]}
          />
        </Banner>
      )}
    </Card>
  );
}
