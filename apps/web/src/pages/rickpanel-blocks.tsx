import { useState } from 'react';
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
import { Banner, Button, Card, Checkbox, ErrorRef, StateSwitch } from '../ui/kit';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { panelSettingsKey } from './panel-connection-files';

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
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState<string>();
  const key = ['service-blocks', serviceId];
  const submission = useSubmissionKey();
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchServiceBlocks(serviceId),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: (command: { category: string; blocked: boolean }) => {
      setWarning(undefined);
      return saveServiceBlock(serviceId, {
        ...command,
        idempotencyKey: submission.current(command),
      });
    },
    onSuccess: (result) => {
      submission.settle();
      if ('state' in result) {
        client.setQueryData(key, result);
      } else {
        setWarning(
          result.outcome === 'UNCONFIRMED'
            ? t('web.rickpanel_blocks_unconfirmed')
            : restrictionWarning(result),
        );
      }
    },
    onError: (failure) => submission.settleOn(failure),
  });
  const data = query.data;
  return (
    <Card title={t('web.rickpanel_customer_blocks')}>
      <Button
        disabled={query.isFetching || save.isPending}
        onClick={() => {
          if (open) void query.refetch();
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
          {warning !== undefined && <Banner tone="warn">{warning}</Banner>}
          {data !== undefined && 'state' in data ? (
            <div className="stack">
              {data.categories.map(({ key, name }) => {
                const inherited = data.state.inherited.includes(key);
                const blocked = data.state.categories.includes(key);
                const effective = data.state.effective.includes(key);
                const cooldown = data.state.cooldown;
                const seconds = Object.hasOwn(cooldown ?? {}, key) ? (cooldown?.[key] ?? 0) : 0;
                return (
                  <Checkbox
                    key={key}
                    checked={effective}
                    label={
                      <>
                        <bdi>{name}</bdi>
                        {' · '}
                        {t(
                          inherited
                            ? 'web.rickpanel_blocks_inherited'
                            : effective
                              ? 'web.rickpanel_blocks_denied'
                              : 'web.rickpanel_blocks_allowed',
                        )}
                        {seconds > 0 && (
                          <>
                            {' '}
                            ·{' '}
                            {t('web.rickpanel_blocks_wait').replace(
                              '{seconds}',
                              formatNumber(seconds),
                            )}
                          </>
                        )}
                      </>
                    }
                    disabled={
                      !mayEdit || inherited || seconds > 0 || save.isPending || query.isFetching
                    }
                    onChange={() => save.mutate({ category: key, blocked: !blocked })}
                  />
                );
              })}
            </div>
          ) : (
            data !== undefined && <Banner tone="warn">{restrictionWarning(data)}</Banner>
          )}
        </StateSwitch>
      )}
    </Card>
  );
}

function PanelGlobalBlocks({ panelId, mayEdit }: { panelId: string; mayEdit: boolean }) {
  const client = useQueryClient();
  const key = ['panel-blocks', panelId];
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{
    category: string;
    blocked: boolean;
    name: string;
  } | null>(null);
  const [warning, setWarning] = useState<string>();
  const submission = useSubmissionKey();
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchPanelBlocks(panelId),
    enabled: open,
  });
  const change = useMutation({
    mutationFn: ({ category, blocked }: { category: string; blocked: boolean }) => {
      setWarning(undefined);
      const command = { category, blocked, confirmGlobal: true as const };
      return savePanelBlock(panelId, { ...command, idempotencyKey: submission.current(command) });
    },
    onSuccess: (result) => {
      submission.settle();
      if ('state' in result) {
        const previous = query.data;
        const allowed =
          previous !== undefined && 'state' in previous ? previous.globalWriteAllowed : undefined;
        client.setQueryData(
          key,
          result.globalWriteAllowed === undefined && allowed !== undefined
            ? { ...result, globalWriteAllowed: allowed }
            : result,
        );
      } else {
        setWarning(
          result.outcome === 'UNCONFIRMED'
            ? t('web.rickpanel_blocks_unconfirmed')
            : restrictionWarning(result),
        );
      }
    },
    onError: (failure) => submission.settleOn(failure),
  });
  const data = query.data;
  const canChange =
    mayEdit &&
    data !== undefined &&
    'state' in data &&
    data.state.editable &&
    data.globalWriteAllowed === true;
  return (
    <section className="stack">
      <h3>{t('web.rickpanel_blocks_global')}</h3>
      <Button
        disabled={query.isFetching || change.isPending}
        onClick={() => {
          if (open) void query.refetch();
          else setOpen(true);
        }}
      >
        {t('web.rickpanel_blocks_refresh')}
      </Button>
      {open && (
        <StateSwitch query={query}>
          {change.isError && (
            <Banner tone="danger">
              {errorText(change.error)}
              <ErrorRef error={change.error} />
            </Banner>
          )}
          {warning !== undefined && <Banner tone="warn">{warning}</Banner>}
          {data !== undefined && 'state' in data ? (
            <div className="stack">
              {!canChange && (
                <Banner tone="warn">{t('web.rickpanel_blocks_global_refused')}</Banner>
              )}
              {data.categories.map(({ key, name }) => (
                <Checkbox
                  key={key}
                  label={<bdi>{name}</bdi>}
                  checked={data.state.categories.includes(key)}
                  disabled={!canChange || change.isPending || query.isFetching}
                  onChange={(blocked) => setConfirm({ category: key, blocked, name })}
                />
              ))}
            </div>
          ) : (
            data !== undefined && <Banner tone="warn">{restrictionWarning(data)}</Banner>
          )}
        </StateSwitch>
      )}
      {confirm !== null && (
        <ConfirmDialog
          title={t('web.rickpanel_blocks_global')}
          question={t('web.rickpanel_blocks_global_confirm')}
          detail={<bdi>{confirm.name}</bdi>}
          confirmLabel={t('web.rickpanel_blocks_confirm')}
          cancelLabel={t('web.close')}
          confirmDisabled={!canChange || change.isPending}
          onConfirm={() => {
            change.mutate(confirm);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </section>
  );
}
