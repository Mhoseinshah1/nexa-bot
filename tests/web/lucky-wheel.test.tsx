import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_PREFIX, LUCKY_WHEEL_ROUTES, type LuckyWheelConfig } from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { LuckyWheelPage } from '../../apps/web/src/pages/lucky-wheel';
import { renderPage, stubApi } from './harness';

const URL = API_PREFIX + LUCKY_WHEEL_ROUTES.config;
const PUBLISH_URL = API_PREFIX + LUCKY_WHEEL_ROUTES.publish;
const BASE: LuckyWheelConfig = {
  version: 3,
  enabled: true,
  audience: 'ADMINS_ONLY',
  showPrizePreview: true,
  showPoints: true,
  disabledKinds: [],
  draft: [
    {
      id: '00000000-0000-4000-8000-000000000001',
      title: 'اعتبار کوچک',
      kind: 'WALLET',
      chanceBps: 2500,
      enabled: true,
      amountMinor: '1000',
      currency: 'IRT',
    },
    {
      id: '00000000-0000-4000-8000-000000000002',
      title: 'اعتبار بزرگ',
      kind: 'WALLET',
      chanceBps: 7500,
      enabled: true,
      amountMinor: '2000',
      currency: 'IRR',
    },
  ],
  published: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      title: 'دور قبلی',
      kind: 'NONE',
      chanceBps: 10_000,
      enabled: true,
    },
  ],
  publishedVersion: 2,
};

afterEach(() => vi.unstubAllGlobals());

describe('lucky wheel administration', () => {
  it('does not request wheel settings on a direct route without read permission', () => {
    const api = stubApi([]);
    renderPage(<LuckyWheelPage denied mayEdit={false} mayViewProducts={false} />);
    expect(screen.getByText(t('web.no_permission'))).toBeInTheDocument();
    expect(api.calls).toEqual([]);
  });

  it('accepts multiple rows of one kind and excludes a kind without reweighting other rows', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: BASE },
      {
        url: URL,
        method: 'PUT',
        body: { ...BASE, version: 4, disabledKinds: ['WALLET'] },
      },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    const table = await screen.findByRole('table', { name: t('web.lucky_wheel_draft') });
    expect(within(table).getByText('25.00%')).toBeInTheDocument();
    expect(within(table).getByText('75.00%')).toBeInTheDocument();
    fireEvent.click(screen.getByText(t('web.lucky_wheel_disabled_kinds')));
    fireEvent.click(screen.getByRole('checkbox', { name: t('web.lucky_wheel_wallet') }));
    expect(screen.getByRole('button', { name: t('web.lucky_wheel_publish') })).toBeDisabled();
    expect(screen.getByText('−100.00%')).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: t('web.lucky_wheel_published') })).getByText(
        'دور قبلی',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.lucky_wheel_save_draft') }));
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        disabledKinds: ['WALLET'],
        draft: BASE.draft,
        version: 3,
        idempotencyKey: expect.any(String),
      });
    });
  });

  it('keeps unsaved draft edits out of the emergency stop and sends the current server version', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: BASE },
      { url: URL, method: 'PUT', body: { ...BASE, version: 4, enabled: false } },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    const table = await screen.findByRole('table', { name: t('web.lucky_wheel_draft') });
    const row = within(table).getByRole('row', { name: /اعتبار کوچک/u });
    fireEvent.click(within(row).getByRole('button', { name: t('web.lucky_wheel_edit') }));
    const editor = screen.getByRole('dialog');
    fireEvent.change(within(editor).getByLabelText(t('web.lucky_wheel_chance')), {
      target: { value: '12.35' },
    });
    fireEvent.click(within(editor).getByRole('button', { name: t('web.lucky_wheel_apply_row') }));
    expect(within(table).getByText('12.35%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.lucky_wheel_stop') }));
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        enabled: false,
        version: 3,
        draft: BASE.draft,
        idempotencyKey: expect.any(String),
      });
    });
  });

  it('publishes the saved draft as one versioned command only after confirmation', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: BASE },
      {
        url: PUBLISH_URL,
        method: 'POST',
        body: { ...BASE, version: 4, publishedVersion: 4, published: BASE.draft },
      },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    fireEvent.click(await screen.findByRole('button', { name: t('web.lucky_wheel_publish') }));
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: t('web.lucky_wheel_confirm'),
      }),
    );
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'POST')).toEqual({
        url: PUBLISH_URL,
        method: 'POST',
        body: { version: 3, idempotencyKey: expect.any(String) },
      });
    });
  });
});
