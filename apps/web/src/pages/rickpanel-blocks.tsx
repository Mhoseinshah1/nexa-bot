import { useEffect, useRef, useState } from 'react';
import type { ServiceBlockChange } from '@nexa/contracts';
import { restrictionCategoryFa, restrictionCooldownFa, restrictionCopyFa } from '@nexa/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchPanelSettings,
  fetchPanelBlocks,
  savePanelBlock,
  fetchServiceBlocks,
  savePanelSetting,
  saveServiceBlock,
} from '../api/client';
import { errorText } from '../error-text';
import { formatNumber } from '../format';
import { t } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import {
  Banner,
  Button,
  Card,
  Checkbox,
  ErrorRef,
  StateSwitch,
  useUnsavedChanges,
} from '../ui/kit';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { panelSettingsKey } from './panel-connection-files';

// Count against the time of this response. A hidden tab owes no intermediate ticks.
export function watchCooldown(until: number, update: (at: number) => void) {
  let timer: number | undefined;
  const stop = () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', tick);
  };
  function tick() {
    window.clearTimeout(timer);
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    update(now);
    const left = until - now;
    if (left <= 0) stop();
    else timer = window.setTimeout(tick, left % 1000 || 1000);
  }
  document.addEventListener('visibilitychange', tick);
  tick();
  return stop;
}

function restrictionWarning(result: { outcome: string; status?: number | null }) {
  if (result.outcome === 'REFUSED' && (result.status === 401 || result.status === 403)) {
    return t('web.rickpanel_blocks_provider_refused');
  }
  return t(
    result.outcome === 'BUSY' ? 'web.rickpanel_blocks_busy' : 'web.rickpanel_blocks_unavailable',
  );
}

export function PanelBlocksCard({
  panelId,
  mayEdit,
  mayWriteGlobal,
}: {
  panelId: string;
  mayEdit: boolean;
  mayWriteGlobal: boolean;
}) {
  const client = useQueryClient();
  const submission = useSubmissionKey();
  const query = useQuery({
    queryKey: panelSettingsKey(panelId),
    queryFn: () => fetchPanelSettings(panelId),
  });
  const row = query.data?.settings.find(({ key }) => key === 'panel.rickpanel.customer_blocks');
  const save = useMutation({
    mutationFn: (value: boolean) => {
      const input = {
        key: 'panel.rickpanel.customer_blocks',
        value,
        expectedVersion: row?.version ?? null,
      };
      return savePanelSetting(panelId, { ...input, idempotencyKey: submission.current(input) });
    },
    onSuccess: () => submission.settle(),
    onError: (failure) => submission.settleOn(failure),
    onSettled: () => client.invalidateQueries({ queryKey: panelSettingsKey(panelId) }),
  });
  return (
    <Card title={t('web.rickpanel_customer_blocks')} hint={t('web.rickpanel_customer_blocks_desc')}>
      <StateSwitch query={query}>
        <Checkbox
          label={t('web.rickpanel_customer_blocks_desc')}
          checked={row?.value === true}
          disabled={!mayEdit || row === undefined || save.isPending}
          onChange={(value) => save.mutate(value)}
        />
        {save.isError && (
          <Banner tone="danger">
            {errorText(save.error)}
            <ErrorRef error={save.error} />
          </Banner>
        )}
      </StateSwitch>
      <PanelGlobalBlocks panelId={panelId} mayEdit={mayWriteGlobal} />
    </Card>
  );
}

export function ServiceBlocksCard({ serviceId, mayEdit }: { serviceId: string; mayEdit: boolean }) {
  return (
    <Card title={t('web.rickpanel_blocks_entry')}>
      <BlocksEditor key={serviceId} id={serviceId} mayEdit={mayEdit} />
    </Card>
  );
}

function PanelGlobalBlocks({ panelId, mayEdit }: { panelId: string; mayEdit: boolean }) {
  return (
    <section className="stack">
      <h3>{t('web.rickpanel_blocks_global')}</h3>
      <BlocksEditor key={panelId} id={panelId} mayEdit={mayEdit} global />
    </section>
  );
}

const categoryList = new Intl.ListFormat('fa-IR');

type BlockResult = Awaited<ReturnType<typeof fetchServiceBlocks | typeof fetchPanelBlocks>>;

function BlocksEditor({
  id,
  mayEdit,
  global = false,
}: {
  id: string;
  mayEdit: boolean;
  global?: boolean;
}) {
  const client = useQueryClient();
  const key = [global ? 'panel-blocks' : 'service-blocks', id];
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [draft, setDraft] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  useUnsavedChanges(draft.size > 0);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'warn' }>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [now, setNow] = useState(Date.now);
  const inFlight = useRef(false);
  const submission = useSubmissionKey();
  const query = useQuery<BlockResult>({
    queryKey: key,
    queryFn: () => (global ? fetchPanelBlocks(id) : fetchServiceBlocks(id)),
    enabled: open,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = query.data;
  const view = data !== undefined && 'state' in data ? data : undefined;
  const state = view?.state;
  const cooldown = state !== undefined && 'cooldown' in state ? state.cooldown : undefined;
  useEffect(() => {
    if (!open || !cooldown) return;
    const until = query.dataUpdatedAt + 1000 * Math.max(0, ...Object.values(cooldown));
    return watchCooldown(until, setNow);
  }, [open, cooldown, query.dataUpdatedAt]);

  const save = useMutation({
    mutationFn: (changes: ServiceBlockChange[]): Promise<BlockResult> => {
      if (global) {
        const command = { changes, confirmGlobal: true as const };
        return savePanelBlock(id, { ...command, idempotencyKey: submission.current(command) });
      }
      const command = { changes };
      return saveServiceBlock(id, { ...command, idempotencyKey: submission.current(command) });
    },
    onSuccess: (result) => {
      submission.settle();
      if ('state' in result) {
        const allowed =
          view !== undefined && 'globalWriteAllowed' in view ? view.globalWriteAllowed : undefined;
        client.setQueryData(
          key,
          global && !('globalWriteAllowed' in result) && allowed !== undefined
            ? { ...result, globalWriteAllowed: allowed }
            : result,
        );
      }
      switch (result.outcome) {
        case 'CHANGED':
        case 'UNCHANGED':
          setDraft(new Map());
          setNotice({
            text:
              result.outcome === 'CHANGED'
                ? (global
                    ? [restrictionCopyFa.changed]
                    : [
                        restrictionCopyFa.changed,
                        restrictionCopyFa.updated,
                        restrictionCopyFa.successReminder,
                      ]
                  ).join('\n\n')
                : restrictionCopyFa.unchanged,
            tone: 'ok',
          });
          break;
        case 'LOCKED':
        case 'RATE_LIMITED':
          setNotice({ text: restrictionCopyFa.locked, tone: 'warn' });
          break;
        default:
          setNeedsRefresh(result.outcome === 'UNCONFIRMED' || result.outcome === 'UNAVAILABLE');
          setNotice({
            text:
              result.outcome === 'UNCONFIRMED'
                ? t('web.rickpanel_blocks_unconfirmed')
                : restrictionWarning(result),
            tone: 'warn',
          });
      }
    },
    onError: (failure) => {
      submission.settleOn(failure);
      setNeedsRefresh(true);
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  const canChange =
    mayEdit &&
    state !== undefined &&
    (!global ||
      ('editable' in state &&
        state.editable &&
        view !== undefined &&
        'globalWriteAllowed' in view &&
        view.globalWriteAllowed === true));
  const elapsed = Math.max(0, Math.floor((now - query.dataUpdatedAt) / 1000));
  const categories = (view?.categories ?? []).map(({ key, name }) => {
    const personal = state?.categories.includes(key) ?? false;
    const inherited = state !== undefined && 'inherited' in state && state.inherited.includes(key);
    const actual =
      state !== undefined && 'effective' in state ? state.effective.includes(key) : personal;
    const seconds = Object.hasOwn(cooldown ?? {}, key)
      ? Math.max(0, (cooldown?.[key] ?? 0) - elapsed)
      : 0;
    const fixed = inherited || seconds > 0;
    return {
      key,
      name: restrictionCategoryFa(key, name),
      personal,
      inherited,
      seconds,
      fixed,
      blocked: inherited || (fixed ? actual : (draft.get(key) ?? actual)),
    };
  });
  const activeCooldowns = categories.filter(({ seconds }) => seconds > 0);
  const editableKeys = new Set(categories.filter(({ fixed }) => !fixed).map(({ key }) => key));
  const hasUnavailableChanges = [...draft.keys()].some((key) => !editableKeys.has(key));
  const canSave =
    canChange &&
    !query.isFetching &&
    !save.isPending &&
    !needsRefresh &&
    draft.size > 0 &&
    !hasUnavailableChanges;
  const submit = () => {
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setConfirm(false);
    setNotice(undefined);
    save.mutate([...draft].map(([category, blocked]) => ({ category, blocked })));
  };

  return (
    <div className="stack">
      <Button
        disabled={query.isFetching || save.isPending || draft.size > 0}
        onClick={() => {
          if (open)
            void query.refetch().then((result) => {
              if (result.isSuccess) {
                setNeedsRefresh(false);
                setNotice(undefined);
                save.reset();
              }
            });
          else setOpen(true);
        }}
      >
        {t('web.rickpanel_blocks_refresh')}
      </Button>
      {open && (
        <StateSwitch query={query}>
          {save.isError && (
            <Banner tone="danger">
              {errorText(save.error)}
              <ErrorRef error={save.error} />
            </Banner>
          )}
          {notice !== undefined && (
            <Banner tone={notice.tone}>
              <span className="restriction-notice">{notice.text}</span>
            </Banner>
          )}
          {view !== undefined ? (
            <>
              {global && !canChange && (
                <Banner tone="warn">{t('web.rickpanel_blocks_global_refused')}</Banner>
              )}
              {canChange && <p>{restrictionCopyFa.instructions}</p>}
              <div className="restriction-grid">
                {categories.map(({ key, name, personal, inherited, seconds, fixed, blocked }) => (
                  <button
                    key={key}
                    type="button"
                    className="restriction-choice"
                    data-restriction-status={fixed ? 'locked' : blocked ? 'blocked' : 'allowed'}
                    aria-pressed={blocked}
                    disabled={
                      !canChange || fixed || save.isPending || query.isFetching || needsRefresh
                    }
                    onClick={() =>
                      setDraft((previous) => {
                        const next = new Map(previous);
                        if (next.has(key)) next.delete(key);
                        else next.set(key, !personal);
                        return next;
                      })
                    }
                  >
                    <bdi>{name}</bdi>
                    <small>
                      {blocked ? '🔴' : '🟢'}{' '}
                      {blocked ? restrictionCopyFa.blocked : restrictionCopyFa.allowed}
                      {inherited
                        ? ` · 🔐 ${restrictionCopyFa.inherited}`
                        : seconds > 0
                          ? ` · 🔒 ${restrictionCopyFa.cooldown}`
                          : ''}
                    </small>
                  </button>
                ))}
              </div>
              {activeCooldowns.length > 0 && (
                <div>
                  <p>{restrictionCopyFa.cooldownHeading}</p>
                  <ul>
                    {activeCooldowns.map(({ key, name, seconds }) => (
                      <li key={key}>
                        <bdi>{name}</bdi>
                        {' · '}
                        {restrictionCooldownFa(seconds)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(canChange || draft.size > 0) && (
                <div className="restriction-actions">
                  {canChange && hasUnavailableChanges && !needsRefresh && (
                    <Button
                      disabled={save.isPending || query.isFetching}
                      onClick={() => {
                        setDraft(
                          (previous) =>
                            new Map([...previous].filter(([key]) => editableKeys.has(key))),
                        );
                        setNotice(undefined);
                      }}
                    >
                      {restrictionCopyFa.discardLocked}
                    </Button>
                  )}
                  {canChange && (
                    <Button
                      className="restriction-save"
                      disabled={!canSave}
                      onClick={() => (global ? setConfirm(true) : submit())}
                    >
                      ✅ {restrictionCopyFa.save} ({formatNumber(draft.size)})
                    </Button>
                  )}
                  <Button
                    className="restriction-cancel"
                    disabled={save.isPending || draft.size === 0}
                    onClick={() => {
                      setDraft(new Map());
                      if (!needsRefresh) setNotice(undefined);
                    }}
                  >
                    ❌ {restrictionCopyFa.cancel}
                  </Button>
                </div>
              )}
            </>
          ) : (
            data !== undefined && <Banner tone="warn">{restrictionWarning(data)}</Banner>
          )}
        </StateSwitch>
      )}
      {confirm && (
        <ConfirmDialog
          title={t('web.rickpanel_blocks_global')}
          question={t('web.rickpanel_blocks_global_confirm')}
          detail={categoryList.format(
            categories.filter(({ key }) => draft.has(key)).map(({ name }) => name),
          )}
          confirmLabel={t('web.rickpanel_blocks_confirm')}
          cancelLabel={t('web.close')}
          confirmDisabled={!canSave}
          onConfirm={submit}
          onCancel={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
