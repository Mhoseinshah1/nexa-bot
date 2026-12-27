import type { ReactElement } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  BACKUP_ROUTES,
  RECOVERY_CONFIRMATION_PHRASE,
  RECOVERY_ROUTES,
  type PermissionKey,
} from '@nexa/contracts';
import { RecoveryPage } from '../../apps/web/src/pages/recovery';
import { t } from '../../apps/web/src/i18n/web.fa';
import { NAV, navPermitted, resolve } from '../../apps/web/src/app';
import { NEXA_ARCHIVE_BYTES, renderPage, stubApi } from './harness';
import { findAction, getAction, openRecoveryView } from './ui-helpers';

/**
 * The backup and recovery page.
 *
 * What this file covers that the integration suite cannot: what an operator is
 * SHOWN. Three properties in particular, each of which has a named failure in
 * this project's history — a control that exists for a capability the actor does
 * not have, a capability the server offers that the page hides, and a raw
 * exception rendered where a message belongs.
 *
 * Interaction is `fireEvent`, not `@testing-library/user-event`: that package is
 * not a dependency of this workspace, and the rest of this suite drives forms
 * the same way. A file-input change carries `files` because
 * `@testing-library/dom` installs that property specially — an ordinary
 * assignment to `HTMLInputElement.files` would not take.
 */

const route = { path: '/recovery', query: new URLSearchParams() };

const ALL: PermissionKey[] = ['backup.view', 'backup.run', 'backup.download', 'recovery.restore'];

/** The one recovery request every fixture below is a state of. */
const RECOVERY_ID = '01a05e35-c9ad-7e93-bef3-1ed9b55292d9';
const BACKUP_ID = '01a05e35-c9ad-7e93-bef3-1ed9b55292c8';

function run(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: BACKUP_ID,
    trigger: 'SCHEDULED',
    state: 'SUCCEEDED',
    stage: 'CLEANUP',
    startedAt: '2026-09-09T02:00:00.000Z',
    finishedAt: '2026-09-09T02:03:00.000Z',
    dumpBytes: '106875',
    archiveBytes: '107647',
    checksum: 'a'.repeat(64),
    verifiedAt: '2026-09-09T02:02:00.000Z',
    deliveryState: 'SUCCEEDED',
    deliveryAttemptedAt: '2026-09-09T02:03:00.000Z',
    deliveryDetailPresent: false,
    deliveryReason: null,
    redeliverable: false,
    failureCode: null,
    cleanupOk: true,
    cleanupLeftovers: 0,
    archiveAvailable: true,
    archiveFormat: 'NXB',
    partCount: 1,
    partsDelivered: 0,
    parts: [],
    summaryDeliveryState: null,
    phaseDurationsMs: null,
    ...overrides,
  };
}

function recovery(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RECOVERY_ID,
    source: 'UPLOAD',
    state: 'UPLOADED',
    stage: 'PARSE_CONTAINER',
    createdAt: '2026-09-09T03:00:00.000Z',
    updatedAt: '2026-09-09T03:00:00.000Z',
    requestedBy: 'owner',
    backupId: null,
    artifactChecksum: null,
    failureCode: null,
    correlationId: 'c1',
    upload: { sizeBytes: 107647, archiveSha256: 'b'.repeat(64), clientFilename: 'mine.nxb' },
    verification: null,
    restoreTest: null,
    confirmedAt: null,
    settledAt: null,
    confirmationExpiresAt: null,
    preRestoreBackupId: null,
    cutoverAt: null,
    displacedDatabase: null,
    finishedAt: null,
    ...overrides,
  };
}

const status = (overrides: Record<string, unknown> = {}) => ({
  scheduleEnabled: true,
  intervalMs: 86_400_000,
  dailyTime: null,
  scheduleSource: { enabled: 'SETTING', interval: 'SETTING', dailyTime: 'ENVIRONMENT' },
  deliveryDestination: 'OPS_GROUP_TOPIC',
  lastSucceededAt: '2026-09-09T02:00:00.000Z',
  running: null,
  unknownDeliveries: 0,
  quiesced: false,
  archivePassword: { configured: false, setAt: null },
  ...overrides,
});

const capabilities = (overrides: Record<string, unknown> = {}) => ({
  uploadEnabled: true,
  maxUploadBytes: 1_048_576,
  foreignInstallationSupported: true,
  confirmationPhrase: RECOVERY_CONFIRMATION_PHRASE,
  confirmationTtlMs: 600_000,
  ...overrides,
});

/**
 * The four reads the page issues on mount.
 *
 * Every URL is absolute and complete, because the harness resolves by LONGEST
 * substring match: registering `/verify` alone would lose to
 * `/api/admin/v1/recoveries`, which is a substring of the verify URL and longer
 * than `/verify`, so the verify POST would be answered with a recovery LIST.
 */
function routes(
  over: {
    status?: Record<string, unknown>;
    runs?: Record<string, unknown>[];
    caps?: Record<string, unknown>;
    recoveries?: Record<string, unknown>[];
  } = {},
) {
  return [
    { url: `${API_PREFIX}${BACKUP_ROUTES.status}`, body: over.status ?? status() },
    {
      url: `${API_PREFIX}${RECOVERY_ROUTES.capabilities}`,
      body: over.caps ?? capabilities(),
    },
    {
      url: `${API_PREFIX}${RECOVERY_ROUTES.list}`,
      body: { recoveries: over.recoveries ?? [], nextCursor: null },
    },
    {
      url: `${API_PREFIX}${BACKUP_ROUTES.history}`,
      body: { runs: over.runs ?? [run()], nextCursor: null },
    },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the recovery page', () => {
  it('appears in the navigation under سامانه و عملیات', () => {
    const entry = NAV.find((candidate) => candidate.id === 'recovery');
    expect(entry).toBeDefined();
    expect(entry?.path).toBe('/recovery');
    expect(entry?.group).toBe('web.navgroup_system');
    // The label the owner specified, asserted literally so a rename is a
    // deliberate act rather than a silent one.
    expect(entry?.label).toBe('web.nav_recovery');
  });

  it('is hidden from an actor without backup.view and shown to one with it', () => {
    const entry = NAV.find((candidate) => candidate.id === 'recovery');
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    expect(navPermitted(entry, [])).toBe(false);
    expect(navPermitted(entry, ['backup.view'])).toBe(true);
    // The Mirza restore's own audience reaches the page too (Codex review on #278).
    expect(navPermitted(entry, ['legacy.migration.view'])).toBe(true);
  });

  it('routes /recovery to the page rather than to NotFound', () => {
    const resolved = resolve(route, ALL);
    expect(resolved.title).toBe('بکاپ و بازیابی');
  });

  it('does not activate any Phase 4 placeholder', () => {
    // The remaining planned surfaces stay planned. Asserted here because this
    // branch touched `NAV` and `resolve`, which is exactly where an accidental
    // activation would land — and asserted by RENDERING each path, because a
    // claim about `resolve`'s return value that never mounts it cannot tell a
    // planned page from a live one.
    //
    // `/users` left this list when Phase 4A built it, and `/orders` and `/products`
    // left when Phase 4B did. Each was removed from the LIST rather than from the rule:
    // `planned-and-absent.test.tsx` pins exactly which keys `PLANNED_SURFACES` still
    // holds, so dropping a path here cannot silently deactivate the check for a surface
    // that is still planned.
    stubApi([]);
    for (const path of [
      // `/payments` left this list in 4C and `/services` left it in 4H, the way
      // `/products` and `/orders` left it in 4B: the surface is real. Removed from the
      // LIST rather than from the rule — `planned-and-absent.test.tsx` pins exactly
      // which keys `PLANNED_SURFACES` still holds, so this cannot silently stop
      // checking a surface that is still planned. `/discounts` left in WP8 on the same
      // terms, and `discounts.test.tsx` asserts the live page at that path. `/resellers`
      // left in WP9-B, and `resellers.test.tsx` asserts the live page there. `/reports`
      // left in WP12 and `/bots` in WP13; `reports.test.tsx` and `bots.test.tsx` assert
      // the live pages there. The list is empty until a surface is planned again.
    ]) {
      const resolved = resolve({ path, query: new URLSearchParams() }, ALL);
      const view = renderPage(resolved.element as ReactElement);
      // The planned page's own copy, and nothing an operator could press.
      expect(within(view.container).getByText('چرا هنوز فعال نیست'), path).toBeInTheDocument();
      expect(view.container.querySelectorAll('button, input, select, table, a'), path).toHaveLength(
        0,
      );
      view.unmount();
    }
  });

  it('renders its views and the real history', async () => {
    stubApi(routes());
    renderPage(<RecoveryPage route={route} permissions={ALL} />);

    // V5: a view each, the backups first; «پیشرفته» only with the permission for what it holds.
    const views = await screen.findByRole('navigation', { name: t('web.recovery_sections') });
    expect(
      within(views)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual([
      t('web.recovery_tab_backups'),
      t('web.recovery_schedule_tab'),
      t('web.recovery_password_tab'),
      t('web.recovery_restore_tab'),
    ]);
    expect(await screen.findByText('تاریخچه بکاپ‌ها')).toBeInTheDocument();
    expect(screen.getByText('آخرین بکاپ موفق')).toBeInTheDocument();
    // The row came from the stubbed server through the real zod schema.
    // W5: the state reads in Persian; the raw value stays in the tooltip.
    expect((await screen.findAllByText('موفق'))[0]).toBeInTheDocument();
    expect(screen.queryByText('SUCCEEDED')).toBeNull();
  });

  it('offers no run button to an actor without backup.run', async () => {
    stubApi(routes());
    renderPage(<RecoveryPage route={route} permissions={['backup.view']} />);
    // Waited for a value the STATUS RESPONSE produced, not for the card heading:
    // the heading is outside the query's state switch and renders before the
    // fetch resolves, so asserting on an empty section proved nothing. Ungating
    // the button survived this test until the wait moved here.
    await screen.findAllByText('روشن');
    // Not "disabled": absent. A control the server would refuse is a fake
    // control, which is the defect this page's docblock names.
    expect(screen.queryByRole('button', { name: 'تهیه بکاپ جدید' })).toBeNull();
  });

  it('offers the run button to an actor with backup.run, and calls the real endpoint', async () => {
    const api = stubApi([
      ...routes(),
      {
        url: `${API_PREFIX}${BACKUP_ROUTES.run}`,
        body: { outcome: 'COMPLETED', run: run() },
      },
    ]);
    renderPage(<RecoveryPage route={route} permissions={['backup.view', 'backup.run']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'تهیه بکاپ جدید' }));

    await waitFor(() => {
      expect(api.calls.some((call) => call.url.includes(BACKUP_ROUTES.run))).toBe(true);
    });
    const call = api.calls.find((c) => c.url.includes(BACKUP_ROUTES.run));
    expect(call?.method).toBe('POST');
    // The command carries an idempotency key, like every state-changing command.
    expect((call?.body as { idempotencyKey?: string })?.idempotencyKey).toEqual(expect.any(String));
  });

  it('reports BUSY as the invariant working, not as a failure', async () => {
    stubApi([
      ...routes(),
      {
        url: `${API_PREFIX}${BACKUP_ROUTES.run}`,
        body: { outcome: 'BUSY', run: run({ state: 'RUNNING', verifiedAt: null }) },
      },
    ]);
    renderPage(<RecoveryPage route={route} permissions={['backup.view', 'backup.run']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'تهیه بکاپ جدید' }));
    expect(await screen.findByText('یک بکاپ همین حالا در حال اجراست.')).toBeInTheDocument();
  });

  it('offers no download link to an actor without backup.download', async () => {
    stubApi(routes());
    renderPage(<RecoveryPage route={route} permissions={['backup.view']} />);
    // Again a value from the HISTORY response, so the section under test has
    // actually rendered its newest verified run before the absence is asserted.
    // Two matches — the history row's column and the newest-success panel — so
    // `findAll`; the point of the wait is that the data arrived at all.
    await screen.findAllByText('بازگردانی واقعی انجام شد');
    expect(screen.queryByText('دریافت آرشیو رمزشده')).toBeNull();
  });

  it('says the local archive is gone rather than offering a link that fails', async () => {
    stubApi(routes({ runs: [run({ archiveAvailable: false })] }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    // The exact sentence the owner specified, in the run's own details.
    expect(await screen.findByText('فایل محلی دیگر موجود نیست')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'دریافت آرشیو رمزشده' })).toBeNull();
  });

  it('Round 8 B7: the archive size column carries its unit, never a bare number', async () => {
    const big = String(182 * 1024 * 1024);
    stubApi(routes({ runs: [run({ archiveBytes: big })] }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    const unit = (await screen.findAllByText('مگابایت'))[0]!;
    expect(unit.parentElement?.textContent).toBe('182 مگابایت');
  });

  it('Round 8 B3: shows the backup volume, and warns only when it is below what a run needs', async () => {
    const gib = 1024 ** 3;
    stubApi(
      routes({
        status: status({
          disk: {
            freeBytes: String(Math.round(1.5 * gib)),
            totalBytes: String(38 * gib),
            requiredBytes: String(6 * gib),
            low: true,
          },
        }),
      }),
    );
    const low = renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(await screen.findByText('فضای آزاد پوشهٔ بکاپ')).toBeInTheDocument();
    expect(screen.getByText(/فضای آزاد از فضای لازم برای بکاپ بعدی کمتر است/)).toBeInTheDocument();
    low.unmount();

    stubApi(
      routes({
        status: status({
          disk: {
            freeBytes: String(20 * gib),
            totalBytes: String(38 * gib),
            requiredBytes: String(6 * gib),
            low: false,
          },
        }),
      }),
    );
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(await screen.findByText('فضای آزاد پوشهٔ بکاپ')).toBeInTheDocument();
    expect(screen.queryByText(/فضای آزاد از فضای لازم برای بکاپ بعدی کمتر است/)).toBeNull();
  });

  it('warns when the schedule is off, because a green history then means nothing', async () => {
    stubApi(routes({ status: status({ scheduleEnabled: false }) }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(
      await screen.findByText(
        'بکاپ خودکار خاموش است. تاریخچه‌ی سالم به‌تنهایی معنایش این نیست که بکاپی گرفته می‌شود.',
      ),
    ).toBeInTheDocument();
  });

  it('renders OUTCOME_UNKNOWN as its own state, never folded into a failure', async () => {
    stubApi(
      routes({
        status: status({ unknownDeliveries: 2 }),
        runs: [run({ deliveryState: 'OUTCOME_UNKNOWN' })],
      }),
    );
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(await screen.findAllByText('نامعلوم')).not.toHaveLength(0);
    expect(screen.queryByText('ناموفق')).toBeNull();
    expect(screen.getByText(t('web.recovery_unknown_deliveries_hint'))).toBeInTheDocument();
  });

  it('says a cleanup did not complete, because plaintext may still be on disk', async () => {
    stubApi(routes({ runs: [run({ cleanupOk: false, cleanupLeftovers: 2 })] }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    // On the row itself, before anything is opened, and in full in the run's details.
    expect(await screen.findAllByText('پاک‌سازی ناقص')).toHaveLength(2);
    expect(screen.getByText(t('web.recovery_cleanup_hint'))).toBeInTheDocument();
  });

  describe('archives the server refuses (the Recovery Kit is removed, SFR A1)', () => {
    it('draws no Recovery Kit card, and never asks for its endpoints', async () => {
      // MUTATION: putting the kit card back on the page fails this.
      const api = stubApi(routes());
      renderPage(<RecoveryPage route={route} permissions={ALL} />);
      await screen.findByLabelText('انتخاب فایل');
      expect(screen.queryByText(/کیت بازیابی/)).toBeNull();
      expect(screen.queryByText(/\.nxkit/)).toBeNull();
      expect(api.calls.some((call) => call.url.includes('recovery-kit'))).toBe(false);
    });

    it('explains a foreign archive in words and says what to do', async () => {
      stubApi([
        ...routes(),
        { url: `${API_PREFIX}${RECOVERY_ROUTES.upload}`, body: { recovery: recovery() } },
        {
          url: `${API_PREFIX}${RECOVERY_ROUTES.detail(RECOVERY_ID)}/verify`,
          body: {
            recovery: recovery({
              state: 'FAILED',
              stage: 'CLEANUP',
              failureCode: 'recovery.archive_foreign_key',
              finishedAt: '2026-09-09T03:01:00.000Z',
            }),
          },
        },
      ]);
      renderPage(<RecoveryPage route={route} permissions={ALL} />);
      await openRecoveryView();
      fireEvent.change(await screen.findByLabelText('انتخاب فایل'), {
        target: { files: [new File([NEXA_ARCHIVE_BYTES], 'old.nxb')] },
      });
      // The file's first bytes are read before the upload is offered (NEXA or Mirza).
      const send = screen.getByRole('button', { name: 'بارگذاری' });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      fireEvent.click(await findAction('راستی‌آزمایی و آزمون بازگردانی'));
      expect(await screen.findByText(t('web.recovery_failure_foreign'))).toBeInTheDocument();
      // Refused for good, and said so: no kit to import, the self-contained way named.
      expect(t('web.recovery_failure_foreign')).toContain('کیت بازیابی حذف شده است');
      expect(t('web.recovery_failure_foreign')).toContain('«رمز فایل بکاپ»');
    });

    // Review of #300: the password field follows the file that was UPLOADED, not whatever
    // the picker holds when the answer arrives.
    it('asks for the 7-Zip password of the uploaded archive even if the picker changed meanwhile', async () => {
      stubApi([
        ...routes(),
        { url: `${API_PREFIX}${RECOVERY_ROUTES.upload}`, body: { recovery: recovery() } },
      ]);
      renderPage(<RecoveryPage route={route} permissions={ALL} />);
      const picker = await screen.findByLabelText('انتخاب فایل');
      const sevenZip = new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4, 1, 2, 3, 4]);
      fireEvent.change(picker, { target: { files: [new File([sevenZip], 'b.7z')] } });
      const send = getAction('بارگذاری');
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      // Another (non-7-Zip) file is chosen while the upload is in flight.
      fireEvent.change(picker, { target: { files: [new File([NEXA_ARCHIVE_BYTES], 'old.nxb')] } });
      // The verification card's own password field, by its hint.
      expect(await screen.findByText(/این فایل 7-Zip رمزدار است/)).toBeInTheDocument();
    });

    it('says a failure the advice did not cover in words too, with the code beside it (C5.9)', async () => {
      stubApi([
        ...routes(),
        { url: `${API_PREFIX}${RECOVERY_ROUTES.upload}`, body: { recovery: recovery() } },
        {
          url: `${API_PREFIX}${RECOVERY_ROUTES.detail(RECOVERY_ID)}/verify`,
          body: {
            recovery: recovery({
              state: 'FAILED',
              stage: 'CLEANUP',
              failureCode: 'recovery.checksum_mismatch',
              finishedAt: '2026-09-09T03:01:00.000Z',
            }),
          },
        },
      ]);
      renderPage(<RecoveryPage route={route} permissions={ALL} />);
      await openRecoveryView();
      fireEvent.change(await screen.findByLabelText('انتخاب فایل'), {
        target: { files: [new File([NEXA_ARCHIVE_BYTES], 'old.nxb')] },
      });
      // The file's first bytes are read before the upload is offered (NEXA or Mirza).
      const send = screen.getByRole('button', { name: 'بارگذاری' });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      fireEvent.click(await findAction('راستی‌آزمایی و آزمون بازگردانی'));
      // AEAD already proved the ciphertext intact, so the words must not blame the transfer
      // or suggest re-uploading the same file; they send the operator to another backup.
      const banner = await screen.findByText(/رمزگشایی آن سالم بود/);
      expect(banner.textContent).toContain('فایل پشتیبان سالم دیگری');
      expect(banner.textContent).not.toContain('انتقال');
      // The code stays, for the server log, but is no longer the whole answer.
      expect(screen.getAllByText('recovery.checksum_mismatch').length).toBeGreaterThan(0);
    });
  });

  it('says upload is disabled when the server says so', async () => {
    stubApi(routes({ caps: capabilities({ uploadEnabled: false }) }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(await screen.findByText('بارگذاری روی این نصب غیرفعال است.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'بارگذاری' })).toBeNull();
  });

  it('says a refused upload without promising a row, and re-reads the capabilities', async () => {
    const api = stubApi([
      ...routes(),
      {
        url: `${API_PREFIX}${RECOVERY_ROUTES.upload}`,
        status: 400,
        body: {
          error: {
            kind: 'validation',
            code: 'recovery.refused',
            message: 'Uploading a backup archive is disabled on this installation.',
            correlationId: 'c7',
          },
        },
      },
    ]);
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    await openRecoveryView();
    fireEvent.change(await screen.findByLabelText('انتخاب فایل'), {
      target: { files: [new File([NEXA_ARCHIVE_BYTES], 'old.nxb')] },
    });
    const capabilityReads = () =>
      api.calls.filter((call) => call.url.includes(RECOVERY_ROUTES.capabilities)).length;
    // The file's first bytes are read before the upload is offered (NEXA or Mirza).
    const send = screen.getByRole('button', { name: 'بارگذاری' });
    await waitFor(() => expect(send).toBeEnabled());
    const before = capabilityReads();
    fireEvent.click(send);
    const banner = await screen.findByText(/سرور این درخواست بازیابی را نپذیرفت/);
    expect(banner.textContent).toContain('صفحه را تازه کنید');
    // Uploads disabled is refused before any recovery row exists: the words must not
    // say the reason is recorded on one.
    expect(banner.textContent).not.toMatch(/ثبت شده است/);
    expect(document.body.textContent).not.toContain('disabled on this installation');
    await waitFor(() => expect(capabilityReads()).toBeGreaterThan(before));
  });

  it('shows the quiesce banner and disables the run button while a recovery holds the installation', async () => {
    stubApi(routes({ status: status({ quiesced: true }) }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect(
      await screen.findByText('نصب در حال بازیابی است و تغییرات را نمی‌پذیرد.'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'تهیه بکاپ جدید' })).toBeDisabled();
  });

  it('renders a server refusal by its code in Persian — never the server’s English, never a raw exception', async () => {
    stubApi([
      ...routes(),
      {
        url: `${API_PREFIX}${BACKUP_ROUTES.run}`,
        status: 409,
        body: {
          error: {
            kind: 'conflict',
            code: 'recovery.quiesced',
            message: 'The installation is refusing new durable writes while a recovery runs.',
            correlationId: 'c9',
          },
        },
      },
    ]);
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    fireEvent.click(await screen.findByRole('button', { name: 'تهیه بکاپ جدید' }));
    expect(
      await screen.findByText('نصب در حال بازیابی است و تغییرات را نمی‌پذیرد.'),
    ).toBeInTheDocument();
    // The server's message is written for its log, in English; the page says the code's words.
    expect(document.body.textContent).not.toContain('durable writes');
    // No stack, no code, no `[object Object]`.
    expect(document.body.textContent).not.toContain('TypeError');
    expect(document.body.textContent).not.toContain('at Object');
    expect(document.body.textContent).not.toContain('[object Object]');
  });

  describe('the restore confirmation', () => {
    const tested = recovery({
      state: 'RESTORE_TEST_PASSED',
      stage: 'AWAIT_CONFIRMATION',
      backupId: BACKUP_ID,
      artifactChecksum: 'c'.repeat(64),
      verification: {
        formatVersion: 1,
        backupId: BACKUP_ID,
        keyId: 'held',
        decrypted: true,
        checksumMatches: true,
        databaseName: 'nexa',
        postgresVersion: '16.13',
        pgDumpVersion: 'pg_dump (PostgreSQL) 16.13',
        takenAt: '2026-09-09T02:00:00.000Z',
        dumpBytes: 106875,
        checksum: 'c'.repeat(64),
        exclusions: [],
      },
      restoreTest: {
        restored: true,
        tableCount: 31,
        migrationVerdict: 'CURRENT',
        appliedMigrations: 30,
        expectedMigrations: 30,
        cutoverPermitted: true,
      },
    });

    /** Uploads a file and verifies it, leaving the page at RESTORE_TEST_PASSED. */
    async function reachConfirmation(
      permissions: readonly PermissionKey[],
      confirmAnswer: { status: number; body: unknown } = {
        status: 200,
        body: { recovery: { ...tested, state: 'RESTORE_REQUESTED' } },
      },
    ) {
      const api = stubApi([
        ...routes(),
        { url: `${API_PREFIX}${RECOVERY_ROUTES.upload}`, body: { recovery: recovery() } },
        {
          url: `${API_PREFIX}${RECOVERY_ROUTES.detail(RECOVERY_ID)}/verify`,
          body: { recovery: tested },
        },
        {
          url: `${API_PREFIX}${RECOVERY_ROUTES.confirm(RECOVERY_ID)}`,
          body: confirmAnswer.body,
          status: confirmAnswer.status,
        },
      ]);
      renderPage(<RecoveryPage route={route} permissions={permissions} />);

      await openRecoveryView();
      const input = await screen.findByLabelText('انتخاب فایل');
      fireEvent.change(input, {
        target: {
          files: [
            new File([NEXA_ARCHIVE_BYTES], 'mine.nxb', {
              type: 'application/octet-stream',
            }),
          ],
        },
      });
      // The file's first bytes are read before the upload is offered (NEXA or Mirza).
      const send = screen.getByRole('button', { name: 'بارگذاری' });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
      fireEvent.click(
        await screen.findByRole('button', { name: 'راستی‌آزمایی و آزمون بازگردانی' }),
      );
      expect((await screen.findAllByTitle('RESTORE_TEST_PASSED'))[0]!.textContent).toBe(
        'آزمون بازیابی موفق',
      );
      return api;
    }

    /** The phrase field, whose label also carries the phrase itself in an LTR run. */
    const phraseField = () => screen.getByLabelText(/برای تأیید، عبارت زیر را دقیقاً تایپ کنید/);

    it('refuses the restore section to an actor without recovery.restore', async () => {
      await reachConfirmation(['backup.view']);
      expect(
        await screen.findByText(
          'شما اجازه‌ی بازگرداندن این نصب را ندارید. راستی‌آزمایی آرشیو همچنان ممکن است.',
        ),
      ).toBeInTheDocument();
      // The section is PRESENT and refusing, not absent: an operator who can
      // verify but not restore needs to know that is the arrangement.
      expect(screen.queryByRole('button', { name: 'تأیید و شروع بازیابی' })).toBeNull();
    });

    it('keeps the confirm button disabled until the exact phrase is typed', async () => {
      await reachConfirmation(ALL);
      const button = await findAction('تأیید و شروع بازیابی');
      expect(button).toBeDisabled();

      // Lower case is not the phrase. The comparison is the contract's, so this
      // is the same answer the server gives.
      fireEvent.change(phraseField(), { target: { value: 'restore nexa' } });
      expect(button).toBeDisabled();
      expect(screen.getByText('عبارت تأیید مطابقت ندارد.')).toBeInTheDocument();

      fireEvent.change(phraseField(), { target: { value: RECOVERY_CONFIRMATION_PHRASE } });
      expect(button).toBeEnabled();
      expect(screen.queryByText('عبارت تأیید مطابقت ندارد.')).toBeNull();
    });

    it('sends the artifact checksum with the confirmation, so it is bound', async () => {
      const api = await reachConfirmation(ALL);
      fireEvent.change(phraseField(), { target: { value: RECOVERY_CONFIRMATION_PHRASE } });
      fireEvent.click(getAction('تأیید و شروع بازیابی'));

      await waitFor(() => {
        expect(api.calls.some((call) => call.url.includes('/confirm'))).toBe(true);
      });
      const call = api.calls.find((c) => c.url.includes('/confirm'));
      const body = call?.body as { phrase?: string; artifactChecksum?: string };
      expect(body.phrase).toBe(RECOVERY_CONFIRMATION_PHRASE);
      // THE BINDING. Without this the confirmation says "restore something".
      expect(body.artifactChecksum).toBe('c'.repeat(64));
    });

    it('says in Persian that a Mirza import holds the installation when the confirm is refused for it', async () => {
      await reachConfirmation(ALL, {
        status: 409,
        body: {
          error: {
            kind: 'CONFLICT',
            code: 'recovery.legacy_migration_active',
            message: 'A Mirza backup is being restored into this installation.',
            correlationId: 'test',
          },
        },
      });
      fireEvent.change(phraseField(), { target: { value: RECOVERY_CONFIRMATION_PHRASE } });
      fireEvent.click(screen.getByRole('button', { name: 'تأیید و شروع بازیابی' }));
      expect(
        await screen.findByText(
          'یک بازیابی از ربات قبلی روی این نصب تأیید شده یا در جریان است؛ پس از پایان آن دوباره تأیید کنید. چیزی تأیید نشد.',
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByText('A Mirza backup is being restored into this installation.'),
      ).toBeNull();
    });

    it('shows the restore-test evidence an operator has to read before confirming', async () => {
      await reachConfirmation(ALL);
      // The migration verdict and the source database. Not "it worked".
      // C1: the verdict by its Persian name; the raw word stays in the title.
      expect(await screen.findByText('هم‌خوان با این نسخه')).toHaveAttribute('title', 'CURRENT');
      expect(screen.queryByText('CURRENT')).toBeNull();
      expect(screen.getByText('nexa')).toBeInTheDocument();
    });
  });

  it('renders no secret anywhere on the page', async () => {
    stubApi(
      routes({
        recoveries: [
          recovery({
            state: 'SUCCEEDED',
            cutoverAt: '2026-09-09T04:00:00.000Z',
            displacedDatabase: 'nexa_pre_restore_01a05e35c9ad',
            finishedAt: '2026-09-09T04:00:00.000Z',
          }),
        ],
      }),
    );
    const { container } = renderPage(<RecoveryPage route={route} permissions={ALL} />);
    await screen.findByText('وضعیت بکاپ');
    await screen.findByText('nexa_pre_restore_01a05e35c9ad');
    const text = container.textContent ?? '';
    // Nothing that looks like key material, a connection string or a token.
    for (const needle of ['SECRETS_KEK', 'postgres://', 'PGPASSWORD', 'BEGIN ', ':nexa@']) {
      expect(text, needle).not.toContain(needle);
    }
    // The displaced database name IS shown: it is not a secret, and it is the
    // one fact an operator needs after a cutover — the outgoing database is
    // kept, and nothing drops it.
    expect(text).toContain('nexa_pre_restore_01a05e35c9ad');
  });
});

/**
 * The idempotency key's lifecycle on «تهیه بکاپ جدید» (roadmap B3).
 *
 * The page minted the key INSIDE `mutationFn`, so the client's own automatic retry of a 5xx
 * (`query-client.ts`, `mutations.retry`) re-ran it and sent a FRESH key: a backup request
 * whose answer was lost behind a 502 could start a second run. Rendered under the app's
 * real query client, because the default test client turns retries off.
 */
describe('the backup run key', () => {
  function sequencedRun(statuses: number[]): { keys: string[] } {
    const base = stubApi(routes());
    const answer = globalThis.fetch;
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown, init?: RequestInit) => {
        if (String(input).includes(BACKUP_ROUTES.run) && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { idempotencyKey: string };
          keys.push(body.idempotencyKey);
          const status = statuses[keys.length - 1] ?? 200;
          const payload =
            status === 200
              ? { outcome: 'COMPLETED', run: run() }
              : {
                  error: {
                    kind: status >= 500 ? 'internal' : 'conflict',
                    code: status >= 500 ? 'internal.unhandled' : 'backup.refused',
                    message: 'x',
                    correlationId: 't',
                  },
                };
          return Promise.resolve(
            new Response(JSON.stringify(payload), {
              status,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return (answer as typeof fetch)(input as RequestInfo, init);
      }),
    );
    void base;
    return { keys };
  }

  async function renderWithAppClient(): Promise<void> {
    const { createQueryClient } = await import('../../apps/web/src/query-client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { ToastProvider } = await import('../../apps/web/src/ui/kit');
    const { render } = await import('@testing-library/react');
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ToastProvider>
          <RecoveryPage route={route} permissions={['backup.view', 'backup.run']} />
        </ToastProvider>
      </QueryClientProvider>,
    );
  }

  it('keeps the key across the automatic retry of a 5xx', async () => {
    const sent = sequencedRun([503, 200]);
    await renderWithAppClient();
    fireEvent.click(await screen.findByRole('button', { name: 'تهیه بکاپ جدید' }));
    await waitFor(() => expect(sent.keys).toHaveLength(2), { timeout: 3000 });
    expect(sent.keys[1]).toBe(sent.keys[0]);
  });

  it('keeps the key when the operator presses again after an unanswered failure', async () => {
    const sent = sequencedRun([503, 503, 200]);
    await renderWithAppClient();
    const button = await screen.findByRole('button', { name: 'تهیه بکاپ جدید' });
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(2), { timeout: 3000 });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(3), { timeout: 3000 });
    expect(new Set(sent.keys).size).toBe(1);
  });

  it('mints a new key once the server has answered, refusal included', async () => {
    const sent = sequencedRun([409, 200]);
    await renderWithAppClient();
    const button = await screen.findByRole('button', { name: 'تهیه بکاپ جدید' });
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(1));
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(2));
    expect(sent.keys[1]).not.toBe(sent.keys[0]);
  });

  it('mints a new key for the next backup once one has succeeded', async () => {
    const sent = sequencedRun([200, 200]);
    await renderWithAppClient();
    const button = await screen.findByRole('button', { name: 'تهیه بکاپ جدید' });
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(1));
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(sent.keys).toHaveLength(2));
    // The same key would be answered from the stored response: no second backup at all.
    expect(sent.keys[1]).not.toBe(sent.keys[0]);
  });
});

describe('Round 5B: the backup run detail', () => {
  const phases = {
    DUMP: 41_000,
    CHECKSUM: 3_000,
    ENCRYPT: 96_000,
    VERIFY_RESTORE: 120_000,
    DELIVER: 5_000,
    CLEANUP: 0,
  };

  it('shows how long each phase took on the last verified backup', async () => {
    stubApi(routes({ runs: [run({ phaseDurationsMs: phases })] }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);

    // The labels are the catalogue's, the figures the run's own (rounded to the second).
    expect(await screen.findAllByText(/تهیهٔ دامپ/)).toHaveLength(1);
    expect(screen.getAllByText(/فشرده‌سازی و رمزنگاری/)).toHaveLength(1);
    expect(screen.getAllByText(/راستی‌آزمایی:/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/ارسال:/).length).toBeGreaterThan(0);
  });

  it('says «ثبت نشده» for a run from before durations were recorded, not zero seconds', async () => {
    stubApi(routes({ runs: [run({ phaseDurationsMs: null })] }));
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect((await screen.findAllByText('ثبت نشده')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/تهیهٔ دامپ/)).toBeNull();
  });

  it('names a memory failure in words on the history, with the code beside it', async () => {
    stubApi(
      routes({
        runs: [
          run({
            state: 'FAILED',
            stage: 'ENCRYPT',
            verifiedAt: null,
            failureCode: 'backup.tool_oom_killed',
            phaseDurationsMs: { DUMP: 41_000, CHECKSUM: 3_000, ENCRYPT: 7_000 },
          }),
        ],
      }),
    );
    renderPage(<RecoveryPage route={route} permissions={ALL} />);
    expect((await screen.findAllByText(/حافظهٔ سرور کافی نبود/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('backup.tool_oom_killed').length).toBeGreaterThan(0);
  });
});
