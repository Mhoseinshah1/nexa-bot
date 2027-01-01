import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { AssistantSimulation } from '@nexa/contracts';
import { simulateAssistant } from '../api/client';
import { t } from '../i18n/web.fa';
import { Badge, Banner, Button, Card, Field, Num } from '../ui/kit';
import { formatNumber } from '../format';

type Turn = AssistantSimulation['turns'][number];
export function SupportSimulation() {
  const [customer, pick] = useState<AssistantSimulation['customer']>('DE');
  const [incident, setIncident] = useState<Turn['incident']>('NONE');
  const [decision, setDecision] = useState<Turn['decision']>('AUTO');
  const [text, change] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const run = useMutation({
    mutationFn: simulateAssistant,
    retry: false,
    onSuccess: (_, vars) => {
      setTurns(vars.turns);
      change('');
    },
  });
  const [history, setHistory] = useState<Awaited<ReturnType<typeof simulateAssistant>>>([]);
  return (
    <Card title={t('web.sim_title')} hint={t('web.sim_intro')}>
      <form
        className="stack"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (!text.trim() || run.isPending || turns.length >= 20) return;
          run.mutate(
            { customer, turns: [...turns, { text: text.trim(), incident, decision }] },
            { onSuccess: setHistory },
          );
        }}
      >
        <div className="row">
          <Field label={t('web.sim_customer')} htmlFor="sim-customer">
            <select
              id="sim-customer"
              className="input"
              disabled={!!turns.length || run.isPending}
              value={customer}
              onChange={(ev) => pick(ev.target.value as AssistantSimulation['customer'])}
            >
              {(['DE', 'NL', 'BOTH', 'BUYER', 'UNKNOWN'] as const).map((item) => (
                <option key={item} value={item}>
                  {t(`web.sim_${item}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('web.sim_incident')} htmlFor="sim-incident">
            <select
              id="sim-incident"
              className="input"
              disabled={run.isPending}
              value={incident}
              onChange={(ev) => setIncident(ev.target.value as Turn['incident'])}
            >
              {(['NONE', 'ACTIVE', 'RESOLVED', 'CHANGED_DURING_SEND', 'GATEWAY'] as const).map(
                (item) => (
                  <option key={item} value={item}>
                    {t(`web.sim_${item}`)}
                  </option>
                ),
              )}
            </select>
          </Field>
          <Field label={t('web.sim_decision')} htmlFor="sim-decision">
            <select
              id="sim-decision"
              className="input"
              disabled={run.isPending}
              value={decision}
              onChange={(ev) => setDecision(ev.target.value as Turn['decision'])}
            >
              {(['AUTO', 'SILENT', 'ERROR', 'UNSUPPORTED', 'HANDOFF_FAILED'] as const).map(
                (item) => (
                  <option key={item} value={item}>
                    {t(`web.sim_${item}`)}
                  </option>
                ),
              )}
            </select>
          </Field>
        </div>
        <div className="stack" role="log" aria-live="polite">
          {history.map((entry, i) => (
            <div className="sai-console-result stack" key={i}>
              <strong>
                <Num value={formatNumber(i + 1)} /> · {turns[i]?.text}
              </strong>
              <div>
                <Badge tone="info">{t(`web.sim_${entry.action}`)}</Badge> {entry.reason}
              </div>
              {entry.answer && (
                <blockquote className="sai-console-answer">{entry.answer}</blockquote>
              )}
              <span className="muted small">
                {t('web.sim_sources')} · {[...entry.sources, ...entry.tools].join(' · ') || '—'}
              </span>
            </div>
          ))}
        </div>
        {run.isError && (
          <Banner role="alert" tone="danger">
            {t('web.assistant_error')}
          </Banner>
        )}
        {turns.length >= 20 ? (
          <Banner tone="info">{t('web.sim_limit')}</Banner>
        ) : (
          <Field label={t('web.sim_message')} htmlFor="sim-message">
            <textarea
              id="sim-message"
              rows={2}
              maxLength={500}
              className="input"
              value={text}
              disabled={run.isPending}
              onChange={(ev) => change(ev.target.value)}
            />
          </Field>
        )}
        <div className="form-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={!text.trim() || turns.length >= 20 || run.isPending}
          >
            {t('web.sim_next')}
          </Button>
          <Button
            disabled={run.isPending}
            onClick={() => {
              run.reset();
              setHistory([]);
              setTurns([]);
              setIncident('NONE');
              setDecision('AUTO');
              change('');
            }}
          >
            {t('web.sim_reset')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
