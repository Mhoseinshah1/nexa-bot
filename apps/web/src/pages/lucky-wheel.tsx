import { titleText } from '../digits';
import { WheelPreview } from './wheel-preview';
import type { ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LUCKY_WHEEL_CHANCE_TOTAL,
  LUCKY_WHEEL_MAX_PRIZES,
  LUCKY_WHEEL_PRIZE_KINDS,
  type LuckyWheelConfig,
  type LuckyWheelEconomics as LuckyWheelEconomicsReport,
  type LuckyWheelPrize,
  type LuckyWheelPrizeKind,
} from '@nexa/contracts';
import { fetchLuckyWheel, fetchProduct, publishLuckyWheel, saveLuckyWheel } from '../api/client';
import { errorText } from '../error-text';
import { formatTrafficGbText } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey, type SubmissionKey } from '../submission-key';
import { ConfirmDialog } from '../ui/confirm-dialog';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DataTable,
  Disclosure,
  Empty,
  Field,
  IdText,
  KV,
  Ltr,
  Money,
  Num,
  PageHead,
  Quantity,
  RowActions,
  Select,
  StateSwitch,
  ToggleRow,
  useToast,
  type Column,
} from '../ui/kit';
import { ProductLink } from '../ui/record-ref';
import { useUnsavedChanges } from '../ui/unsaved';
import { LuckyWheelAttention } from './lucky-wheel-attention';
import { ECONOMICS_KEY, LuckyWheelEconomics } from './lucky-wheel-economics';
import { LuckyWheelTry } from './lucky-wheel-try';
import { LuckyWheelMedia } from './lucky-wheel-media';
import { LuckyWheelPrizeEditor, WHEEL_PRIZE_LABELS } from './lucky-wheel-prize';

const QUERY_KEY = ['lucky-wheel', 'config'] as const;
const PERCENT_FRACTION = 100;

export function LuckyWheelPage({
  denied,
  mayEdit,
  mayViewProducts,
  mayViewAttention = false,
  mayActAttention = false,
}: {
  denied: boolean;
  mayEdit: boolean;
  mayViewProducts: boolean;
  /** The rewards that wait for an operator: a customer matter, apart from the settings. */
  mayViewAttention?: boolean;
  mayActAttention?: boolean;
}) {
  const config = useQuery({ queryKey: QUERY_KEY, queryFn: fetchLuckyWheel, enabled: !denied });
  return (
    <>
      <PageHead title={t('web.lucky_wheel_title')} />

      {/* The follow-up list has its own permission: without the settings it stands alone. */}
      {mayViewAttention && config.data === undefined && (
        <LuckyWheelAttention mayAct={mayActAttention} />
      )}
      <StateSwitch query={config} denied={denied}>
        {config.data !== undefined && (
          <WheelSettings
            attention={mayViewAttention ? <LuckyWheelAttention mayAct={mayActAttention} /> : null}
            config={config.data}
            mayEdit={mayEdit}
            mayViewProducts={mayViewProducts}
          />
        )}
      </StateSwitch>
    </>
  );
}

type Draft = Pick<LuckyWheelConfig, 'draft' | 'disabledKinds'> & { baseVersion: number };
type Controls = Pick<
  LuckyWheelConfig,
  'enabled' | 'audience' | 'showPrizePreview' | 'showPoints' | 'animationMs' | 'budget'
>;
const CONFIRM_QUESTIONS = {
  enable: 'web.lucky_wheel_confirm_start',
  'allow-all': 'web.lucky_wheel_confirm_public',
  publish: 'web.lucky_wheel_confirm_publish',
  discard: 'web.lucky_wheel_confirm_discard',
} as const;
type ConfirmAction = keyof typeof CONFIRM_QUESTIONS;

function WheelSettings({
  attention,
  config,
  mayEdit,
  mayViewProducts,
}: {
  attention: ReactNode;
  config: LuckyWheelConfig;
  mayEdit: boolean;
  mayViewProducts: boolean;
}) {
  const [pane, show] = useState('prizes');
  const sections: readonly (readonly [string, string])[] = [
    ['prizes', t('web.lucky_wheel_pane_prizes')],
    ['appearance', t('web.lucky_wheel_pane_access')],
    ['limits', t('web.lucky_wheel_pane_budget')],
    ['test', t('web.lucky_wheel_pane_published')],
    ...(attention ? [['attention', t('web.lucky_wheel_pane_attention')] as const] : []),
  ];
  const group = (id: string) => ({ className: 'stack gr-group', hidden: id !== pane });
  const audienceId = useId();
  const client = useQueryClient();
  const notify = useToast();
  const draftKey = useSubmissionKey();
  const controlsKey = useSubmissionKey();
  const publishKey = useSubmissionKey();
  const [local, setLocal] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<LuckyWheelPrize | 'new' | null>(null);
  const [confirmation, setConfirmation] = useState<{
    action: ConfirmAction;
    version: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const draft = local?.draft ?? config.draft;
  const disabledKinds = local?.disabledKinds ?? config.disabledKinds;
  const participating = draft.filter(
    (prize) => prize.enabled && !disabledKinds.includes(prize.kind),
  );
  const total = participating.reduce((sum, prize) => sum + prize.chanceBps, 0);
  const hasZeroChance = participating.some((prize) => prize.chanceBps === 0);
  const stale = local !== null && local.baseVersion !== config.version;
  const mayChangeDraft = mayEdit && !busy && !stale;
  const hasPublished = config.publishedVersion !== null;
  const canPublish =
    mayChangeDraft && local === null && total === LUCKY_WHEEL_CHANCE_TOTAL && !hasZeroChance;
  const canAdd = mayChangeDraft && draft.length < LUCKY_WHEEL_MAX_PRIZES;
  const confirmationStale =
    confirmation !== null &&
    confirmation.action !== 'discard' &&
    confirmation.version !== config.version;
  useUnsavedChanges(local !== null);

  function changeDraft(patch: Partial<Pick<Draft, 'draft' | 'disabledKinds'>>) {
    setLocal((previous) => ({
      baseVersion: previous?.baseVersion ?? config.version,
      draft: previous?.draft ?? config.draft,
      disabledKinds: previous?.disabledKinds ?? config.disabledKinds,
      ...patch,
    }));
  }

  function updateBody(patch: Partial<Controls & Pick<Draft, 'draft' | 'disabledKinds'>> = {}) {
    return {
      version: config.version,
      draft: config.draft,
      disabledKinds: config.disabledKinds,
      enabled: config.enabled,
      audience: config.audience,
      showPrizePreview: config.showPrizePreview,
      showPoints: config.showPoints,
      animationMs: config.animationMs,
      ...patch,
    };
  }

  async function submit(
    key: SubmissionKey,
    operation: () => Promise<LuckyWheelConfig>,
    onSaved: (result: LuckyWheelConfig) => void,
    success:
      'web.lucky_wheel_saved' | 'web.lucky_wheel_published_success' = 'web.lucky_wheel_saved',
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await client.cancelQueries({ queryKey: QUERY_KEY });
      const result = await operation();
      key.settle();
      client.setQueryData(QUERY_KEY, result);
      onSaved(result);
      notify({ tone: 'ok', message: t(success) });
      await client.invalidateQueries({ queryKey: QUERY_KEY });
      await client.invalidateQueries({ queryKey: ECONOMICS_KEY });
    } catch (error) {
      key.settleOn(error, {
        onConflict: () => void client.invalidateQueries({ queryKey: QUERY_KEY }),
      });
      notify({ tone: 'danger', message: errorText(error), error });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function updateControls(patch: Partial<Controls>) {
    const body = updateBody(patch);
    return submit(
      controlsKey,
      () => saveLuckyWheel({ ...body, idempotencyKey: controlsKey.current(body) }),
      (result) => {
        setLocal((previous) =>
          previous?.baseVersion === config.version
            ? { ...previous, baseVersion: result.version }
            : previous,
        );
      },
    );
  }

  function saveDraft() {
    if (!mayChangeDraft || local === null) return;
    const body = updateBody({ draft, disabledKinds });
    void submit(
      draftKey,
      () => saveLuckyWheel({ ...body, idempotencyKey: draftKey.current(body) }),
      () => setLocal(null),
    );
  }

  function publish() {
    if (!canPublish) return;
    const body = { version: config.version };
    void submit(
      publishKey,
      () => publishLuckyWheel({ ...body, idempotencyKey: publishKey.current(body) }),
      () => undefined,
      'web.lucky_wheel_published_success',
    );
  }

  function askToConfirm(action: ConfirmAction) {
    setConfirmation({ action, version: config.version });
  }

  function confirm() {
    if (confirmation === null || confirmationStale || !mayEdit || busy) return;
    setConfirmation(null);
    switch (confirmation.action) {
      case 'enable':
        if (hasPublished) void updateControls({ enabled: true });
        return;
      case 'allow-all':
        void updateControls({ audience: 'ALL' });
        return;
      case 'publish':
        publish();
        return;
      case 'discard':
        setLocal(null);
        return;
    }
  }

  return (
    <div className="stack">
      <div role="group" aria-label={t('web.lucky_wheel_panes')} className="lc-seg gr-seg">
        {sections.map(([key, name]) => (
          <button key={key} type="button" aria-pressed={key === pane} onClick={() => show(key)}>
            {name}
          </button>
        ))}
      </div>
      {attention && <div {...group('attention')}>{attention}</div>}
      <div {...group('appearance')}>
        <Card
          title={t('web.lucky_wheel_rollout')}
          actions={
            mayEdit &&
            (config.enabled ? (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void updateControls({ enabled: false })}
              >
                {t('web.lucky_wheel_stop')}
              </Button>
            ) : (
              <Button disabled={busy || !hasPublished} onClick={() => askToConfirm('enable')}>
                {t('web.lucky_wheel_start')}
              </Button>
            ))
          }
        >
          <KV
            items={[
              [
                t('web.lucky_wheel_accept_spins'),
                <Badge tone={config.enabled ? 'ok' : 'neutral'}>
                  {t(config.enabled ? 'web.lucky_wheel_live_on' : 'web.lucky_wheel_live_off')}
                </Badge>,
              ],
            ]}
          />
          <Field label={t('web.lucky_wheel_audience')} htmlFor={audienceId}>
            <Select
              id={audienceId}
              value={config.audience}
              disabled={!mayEdit || busy}
              onChange={(event) => {
                if (event.target.value === 'ALL') askToConfirm('allow-all');
                else void updateControls({ audience: 'ADMINS_ONLY' });
              }}
            >
              <option value="ADMINS_ONLY">{t('web.lucky_wheel_audience_admins')}</option>
              <option value="ALL">{t('web.lucky_wheel_audience_all')}</option>
            </Select>
          </Field>
          <ToggleRow
            title={t('web.lucky_wheel_show_preview')}
            checked={config.showPrizePreview}
            disabled={!mayEdit || busy}
            onChange={(showPrizePreview) => void updateControls({ showPrizePreview })}
          />
          <ToggleRow
            title={t('web.lucky_wheel_show_points')}
            checked={config.showPoints}
            disabled={!mayEdit || busy}
            onChange={(showPoints) => void updateControls({ showPoints })}
          />
          <Banner title={t('web.lucky_wheel_test')}>
            <Ltr>/wheel_test</Ltr> {t('web.lucky_wheel_test_help')} {t('web.lucky_wheel_test_off')}
          </Banner>
        </Card>
      </div>
      <div {...group('limits')}>
        <LuckyWheelEconomics
          config={config}
          mayEdit={mayEdit}
          busy={busy}
          onSave={(budget) => void updateControls({ budget })}
        />
      </div>
      <div {...group('appearance')}>
        <LuckyWheelMedia
          animationMs={config.animationMs}
          mayEdit={mayEdit}
          busy={busy}
          onAnimationChange={(animationMs) => void updateControls({ animationMs })}
        />
      </div>
      <div {...group('prizes')}>
        <WheelPreview
          key={JSON.stringify(participating) + config.animationMs}
          rows={participating}
          config={config}
        />
        <Card
          title={t('web.lucky_wheel_draft')}
          actions={
            mayEdit && (
              <RowActions wrap>
                <Button icon="plus" onClick={() => setEditing('new')} disabled={!canAdd}>
                  {t('web.lucky_wheel_add')}
                </Button>
                <Button disabled={!mayChangeDraft || local === null} onClick={saveDraft}>
                  {t('web.lucky_wheel_save_draft')}
                </Button>
                <Button
                  variant="primary"
                  disabled={!canPublish}
                  onClick={() => askToConfirm('publish')}
                >
                  {t('web.lucky_wheel_publish')}
                </Button>
              </RowActions>
            )
          }
        >
          <div className="stack">
            {stale && <Banner tone="warn">{t('web.lucky_wheel_stale')}</Banner>}
            {local !== null && (
              <Button disabled={busy} onClick={() => askToConfirm('discard')} variant="ghost">
                {t('web.lucky_wheel_discard')}
              </Button>
            )}
            <Disclosure variant="boxed" summary={t('web.lucky_wheel_disabled_kinds')}>
              <p className="muted small">{t('web.lucky_wheel_disabled_kinds_help')}</p>
              <div className="field-row">
                {LUCKY_WHEEL_PRIZE_KINDS.map((kind) => (
                  <Checkbox
                    key={kind}
                    label={t(WHEEL_PRIZE_LABELS[kind])}
                    checked={disabledKinds.includes(kind)}
                    disabled={!mayChangeDraft}
                    onChange={(excluded) =>
                      changeDraft({
                        disabledKinds: excluded
                          ? [...disabledKinds, kind]
                          : disabledKinds.filter((value) => value !== kind),
                      })
                    }
                  />
                ))}
              </div>
            </Disclosure>
            {total !== 10000 && (
              <div aria-live="polite">
                <KV
                  columns
                  items={[
                    [t('web.lucky_wheel_total'), <Percent value={total} />],
                    [
                      t('web.lucky_wheel_delta'),
                      <Percent value={total - LUCKY_WHEEL_CHANCE_TOTAL} signed />,
                    ],
                  ]}
                />
              </div>
            )}
            {total !== LUCKY_WHEEL_CHANCE_TOTAL && (
              <Banner tone="warn">{t('web.lucky_wheel_valid_total')}</Banner>
            )}
            {hasZeroChance && <Banner tone="warn">{t('web.lucky_wheel_positive_chance')}</Banner>}
            {local !== null && !stale && <Banner>{t('web.lucky_wheel_publish_save_first')}</Banner>}
            <PrizeTable
              rows={draft}
              disabledKinds={disabledKinds}
              mode="draft"
              mayViewProducts={mayViewProducts}
              {...(mayEdit
                ? {
                    actions: {
                      disabled: !mayChangeDraft,
                      edit: setEditing,
                      remove: (id: string) =>
                        changeDraft({ draft: draft.filter((row) => row.id !== id) }),
                    },
                  }
                : {})}
            />
          </div>
        </Card>
      </div>
      <div {...group('test')}>
        <Card title={t('web.lucky_wheel_published')}>
          {config.publishedVersion !== null && (
            <KV
              items={[
                [
                  t('web.lucky_wheel_published_version'),
                  <Ltr mono={false}>{config.publishedVersion}</Ltr>,
                ],
              ]}
            />
          )}
          <PrizeTable rows={config.published} mode="published" mayViewProducts={mayViewProducts} />
        </Card>
        {mayEdit && config.publishedVersion !== null && (
          <LuckyWheelTry prizes={config.published} version={config.publishedVersion} />
        )}
      </div>
      {editing !== null && (
        <LuckyWheelPrizeEditor
          row={editing === 'new' ? null : editing}
          currency={client.getQueryData<LuckyWheelEconomicsReport>(ECONOMICS_KEY)?.currency}
          mayViewProducts={mayViewProducts}
          onClose={() => setEditing(null)}
          onSave={(prize) => {
            changeDraft({
              draft:
                editing === 'new'
                  ? [...draft, prize]
                  : draft.map((row) => (row.id === prize.id ? prize : row)),
            });
            setEditing(null);
          }}
        />
      )}
      {confirmation !== null && (
        <ConfirmDialog
          title={t('web.lucky_wheel_title')}
          question={t(CONFIRM_QUESTIONS[confirmation.action])}
          detail={confirmationStale ? t('web.conflict') : undefined}
          confirmDisabled={confirmationStale || busy}
          confirmLabel={t('web.lucky_wheel_confirm')}
          cancelLabel={t('web.lucky_wheel_cancel')}
          onConfirm={confirm}
          onCancel={() => setConfirmation(null)}
        />
      )}
    </div>
  );
}

function Percent({ value, signed = false }: { value: number; signed?: boolean }) {
  const magnitude = Math.abs(value);
  const sign = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  const fraction = String(magnitude % PERCENT_FRACTION).padStart(2, '0');
  return <Quantity>{`${sign}${Math.floor(magnitude / PERCENT_FRACTION)}.${fraction}%`}</Quantity>;
}

function PrizeTable({
  rows,
  disabledKinds = [],
  mode,
  mayViewProducts,
  actions,
}: {
  rows: LuckyWheelPrize[];
  disabledKinds?: readonly LuckyWheelPrizeKind[];
  mode: 'draft' | 'published';
  mayViewProducts: boolean;
  actions?: {
    disabled: boolean;
    edit: (row: LuckyWheelPrize) => void;
    remove: (id: string) => void;
  };
}) {
  const columns: Column<LuckyWheelPrize>[] = [
    {
      key: 'title',
      header: t('web.lucky_wheel_row_title'),
      render: (row) => titleText(row.title),
      wrap: true,
    },
    {
      key: 'kind',
      header: t('web.lucky_wheel_kind'),
      render: (row) => t(WHEEL_PRIZE_LABELS[row.kind]),
    },
    {
      key: 'value',
      header: t('web.lucky_wheel_value'),
      render: (row) => <PrizeValue row={row} mayViewProducts={mayViewProducts} />,
      wrap: true,
    },
    {
      key: 'chance',
      header: t('web.lucky_wheel_chance'),
      render: (row) => <Percent value={row.chanceBps} />,
      align: 'end',
    },
  ];
  if (mode === 'draft') {
    columns.push({
      key: 'included',
      header: t('web.status'),
      render: (row) => (
        <Badge tone={row.enabled && !disabledKinds.includes(row.kind) ? 'ok' : 'neutral'}>
          {t(
            !row.enabled
              ? 'web.lucky_wheel_row_excluded'
              : disabledKinds.includes(row.kind)
                ? 'web.lucky_wheel_kind_excluded'
                : 'web.lucky_wheel_row_included',
          )}
        </Badge>
      ),
    });
  }
  if (actions !== undefined) {
    columns.push({
      key: 'actions',
      header: t('web.lucky_wheel_actions'),
      render: (row) => (
        <RowActions wrap>
          <Button size="sm" disabled={actions.disabled} onClick={() => actions.edit(row)}>
            {t('web.lucky_wheel_edit')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actions.disabled}
            onClick={() => actions.remove(row.id)}
          >
            {t('web.lucky_wheel_delete')}
          </Button>
        </RowActions>
      ),
    });
  }
  return rows.length === 0 ? (
    <Empty
      title={t(
        mode === 'draft' ? 'web.lucky_wheel_draft_empty' : 'web.lucky_wheel_published_empty',
      )}
    />
  ) : (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      caption={t(mode === 'draft' ? 'web.lucky_wheel_draft' : 'web.lucky_wheel_published')}
    />
  );
}

function PrizeValue({ row, mayViewProducts }: { row: LuckyWheelPrize; mayViewProducts: boolean }) {
  switch (row.kind) {
    case 'NONE':
      return t('web.lucky_wheel_preview_value_empty');
    case 'WALLET':
      return <Money value={{ amountMinor: row.amountMinor, currency: row.currency }} />;
    case 'POINTS':
      return (
        <>
          <Num value={row.points} /> {t('web.lucky_wheel_points_unit')}
        </>
      );
    case 'VOLUME':
    case 'TIME':
    case 'VOLUME_TIME':
      return (
        <div>
          {'volumeBytes' in row && (
            <div>
              {formatTrafficGbText(BigInt(row.volumeBytes))} {t('web.unit_gib')}
            </div>
          )}
          {'days' in row && (
            <div>
              <Num value={row.days} /> {t('web.lucky_wheel_day_unit')}
            </div>
          )}
          <div className="muted small">{t('web.lucky_wheel_service_required')}</div>
        </div>
      );
    case 'INTRO_PLAN':
    case 'SPECIAL_PLAN':
    case 'MONTHLY_PLAN':
      return (
        <div>
          {mayViewProducts ? <PlanReference id={row.planId} /> : <IdText value={row.planId} />}
          <div>
            {t('web.lucky_wheel_quota_unit')} <Num value={row.quota} />
          </div>
        </div>
      );
  }
}

function PlanReference({ id }: { id: string }) {
  const plan = useQuery({
    queryKey: ['lucky-wheel', 'plan', id],
    queryFn: () => fetchProduct(id),
  });
  const product = plan.data?.product;
  return <ProductLink id={id} code={product?.code ?? null} title={product?.title ?? null} />;
}
