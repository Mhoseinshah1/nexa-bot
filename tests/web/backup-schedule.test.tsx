import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  BACKUP_PART_SIZE_SETTING_KEY,
  BACKUP_SCHEDULE_SETTING_KEYS,
  CONTROL_ROUTES,
  settingDefinition,
  type BackupStatusResponse,
  type SettingKey,
  type PermissionKey,
} from '@nexa/contracts';
import { BackupScheduleCard } from '../../apps/web/src/pages/backup-schedule';
import {
  intervalMinutes,
  partSizeMib,
  presetOf,
  splitInterval,
} from '../../apps/web/src/backup-interval';
import { SETTINGS_MANAGED_ELSEWHERE } from '../../apps/web/src/settings-presentation';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

/**
 * Spec §13.2 — the automatic backup schedule on the backup page.
 *
 * What an operator is SHOWN and what is WRITTEN: a switch and an interval as a number
 * with a unit or a preset, never milliseconds; each saved through the ordinary settings
 * write with the version it was read at; and the installation default named as such.
 */

const EDIT: readonly PermissionKey[] = ['backup.view', 'settings.view', 'settings.edit'];

function settingRow(key: string, value: unknown, version: number | null) {
  const definition = settingDefinition(key as SettingKey);
  return {
    key,
    value,
    source: version === null ? 'DEFAULT' : 'TENANT',
    version,
    updatedAt: version === null ? null : '2026-09-09T02:00:00.000Z',
    updatedByAdminId: null,
    description: definition.description,
    zeroMeaning: definition.zeroMeaning,
    mutability: definition.mutability,
    classification: definition.classification,
    configures: definition.configures,
    consumer: definition.consumer,
    storedValueInvalid: false,
  };
}

const STATUS: Pick<
  BackupStatusResponse,
  'scheduleEnabled' | 'intervalMs' | 'dailyTime' | 'scheduleSource' | 'deliveryDestination'
> = {
  scheduleEnabled: false,
  intervalMs: 24 * 3_600_000,
  dailyTime: null,
  scheduleSource: { enabled: 'ENVIRONMENT', interval: 'ENVIRONMENT', dailyTime: 'ENVIRONMENT' },
  deliveryDestination: 'OPS_GROUP_TOPIC',
};

function routes(
  versions: { enabled: number | null; interval: number | null } = {
    enabled: null,
    interval: null,
  },
) {
  return [
    {
      url: `${API_PREFIX}${CONTROL_ROUTES.settings}`,
      body: {
        settings: [
          settingRow(BACKUP_SCHEDULE_SETTING_KEYS.enabled, null, versions.enabled),
          settingRow(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes, null, versions.interval),
          settingRow(BACKUP_SCHEDULE_SETTING_KEYS.dailyTime, null, null),
        ],
      },
    },
    {
      url: `${API_PREFIX}${CONTROL_ROUTES.setting(BACKUP_SCHEDULE_SETTING_KEYS.dailyTime)}`,
      body: {
        setting: settingRow(BACKUP_SCHEDULE_SETTING_KEYS.dailyTime, '04:00', 1),
        changed: true,
      },
    },
    {
      url: `${API_PREFIX}${CONTROL_ROUTES.setting(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes)}`,
      body: {
        setting: settingRow(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes, 180, 1),
        changed: true,
      },
    },
    {
      url: `${API_PREFIX}${CONTROL_ROUTES.setting(BACKUP_SCHEDULE_SETTING_KEYS.enabled)}`,
      body: { setting: settingRow(BACKUP_SCHEDULE_SETTING_KEYS.enabled, true, 1), changed: true },
    },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the backup schedule card', () => {
  it('shows the effective schedule in words, its source, and where backups go — never milliseconds', async () => {
    stubApi(routes());
    const { container } = renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    await screen.findByRole('button', { name: 'هر ۶ ساعت' });
    const text = container.textContent ?? '';
    expect(text).toContain('پیش‌فرض نصب');
    expect(text).toContain('تاپیک «💾 بکاپ‌ها» در گروه گزارش‌های مدیریتی');
    // The owner's presets, by name.
    for (const label of ['هر ۱ ساعت', 'هر ۳ ساعت', 'هر ۶ ساعت', 'هر ۱۲ ساعت', 'هر ۲۴ ساعت']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(text).not.toMatch(/86400000|۸۶۴۰۰۰۰۰/u);
    expect(text).not.toMatch(/\bms\b/);
    // The current interval is the 24-hour preset, already selected.
    expect(screen.getByRole('button', { name: 'هر ۲۴ ساعت' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('saves a preset as whole minutes, with the version it read and a fresh key', async () => {
    const api = stubApi(routes());
    renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'هر ۳ ساعت' }));
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره‌ی فاصله' }));
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.url).toContain(encodeURIComponent(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes));
    expect(write?.body).toMatchObject({ value: 180, expectedVersion: null });
    expect(
      String((write?.body as { idempotencyKey: string }).idempotencyKey).length,
    ).toBeGreaterThan(7);
  });

  it('turns the schedule on through the same settings write', async () => {
    const api = stubApi(routes({ enabled: 4, interval: null }));
    renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    const toggle = await screen.findByRole('switch', { name: 'بکاپ خودکار' });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.url).toContain(encodeURIComponent(BACKUP_SCHEDULE_SETTING_KEYS.enabled));
    expect(write?.body).toMatchObject({ value: true, expectedVersion: 4 });
  });

  it('takes a custom value and unit, and refuses one outside the bounds before sending it', async () => {
    const api = stubApi(routes());
    renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    fireEvent.click(await screen.findByRole('button', { name: 'سفارشی' }));
    const value = screen.getByLabelText('مقدار');
    const unit = screen.getByLabelText('واحد');
    fireEvent.change(unit, { target: { value: 'minute' } });
    fireEvent.change(value, { target: { value: '5' } });
    expect(await screen.findByText('فاصله نمی‌تواند کمتر از ۱۵ دقیقه باشد.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ذخیره‌ی فاصله' })).toBeDisabled();

    fireEvent.change(unit, { target: { value: 'day' } });
    fireEvent.change(value, { target: { value: '۲' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره‌ی فاصله' }));
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      value: 2 * 24 * 60,
    });
  });

  it('B7: the daily time is the Persian 24-hour picker (two selects), never a browser time input, and saves HH:MM', async () => {
    const api = stubApi(routes());
    const view = renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.backup_schedule_by_time') }));
    const group = screen.getByRole('group', { name: t('web.backup_daily_time_label') });
    expect(group.querySelectorAll('select')).toHaveLength(2);
    expect(view.container.querySelector('input[type="time"]')).toBeNull();
    expect(view.container.querySelector('#backup-daily-time')).toBeNull();
    // Nothing chosen yet: nothing to save, and no request.
    expect(screen.getByRole('button', { name: 'ذخیره‌ی ساعت' })).toBeDisabled();
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(`${t('web.backup_daily_time_label')} — ساعت`), {
      target: { value: '04' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره‌ی ساعت' }));
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.url).toContain(encodeURIComponent(BACKUP_SCHEDULE_SETTING_KEYS.dailyTime));
    expect(write?.body).toMatchObject({ value: '04:00' });
  });

  it('lets the operator leave a stored daily time by choosing the 24 h interval', async () => {
    const api = stubApi(routes());
    renderPage(
      <BackupScheduleCard
        status={{
          ...STATUS,
          dailyTime: '04:00',
          scheduleSource: { ...STATUS.scheduleSource, dailyTime: 'SETTING' },
        }}
        permissions={EDIT}
      />,
    );
    // The 24 h preset is already selected (the daily time reports a 24 h interval) ...
    fireEvent.click(
      await screen.findByRole('button', { name: t('web.backup_schedule_by_interval') }),
    );
    expect(screen.getByRole('button', { name: 'هر ۲۴ ساعت' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // ... and saving it must still clear the daily time and store the interval.
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره‌ی فاصله' }));
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(2));
    const posts = api.calls.filter((call) => call.method === 'POST');
    const daily = posts.find((call) =>
      call.url.includes(encodeURIComponent(BACKUP_SCHEDULE_SETTING_KEYS.dailyTime)),
    );
    const interval = posts.find((call) =>
      call.url.includes(encodeURIComponent(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes)),
    );
    expect(daily?.body).toMatchObject({ value: null });
    expect(interval?.body).toMatchObject({ value: 1440 });
  });

  it('offers nothing to change to an actor without settings.edit', async () => {
    stubApi(routes());
    renderPage(
      <BackupScheduleCard status={STATUS} permissions={['backup.view', 'settings.view']} />,
    );
    const toggle = await screen.findByRole('switch', { name: 'بکاپ خودکار' });
    expect(toggle).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'ذخیره‌ی فاصله' })).toBeNull();
    expect(
      screen.getByText('برای تغییر زمان‌بندی، دسترسی ویرایش تنظیمات لازم است.'),
    ).toBeInTheDocument();
  });

  it('says plainly when the archive goes nowhere', async () => {
    stubApi(routes());
    const { container } = renderPage(
      <BackupScheduleCard status={{ ...STATUS, deliveryDestination: 'NONE' }} permissions={EDIT} />,
    );
    await screen.findByRole('switch', { name: 'بکاپ خودکار' });
    expect(container.textContent).toContain('فقط روی سرور نگه داشته می‌شود');
  });

  // Codex review of PR #142, finding 4: a failed settings read used to leave a switch
  // that was merely disabled, with no error and no reason.
  it('says the settings could not be read, with a retry, instead of a silently dead switch', async () => {
    const api = stubApi([
      {
        url: `${API_PREFIX}${CONTROL_ROUTES.settings}`,
        status: 500,
        body: {
          error: { kind: 'internal', code: 'test.down', message: 'down', correlationId: 'c' },
        },
      },
    ]);
    renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    const retry = await screen.findByRole('button', { name: t('web.retry') });
    expect(screen.getByRole('switch', { name: 'بکاپ خودکار' })).toBeDisabled();
    const before = api.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(before));
  });

  // NEXA-BACKUP-DELIVERY: the split size, `backup.part_mb`, on the same card.
  it('saves the part size in MiB through the settings write, and refuses one past 45', async () => {
    const api = stubApi([
      ...routes().filter((route) => route.url !== `${API_PREFIX}${CONTROL_ROUTES.settings}`),
      {
        url: `${API_PREFIX}${CONTROL_ROUTES.settings}`,
        body: {
          settings: [
            settingRow(BACKUP_SCHEDULE_SETTING_KEYS.enabled, null, null),
            settingRow(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes, null, null),
            settingRow(BACKUP_PART_SIZE_SETTING_KEY, 45, null),
          ],
        },
      },
      {
        url: `${API_PREFIX}${CONTROL_ROUTES.setting(BACKUP_PART_SIZE_SETTING_KEY)}`,
        body: { setting: settingRow(BACKUP_PART_SIZE_SETTING_KEY, 20, 1), changed: true },
      },
    ]);
    renderPage(<BackupScheduleCard status={STATUS} permissions={EDIT} />);
    const input = await screen.findByLabelText(t('web.backup_part_size_mb'));
    await waitFor(() => expect(input).not.toBeDisabled());
    const save = screen.getByRole('button', { name: t('web.backup_part_size_save') });
    fireEvent.change(input, { target: { value: '50' } });
    expect(await screen.findByText(t('web.backup_part_size_invalid'))).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: '۲۰' } });
    fireEvent.click(save);
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1));
    const write = api.calls.find((call) => call.method === 'POST');
    expect(write?.url).toContain(encodeURIComponent(BACKUP_PART_SIZE_SETTING_KEY));
    expect(write?.body).toMatchObject({ value: 20, expectedVersion: null });
    expect(SETTINGS_MANAGED_ELSEWHERE).toContain(BACKUP_PART_SIZE_SETTING_KEY);
  });

  it('reads a part size only as a whole MiB within 10–45', () => {
    expect(partSizeMib('45')).toBe(45);
    expect(partSizeMib('۱۰')).toBe(10);
    expect(partSizeMib('9')).toBeNull();
    expect(partSizeMib('46')).toBeNull();
    expect(partSizeMib('20.5')).toBeNull();
  });

  it('is drawn on the backup page, not the generic settings page', () => {
    expect(SETTINGS_MANAGED_ELSEWHERE).toContain(BACKUP_SCHEDULE_SETTING_KEYS.enabled);
    expect(SETTINGS_MANAGED_ELSEWHERE).toContain(BACKUP_SCHEDULE_SETTING_KEYS.intervalMinutes);
  });
});

describe('the interval editor’s arithmetic', () => {
  it('reads a stored interval back as its largest whole unit and its preset', () => {
    expect(splitInterval(1440)).toEqual({ value: 1, unit: 'day' });
    expect(splitInterval(180)).toEqual({ value: 3, unit: 'hour' });
    expect(splitInterval(90)).toEqual({ value: 90, unit: 'minute' });
    expect(presetOf(360)).toBe('6h');
    expect(presetOf(90)).toBe('custom');
  });

  it('keeps the registry bounds: fifteen minutes to thirty days', () => {
    expect(intervalMinutes('15', 'minute')).toEqual({ ok: true, minutes: 15 });
    expect(intervalMinutes('14', 'minute')).toEqual({ ok: false, problem: 'too_short' });
    expect(intervalMinutes('30', 'day')).toEqual({ ok: true, minutes: 43_200 });
    expect(intervalMinutes('31', 'day')).toEqual({ ok: false, problem: 'too_long' });
    expect(intervalMinutes('1.5', 'hour')).toEqual({ ok: false, problem: 'invalid' });
    expect(intervalMinutes('3', 'hour')).toEqual({ ok: true, minutes: 180 });
  });
});
