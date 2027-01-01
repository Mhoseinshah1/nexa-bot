import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DIGITAL_SUBSCRIPTION_ROUTES,
  type DigitalSubscription,
  type DigitalSubscriptionDetail,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { DigitalSubscriptionsPage } from '../../apps/web/src/pages/digital-subscriptions';
import { renderPage, stubApi } from './harness';

const orderId = 'c952d624-f107-4888-beab-4259c86808c3';
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const base: DigitalSubscription = {
  orderId,
  orderCode: 'AB12CD34',
  customer: { id: 'a7d61c73-4f4a-453c-af41-6ee7d9d36ce2', name: 'مینا' },
  variantId: 'e3785b6b-1c89-4d24-8c22-5d26a773749f',
  productTitle: 'اشتراک موسیقی',
  variantTitle: 'یک‌ماهه',
  quantity: 1,
  durationDays: 30,
  periodStart: 'DELIVERY',
  deliveredAt: at(-27),
  startsAt: at(-27),
  endsAt: at(2.5),
  state: 'ENDING',
  reminders: true,
};
const detail = (patch: Partial<DigitalSubscription> = {}): DigitalSubscriptionDetail => ({
  subscription: { ...base, ...patch },
  correction: null,
  activatedBy: null,
  sent: [{ days: 3, at: at(-0.5) }],
});
const open = async (one: DigitalSubscriptionDetail, mayManage = true) => {
  const path = DIGITAL_SUBSCRIPTION_ROUTES.list;
  const api = stubApi([
    {
      url: path,
      body: {
        items: [one.subscription],
        nextCursor: null,
        totals: { PENDING: 0, ACTIVE: 4, ENDING: 1, ENDED: 0, CANCELLED: 0 },
      },
    },
    { url: `${path}/${orderId}`, body: one },
    { url: DIGITAL_SUBSCRIPTION_ROUTES.activate, method: 'POST', body: one },
    { url: DIGITAL_SUBSCRIPTION_ROUTES.correct, method: 'POST', body: one },
    { url: DIGITAL_SUBSCRIPTION_ROUTES.reminders, method: 'POST', body: one },
  ]);
  renderPage(
    <DigitalSubscriptionsPage
      route={{ path, query: new URLSearchParams() }}
      denied={false}
      mayManage={mayManage}
      mayViewCatalog={false}
      mayViewCustomers={true}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'اشتراک موسیقی' }));
  const drawer = within(await screen.findByRole('dialog'));
  await drawer.findByText(t('web.dsub_history'));
  return { api, drawer };
};

describe('the digital subscriptions page', () => {
  it('exports the active filters without a page cursor', async () => {
    const path = DIGITAL_SUBSCRIPTION_ROUTES.list;
    stubApi([
      {
        url: path,
        body: {
          items: [],
          nextCursor: null,
          totals: {
            PENDING: 0,
            ACTIVE: 0,
            ENDING: 0,
            ENDED: 0,
            CANCELLED: 0,
          },
        },
      },
    ]);
    renderPage(
      <DigitalSubscriptionsPage
        route={{ path, query: new URLSearchParams() }}
        denied={false}
        mayManage={false}
        mayViewCatalog={false}
        mayViewCustomers={false}
      />,
    );
    expect(screen.getByRole('searchbox')).toHaveAttribute(
      'placeholder',
      t('web.dsub_search_order_code'),
    );
    fireEvent.click(screen.getByRole('button', { name: /رو به پایان/u }));
    expect(screen.queryByRole('link', { name: t('web.dsub_export') })).toBeNull();
    const link = await screen.findByRole('link', { name: t('web.dsub_export') });
    expect(link.getAttribute('href')).toContain(
      `${DIGITAL_SUBSCRIPTION_ROUTES.export}?state=ENDING`,
    );
    expect(link.getAttribute('href')).not.toContain('cursor');
  });

  it('shows what is left, the counts of every state and the reminders already sent', async () => {
    const { drawer } = await open(detail());
    expect(drawer.getByText('۳ روز')).toBeTruthy();
    expect(drawer.getByText('یادآوری ۳ روز مانده')).toBeTruthy();
    expect(screen.getByRole('button', { name: /همه/u }).textContent).toContain('۵');
  });

  it('extends an end against the one it was read with, and asks for a reason', async () => {
    const { api, drawer } = await open(detail());
    fireEvent.click(drawer.getByRole('button', { name: t('web.dsub_correct') }));
    const save = screen.getByRole('button', { name: t('web.save') });
    fireEvent.change(screen.getByLabelText(t('web.dsub_correct_days')), { target: { value: '7' } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(new RegExp(t('web.dsub_correct_reason'), 'u')), {
      target: { value: 'قطعی سرویس' },
    });
    fireEvent.click(save);
    await screen.findByText(t('web.dsub_corrected'));
    const sent = api.calls.find((call) => call.url.endsWith(DIGITAL_SUBSCRIPTION_ROUTES.correct));
    expect(sent?.body).toMatchObject({
      expectedEndsAt: base.endsAt,
      endsAt: new Date(Date.parse(base.endsAt ?? '') + 7 * DAY).toISOString(),
      reason: 'قطعی سرویس',
    });
  });

  it('offers the activation only while it waits, never before the delivery', async () => {
    const { api, drawer } = await open(
      detail({
        state: 'PENDING',
        periodStart: 'ACTIVATION',
        startsAt: null,
        endsAt: null,
        deliveredAt: at(-2.5),
      }),
    );
    expect(drawer.queryByRole('button', { name: t('web.dsub_correct') })).toBeNull();
    fireEvent.click(drawer.getByRole('button', { name: t('web.dsub_activate') }));
    const choices = within(screen.getByLabelText(t('web.dsub_activate_when'))).getAllByRole(
      'option',
    );
    // Now, one and two days ago, and the delivery itself.
    expect(choices).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: t('web.dsub_activate_save') }));
    await screen.findByText(t('web.dsub_activated'));
    expect(api.calls.some((call) => call.url.endsWith(DIGITAL_SUBSCRIPTION_ROUTES.activate))).toBe(
      true,
    );
  });

  it('lets a reader look and change nothing', async () => {
    const { drawer } = await open(detail(), false);
    expect(drawer.queryByRole('button', { name: t('web.dsub_correct') })).toBeNull();
    expect(
      (drawer.getByRole('switch', { name: t('web.dsub_remind_this') }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
  });
});
