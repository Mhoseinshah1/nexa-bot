import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PanelDeletionBlocker,
  PanelDeletionCommand,
  PanelDeletionReport,
  PanelSummaryResponse,
} from '@nexa/contracts';
import { changePanelDeletion, fetchPanelDeletion } from '../api/client';
import { formatNumber, formatTimestamp } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { useSubmissionKey } from '../submission-key';
import { Banner, Button, ErrorRef, Field, Input, KV, StateSwitch } from '../ui/kit';
import { Modal } from '../ui/overlays';
import { QuickAction } from '../ui/redesign';
import { messageFor } from './settings';

const BLOCKERS: Readonly<Record<PanelDeletionBlocker, WebKey>> = {
  NOT_ARCHIVED: 'web.panel_delete_not_archived',
  LIVE_SERVICES: 'web.panel_delete_live_services',
  OPEN_ORDERS: 'web.panel_delete_open_orders',
  PRODUCTS: 'web.panel_delete_products',
};

type Act = PanelDeletionCommand['action'];
const COPY: Readonly<Record<Act, { title: WebKey; body: WebKey; go: WebKey }>> = {
  DELETE: {
    title: 'web.panel_delete',
    body: 'web.panel_delete_body',
    go: 'web.panel_delete_go',
  },
  RECOVER: {
    title: 'web.panel_recover',
    body: 'web.panel_recover_body',
    go: 'web.panel_recover_go',
  },
  ERASE_CREDENTIALS: {
    title: 'web.panel_erase',
    body: 'web.panel_erase_body',
    go: 'web.panel_erase_go',
  },
};

/** Beside the archive's own actions: deleting an archived panel, and what a deleted one offers. */
export function PanelDeletionActions({ panel }: { readonly panel: PanelSummaryResponse }) {
  const [asking, setAsking] = useState<Act | null>(null);
  const offered: readonly Act[] =
    panel.deletedAt === null ? ['DELETE'] : ['RECOVER', 'ERASE_CREDENTIALS'];
  return (
    <>
      {offered.map((act) => (
        <QuickAction
          key={act}
          label={t(COPY[act].title)}
          danger={act !== 'RECOVER'}
          onClick={() => setAsking(act)}
        />
      ))}
      {asking !== null && (
        <DeletionModal key={asking} panel={panel} act={asking} onClose={() => setAsking(null)} />
      )}
    </>
  );
}

function DeletionModal({
  panel,
  act,
  onClose,
}: {
  readonly panel: PanelSummaryResponse;
  readonly act: Act;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState('');
  const submission = useSubmissionKey();
  const client = useQueryClient();
  const queryKey = ['panel-deletion', panel.id];
  const report = useQuery({ queryKey, queryFn: () => fetchPanelDeletion(panel.id) });
  const run = useMutation({
    mutationFn: (command: PanelDeletionCommand) => changePanelDeletion(panel.id, command),
    onSuccess: async () => {
      submission.settle();
      await Promise.all(
        [['panel', panel.id], ['panels'], queryKey].map((key) =>
          client.invalidateQueries({ queryKey: key }),
        ),
      );
      onClose();
    },
    onError: (error) => submission.settleOn(error),
  });
  const { title, body, go } = COPY[act];
  const typed = act !== 'RECOVER';
  const blocked = act === 'DELETE' && (report.data?.blockers.length ?? 1) > 0;
  const nothingToErase = act === 'ERASE_CREDENTIALS' && report.data?.hasCredentials === false;
  const send = () => {
    const command =
      act === 'RECOVER'
        ? ({ action: act } as const)
        : ({ action: act, confirmName: name.trim() } as const);
    run.mutate({ ...command, idempotencyKey: submission.current(command) });
  };
  return (
    <Modal
      open
      danger={typed}
      title={t(title)}
      onClose={onClose}
      foot={
        <div className="btn-group">
          <Button
            variant={typed ? 'danger' : 'primary'}
            disabled={
              run.isPending || blocked || nothingToErase || (typed && name.trim() !== panel.name)
            }
            onClick={send}
          >
            {t(go)}
          </Button>
          <Button onClick={onClose}>{t('web.panel_archive_cancel')}</Button>
        </div>
      }
    >
      <StateSwitch query={report}>
        {report.data !== undefined && (
          <div className="stack">
            <Banner tone={typed ? 'danger' : 'info'}>{t(body)}</Banner>
            <Facts report={report.data} />
            {blocked && (
              <Banner tone="warn">
                <p>{t('web.panel_delete_blocked')}</p>
                <ul>
                  {report.data.blockers.map(({ kind, count }) => (
                    <li key={kind}>{t(BLOCKERS[kind]).replace('{count}', formatNumber(count))}</li>
                  ))}
                </ul>
              </Banner>
            )}
            {nothingToErase && <p>{t('web.panel_erase_nothing')}</p>}
            {typed && !blocked && !nothingToErase && (
              <Field
                label={t('web.panel_delete_type_name').replace('{name}', panel.name)}
                htmlFor="panel-delete-name"
              >
                <Input
                  id="panel-delete-name"
                  dir="auto"
                  autoComplete="off"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
            )}
            {run.isError && (
              <Banner tone="danger">
                {messageFor(run.error)} <ErrorRef error={run.error} />
              </Banner>
            )}
          </div>
        )}
      </StateSwitch>
    </Modal>
  );
}

function Facts({ report }: { readonly report: PanelDeletionReport }) {
  return (
    <KV
      items={[
        ...(report.deletedAt === null
          ? []
          : ([
              [
                t('web.panel_deleted_at'),
                `${formatTimestamp(report.deletedAt)} · ${report.deletedBy ?? '—'}`,
              ],
            ] as [string, string][])),
        [t('web.panel_delete_kept_services'), formatNumber(report.kept.services)],
        [t('web.panel_delete_kept_orders'), formatNumber(report.kept.orders)],
      ]}
    />
  );
}
