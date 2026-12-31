import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  LUCKY_WHEEL_ROUTES,
  TENANT_MEDIA_ROUTES,
  type LuckyWheelConfig,
  type LuckyWheelEconomics,
} from '@nexa/contracts';
import { currencyLabel } from '../../apps/web/src/format';
import { t } from '../../apps/web/src/i18n/web.fa';
import { LuckyWheelPage } from '../../apps/web/src/pages/lucky-wheel';
import { renderPage, stubApi } from './harness';
import { findAction, getAction } from './ui-helpers';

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
  animationMs: 2_500,
  budget: null,
};
const usage = <T,>(nothing: T) => ({
  limit: null,
  reserved: nothing,
  delivered: nothing,
  released: nothing,
  remaining: null,
});
const REPORT: LuckyWheelEconomics = {
  dayStart: '2026-12-21T20:30:00.000Z',
  monthStart: '2026-12-21T20:30:00.000Z',
  currency: 'IRT',
  today: usage('0'),
  month: usage('0'),
  unvaluedThisMonth: 0,
  prizes: [],
  paused: [],
};
const ECONOMICS = {
  url: API_PREFIX + LUCKY_WHEEL_ROUTES.economics,
  method: 'GET',
  body: REPORT,
};
const media = (slot: string) => `${API_PREFIX}${TENANT_MEDIA_ROUTES.detail(slot)}`;
const HOME = { url: media('WHEEL_HOME'), method: 'GET', body: { media: null } };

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
      HOME,
      ECONOMICS,
      {
        url: URL,
        method: 'PUT',
        body: { ...BASE, version: 4, disabledKinds: ['WALLET'] },
      },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    const table = await screen.findByRole('table', { name: t('web.lucky_wheel_draft') });
    expect(within(table).getByText('۲۵٫۰۰٪')).toBeInTheDocument();
    expect(within(table).getByText('75.00%')).toBeInTheDocument();
    fireEvent.click(screen.getByText(t('web.lucky_wheel_disabled_kinds')));
    fireEvent.click(screen.getByRole('checkbox', { name: t('web.lucky_wheel_wallet') }));
    expect(screen.getByRole('button', { name: t('web.lucky_wheel_publish') })).toBeDisabled();
    expect(screen.getByText('−100.00%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.lucky_wheel_pane_published') }));
    expect(
      within(screen.getByRole('table', { name: t('web.lucky_wheel_published') })).getByText(
        'دور قبلی',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('web.lucky_wheel_pane_prizes') }));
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
      HOME,
      ECONOMICS,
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
    expect(within(table).getByText('۱۲٫۳۵٪')).toBeInTheDocument();
    fireEvent.click(getAction(t('web.lucky_wheel_stop')));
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
      HOME,
      ECONOMICS,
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

  it('changes how long the wheel turns without touching the prizes', async () => {
    const api = stubApi([
      { url: URL, method: 'GET', body: BASE },
      HOME,
      ECONOMICS,
      { url: URL, method: 'PUT', body: { ...BASE, version: 4, animationMs: 0 } },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    const duration = await screen.findByLabelText(t('web.lucky_wheel_animation'));
    expect(duration).toHaveValue('2500');
    fireEvent.change(duration, { target: { value: '0' } });
    await waitFor(() => {
      expect(api.calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        animationMs: 0,
        draft: BASE.draft,
        version: 3,
      });
    });
  });

  it('uploads a picture to the chosen slot only, and refuses a still for the spin', async () => {
    vi.stubGlobal(
      'URL',
      Object.assign(globalThis.URL, {
        createObjectURL: () => 'blob:x',
        revokeObjectURL: () => undefined,
      }),
    );
    const stored = {
      media: {
        purpose: 'WHEEL_WIN',
        mimeType: 'image/png',
        byteLength: 4,
        sha256: 'a'.repeat(64),
        version: 1,
        updatedAt: '2026-12-21T00:00:00.000Z',
      },
    };
    const api = stubApi([
      { url: URL, method: 'GET', body: BASE },
      HOME,
      ECONOMICS,
      { url: media('WHEEL_SPIN'), method: 'GET', body: { media: null } },
      { url: media('WHEEL_WIN'), method: 'GET', body: { media: null } },
      { url: media('WHEEL_WIN'), method: 'POST', body: stored },
    ]);
    renderPage(<LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />);
    const slot = await screen.findByLabelText(t('web.lucky_wheel_slot'));
    fireEvent.click(screen.getByRole('button', { name: t('web.lucky_wheel_pane_access') }));
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'x.png', {
      type: 'image/png',
    });
    const choose = async (name: string) => {
      fireEvent.change(slot, { target: { value: name } });
      fireEvent.change(await screen.findByLabelText(t('web.lucky_wheel_media_file')), {
        target: { files: [png] },
      });
    };
    const submit = () => screen.getByRole('button', { name: t('web.lucky_wheel_media_upload') });

    await choose('WHEEL_SPIN');
    expect(submit()).toBeDisabled();

    await choose('WHEEL_WIN');
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(
      await screen.findByRole('img', { name: t('web.lucky_wheel_media_preview') }),
    ).toBeVisible();
    fireEvent.click(submit());
    await waitFor(() => {
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([
        {
          url: media('WHEEL_WIN'),
          method: 'POST',
          body: {
            mimeType: 'image/png',
            contentBase64: 'iVBORw==',
            idempotencyKey: expect.any(String),
          },
        },
      ]);
    });
  });

  it('shows the look to a viewer without the controls to change it', async () => {
    stubApi([{ url: URL, method: 'GET', body: BASE }, HOME, ECONOMICS]);
    renderPage(<LuckyWheelPage denied={false} mayEdit={false} mayViewProducts={false} />);
    expect(await screen.findByLabelText(t('web.lucky_wheel_animation'))).toBeDisabled();
    expect(await screen.findByText(t('web.lucky_wheel_media_empty'))).toBeInTheDocument();
    expect(screen.queryByLabelText(t('web.lucky_wheel_media_file'))).toBeNull();
  });

  describe('the rewards that wait for an operator', () => {
    const ATTENTION = API_PREFIX + LUCKY_WHEEL_ROUTES.attention;
    const item = (patch: object = {}) => ({
      id: '00000000-0000-4000-8000-0000000000a1',
      customerId: '00000000-0000-4000-8000-0000000000c1',
      prize: { ...BASE.draft[0], title: 'جایزهٔ مانده' },
      planTitle: null,
      serviceId: null,
      reason: 'CURRENCY_MISMATCH',
      outcomeUnknown: false,
      wonAt: '2026-12-20T10:00:00.000Z',
      checkedAt: '2026-12-20T10:00:00.000Z',
      ...patch,
    });
    const open = (patch: object, extra: Parameters<typeof stubApi>[0] = [], mayAct = true) => {
      const api = stubApi([
        { url: ATTENTION, method: 'GET', body: { items: [item(patch)], nextCursor: null } },
        ...extra,
      ]);
      renderPage(
        <LuckyWheelPage
          denied
          mayEdit={false}
          mayViewProducts={false}
          mayViewAttention
          mayActAttention={mayAct}
        />,
      );
      return api;
    };

    it('is read without the settings permission, and shows no action without the authority', async () => {
      open({}, [], false);
      expect(await screen.findByText('جایزهٔ مانده')).toBeInTheDocument();
      expect(screen.getByText(t('web.lucky_wheel_reason_currency'))).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: t('web.lucky_wheel_attention_retry') }),
      ).toBeNull();
    });

    it('retries one award and says what still blocks it', async () => {
      const api = open({}, [
        {
          url: API_PREFIX + LUCKY_WHEEL_ROUTES.attentionRetry,
          method: 'POST',
          body: { outcome: 'BLOCKED', reason: 'QUOTA_EXHAUSTED' },
        },
      ]);
      fireEvent.click(await findAction(t('web.lucky_wheel_attention_retry')));
      expect(await screen.findByText(t('web.lucky_wheel_reason_quota'))).toBeInTheDocument();
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([
        {
          url: API_PREFIX + LUCKY_WHEEL_ROUTES.attentionRetry,
          method: 'POST',
          body: { awardId: item().id, idempotencyKey: expect.any(String) },
        },
      ]);
    });

    it('gives the quota and budget back only when non-delivery is confirmed', async () => {
      const api = open({}, [
        {
          url: API_PREFIX + LUCKY_WHEEL_ROUTES.attentionResolve,
          method: 'POST',
          body: { outcome: 'RESOLVED', reason: null },
        },
      ]);
      fireEvent.click(await findAction(t('web.lucky_wheel_attention_settle')));
      const dialog = within(screen.getByRole('alertdialog'));
      const statement = t('web.lucky_wheel_attention_not_delivered');
      expect(dialog.queryByLabelText(statement)).toBeNull();
      fireEvent.change(dialog.getByLabelText(t('web.lucky_wheel_resolution')), {
        target: { value: 'CLOSED' },
      });
      expect(dialog.getByLabelText(statement)).not.toBeChecked();
      fireEvent.click(dialog.getByLabelText(statement));
      fireEvent.change(dialog.getByLabelText(t('web.lucky_wheel_attention_note')), {
        target: { value: 'به مشتری نرسید' },
      });
      fireEvent.click(dialog.getByRole('button', { name: t('web.lucky_wheel_attention_settle') }));
      await waitFor(() => {
        expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
          resolution: 'CLOSED',
          nonDeliveryConfirmed: true,
        });
      });
    });

    it('ends a follow-up only with a note, and after the panel was looked at when it matters', async () => {
      const api = open({ outcomeUnknown: true, reason: 'PLAN_OUTCOME_UNKNOWN' }, [
        {
          url: API_PREFIX + LUCKY_WHEEL_ROUTES.attentionResolve,
          method: 'POST',
          body: { outcome: 'RESOLVED', reason: null },
        },
      ]);
      fireEvent.click(await findAction(t('web.lucky_wheel_attention_settle')));
      const dialog = within(screen.getByRole('alertdialog'));
      const confirm = dialog.getByRole('button', { name: t('web.lucky_wheel_attention_settle') });
      expect(confirm).toBeDisabled();
      fireEvent.change(dialog.getByLabelText(t('web.lucky_wheel_attention_note')), {
        target: { value: 'در پنل ساخته شده بود' },
      });
      expect(confirm).toBeDisabled();
      fireEvent.click(
        dialog.getByRole('checkbox', { name: t('web.lucky_wheel_attention_panel_checked') }),
      );
      fireEvent.click(confirm);
      await waitFor(() => {
        expect(api.calls.find((call) => call.method === 'POST')?.body).toEqual({
          awardId: item().id,
          resolution: 'DELIVERED_BY_HAND',
          note: 'در پنل ساخته شده بود',
          panelChecked: true,
          idempotencyKey: expect.any(String),
        });
      });
    });
  });

  describe('what the wheel may promise', () => {
    const page = <LuckyWheelPage denied={false} mayEdit mayViewProducts={false} />;

    it('says why it is paused, and that no budget was set', async () => {
      stubApi([
        { url: URL, method: 'GET', body: BASE },
        HOME,
        {
          ...ECONOMICS,
          body: {
            ...REPORT,
            unvaluedThisMonth: 2,
            paused: [{ prizeId: BASE.published[0]?.id, reason: 'PRIZE_DAILY_QUOTA' }],
          },
        },
      ]);
      renderPage(page);
      expect(await screen.findByText(t('web.lucky_wheel_budget_none'))).toBeInTheDocument();
      expect(screen.getByText(t('web.lucky_wheel_paused_now'))).toBeInTheDocument();
      expect(
        screen.getByText(`دور قبلی: ${t('web.lucky_wheel_paused_daily_quota')}`),
      ).toBeInTheDocument();
      expect(
        screen.getByText(t('web.lucky_wheel_unvalued').replace('{count}', '۲')),
      ).toBeInTheDocument();
    });

    it('sends only the amounts that were entered, and refuses one that is not an amount', async () => {
      const api = stubApi([
        { url: URL, method: 'GET', body: BASE },
        HOME,
        ECONOMICS,
        { url: URL, method: 'PUT', body: { ...BASE, version: 4 } },
      ]);
      renderPage(page);
      const daily = await screen.findByLabelText(
        t('web.lucky_wheel_budget_daily').replace('{currency}', currencyLabel('IRT')),
      );
      expect(daily).toHaveValue('');
      const save = getAction(t('web.lucky_wheel_budget_save'));
      fireEvent.change(daily, { target: { value: '-5' } });
      fireEvent.click(save);
      expect(await screen.findByText(t('web.lucky_wheel_budget_invalid'))).toBeInTheDocument();
      fireEvent.change(daily, { target: { value: '۷۰۰۰' } });
      fireEvent.click(save);
      await waitFor(() => {
        expect(api.calls.find(({ method }) => method === 'PUT')?.body).toMatchObject({
          budget: { dailyMinor: '7000', monthlyMinor: null, currency: 'IRT' },
        });
      });
    });

    it('tries the chosen prize with an outcome that can happen to it', async () => {
      const chosen = { ...BASE.draft[0], id: '00000000-0000-4000-8000-000000000009' };
      const api = stubApi([
        { url: URL, method: 'GET', body: { ...BASE, published: [chosen] } },
        HOME,
        ECONOMICS,
        {
          url: API_PREFIX + LUCKY_WHEEL_ROUTES.test,
          method: 'POST',
          body: {
            outcome: 'PAUSED',
            prize: chosen,
            status: null,
            reservation: 'NONE',
            customerText: 'متن مشتری',
          },
        },
      ]);
      renderPage(page);
      fireEvent.change(await screen.findByLabelText(t('web.lucky_wheel_try_prize')), {
        target: { value: chosen.id },
      });
      const scenario = screen.getByLabelText(t('web.lucky_wheel_try_scenario'));
      expect(within(scenario).queryByText(t('web.lucky_wheel_scenario_failure'))).toBeNull();
      fireEvent.change(scenario, { target: { value: 'BUDGET_EXHAUSTED' } });
      fireEvent.click(getAction(t('web.lucky_wheel_try_run')));
      expect(await screen.findByText('متن مشتری')).toBeInTheDocument();
      expect(api.calls.find(({ method }) => method === 'POST')?.body).toEqual({
        token: expect.any(String),
        version: 2,
        prizeId: chosen.id,
        scenario: 'BUDGET_EXHAUSTED',
      });
    });
  });
});
