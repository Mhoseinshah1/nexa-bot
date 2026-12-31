import { titleText } from '../digits';
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LUCKY_WHEEL_ATTENTION_REASONS,
  LUCKY_WHEEL_RESOLUTIONS,
  type LuckyWheelAttentionItem,
  type LuckyWheelAttentionReason,
  type LuckyWheelResolution,
} from '@nexa/contracts';
import {
  fetchLuckyWheelAttention,
  resolveLuckyWheelAward,
  retryLuckyWheelAward,
} from '../api/client';
import { errorText } from '../error-text';
import { formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { ConfirmDialog } from '../ui/confirm-dialog';
import {
  Button,
  Card,
  Checkbox,
  CursorPager,
  DataTable,
  Empty,
  Field,
  RowActions,
  Select,
  StateSwitch,
  Textarea,
  useToast,
  type Column,
} from '../ui/kit';
import { keepPageWhileTurning } from '../ui/paging';
import { recordHref, RecordLink } from '../ui/record-ref';

const QUERY_KEY = ['lucky-wheel', 'attention'];
const NOTE_MIN = 3;
const NOTE_MAX = 500;

const REASONS: Readonly<Record<LuckyWheelAttentionReason, WebKey>> = {
  QUOTA_EXHAUSTED: 'web.lucky_wheel_reason_quota',
  CURRENCY_MISMATCH: 'web.lucky_wheel_reason_currency',
  CUSTOMER_NOT_FOUND: 'web.lucky_wheel_reason_customer',
  PLAN_UNAVAILABLE: 'web.lucky_wheel_reason_plan',
  PLAN_NOT_DELIVERED: 'web.lucky_wheel_reason_plan_failed',
  PLAN_OUTCOME_UNKNOWN: 'web.lucky_wheel_reason_plan_unknown',
  ORDER_UNAVAILABLE: 'web.lucky_wheel_reason_order',
  OPERATION_FAILED: 'web.lucky_wheel_reason_operation',
  OPERATION_UNAVAILABLE: 'web.lucky_wheel_reason_operation_missing',
};
const RESOLUTIONS: Readonly<Record<LuckyWheelResolution, WebKey>> = {
  DELIVERED_BY_HAND: 'web.lucky_wheel_resolution_by_hand',
  CLOSED: 'web.lucky_wheel_resolution_closed',
};

function reasonText(reason: string | null): string {
  const known = LUCKY_WHEEL_ATTENTION_REASONS.find((one) => one === reason);
  return t(known === undefined ? 'web.lucky_wheel_reason_other' : REASONS[known]);
}

/** F-04: rewards that were won and that the wheel could not deliver by itself. */
export function LuckyWheelAttention({ mayAct }: { mayAct: boolean }) {
  const queries = useQueryClient();
  const notify = useToast();
  const retryKey = useSubmissionKey();
  const [trail, setTrail] = useState<readonly string[]>([]);
  const [settling, setSettling] = useState<LuckyWheelAttentionItem | null>(null);
  const cursor = trail.at(-1);
  const page = useQuery(
    keepPageWhileTurning({
      queryKey: [...QUERY_KEY, cursor ?? null],
      queryFn: () => fetchLuckyWheelAttention(cursor),
    }),
  );
  const refresh = () => void queries.invalidateQueries({ queryKey: QUERY_KEY });

  const retry = useMutation({
    mutationFn: (awardId: string) =>
      retryLuckyWheelAward({ awardId, idempotencyKey: retryKey.current({ awardId }) }),
    onSuccess: (result) => {
      retryKey.settle();
      notify(
        result.outcome === 'BLOCKED'
          ? { tone: 'warn', message: reasonText(result.reason) }
          : {
              tone: 'ok',
              message: t(
                result.outcome === 'DELIVERED'
                  ? 'web.lucky_wheel_attention_delivered'
                  : result.outcome === 'AWAITING_SERVICE'
                    ? 'web.lucky_wheel_attention_customer'
                    : 'web.lucky_wheel_attention_running',
              ),
            },
      );
      refresh();
    },
    onError: (error) => {
      retryKey.settleOn(error);
      notify({ tone: 'danger', message: errorText(error), error });
      refresh();
    },
  });

  const columns: Column<LuckyWheelAttentionItem>[] = [
    {
      key: 'prize',
      header: t('web.lucky_wheel_row_title'),
      render: (item) => titleText(item.prize.title),
      wrap: true,
    },
    {
      key: 'customer',
      header: t('web.lucky_wheel_attention_who'),
      render: (item) => (
        <RecordLink href={recordHref.customer(item.customerId)} id={item.customerId} code={null} />
      ),
    },
    {
      key: 'reason',
      header: t('web.lucky_wheel_attention_reason'),
      render: (item) => reasonText(item.reason),
      wrap: true,
    },
    {
      key: 'won',
      header: t('web.lucky_wheel_attention_won_at'),
      render: (item) => formatTimestamp(item.wonAt),
    },
    ...(mayAct
      ? [
          {
            key: 'actions',
            header: t('web.lucky_wheel_actions'),
            render: (item: LuckyWheelAttentionItem) => (
              <RowActions wrap>
                <Button size="sm" disabled={retry.isPending} onClick={() => retry.mutate(item.id)}>
                  {t('web.lucky_wheel_attention_retry')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSettling(item)}>
                  {t('web.lucky_wheel_attention_settle')}
                </Button>
              </RowActions>
            ),
          },
        ]
      : []),
  ];
  const rows = page.data?.items ?? [];
  const next = page.data?.nextCursor ?? null;

  return (
    <Card title={t('web.lucky_wheel_attention')} hint={t('web.lucky_wheel_attention_help')}>
      <StateSwitch
        query={page}
        denied={false}
        isEmpty={page.data !== undefined && rows.length === 0 && trail.length === 0}
        empty={<Empty title={t('web.lucky_wheel_attention_empty')} />}
      >
        <DataTable
          stack
          caption={t('web.lucky_wheel_attention')}
          columns={columns}
          rows={rows}
          rowKey={(item) => item.id}
        />
        <CursorPager
          order="sequence"
          shown={rows.length}
          hasPrevious={trail.length > 0}
          hasNext={next !== null}
          onPrevious={() => setTrail((current) => current.slice(0, -1))}
          onNext={() => next !== null && setTrail((current) => [...current, next])}
        />
      </StateSwitch>
      {settling !== null && (
        <Settle
          item={settling}
          onDone={(changed) => {
            setSettling(null);
            if (changed) refresh();
          }}
        />
      )}
    </Card>
  );
}

function Settle({
  item,
  onDone,
}: {
  item: LuckyWheelAttentionItem;
  onDone: (changed: boolean) => void;
}) {
  const kindId = useId();
  const noteId = useId();
  const notify = useToast();
  const key = useSubmissionKey();
  const [resolution, setResolution] = useState<LuckyWheelResolution>('DELIVERED_BY_HAND');
  const [note, setNote] = useState('');
  const [panelChecked, setPanelChecked] = useState(false);
  const [released, setReleased] = useState(false);
  const nonDeliveryConfirmed = released && resolution === 'CLOSED';
  const settle = useMutation({
    mutationFn: () => {
      const body = {
        awardId: item.id,
        resolution,
        note: note.trim(),
        panelChecked,
        ...(nonDeliveryConfirmed ? { nonDeliveryConfirmed } : {}),
      };
      return resolveLuckyWheelAward({ ...body, idempotencyKey: key.current(body) });
    },
    onSuccess: () => {
      key.settle();
      notify({ tone: 'ok', message: t('web.lucky_wheel_attention_settled') });
      onDone(true);
    },
    onError: (error) => {
      key.settleOn(error);
      notify({ tone: 'danger', message: errorText(error), error });
    },
  });
  const ready = note.trim().length >= NOTE_MIN && (!item.outcomeUnknown || panelChecked);
  return (
    <ConfirmDialog
      title={titleText(item.prize.title)}
      question={t('web.lucky_wheel_attention_question')}
      detail={reasonText(item.reason)}
      extra={
        <div className="stack">
          <Field label={t('web.lucky_wheel_resolution')} htmlFor={kindId}>
            <Select
              id={kindId}
              value={resolution}
              onChange={(event) => {
                const chosen = LUCKY_WHEEL_RESOLUTIONS.find((one) => one === event.target.value);
                if (chosen !== undefined) setResolution(chosen);
              }}
            >
              {LUCKY_WHEEL_RESOLUTIONS.map((one) => (
                <option key={one} value={one}>
                  {t(RESOLUTIONS[one])}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('web.lucky_wheel_attention_note')}
            hint={t('web.lucky_wheel_attention_note_hint')}
            htmlFor={noteId}
          >
            <Textarea
              id={noteId}
              rows={3}
              maxLength={NOTE_MAX}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          {item.outcomeUnknown && (
            <Checkbox
              label={t('web.lucky_wheel_attention_panel_checked')}
              checked={panelChecked}
              onChange={setPanelChecked}
            />
          )}
          {resolution === 'CLOSED' && (
            <>
              <Checkbox
                label={t('web.lucky_wheel_attention_not_delivered')}
                checked={released}
                onChange={setReleased}
              />
              <p className="muted small">{t('web.lucky_wheel_attention_not_delivered_help')}</p>
            </>
          )}
        </div>
      }
      confirmDisabled={!ready || settle.isPending}
      confirmLabel={t('web.lucky_wheel_attention_settle')}
      cancelLabel={t('web.lucky_wheel_cancel')}
      onConfirm={() => settle.mutate()}
      onCancel={() => onDone(false)}
    />
  );
}
