import { useEffect } from 'react';
import {
  MINIAPP_ROUTES,
  miniAppPaymentListSchema,
  miniAppServicesResponseSchema,
  type MiniAppServiceSummary,
} from '@nexa/contracts';
import { useApp, type Route } from '../app.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { money, usedShare } from '../format.js';
import { Button, Card, Loading, useLoad, useReloadWhenVisible } from '../ui.js';
import globe from '../assets/vpn-globe.webp';
import { ServiceCard } from './service-card.js';
import { useTrialOffers } from './entry-points.js';
import { NotificationBell } from './notifications.js';
import '../styles/approved-home-store.css';

const QUICK_LINKS: readonly {
  label: MiniAppKey;
  name: Route['name'] & ('support' | 'apps' | 'referral');
  icon: string;
}[] = [
  {
    label: 'miniapp.support_title',
    name: 'support',
    icon: 'M6 17 3 21V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3zM8 9h8m-8 4h6',
  },
  { label: 'miniapp.apps_title', name: 'apps', icon: 'M7 3h10v18H7zM11 18h2' },
  {
    label: 'miniapp.referral_title',
    name: 'referral',
    icon: 'M9 8V5a3 3 0 1 1 3 3H4v4h16V8h-8a3 3 0 1 1 3-3v3m-9 4v8h12v-8m-6-4v12',
  },
];

function servicePriority(service: MiniAppServiceSummary, now: Date): number {
  if (service.state !== 'ACTIVE') return 2;
  const share = usedShare(service.trafficUsedBytes, service.trafficLimitBytes);
  const soon =
    service.expiresAt !== null && Date.parse(service.expiresAt) - now.getTime() <= 3 * 86_400_000;
  return soon || (share !== null && share >= 0.9) ? 0 : 1;
}

export function Home() {
  const { api, me, navigate, refreshMe } = useApp();
  // Returning from a payment refreshes the displayed balance. A failed read keeps the snapshot.
  useEffect(() => {
    refreshMe().catch(() => undefined);
  }, [refreshMe]);
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.services, {}, miniAppServicesResponseSchema, 'page=0'),
    [api],
  );
  useReloadWhenVisible(reload);
  const payments = useLoad(
    () => api.get(MINIAPP_ROUTES.payments, {}, miniAppPaymentListSchema),
    [api],
  );
  useReloadWhenVisible(payments.reload);
  const pending =
    payments.loaded.state === 'ready'
      ? payments.loaded.data.items.find((payment) => payment.state === 'PENDING')
      : undefined;
  const trial = useTrialOffers();
  const name = me.customer.firstName;
  const initial = name?.trim().match(/^\p{L}/u)?.[0];
  const now = new Date();
  const openStore = () => navigate({ name: 'store' });

  return (
    <main className="page home-screen">
      <header className="home-heading">
        <span className="home-avatar" aria-hidden="true">
          {initial ?? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21a8 8 0 0 1 16 0" />
            </svg>
          )}
        </span>
        <div className="home-greeting">
          <h1 className="title">
            {name === null
              ? t('miniapp.home_greeting_plain')
              : t('miniapp.home_greeting', { name })}
          </h1>
          {me.reseller !== null && (
            <span className="badge">
              {t('miniapp.home_reseller', { tier: me.reseller.tierName })}
            </span>
          )}
        </div>
        <button
          type="button"
          className="home-wallet"
          aria-label={t('miniapp.home_topup')}
          onClick={() => navigate({ name: 'wallet' })}
        >
          <span>
            <small>{t('miniapp.home_balance')}</small>
            <bdi>{money(me.wallet?.balance)}</bdi>
          </span>
          <span className="home-wallet-plus" aria-hidden="true">
            +
          </span>
        </button>
        <NotificationBell />
      </header>

      {pending !== undefined && (
        <button
          type="button"
          className="home-pending"
          onClick={() => navigate({ name: 'pay', paymentId: pending.id })}
        >
          <strong>{t('miniapp.pay_waiting')}</strong>
          <bdi>{money(pending.amount)}</bdi>
          <span>{t('miniapp.pay_check')}</span>
        </button>
      )}

      <Loading loaded={loaded} reload={reload}>
        {(page) => (
          <section className="section home-services">
            <div className="section-head">
              <h2>{t('miniapp.home_my_services')}</h2>
              {page.total > 0 && (
                <button
                  type="button"
                  className="link"
                  onClick={() => navigate({ name: 'services' })}
                >
                  {t('miniapp.home_all_services', { count: page.total })}
                </button>
              )}
            </div>
            {page.items.length === 0 ? (
              <Card>
                <p className="muted">{t('miniapp.home_no_services')}</p>
              </Card>
            ) : (
              <div className="home-services-rail">
                {page.items
                  .toSorted(
                    (left, right) => servicePriority(left, now) - servicePriority(right, now),
                  )
                  .slice(0, 3)
                  .map((service) => (
                    <ServiceCard
                      key={service.id}
                      service={service}
                      now={now}
                      tank
                      onOpen={() => navigate({ name: 'service', serviceId: service.id })}
                    />
                  ))}
              </div>
            )}
          </section>
        )}
      </Loading>

      <section className="section home-store">
        <h2>{t('miniapp.home_vpn_title')}</h2>
        <Card className="home-store-feature">
          <div className="home-store-preview">
            <div className="home-store-art">
              <img src={globe} alt="" width="140" height="140" />
            </div>
            <p>{t('miniapp.home_vpn_catalogue')}</p>
          </div>
          <Button primary onClick={openStore}>
            {t('miniapp.home_buy')}
          </Button>
        </Card>
        {trial.loaded.state === 'ready' && trial.loaded.data.offers.length > 0 && (
          <Button onClick={() => navigate({ name: 'trial' })}>
            {t('miniapp.home_shortcut_trial')}
          </Button>
        )}
        {me.digitalShop && (
          <div className="home-digital">
            <Button onClick={() => navigate({ name: 'digital' })}>
              {t('miniapp.digital_title')}
            </Button>
            <Button onClick={() => navigate({ name: 'digital-orders' })}>
              {t('miniapp.digital_orders')}
            </Button>
          </div>
        )}
      </section>
      <section className="section">
        <h2>{t('miniapp.home_quick_links')}</h2>
        <div className="home-quick">
          {QUICK_LINKS.map(({ label, name, icon }) => (
            <button type="button" key={name} onClick={() => navigate({ name })}>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={icon} />
              </svg>
              {t(label)}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}
