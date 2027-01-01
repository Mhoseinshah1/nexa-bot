import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_ROUTES,
  type MiniAppDesign,
  type MiniAppPaymentList,
  miniAppPaymentListSchema,
  miniAppServicesResponseSchema,
  type MiniAppServiceSummary,
} from '@nexa/contracts';
import { useApp, type Route } from '../app.js';
import { t, type MiniAppKey } from '../i18n/t.js';
import { dateTime, money, usedShare } from '../format.js';
import { Button, Card, Loading, useLoad, useReloadWhenVisible } from '../ui.js';
import { PAYMENT_METHOD_KEY } from './wallet-labels.js';
import globe from '../assets/vpn-globe.webp';
import digitalBox from '../assets/digital-box.webp';
import { ServiceCard } from './service-card.js';
import { useTrialOffers } from './entry-points.js';
import { NotificationBell } from './notifications.js';
import { CustomerAvatar } from './customer-avatar.js';
import { DesignImage } from './design-image.js';
import { openExternal } from '../telegram.js';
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

// Mount the reads with their sections. Hidden sections have no request,
// visibility listener or retry loop.
function HomePending() {
  const { api } = useApp();
  const payments = useLoad(
    () => api.get(MINIAPP_ROUTES.payments, {}, miniAppPaymentListSchema),
    [api],
  );
  useReloadWhenVisible(payments.reload);
  return payments.loaded.state === 'ready' ? (
    <PendingPayments first={payments.loaded.data} />
  ) : null;
}

function HomeServices() {
  const { api, navigate } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.services, {}, miniAppServicesResponseSchema, 'page=0'),
    [api],
  );
  useReloadWhenVisible(reload);
  const now = new Date();
  return (
    <Loading loaded={loaded} reload={reload}>
      {(page) => (
        <section className="section home-services">
          <div className="section-head">
            <h2>{t('miniapp.home_my_services')}</h2>
            {page.total > 0 && (
              <button type="button" className="link" onClick={() => navigate({ name: 'services' })}>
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
              {[...page.items]
                .sort((left, right) => servicePriority(left, now) - servicePriority(right, now))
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
  );
}

function HomeTrial() {
  const { navigate } = useApp();
  const trial = useTrialOffers();
  if (trial.loaded.state !== 'ready' || !trial.loaded.data.offers.length) return null;
  return (
    <Button onClick={() => navigate({ name: 'trial' })}>{t('miniapp.home_shortcut_trial')}</Button>
  );
}

export function Home({ refreshOnMount = true }: { refreshOnMount?: boolean }) {
  const { me, navigate, refreshMe } = useApp();
  // Boot already verified /me. Returning from a payment or another tab
  // still reads the balance again, as does a return from the background.
  useEffect(() => {
    if (refreshOnMount) void refreshMe().catch(() => undefined);
  }, [refreshMe, refreshOnMount]);
  useReloadWhenVisible(() => void refreshMe().catch(() => undefined));
  const name = me.customer.firstName;
  const design = me.appearance?.design ?? DEFAULT_MINIAPP_DESIGN;
  const openStore = () => navigate({ name: 'store' });

  const sections: Record<MiniAppDesign['home'][number]['id'], ReactNode> = {
    pending: <HomePending />,
    services: <HomeServices />,
    banner: <HomeBanner />,
    vpn: (
      <section className="section home-store">
        <h2>{design.vpn.title || t('miniapp.home_vpn_title')}</h2>
        <Card className="home-store-feature">
          <div className="home-store-preview">
            <div className="home-store-art">
              <DesignImage slot="vpn" fallback={globe} width={140} height={140} />
            </div>
            <p>{design.vpn.text || t('miniapp.home_vpn_catalogue')}</p>
          </div>
          <Button primary onClick={openStore}>
            {t('miniapp.home_buy')}
          </Button>
        </Card>
        <HomeTrial />
      </section>
    ),
    digital: me.digitalShop && (
      <section className="section home-digital">
        <h2>{t('miniapp.home_digital_products')}</h2>
        <Card className="home-store-feature">
          <div className="home-store-preview">
            <div className="home-store-art">
              <DesignImage slot="digital" fallback={digitalBox} width={140} height={140} />
            </div>
            {design.digital.text && <p>{design.digital.text}</p>}
          </div>
          <div className="home-shop-actions">
            <Button primary onClick={() => navigate({ name: 'digital' })}>
              {design.digital.title || t('miniapp.digital_title')}
            </Button>
            <Button onClick={() => navigate({ name: 'digital-orders' })}>
              {t('miniapp.digital_orders')}
            </Button>
          </div>
        </Card>
      </section>
    ),
    shortcuts: (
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
    ),
  };

  return (
    <main className="page home-screen">
      <header className="home-heading">
        <CustomerAvatar name={name} className="home-avatar" />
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

      {design.home.map(
        ({ id, enabled }) => enabled && <Fragment key={id}>{sections[id]}</Fragment>,
      )}
    </main>
  );
}

function HomeBanner() {
  const { me, navigate } = useApp();
  const appearance = me.appearance;
  if (appearance == null) return null;
  const { title, text, action } = appearance.design.banner;
  if (title === '' && text === '' && appearance.images.banner === null) return null;
  const internal =
    action.kind === 'INTERNAL' && (action.destination !== 'digital' || me.digitalShop);
  return (
    <Card className="home-banner">
      <DesignImage slot="banner" width={720} height={280} />
      {title !== '' && <h2>{title}</h2>}
      {text !== '' && <p>{text}</p>}
      {(action.kind === 'LINK' || internal) && (
        <Button
          onClick={() =>
            action.kind === 'LINK'
              ? openExternal(action.url)
              : action.kind === 'INTERNAL' && navigate({ name: action.destination })
          }
        >
          {t('miniapp.home_banner_open')}
        </Button>
      )}
    </Card>
  );
}

function PendingPayments({ first }: { first: MiniAppPaymentList }) {
  const { api, navigate } = useApp();
  const [extra, setExtra] = useState<{ base: MiniAppPaymentList; page: MiniAppPaymentList }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const page = extra?.base === first ? extra.page : first;
  const pending = page.items.filter((payment) => payment.state === 'PENDING');
  const more = async () => {
    if (!page.nextCursor || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const next = await api.get(
        MINIAPP_ROUTES.payments,
        {},
        miniAppPaymentListSchema,
        'cursor=' + encodeURIComponent(page.nextCursor),
      );
      const updated = new Map(pending.map((item) => [item.id, item]));
      for (const item of next.items) updated.set(item.id, item);
      setExtra({
        base: first,
        page: {
          items: [...updated.values()],
          nextCursor: next.nextCursor,
        },
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {pending.map((payment) => (
        <button
          type="button"
          key={payment.id}
          className="home-pending"
          onClick={() => navigate({ name: 'pay', paymentId: payment.id })}
        >
          <strong>{t('miniapp.home_pending_payment')}</strong>
          <span>
            {t(payment.topup ? 'miniapp.wallet_payment_topup' : 'miniapp.wallet_payment_order')}
            {t('miniapp.list_separator')}
            {t(PAYMENT_METHOD_KEY[payment.method])}
          </span>
          {payment.expiresAt && (
            <span>{t('miniapp.digital_deadline', { at: dateTime(payment.expiresAt) })}</span>
          )}
          <bdi>{money(payment.amount)}</bdi>
          <bdi>{payment.code ?? dateTime(payment.createdAt)}</bdi>
          <span>{t('miniapp.pay_check')}</span>
        </button>
      ))}

      {failed && <p className="error">{t('miniapp.error')}</p>}
      {page.nextCursor && (
        <Button small disabled={busy} onClick={() => void more()}>
          {t('miniapp.older_payments')}
        </Button>
      )}
    </>
  );
}
