import { persianDigits } from '../digits';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  RECOVERY_CONFIRMATION_PHRASE,
  isLegacyNxpkgTerminalStatus,
  isRecoveryConfirmationPhrase,
  type BackupRunSummary,
  type RecoveryRequestSummary,
  type PermissionKey,
} from '@nexa/contracts';
import {
  backupArchiveUrl,
  confirmRecovery,
  uploadLegacyMigrationPackage,
  fetchBackupHistory,
  fetchBackupStatus,
  fetchRecoveries,
  fetchRecoveryCapabilities,
  runBackupNow,
  uploadRecoveryArchive,
  verifyRecovery,
} from '../api/client';
import { formatTimestamp, splitBytes, formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { CopyIdButton } from '../ui/record-ref';
import { pollUnlessFinal } from '../polling';
import { RUN_KEY_HELD_MS, useSubmissionKey } from '../submission-key';
import { setQuery, type Route } from '../router';
import {
  Badge,
  Banner,
  Card,
  Copyable,
  Disclosure,
  CursorPager,
  Duration,
  Empty,
  KV,
  Ltr,
  Num,
  PageHead,
  StatCard,
  StateSwitch,
  StatusDot,
  type Column,
  SecretInput,
} from '../ui/kit';
import { ExpandingRow } from '../ui/expanding-row';
import { FilePicker } from '../ui/file-picker';
import { Icon } from '../ui/icons';
import { BackupScheduleCard } from './backup-schedule';
import { BackupPasswordCard } from './backup-password';
import { LegacyCompactionCard } from './legacy-compaction';
import { DataCompactionCard } from './data-compaction';
import { BackupDeliveryCell, DeliveryBadge } from './backup-delivery';
import { assembleParts } from '../backup-parts';
import { phaseRows } from '../backup-phases';
import { CodeName } from './code-name';
import {
  RestoreSecretsSummary,
  UnreadableSecretsPanel,
  secretsOutcomeText,
} from './recovery-secrets';
import {
  BACKUP_RUN_STATE_LABELS,
  RECOVERY_MIGRATION_VERDICT_LABELS,
  RECOVERY_STAGE_LABELS,
  RECOVERY_STATE_LABELS,
  recoveryErrorText,
  recoveryFailureText,
} from '../recovery-failure-labels';
import {
  MirzaHistory,
  MirzaRestoreFlow,
  MirzaSteps,
  importedSources,
  legacyMigrationFault,
  mirzaAccess,
  sniffRestoreFile,
  isSevenZipBackup,
  useMirzaImports,
  type MirzaAccess,
  type RestoreFileKind,
} from './recovery-mirza';
import { ErrorCodeLabel, ErrorRef } from '../ui/technical-details';

/**
 * Backup and disaster recovery.
 *
 * Four sections, in the order an operator needs them: is the backup working,
 * what has it produced, what is the newest thing that could actually be
 * restored, and — last, because it is the dangerous one — restore from it.
 *
 * NOTHING HERE IS FAKE. Every control calls a real endpoint, and a capability
 * this installation does not have says so in the place an operator would look
 * for it rather than being hidden: uploading is reported off when it is off.
 * An archive from ANOTHER installation is restorable when it was made with a
 * backup password: it carries its own keys, so the file and the password are all
 * a fresh server needs. The Recovery Kit is removed (SFR A1).
 *
 * `permission` decides what is DRAWN and never what is allowed. The server
 * re-checks every call, and this page would be exactly as safe if it drew all of
 * it — which is why the restore section renders a REFUSAL for an actor without
 * `recovery.restore` rather than vanishing: an operator who can verify their
 * archives but not restore them needs to know that is the arrangement.
 */

/** Often enough to watch a backup run; not so often it polls a quiet page hard. */
const STATUS_REFRESH_MS = 15_000;
const HISTORY_PAGE = 10;

export function RecoveryPage({
  route,
  permissions,
}: {
  route: Route;
  permissions: readonly PermissionKey[];
}) {
  const client = useQueryClient();
  const mayView = permissions.includes('backup.view');
  const mayRun = permissions.includes('backup.run');
  const mayDownload = permissions.includes('backup.download');
  const mayRestore = permissions.includes('recovery.restore');
  const mayCompact = permissions.includes('maintenance.run');
  const mirza = mirzaAccess(permissions);

  const [section, selectSection] = useState(!mayView && mirza.mayView ? 'restore' : 'overview');
  const [issuesOnly, showIssues] = useState(false);
  const cursor = route.query.get('cursor') ?? undefined;

  const status = useQuery({
    queryKey: ['backup-status'],
    queryFn: fetchBackupStatus,
    enabled: mayView,
    refetchInterval: pollUnlessFinal(STATUS_REFRESH_MS),
  });
  const history = useQuery(
    keepPageWhileTurning({
      queryKey: ['backup-history', cursor ?? null],
      queryFn: () =>
        fetchBackupHistory({ limit: HISTORY_PAGE, ...(cursor === undefined ? {} : { cursor }) }),
      enabled: mayView,
      refetchInterval: pollUnlessFinal(STATUS_REFRESH_MS),
    }),
  );
  const capabilities = useQuery({
    queryKey: ['recovery-capabilities'],
    queryFn: fetchRecoveryCapabilities,
    enabled: mayView,
  });
  const recoveries = useQuery({
    queryKey: ['recoveries'],
    queryFn: () => fetchRecoveries({ limit: HISTORY_PAGE }),
    enabled: mayView,
    refetchInterval: pollUnlessFinal(STATUS_REFRESH_MS),
  });

  const refreshAll = () => {
    void client.invalidateQueries({ queryKey: ['backup-status'] });
    void client.invalidateQueries({ queryKey: ['backup-history'] });
    void client.invalidateQueries({ queryKey: ['recoveries'] });
    // A refused upload may mean uploads were switched off after this page loaded (or
    // another replica disagrees); re-reading the capabilities lets the page say so.
    void client.invalidateQueries({ queryKey: ['recovery-capabilities'] });
  };

  /*
   * One key per press, kept across the automatic retry and a re-press after an ambiguous
   * failure (`useSubmissionKey`). Minting it inside `mutationFn` gave the client's own
   * 5xx retry a FRESH key, so a lost answer could start a second backup run.
   */
  // A lost answer is re-asked for a few minutes; after that a press is a new backup.
  const runNowKey = useSubmissionKey({ heldForMs: RUN_KEY_HELD_MS });
  const runNow = useMutation({
    mutationFn: () => runBackupNow({ idempotencyKey: runNowKey.current('run-now') }),
    onSuccess: () => {
      runNowKey.settle();

      showIssues(false);
      if (cursor !== undefined) setQuery(route, 'cursor', null);

      refreshAll();
    },
    onError: (error) => runNowKey.settleOn(error),
  });

  const runs = history.data?.runs ?? [];
  const nextCursor = history.data?.nextCursor ?? null;
  /*
   * Owner 2026-11-11: with «نگه داشتن نسخه روی سرور» off the host keeps no archive, and a
   * restore starts from a file downloaded from the Telegram group. When the newest page of
   * the history shows no archive on this host, «بارگذاری فایل بکاپ» is the visible default:
   * the restore card moves up under the status, titled for the upload. Asked of page one
   * only — a later page says nothing about what is on the host now.
   *
   * Decided ONCE per visit: the card holds the upload in progress and the recovery it
   * follows, and moving it would remount it and lose both — which is exactly what a
   * recovery's own pre-restore backup, appearing on the host mid-restore, would cause.
   */
  const [uploadFirst, setUploadFirst] = useState<boolean | null>(null);
  const hostHasNoArchive =
    history.isSuccess && cursor === undefined ? !runs.some((run) => run.archiveAvailable) : null;
  useEffect(() => {
    if (uploadFirst === null && hostHasNoArchive !== null) setUploadFirst(hostHasNoArchive);
  }, [uploadFirst, hostHasNoArchive]);

  const operationsCard = (
    <Card
      key="operations"
      title={t('web.recovery_from_file')}
      className="recovery-operations rcv-inline-head"
    >
      {/*
        A Mirza restore is authorised by `legacy.migration.*`, not by `backup.view` (Codex
        review on #278): an administrator holding only the migration permissions gets the
        Mirza half of this card, without the NEXA capabilities they may not read.
      */}
      {!mayView && mirza.mayView ? (
        <RecoveryOperations
          nexaAllowed={false}
          uploadEnabled={false}
          maxUploadBytes={0}
          mayRestore={false}
          mirza={mirza}
          onChanged={refreshAll}
        />
      ) : (
        <StateSwitch query={capabilities} denied={!mayView}>
          <RecoveryOperations
            nexaAllowed
            uploadEnabled={capabilities.data?.uploadEnabled ?? false}
            maxUploadBytes={capabilities.data?.maxUploadBytes ?? 0}
            mayRestore={mayRestore}
            mirza={mirza}
            onChanged={refreshAll}
            uploadFirst={uploadFirst === true}
          />
        </StateSwitch>
      )}
    </Card>
  );

  const backupCards = [
    // Spec 13.2: the automatic schedule, where its backups are.
    <Card key="schedule" title={t('web.backup_schedule_title')} className="rcv-inline-head">
      <StateSwitch query={status} denied={!mayView}>
        {status.data !== undefined && (
          <BackupScheduleCard status={status.data} permissions={permissions} />
        )}
      </StateSwitch>
    </Card>,
    // E4: the password every 7-Zip backup is sealed with. Owner only to set.
    <Card key="password" title={t('web.backup_password_title')}>
      <StateSwitch query={status} denied={!mayView}>
        {status.data !== undefined && (
          <BackupPasswordCard status={status.data} mayEdit={mayDownload} />
        )}
      </StateSwitch>
    </Card>,
    <Card
      key="history"
      title={t('web.recovery_history_title')}
      className="bk-history"
      actions={
        mayView && runs.length > 0 ? (
          <div className="bk-filter" role="group" aria-label={t('web.recovery_page_filter')}>
            <button type="button" aria-pressed={!issuesOnly} onClick={() => showIssues(false)}>
              {t('web.word_all')}
            </button>
            <button type="button" aria-pressed={issuesOnly} onClick={() => showIssues(true)}>
              {t('web.recovery_needs_review')}
            </button>
          </div>
        ) : undefined
      }
    >
      <StateSwitch
        query={history}
        denied={!mayView}
        isEmpty={runs.length === 0}
        empty={
          <Empty title={t('web.recovery_no_backups')} hint={t('web.recovery_no_backups_hint')} />
        }
      >
        <RunList
          runs={runs}
          mayDownload={mayDownload}
          mayRun={mayRun}
          issuesOnly={issuesOnly}
          clear={() => showIssues(false)}
        />
        <CursorPager
          order="newest-first"
          onPrevious={() => setQuery(route, 'cursor', null)}
          onNext={() => setQuery(route, 'cursor', nextCursor)}
          hasPrevious={cursor !== undefined}
          hasNext={nextCursor !== null}
          shown={issuesOnly ? runs.filter(needsReview).length : runs.length}
        />
      </StateSwitch>
    </Card>,
  ];

  const warnings = (
    <>
      {status.data?.quiesced === true && (
        <Banner tone="danger" title={t('web.recovery_quiesced')}>
          {t('web.recovery_displaced_hint')}
        </Banner>
      )}
    </>
  );
  const maintenance = (
    <>
      {/* E1: compacting the imported legacy data, for a reader of the migration. */}
      {mirza.mayView && (
        <Card title={t('web.lcp_title')}>
          <LegacyCompactionCard mayApply={mirza.mayApply} />
        </Card>
      )}
      {/* Round 9 C3: the data compaction's dry run, for the owner (`maintenance.run`). */}
      {mayCompact && (
        <Card title={t('web.dcp_title')}>
          <DataCompactionCard />
        </Card>
      )}
    </>
  );
  const previous = (
    <Card title={t('web.recovery_requests_title')}>
      <StateSwitch
        query={recoveries}
        denied={!mayView}
        isEmpty={(recoveries.data?.recoveries ?? []).length === 0}
        empty={<Empty title={t('web.recovery_no_requests')} />}
      >
        <PreviousRestores rows={recoveries.data?.recoveries ?? []} />
      </StateSwitch>
    </Card>
  );
  const overview = (
    <Card className="bk-summary">
      <StateSwitch query={status} denied={!mayView}>
        <BackupStatus
          status={status.data}
          mayRun={mayRun}
          busy={runNow.isPending}
          outcome={runNow.data?.outcome}
          error={runNow.error}
          onIssues={() => {
            showIssues(true);
            if (cursor !== undefined) setQuery(route, 'cursor', null);
          }}
          onRun={() => runNow.mutate()}
        />
      </StateSwitch>
    </Card>
  );

  const choices = [
    ['overview', t('web.recovery_tab_backups'), 'database', mayView || !mirza.mayView],
    ['schedule', t('web.recovery_schedule_tab'), 'calendar', mayView],
    ['password', t('web.recovery_password_tab'), 'key', mayView],
    ['restore', t('web.recovery_restore_tab'), 'undo', mayView || mirza.mayView],
    ['advanced', t('web.recovery_advanced_tab'), 'sliders', mirza.mayView || mayCompact],
  ] as const;
  return (
    <div className="bk-page">
      <PageHead
        title={t('web.recovery_title')}
        actions={
          section === 'overview' && mayView ? (
            <div className="bk-actions">
              <button
                type="button"
                className="btn sm"
                title={t('web.word_refresh')}
                aria-label={t('web.recovery_refresh')}
                onClick={refreshAll}
              >
                <Icon name="refresh" size={16} />
              </button>
              {mayRun && status.data !== undefined && (
                <button
                  className="btn primary bk-new"
                  type="button"
                  onClick={() => runNow.mutate()}
                  disabled={
                    runNow.isPending || status.data.quiesced || status.data.running !== null
                  }
                >
                  <Icon name="plus" size={17} />
                  {runNow.isPending ? t('web.recovery_running_now') : t('web.recovery_run_now')}
                </button>
              )}
            </div>
          ) : undefined
        }
      />
      {warnings}
      <nav className="bk-nav" aria-label={t('web.recovery_sections')}>
        {choices.map(
          ([id, text, icon, visible]) =>
            visible && (
              <button
                type="button"
                key={id}
                aria-current={section === id ? 'page' : undefined}
                aria-controls={`bk-${id}`}
                onClick={() => selectSection(id)}
              >
                <Icon name={icon} size={16} />
                {text}
              </button>
            ),
        )}
      </nav>
      <section id="bk-overview" hidden={section !== 'overview'}>
        {overview}
        {mayView && uploadFirst === true && (
          <Banner
            tone="info"
            title={t('web.recovery_upload_default_title')}
            action={
              <button type="button" className="btn sm" onClick={() => selectSection('restore')}>
                {t('web.recovery_open_restore')}
              </button>
            }
          >
            {t('web.recovery_upload_default_hint')}
          </Banner>
        )}
        {backupCards[2]}
      </section>
      {mayView && (
        <>
          <section id="bk-schedule" hidden={section !== 'schedule'}>
            {backupCards[0]}
          </section>
          <section id="bk-password" hidden={section !== 'password'}>
            {section === 'password' && backupCards[1]}
          </section>
        </>
      )}
      <section id="bk-restore" hidden={section !== 'restore'}>
        {operationsCard}
        {mayView && previous}
      </section>
      <section id="bk-advanced" hidden={section !== 'advanced'}>
        {maintenance}
      </section>
    </div>
  );
}

function BackupStatus({
  onIssues,
  status,
  outcome,
  error,
}: {
  onIssues: () => void;
  status:
    | {
        dailyTime?: string | null;
        scheduleEnabled: boolean;
        intervalMs: number;
        lastSucceededAt: string | null;
        running: BackupRunSummary | null;
        unknownDeliveries: number;
        quiesced: boolean;
        disk?:
          | {
              freeBytes: string;
              totalBytes: string | null;
              requiredBytes: string;
              low: boolean;
            }
          | null
          | undefined;
      }
    | undefined;
  mayRun: boolean;
  busy: boolean;
  outcome: 'COMPLETED' | 'BUSY' | undefined;
  error: unknown;
  onRun: () => void;
}) {
  if (status === undefined) return null;
  return (
    <>
      <div className="stat-grid recovery-stats">
        <StatCard
          label={t('web.recovery_schedule')}
          icon="calendar"
          value={
            <StatusDot tone={status.scheduleEnabled ? 'ok' : 'warn'}>
              {status.scheduleEnabled
                ? t('web.recovery_schedule_on')
                : t('web.recovery_schedule_off')}
            </StatusDot>
          }
          {...(status.scheduleEnabled ? {} : { tone: 'warn' as const })}
        />
        <StatCard
          label={status.dailyTime ? t('web.recovery_daily_time') : t('web.recovery_interval')}
          icon="clock"
          value={
            status.dailyTime ? (
              <bdi dir="ltr">{persianDigits(status.dailyTime)}</bdi>
            ) : (
              <Duration ms={status.intervalMs} />
            )
          }
        />
        <StatCard
          label={t('web.recovery_last_success_title')}
          icon="check"
          value={
            status.lastSucceededAt === null ? (
              <Badge tone="danger">{t('web.recovery_never')}</Badge>
            ) : (
              <span className="recovery-stat-time">{formatTimestamp(status.lastSucceededAt)}</span>
            )
          }
          {...(status.lastSucceededAt === null ? { tone: 'alert' as const } : {})}
        />
        <StatCard
          label={t('web.recovery_unconfirmed_deliveries')}
          icon="send"
          value={<Num value={status.unknownDeliveries} />}
        />
      </div>

      {/*
        A green history with the schedule off is the shape that reads as healthy
        and is not, so it is called out rather than left to be inferred from a
        badge.
      */}
      {!status.scheduleEnabled && (
        <Banner tone="warn">{t('web.recovery_schedule_off_hint')}</Banner>
      )}
      {status.unknownDeliveries > 0 && (
        <div className="bk-warning">
          <Icon name="alert" size={16} />
          <span>{t('web.recovery_unknown_deliveries_hint')}</span>
          <button type="button" onClick={onIssues}>
            {t('web.recovery_review_in_history')} <Icon name="chevronLeft" size={14} />
          </button>
        </div>
      )}
      {status.disk !== undefined && status.disk !== null && (
        <>
          <div className="stat-grid recovery-stats">
            <StatCard
              label={t('web.recovery_disk_free')}
              icon="database"
              value={<ByteSize bytes={BigInt(status.disk.freeBytes)} />}
              {...(status.disk.low ? { tone: 'alert' as const } : {})}
            />
            <StatCard
              label={t('web.recovery_disk_total')}
              icon="database"
              value={
                status.disk.totalBytes === null ? (
                  <>—</>
                ) : (
                  <ByteSize bytes={BigInt(status.disk.totalBytes)} />
                )
              }
            />
            <StatCard
              label={t('web.recovery_disk_required')}
              icon="database"
              value={<ByteSize bytes={BigInt(status.disk.requiredBytes)} />}
            />
          </div>
          {status.disk.low && <Banner tone="warn">{t('web.recovery_disk_low_hint')}</Banner>}
        </>
      )}
      {status.running !== null && (
        <Banner tone="info" title={t('web.recovery_running')}>
          <CopyIdButton id={status.running.id} />
        </Banner>
      )}

      {/* BUSY is not a failure: one backup at a time is the invariant working. */}
      {outcome === 'BUSY' && <Banner tone="warn">{t('web.recovery_run_busy')}</Banner>}
      {outcome === 'COMPLETED' && <Banner tone="ok">{t('web.recovery_run_done')}</Banner>}
      {error !== null && error !== undefined && (
        <Banner tone="danger">
          {recoveryErrorText(error)}
          <ErrorRef error={error} />
        </Banner>
      )}
    </>
  );
}

/**
 * The download, or the truthful reason there is none.
 *
 * Three states, and the third is why this is a component rather than a button:
 * the operator may not hold the CRITICAL permission, or the local artifact may
 * be gone. Nothing retains archives for ever to keep a button lit — ADR-0011's
 * pruning control is not in V1 — so «فایل محلی دیگر موجود نیست» is an ordinary
 * outcome and says where the file might still be.
 */
function DownloadControl({ run, mayDownload }: { run: BackupRunSummary; mayDownload: boolean }) {
  if (!mayDownload) return null;
  if (!run.archiveAvailable) {
    return (
      <Banner tone="neutral" title={t('web.recovery_download_gone')}>
        {t('web.recovery_download_gone_hint')}
      </Banner>
    );
  }
  return (
    <div className="btn-group">
      {/*
        A plain anchor, not a fetch: the browser's own download is what should
        carry a multi-gigabyte file to disk. Reading it through `fetch` would
        buffer the whole archive in this tab to hand it straight back as a blob.
      */}
      <a className="btn" href={backupArchiveUrl(run.id)}>
        <Icon name="download" />
        {t('web.recovery_download')}
      </a>
    </div>
  );
}

/**
 * Upload, verify, and — behind a typed confirmation — restore.
 *
 * Two restore sources share the one file input, told apart by the file's own first bytes and
 * never by its name (`sniffRestoreFile`): a NEXA backup archive (`.nxb`) takes the restore
 * below exactly as before, and the Mirza converter's package (`.nxpkg`) takes the Mirza flow
 * (`recovery-mirza.tsx`) — upload, review, confirm, run — over the same import row the
 * `recovery` role executes. Anything else is refused here, before a byte is uploaded.
 */
function RecoveryOperations({
  nexaAllowed,
  uploadEnabled,
  maxUploadBytes,
  mayRestore,
  mirza,
  onChanged,
  uploadFirst = false,
}: {
  /** False for an actor without `backup.view`: the card is their Mirza restore only. */
  nexaAllowed: boolean;
  /** The host holds no archive: the upload is the default way in, and says where the file is. */
  uploadFirst?: boolean;
  uploadEnabled: boolean;
  maxUploadBytes: number;
  mayRestore: boolean;
  mirza: MirzaAccess;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  /** The chosen file's source, or null while its first bytes are read. */
  const [kind, setKind] = useState<RestoreFileKind | null>(null);
  const chosenRef = useRef<File | null>(null);
  const [current, setCurrent] = useState<RecoveryRequestSummary | null>(null);
  /** Which source the card shows below the input: the last one uploaded here. */
  const [shown, setShown] = useState<'NEXA' | 'MIRZA' | null>(null);
  const [mirzaId, setMirzaId] = useState<string | null>(null);
  const [phrase, setPhrase] = useState('');
  /** E4: how many parts the chosen file was joined from, or a refused set. */
  const [parts, setParts] = useState<number | 'INVALID'>(1);
  /** E4: whether the UPLOADED backup is a 7-Zip archive, whose verification needs a password. */
  const [uploadedSevenZip, setUploadedSevenZip] = useState(false);
  const [archivePassword, setArchivePassword] = useState('');

  const imports = useMirzaImports(mirza.mayView);
  const mirzaReady = mirza.mayView && imports.enabled && imports.capabilities !== null;

  const upload = useMutation({
    // The format is read from the file that is SUBMITTED, inside the mutation, never from
    // the picker's state: that follows whatever is chosen while the upload is in flight
    // (or has not been read yet), and a 7-Zip upload marked otherwise would hide the
    // password its verification needs (review of #300).
    mutationFn: async (chosen: File) => {
      const submittedSevenZip = await isSevenZipBackup(chosen).catch(() => false);
      return { ...(await uploadRecoveryArchive(chosen)), submittedSevenZip };
    },
    onSuccess: (result) => {
      setCurrent(result.recovery);
      setShown('NEXA');
      setUploadedSevenZip(result.submittedSevenZip);
      onChanged();
    },
    // A refusal may have left a FAILED row (oversized, empty) or none at all (uploads
    // disabled); either way the list and the capabilities are re-read.
    onError: () => onChanged(),
  });
  const mirzaUpload = useMutation({
    mutationFn: (chosen: File) => uploadLegacyMigrationPackage(chosen),
    onSuccess: (result) => {
      setMirzaId(result.import.id);
      setShown('MIRZA');
      void queryClient.invalidateQueries({ queryKey: ['legacy-migration'] });
    },
  });
  const verify = useMutation({
    mutationFn: (input: { id: string; password: string }) =>
      verifyRecovery(input.id, input.password === '' ? undefined : input.password),
    onSuccess: (result) => {
      setCurrent(result.recovery);
      onChanged();
    },
    // The password is for this one verification: cleared whatever the answer.
    onSettled: () => setArchivePassword(''),
  });
  const confirmKey = useSubmissionKey();
  const confirm = useMutation({
    mutationFn: (input: { id: string; checksum: string }) => {
      const body = { id: input.id, phrase, artifactChecksum: input.checksum };
      return confirmRecovery({ ...body, idempotencyKey: confirmKey.current(body) });
    },
    onSuccess: (result) => {
      confirmKey.settle();
      setCurrent(result.recovery);
      onChanged();
    },
    onError: (error) => confirmKey.settleOn(error),
  });

  /*
   * The Mirza import this card shows: the one uploaded here; else an unfinished one (an import
   * outlives a reload, and its progress is what the operator came back for), which stays shown
   * once it finishes so its result is not snatched away mid-read.
   */
  const activeId = imports.rows.find((row) => !isLegacyNxpkgTerminalStatus(row.status))?.id ?? null;
  const [followed, setFollowed] = useState<string | null>(null);
  useEffect(() => {
    if (activeId !== null) setFollowed(activeId);
  }, [activeId]);
  const focusId = mirzaId ?? activeId ?? followed;
  const mirzaRow =
    imports.rows.find((row) => row.id === focusId) ??
    (mirzaUpload.data !== undefined && mirzaUpload.data.import.id === focusId
      ? mirzaUpload.data.import
      : null);
  const showMirza = shown !== 'NEXA' && mirzaRow !== null && imports.capabilities !== null;

  if (!uploadEnabled && !mirzaReady) {
    return <Banner tone="neutral">{t('web.recovery_upload_disabled')}</Banner>;
  }

  const onChooseFiles = (files: readonly File[]): void => {
    // E4: several files are the parts of ONE backup, joined in order without being read.
    const assembled = assembleParts(files);
    if (assembled.kind === 'INVALID') {
      setParts('INVALID');
      onChoose(null);
      return;
    }
    setParts(assembled.kind === 'OK' ? assembled.parts : 1);
    onChoose(assembled.kind === 'OK' ? assembled.file : null);
  };

  const onChoose = (chosen: File | null): void => {
    chosenRef.current = chosen;
    setFile(chosen);
    setKind(null);
    if (chosen === null) return;
    // The answer for a file the operator has since replaced is dropped.
    void sniffRestoreFile(chosen)
      .catch((): RestoreFileKind => 'UNKNOWN')
      .then((found) => {
        if (chosenRef.current === chosen) setKind(found);
      });
  };

  // Refused HERE as well as on the server, so an operator is not made to upload a gigabyte
  // to be told the limit. The server's counter is still the authority; this is a courtesy,
  // and it reports the real configured limit rather than a number this page invented.
  const limit = kind === 'MIRZA' ? (imports.capabilities?.maxUploadBytes ?? 0) : maxUploadBytes;
  const tooLarge = file !== null && kind !== null && kind !== 'UNKNOWN' && file.size > limit;
  const refusal: string | null =
    file === null || kind === null
      ? null
      : kind === 'UNKNOWN'
        ? t('web.recovery_file_unknown')
        : kind === 'NEXA' && !nexaAllowed
          ? t('web.recovery_no_permission_nexa')
          : kind === 'NEXA' && !uploadEnabled
            ? t('web.recovery_upload_disabled')
            : kind === 'MIRZA' && !mirza.mayManage
              ? t('web.mrz_no_permission')
              : kind === 'MIRZA' && !mirzaReady
                ? t('web.lmg_disabled')
                : null;
  const pending = upload.isPending || mirzaUpload.isPending;

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (file === null || tooLarge || refusal !== null || pending) return;
    if (kind === 'NEXA') upload.mutate(file);
    if (kind === 'MIRZA') mirzaUpload.mutate(file);
  };

  return (
    <>
      {showMirza ? <MirzaSteps row={mirzaRow} /> : <RecoverySteps current={current} />}
      {nexaAllowed && !uploadEnabled && (
        <Banner tone="neutral">{t('web.recovery_upload_disabled')}</Banner>
      )}
      {uploadFirst && <p className="muted small">{t('web.recovery_upload_default_hint')}</p>}
      <form onSubmit={onSubmit} className="stack">
        <div className="field">
          <FilePicker
            id="recovery-file"
            label={t('web.recovery_upload_choose')}
            describedBy="recovery-file-kind"
            kind="backup"
            // E4: a backup's parts are `.7z.001`, `.7z.002` …, which no accept list can
            // enumerate, so a Nexa backup takes any file and the first bytes decide.
            {...(nexaAllowed ? {} : { accept: '.nxpkg' })}
            multiple={nexaAllowed}
            extensions={
              !nexaAllowed
                ? ['.nxpkg']
                : mirza.mayView
                  ? ['.nxb', '.7z', '.7z.001', '.nxpkg']
                  : ['.nxb', '.7z', '.7z.001']
            }
            selected={file}
            onFiles={(files) => onChooseFiles(files)}
            onClear={() => onChooseFiles([])}
          />
        </div>
        <p className="muted small" id="recovery-file-kind" aria-live="polite">
          {file === null
            ? nexaAllowed
              ? t('web.recovery_choose_all_parts')
              : t('web.recovery_choose_converted')
            : kind === null
              ? t('web.recovery_file_reading')
              : kind === 'NEXA'
                ? t('web.recovery_file_nexa')
                : kind === 'MIRZA'
                  ? t('web.recovery_file_mirza')
                  : ''}
        </p>

        {parts === 'INVALID' && <Banner tone="danger">{t('web.recovery_parts_invalid')}</Banner>}
        {typeof parts === 'number' && parts > 1 && file !== null && (
          <p className="muted small">
            {t('web.recovery_parts_joined').replace('{n}', formatNumber(parts))}
          </p>
        )}
        {refusal !== null && <Banner tone="danger">{refusal}</Banner>}
        {kind === 'MIRZA' && refusal === null && <Banner tone="warn">{t('web.lmg_banner')}</Banner>}
        {tooLarge && (
          <Banner tone="danger">
            {kind === 'MIRZA' ? t('web.lmg_fault_too_large') : t('web.recovery_upload_too_large')}
          </Banner>
        )}
        <div className="btn-group">
          <button
            type="submit"
            className="btn primary"
            disabled={file === null || kind === null || tooLarge || refusal !== null || pending}
          >
            <Icon name="upload" />
            {pending ? t('web.recovery_uploading') : t('web.recovery_upload_send')}
          </button>
        </div>
        {upload.error !== null && (
          <Banner tone="danger">
            {recoveryErrorText(upload.error)}
            <ErrorRef error={upload.error} />
          </Banner>
        )}
        {mirzaUpload.error !== null && (
          <Banner tone="danger">
            {legacyMigrationFault(mirzaUpload.error)}
            <ErrorRef error={mirzaUpload.error} />
          </Banner>
        )}
      </form>

      {showMirza && imports.capabilities !== null && (
        <MirzaRestoreFlow
          row={mirzaRow}
          capabilities={imports.capabilities}
          access={mirza}
          imported={importedSources(imports.rows)}
        />
      )}
      {mirzaReady && (
        <Disclosure className="bk-mirza" summary={t('web.recovery_migration_history')}>
          <MirzaHistory
            rows={imports.rows.filter((row) => !(showMirza && row.id === mirzaRow.id))}
          />
        </Disclosure>
      )}

      {shown !== 'MIRZA' && current !== null && (
        <div className="stack inset">
          <KV
            items={[
              [
                t('web.recovery_state'),
                <Badge key="s" tone={stateTone(current.state)} title={current.state}>
                  {t(RECOVERY_STATE_LABELS[current.state])}
                </Badge>,
              ],
              [
                t('web.recovery_stage'),
                <span key="g" title={current.stage}>
                  {t(RECOVERY_STAGE_LABELS[current.stage])}
                </span>,
              ],
              ...(current.verification === null
                ? []
                : ([
                    [t('web.recovery_taken_at'), formatTimestamp(current.verification.takenAt)],
                    [
                      t('web.recovery_source_database'),
                      <Ltr key="db">{current.verification.databaseName}</Ltr>,
                    ],
                    [
                      t('web.recovery_checksum'),
                      <Copyable key="c" value={current.verification.checksum} />,
                    ],
                  ] as [React.ReactNode, React.ReactNode][])),
              ...(current.restoreTest === null
                ? []
                : ([
                    [
                      t('web.recovery_tables_restored'),
                      <Num key="tc" value={current.restoreTest.tableCount} />,
                    ],
                    [
                      t('web.recovery_migration_verdict'),
                      <CodeName
                        key="mv"
                        value={current.restoreTest.migrationVerdict}
                        labels={RECOVERY_MIGRATION_VERDICT_LABELS}
                      />,
                    ],
                  ] as [React.ReactNode, React.ReactNode][])),
            ]}
          />

          {current.failureCode !== null && (
            // C1: the failure in words, its code small and left-to-right beneath it (the row
            // that showed the bare code as its value is folded into this banner).
            <Banner tone="danger">
              {recoveryFailureText(current.failureCode)}
              <p className="err-ref muted small">
                <span>{t('web.err_ref_code')}</span>{' '}
                <bdi dir="ltr" className="ltr mono">
                  {current.failureCode}
                </bdi>
              </p>
            </Banner>
          )}

          <UnreadableSecretsPanel
            recovery={current}
            mayRestore={mayRestore}
            onUpdated={(next) => {
              setCurrent(next);
              onChanged();
            }}
          />
          <RestoreSecretsSummary recovery={current} />

          {current.state === 'UPLOADED' && (
            <>
              <p className="muted small">{t('web.recovery_verify_hint')}</p>
              {uploadedSevenZip && (
                <label className="field">
                  <span className="field-label">{t('web.recovery_archive_password')}</span>
                  <SecretInput
                    value={archivePassword}
                    onChange={(event) => setArchivePassword(event.currentTarget.value)}
                  />
                  <span className="muted small">{t('web.recovery_archive_password_hint')}</span>
                </label>
              )}
              <div className="btn-group">
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => verify.mutate({ id: current.id, password: archivePassword })}
                  disabled={verify.isPending}
                >
                  {verify.isPending ? t('web.recovery_verifying') : t('web.recovery_verify')}
                </button>
              </div>
            </>
          )}
          {verify.error !== null && (
            <Banner tone="danger">
              {recoveryErrorText(verify.error)}
              <ErrorRef error={verify.error} />
            </Banner>
          )}

          {current.state === 'RESTORE_TEST_PASSED' && (
            <RestoreConfirmation
              recovery={current}
              mayRestore={mayRestore}
              phrase={phrase}
              onPhrase={setPhrase}
              busy={confirm.isPending}
              error={confirm.error}
              onConfirm={() =>
                confirm.mutate({ id: current.id, checksum: current.artifactChecksum ?? '' })
              }
            />
          )}
          {current.state === 'RESTORE_REQUESTED' && (
            <Banner tone="ok" title={t('web.recovery_confirmed')}>
              {current.confirmationExpiresAt === null
                ? null
                : `${t('web.recovery_confirm_expires')}: ${formatTimestamp(current.confirmationExpiresAt)}`}
            </Banner>
          )}
        </div>
      )}
    </>
  );
}

/** The request's progress through the three things a page may do: upload, verify, confirm. */
const VERIFYING_STATES: readonly RecoveryRequestSummary['state'][] = [
  'UPLOADED',
  'VERIFYING',
  'VERIFIED',
  'RESTORE_TESTING',
];

/**
 * The step a FAILED request failed in.
 *
 * Not the row's `stage`: every failure exit writes `CLEANUP` there, so the stage says what
 * was done AFTER the failure, not where it happened. What does say it is what the row
 * reached before it failed — a confirmation accepted means the destructive run is what
 * failed; a rejected upload never produced an archive to verify; and every other failure
 * before a confirmation is the verification and restore test, which is one call and one
 * step here. Verify answers HTTP 200 with such a row for a bad archive, so without this
 * the strip said verification had not started at the moment it had just failed.
 */
function failedStep(current: RecoveryRequestSummary): 1 | 2 | 3 {
  if (current.confirmedAt !== null) return 3;
  if (current.failureCode === 'recovery.upload_rejected') return 1;
  return 2;
}

type StepMark = 'done' | 'current' | 'failed' | 'todo';

/**
 * Where the request in hand stands, as three steps. Presentation only: which controls are
 * drawn is still decided by the request's own state below, exactly as before.
 */
function RecoverySteps({ current }: { current: RecoveryRequestSummary | null }) {
  const state = current?.state ?? null;
  const failedAt = current !== null && state === 'FAILED' ? failedStep(current) : null;
  const reached = (step: 1 | 2 | 3): StepMark => {
    if (state === null) return step === 1 ? 'current' : 'todo';
    if (failedAt !== null) return step < failedAt ? 'done' : step === failedAt ? 'failed' : 'todo';
    if (VERIFYING_STATES.includes(state))
      return step === 1 ? 'done' : step === 2 ? 'current' : 'todo';
    if (state === 'RESTORE_TEST_PASSED') return step === 3 ? 'current' : 'done';
    return 'done';
  };
  const steps: readonly [1 | 2 | 3, WebKey][] = [
    [1, 'web.recovery_upload_title'],
    [2, 'web.recovery_verify'],
    [3, 'web.recovery_restore_title'],
  ];
  return (
    <ol className="recovery-steps">
      {steps.map(([step]) => {
        const mark = reached(step);
        return (
          <li
            key={step}
            className={mark}
            // The failed step is where the request stopped, so it is the current one.
            aria-current={mark === 'current' || mark === 'failed' ? 'step' : undefined}
          >
            <span className="recovery-step-n" aria-hidden="true">
              {mark === 'done' ? (
                <Icon name="check" size={12} />
              ) : mark === 'failed' ? (
                <Icon name="x" size={12} />
              ) : (
                <Num value={step} />
              )}
            </span>
            <span>
              {
                [
                  t('web.recovery_step_choose'),
                  t('web.recovery_step_verify'),
                  t('web.recovery_step_confirm_restore'),
                ][step - 1]
              }
            </span>
            {mark === 'failed' && (
              <span className="recovery-step-state">{t('web.status_failed')}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The confirmation, and the refusal an unprivileged actor gets instead.
 *
 * The section RENDERS for an actor without `recovery.restore` rather than
 * vanishing, stating that verification is still available to them. A hidden
 * section would leave them wondering whether the product has the capability,
 * which is the question the maturity vocabulary exists to answer.
 *
 * The button is disabled until the phrase matches, and the match is
 * `isRecoveryConfirmationPhrase` from the CONTRACT — the same function the
 * server uses. A local copy of the comparison is how a surface comes to accept
 * something the server refuses, or refuse something it accepts.
 */
function RestoreConfirmation({
  recovery,
  mayRestore,
  phrase,
  onPhrase,
  busy,
  error,
  onConfirm,
}: {
  recovery: RecoveryRequestSummary;
  mayRestore: boolean;
  phrase: string;
  onPhrase: (next: string) => void;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
}) {
  if (!mayRestore) {
    return <Banner tone="neutral">{t('web.recovery_no_permission_restore')}</Banner>;
  }
  const matches = isRecoveryConfirmationPhrase(phrase);
  return (
    <div className="stack inset danger-zone">
      <Banner tone="danger" title={t('web.recovery_restore_title')}>
        {t('web.recovery_restore_danger')}
      </Banner>
      <label className="field">
        <span className="field-label">{t('web.recovery_confirm_label')}</span>
        {/*
          The phrase is shown in an LTR run beside the field: it is eleven ASCII
          characters inside a right-to-left page, and an operator copying it out
          of a bidirectional paragraph is an operator typing it wrong.
        */}
        <Ltr>{RECOVERY_CONFIRMATION_PHRASE}</Ltr>
        <input
          type="text"
          className="input recovery-phrase"
          value={phrase}
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onPhrase(event.currentTarget.value)}
        />
      </label>
      {phrase !== '' && !matches && <Banner tone="warn">{t('web.recovery_confirm_wrong')}</Banner>}
      <div className="btn-group">
        <button
          type="button"
          className="btn danger solid"
          onClick={onConfirm}
          disabled={!matches || busy || recovery.artifactChecksum === null}
        >
          {t('web.recovery_confirm_button')}
        </button>
      </div>
      {error !== null && error !== undefined && (
        <Banner tone="danger">
          {recoveryErrorText(error)}
          <ErrorRef error={error} />
        </Banner>
      )}
    </div>
  );
}

/** How long each stage of a run took, one line per stage the run reached. */
function PhaseDurations({ run }: { run: BackupRunSummary }) {
  const rows = phaseRows(run);
  if (rows.length === 0)
    return <span className="muted small">{t('web.recovery_phases_none')}</span>;
  return (
    <div className="stack small">
      {rows.map((row) => (
        <div key={row.stage}>
          {t(row.label)}: <Duration ms={Math.round(row.ms / 1000) * 1000} />
        </div>
      ))}
    </div>
  );
}

function recoveryColumns(): readonly Column<RecoveryRequestSummary>[] {
  return [
    {
      key: 'created',
      header: t('web.recovery_started'),
      render: (row) => <span className="nowrap">{formatTimestamp(row.createdAt)}</span>,
    },
    {
      key: 'by',
      header: t('web.recovery_requested_by'),
      render: (row) => <span className="nowrap">{row.requestedBy ?? '—'}</span>,
    },
    {
      key: 'state',
      header: t('web.recovery_state'),
      render: (row) => (
        <Badge tone={stateTone(row.state)} title={row.state}>
          {t(RECOVERY_STATE_LABELS[row.state])}
        </Badge>
      ),
    },
    {
      key: 'stage',
      header: t('web.recovery_stage'),
      render: (row) => <span title={row.stage}>{t(RECOVERY_STAGE_LABELS[row.stage])}</span>,
    },
    {
      key: 'failure',
      header: t('web.recovery_failure'),
      // The sentence wraps inside its cell, so the table fits its card (demo parity X9).
      wrap: true,
      // The failure in words, with the code under it for whoever reads the server log.
      render: (row) =>
        row.failureCode === null ? (
          (secretsOutcomeText(row) ?? '—')
        ) : (
          <>
            {recoveryFailureText(row.failureCode)}
            <br />
            <span className="muted small">
              <Ltr>{row.failureCode}</Ltr>
            </span>
          </>
        ),
    },
    {
      /*
       * The displaced database name, which is the single most important cell on
       * this table after a cutover: it is how an operator knows production is the
       * restored database and where the outgoing one still is. Nothing removes it
       * automatically, and ADR-0028 records that as a decision — it is the fastest
       * rollback that exists.
       */
      key: 'displaced',
      header: t('web.recovery_displaced'),
      render: (row) =>
        row.displacedDatabase === null ? '—' : <Copyable value={row.displacedDatabase} />,
    },
    {
      key: 'cutover',
      header: t('web.recovery_cutover_at'),
      render: (row) =>
        row.cutoverAt === null ? (
          '—'
        ) : (
          <span className="nowrap">{formatTimestamp(row.cutoverAt)}</span>
        ),
    },
  ];
}

/** Bytes as a string, because the wire carries a `bigint` as one. */
function Bytes({ value }: { value: string | null }) {
  if (value === null) return <>—</>;
  if (!/^\d+$/.test(value)) return <Ltr>{value}</Ltr>;
  return <ByteSize bytes={BigInt(value)} />;
}

/** A size with its unit: a bare number in a size column reads as nothing. */
export function ByteSize({ bytes }: { bytes: bigint }) {
  const { value, unit } = splitBytes(bytes);
  return (
    <span className="nowrap">
      <Num value={value} /> {t(unit)}
    </span>
  );
}

function triggerLabel(trigger: BackupRunSummary['trigger']): string {
  if (trigger === 'MANUAL') return t('web.recovery_trigger_manual');
  if (trigger === 'SCHEDULED') return t('web.recovery_trigger_scheduled');
  return t('web.recovery_trigger_pre_restore');
}

function runTone(run: BackupRunSummary): 'ok' | 'warn' | 'danger' | 'info' {
  if (run.state === 'FAILED') return 'danger';
  if (run.state === 'RUNNING') return 'info';
  return run.cleanupOk ? 'ok' : 'warn';
}

function stateTone(state: RecoveryRequestSummary['state']): 'ok' | 'warn' | 'danger' | 'info' {
  if (state === 'SUCCEEDED') return 'ok';
  if (state === 'FAILED') return 'danger';
  if (
    state === 'RESTORE_REQUESTED' ||
    state === 'PRE_RESTORE_BACKUP' ||
    state === 'QUIESCING' ||
    state === 'RESTORING' ||
    state === 'VALIDATING' ||
    state === 'CUTTING_OVER' ||
    state === 'RESTARTING'
  ) {
    return 'warn';
  }
  return 'info';
}

function needsReview(run: BackupRunSummary) {
  return (
    !run.cleanupOk ||
    run.state === 'FAILED' ||
    run.deliveryState === 'OUTCOME_UNKNOWN' ||
    run.deliveryState === 'FAILED_DEFINITIVE' ||
    (run.state === 'SUCCEEDED' && !run.verifiedAt)
  );
}

function RunList({
  runs,
  mayDownload,
  mayRun,
  issuesOnly,
  clear,
}: {
  runs: readonly BackupRunSummary[];
  mayDownload: boolean;
  mayRun: boolean;
  issuesOnly: boolean;
  clear: () => void;
}) {
  const filtered = issuesOnly ? runs.filter(needsReview) : runs;
  if (!filtered.length)
    return (
      <div className="bk-empty">
        {t('web.recovery_none_to_review')}
        <button type="button" className="btn sm" onClick={clear}>
          {t('web.word_show_all')}
        </button>
      </div>
    );
  return (
    <div className="bk-list">
      <div className="bk-row bk-th" aria-hidden="true">
        <span>{t('web.recovery_column_started')}</span>
        <span>{t('web.recovery_backup_kind')}</span>
        <span>{t('web.recovery_status_title')}</span>
        <span>{t('web.recovery_delivery')}</span>
        <span>{t('web.recovery_column_size')}</span>
        <span>{t('web.word_details')}</span>
      </div>
      {filtered.map((run) => (
        <ExpandingRow
          key={run.id}
          className="bk-run"
          rowClassName="bk-row"
          row={
            <>
              <span className="bk-when">
                <bdi dir="ltr">{formatTimestamp(run.startedAt)}</bdi>
              </span>
              <span>
                {run.trigger === 'SCHEDULED'
                  ? t('web.recovery_kind_automatic')
                  : triggerLabel(run.trigger)}
              </span>
              <span>
                <span className="bk-mobile">{t('web.recovery_word_backup')}</span>
                <Badge tone={runTone(run)}>{t(BACKUP_RUN_STATE_LABELS[run.state])}</Badge>
                {!run.cleanupOk && (
                  <small className="bk-clean">{t('web.recovery_cleanup_incomplete')}</small>
                )}
              </span>
              <span>
                <span className="bk-mobile">{t('web.recovery_word_telegram')}</span>
                <DeliveryBadge outcome={run.deliveryState} />
              </span>
              <span>
                <Bytes value={run.archiveBytes} />
              </span>
              <span className="bk-chevron">
                <Icon name="chevron" size={16} />
              </span>
            </>
          }
        >
          <div className="bk-expanded">
            {!run.cleanupOk && (
              <Banner tone="warn" title={t('web.recovery_cleanup_incomplete')}>
                {t('web.recovery_cleanup_hint')}
              </Banner>
            )}
            {run.failureCode && (
              <Banner tone="danger">
                <ErrorCodeLabel code={run.failureCode} />
              </Banner>
            )}
            <dl>
              <div>
                <dt>{t('web.recovery_finished_word')}</dt>
                <dd>{run.finishedAt === null ? '—' : formatTimestamp(run.finishedAt)}</dd>
              </div>
              <div>
                <dt>{t('web.recovery_verified')}</dt>
                <dd>
                  {t(
                    run.verifiedAt === null
                      ? 'web.recovery_verified_no'
                      : 'web.recovery_verified_yes',
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('web.recovery_database_size')}</dt>
                <dd>
                  <Bytes value={run.dumpBytes} />
                </dd>
              </div>
              <div>
                <dt>{t('web.recovery_delivery')}</dt>
                <dd>
                  <BackupDeliveryCell run={run} mayRun={mayRun} />
                </dd>
              </div>
            </dl>
            <div className="bk-detailbar">
              <Disclosure className="bk-technical" size="sm" summary={t('web.settings_technical')}>
                <dl>
                  <div>
                    <dt>{t('web.word_id')}</dt>
                    <dd>
                      <Copyable value={run.id} />
                    </dd>
                  </div>
                  {run.checksum && (
                    <div>
                      <dt>{t('web.recovery_checksum')}</dt>
                      <dd>
                        <Copyable value={run.checksum} />
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>{t('web.recovery_phases')}</dt>
                    <dd>
                      <PhaseDurations run={run} />
                    </dd>
                  </div>
                </dl>
              </Disclosure>
              <DownloadControl run={run} mayDownload={mayDownload} />
            </div>
          </div>
        </ExpandingRow>
      ))}
    </div>
  );
}

function PreviousRestores({ rows }: { rows: readonly RecoveryRequestSummary[] }) {
  const cols = recoveryColumns();
  return (
    <div className="bk-list bk-requests">
      <div className="bk-row bk-th" aria-hidden="true">
        {cols.slice(0, 4).map((c) => (
          <span key={c.key}>{c.header}</span>
        ))}
        <span>{t('web.word_details')}</span>
      </div>
      {rows.map((row) => (
        <ExpandingRow
          key={row.id}
          className="bk-run"
          rowClassName="bk-row"
          row={
            <>
              {cols.slice(0, 4).map((c) => (
                <span key={c.key}>{c.render(row)}</span>
              ))}
              <span className="bk-chevron">
                <Icon name="chevron" size={16} />
              </span>
            </>
          }
        >
          <div className="bk-expanded">
            <dl>
              {cols.slice(4).map((c) => (
                <div key={c.key}>
                  <dt>{c.header}</dt>
                  <dd>{c.render(row)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </ExpandingRow>
      ))}
    </div>
  );
}
