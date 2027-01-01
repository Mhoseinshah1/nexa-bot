import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LEGACY_COMPACTION_CONFIRMATION_PHRASE,
  type LegacyCompactionReason,
  type LegacyCompactionRun,
  type LegacyCompactionState,
} from '@nexa/contracts';
import { ApiError, fetchLegacyCompaction, requestLegacyCompaction } from '../api/client';
import { useSubmissionKey } from '../submission-key';
import { t, type WebKey } from '../i18n/web.fa';
import { Banner, KV, StateSwitch } from '../ui/kit';
import { errorText } from '../error-text';
import { ErrorRef } from '../ui/technical-details';
import { formatTimestamp, formatNumber } from '../format';
import { BackupPartList } from './backup-delivery';

/**
 * «فشرده‌سازی داده‌های ربات قبلی» — Round 4 PR-E, E1.
 *
 * v0.9.7: AUTOMATIC once an import has finished with a clean balance reconciliation (the
 * worker requests it); the owner's request below stays, under the same preconditions.
 * Irreversible, offered only once an import has completed and none is running. The press
 * writes a request; the worker takes the «آرشیو ربات قبلی» backup first
 * and deletes nothing unless every part of it reached Telegram. While the history tables
 * are rewritten (VACUUM FULL) the card says the legacy pages are in maintenance.
 */

/** PR-L: a second, automatic run after older rules is labelled `web.lcp_reason_supplementary`. */
const REASON_LABEL: Readonly<Record<LegacyCompactionReason, WebKey>> = {
  INITIAL: 'web.lcp_reason_initial',
  SUPPLEMENTARY: 'web.lcp_reason_supplementary',
};

const STATE_LABEL: Readonly<Record<LegacyCompactionState, WebKey>> = {
  REQUESTED: 'web.lcp_state_requested',
  ARCHIVING: 'web.lcp_state_archiving',
  MEASURING: 'web.lcp_state_measuring',
  DROPPING: 'web.lcp_state_dropping',
  DEDUPING: 'web.lcp_state_deduping',
  STRIPPING: 'web.lcp_state_stripping',
  CLEARING: 'web.lcp_state_clearing',
  VACUUMING: 'web.lcp_state_vacuuming',
  COMPLETED: 'web.lcp_state_completed',
  FAILED: 'web.lcp_state_failed',
};

function mib(bytes: string | undefined): string {
  return bytes === undefined ? '—' : `${(Number(bytes) / (1024 * 1024)).toFixed(1)} MiB`;
}

function total(tables: Readonly<Record<string, string>> | undefined): string | undefined {
  if (tables === undefined) return undefined;
  return String(Object.values(tables).reduce((sum, bytes) => sum + Number(bytes), 0));
}

function Report({ run }: { run: LegacyCompactionRun }) {
  if (run.before === null) return null;
  const tables = Object.keys(run.before.tables);
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('web.lcp_table')}</th>
          <th>{t('web.lcp_before')}</th>
          <th>{t('web.lcp_after')}</th>
        </tr>
      </thead>
      <tbody>
        {tables.map((name) => (
          <tr key={name}>
            <td>
              <bdi dir="ltr" className="ltr mono">
                {name}
              </bdi>
            </td>
            <td>{mib(run.before?.tables[name])}</td>
            <td>{mib(run.after?.tables[name])}</td>
          </tr>
        ))}
        <tr>
          <td>{t('web.lcp_total')}</td>
          <td>{mib(total(run.before.tables))}</td>
          <td>{mib(total(run.after?.tables))}</td>
        </tr>
      </tbody>
    </table>
  );
}

export function LegacyCompactionCard({ mayApply }: { mayApply: boolean }) {
  const queryClient = useQueryClient();
  const [phrase, setPhrase] = useState('');
  const key = useSubmissionKey();
  const status = useQuery({
    queryKey: ['legacy-compaction'],
    queryFn: fetchLegacyCompaction,
    refetchInterval: (query) => {
      const state = query.state.data?.run?.state;
      return state !== undefined && state !== 'COMPLETED' && state !== 'FAILED' ? 5_000 : false;
    },
  });
  const request = useMutation({
    mutationFn: () => requestLegacyCompaction({ idempotencyKey: key.current({ phrase }), phrase }),
    onSuccess: () => {
      key.settle();
      setPhrase('');
      void queryClient.invalidateQueries({ queryKey: ['legacy-compaction'] });
    },
    onError: (error) => {
      if (error instanceof ApiError) key.settle();
    },
  });
  const run = status.data?.run ?? null;

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (phrase.trim() !== LEGACY_COMPACTION_CONFIRMATION_PHRASE) return;
    request.mutate();
  };

  return (
    <StateSwitch query={status}>
      <div className="stack">
        <p className="muted small">{t('web.lcp_hint')}</p>
        {run !== null && (
          <KV
            items={[
              [t('web.lcp_reason'), t(REASON_LABEL[run.reason])],
              [
                t('web.lcp_state'),
                t(
                  run.state === 'FAILED' && run.failureCode === 'legacy_compaction.vacuum_failed'
                    ? 'web.lcp_state_failed_vacuum'
                    : STATE_LABEL[run.state],
                ),
              ],
              [t('web.lcp_requested'), formatTimestamp(run.requestedAt)],
              [t('web.lcp_deleted'), formatNumber(run.deleted)],
              [t('web.lcp_deduplicated'), formatNumber(run.deduplicated)],
              [t('web.lcp_stripped'), formatNumber(run.stripped)],
            ]}
          />
        )}
        {run?.state === 'VACUUMING' && <Banner tone="warn">{t('web.lcp_maintenance')}</Banner>}
        {run?.state === 'FAILED' && (
          <Banner tone="danger">
            {t(
              run.failureCode === 'legacy_compaction.archive_out_of_memory'
                ? 'web.lcp_failed_memory'
                : run.failureCode === 'legacy_compaction.reconciliation_not_clean'
                  ? 'web.lcp_failed_reconciliation'
                  : run.failureCode === 'legacy_compaction.vacuum_failed'
                    ? 'web.lcp_failed_vacuum'
                    : 'web.lcp_failed',
            )}{' '}
            <bdi dir="ltr" className="ltr mono">
              {run.failureCode}
            </bdi>
          </Banner>
        )}
        {/*
          NEXA-BACKUP-DELIVERY: which part of the legacy archive backup did not reach
          Telegram, and why — the gate stays as strict; this only says where it stopped.
        */}
        {run !== null &&
          run.archiveParts.length > 0 &&
          run.archiveParts.some((part) => part.deliveryState !== 'SUCCEEDED') && (
            <div className="stack small">
              <span className="field-label">{t('web.lcp_archive_parts')}</span>
              <BackupPartList parts={run.archiveParts} />
            </div>
          )}
        {run !== null && <Report run={run} />}
        {status.data?.available === true && mayApply && (
          <form onSubmit={onSubmit} className="stack" autoComplete="off">
            <Banner tone="danger">{t('web.lcp_warning')}</Banner>
            <label className="field">
              <span className="field-label">
                {t('web.lcp_type_phrase').replace(
                  '{phrase}',
                  LEGACY_COMPACTION_CONFIRMATION_PHRASE,
                )}
              </span>
              <input
                className="input"
                dir="ltr"
                value={phrase}
                onChange={(event) => setPhrase(event.currentTarget.value)}
              />
            </label>
            <div className="btn-group">
              <button
                type="submit"
                className="btn danger"
                disabled={
                  phrase.trim() !== LEGACY_COMPACTION_CONFIRMATION_PHRASE || request.isPending
                }
              >
                {t('web.lcp_start')}
              </button>
            </div>
          </form>
        )}
        {status.data?.available === false && run === null && (
          <Banner tone="neutral">{t('web.lcp_unavailable')}</Banner>
        )}
        {request.error !== null && (
          <Banner tone="danger">
            {errorText(request.error)}
            <ErrorRef error={request.error} />
          </Banner>
        )}
      </div>
    </StateSwitch>
  );
}
