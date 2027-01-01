import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_ROUTES,
  miniAppMeResponseSchema,
  type MiniAppCardInstruction,
  type MiniAppMeResponse,
} from '@nexa/contracts';
import { ApiError, MiniAppApi, botIdFromLocation, isWebShop, loginFromHash } from './api.js';
import { applyStoreAppearance, applyTheme, initializeAppearance, webApp } from './telegram.js';
import { bindMiniAppViewport } from './viewport.js';
import { t } from './i18n/t.js';
import { Gate } from './screens/gate.js';
import { Home } from './screens/home.js';
import { Store } from './screens/store.js';
import { Services } from './screens/services.js';
import { Checkout } from './screens/checkout.js';
import { CardPay } from './screens/card-pay.js';
import { PayStatus } from './screens/pay-status.js';
import { ServiceDetail } from './screens/service-detail.js';
import { Wallet } from './screens/wallet.js';
import { Profile } from './screens/profile.js';
import { Referral } from './screens/referral.js';
import { Trial } from './screens/trial.js';
import { Support } from './screens/support.js';
import { NewTicket, Ticket } from './screens/ticket.js';
import { Apps } from './screens/apps.js';
import { NotificationBell, Notifications } from './screens/notifications.js';
import {
  DigitalOrder,
  DigitalOrders,
  DigitalProduct,
  DigitalShop,
} from './screens/digital-shop.js';
import { WebLogin } from './screens/web-login.js';
import { Button, Message, TabBar } from './ui.js';

/** Session, feature gates and navigation shared by the Mini App and the browser shop. */
export type Route =
  | { readonly name: 'home' }
  | { readonly name: 'store' }
  | { readonly name: 'services' }
  | { readonly name: 'checkout'; readonly orderId: string }
  | { readonly name: 'card'; readonly instruction: MiniAppCardInstruction }
  /** `openInvoice`: open the Stars invoice in place once, on arrival (R11 B5). */
  | { readonly name: 'pay'; readonly paymentId: string; readonly openInvoice?: boolean }
  | { readonly name: 'service'; readonly serviceId: string }
  | { readonly name: 'wallet' }
  | { readonly name: 'profile' }
  | { readonly name: 'referral' }
  | { readonly name: 'trial' }
  | { readonly name: 'support' }
  | { readonly name: 'ticket-new'; readonly previousTicketId?: string }
  | { readonly name: 'ticket'; readonly ticketId: string }
  | { readonly name: 'apps' }
  | { readonly name: 'notifications' }
  | { readonly name: 'digital' }
  | { readonly name: 'digital-product'; readonly productId: string }
  | { readonly name: 'digital-orders' }
  | { readonly name: 'digital-order'; readonly orderId: string };

export type Tab = 'home' | 'store' | 'services' | 'wallet' | 'profile';

interface AppContextValue {
  readonly api: MiniAppApi;
  readonly me: MiniAppMeResponse;
  /** The digital shop in an ordinary browser, outside Telegram: the shop and nothing else. */
  readonly outside: boolean;
  readonly refreshMe: () => Promise<void>;
  readonly navigate: (route: Route) => void;
  readonly replace: (route: Route) => void;
  readonly back: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (value === null) throw new Error('useApp outside the app');
  return value;
}

type Boot =
  | { readonly state: 'loading' }
  | { readonly state: 'outside' }
  | { readonly state: 'login'; readonly botId: string; readonly failed: boolean }
  | { readonly state: 'failed'; readonly message: Parameters<typeof t>[0] }
  | { readonly state: 'ready'; readonly api: MiniAppApi; readonly me: MiniAppMeResponse };

function bootFailure(error: unknown): Parameters<typeof t>[0] {
  if (error instanceof ApiError) {
    if (error.code === 'miniapp.unavailable') return 'miniapp.unavailable';
    if (error.code.startsWith('miniapp.init_data') || error.code === 'miniapp.session_invalid') {
      return 'miniapp.reopen';
    }
    if (error.code === 'miniapp.rate_limited') return 'miniapp.rate_limited';
  }
  return 'miniapp.error';
}

/**
 * One handshake per document. A launch mints ONE session, so the exchange must not run twice
 * — React's development double effect would otherwise spend the launch on its first run and
 * be refused as a replay on its second.
 */
let handshake: Promise<{ api: MiniAppApi; me: MiniAppMeResponse }> | null = null;

function bootOnce(botId: string, initData: string) {
  handshake ??= (async () => {
    const api = new MiniAppApi(botId);
    return { api, me: await signIn(api, initData) };
  })();
  return handshake;
}

/** The web shop's handshake: a session kept for the tab, else Telegram Login's answer, else null. */
let webHandshake: Promise<{ api: MiniAppApi; me: MiniAppMeResponse } | null> | null = null;

function bootWeb(botId: string) {
  webHandshake ??= (async () => {
    const api = new MiniAppApi(botId);
    const me = () => api.get(MINIAPP_ROUTES.me, {}, miniAppMeResponseSchema);
    const login = loginFromHash(window.location.hash);
    if (login !== null) {
      // The answer is spent by the server; it must not stay in the address or the history.
      window.history.replaceState(null, '', window.location.pathname);
      await api.signInWeb(login);
      return { api, me: await me() };
    }
    if (!api.hasSession()) return null;
    try {
      return { api, me: await me() };
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'miniapp.session_invalid') throw error;
      return null;
    }
  })();
  return webHandshake;
}

const OUTSIDE = isWebShop(window.location.pathname);

/** Where the bot's own buttons open the app: one product to order, or one order to collect. */
function openedAt(): readonly Route[] {
  if (OUTSIDE) return [{ name: 'digital' }];
  const asked = new URLSearchParams(window.location.search);
  const productId = asked.get('product');
  const orderId = asked.get('order');
  return [
    { name: 'home' },
    ...(productId === null ? [] : [{ name: 'digital-product', productId } as const]),
    ...(orderId === null ? [] : [{ name: 'digital-order', orderId } as const]),
  ];
}

async function signIn(api: MiniAppApi, initData: string): Promise<MiniAppMeResponse> {
  const me = () => api.get(MINIAPP_ROUTES.me, {}, miniAppMeResponseSchema);
  if (api.hasSession()) {
    try {
      return await me();
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'miniapp.session_invalid') throw error;
    }
  }
  await api.signIn(initData);
  return me();
}

export function App() {
  const [boot, setBoot] = useState<Boot>({ state: 'loading' });
  const [initialStack] = useState(openedAt);
  const [stack, setStack] = useState(initialStack);

  useEffect(() => {
    const app = webApp();
    initializeAppearance();
    applyTheme(app);
    const botId = botIdFromLocation(window.location.pathname);
    if (OUTSIDE && botId !== null) {
      bootWeb(botId).then(
        (ready) =>
          setBoot(
            ready === null
              ? { state: 'login', botId, failed: false }
              : { state: 'ready', ...ready },
          ),
        (error: unknown) =>
          setBoot(
            error instanceof ApiError && error.status === 401
              ? { state: 'login', botId, failed: true }
              : { state: 'failed', message: bootFailure(error) },
          ),
      );
      return;
    }
    if (app === null || app.initData === '' || botId === null) {
      setBoot({ state: 'outside' });
      return;
    }
    app.ready();
    app.expand();
    app.onEvent('themeChanged', () => applyTheme(app));
    bootOnce(botId, app.initData).then(
      ({ api, me }) => setBoot({ state: 'ready', api, me }),
      (error: unknown) => setBoot({ state: 'failed', message: bootFailure(error) }),
    );
  }, []);

  const navigate = useCallback((route: Route) => setStack((current) => [...current, route]), []);
  const replace = useCallback(
    (route: Route) => setStack((current) => [...current.slice(0, -1), route]),
    [],
  );
  const back = useCallback(
    () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current)),
    [],
  );

  useEffect(() => {
    const app = webApp();
    if (app === null) return;
    if (stack.length > 1) app.BackButton.show();
    else app.BackButton.hide();
    app.BackButton.onClick(back);
    return () => app.BackButton.offClick(back);
  }, [stack.length, back]);

  // Stable for the session (it depends on the client, not on `me`), so a screen can refresh
  // on mount without the refreshed `me` re-running its effect.
  const api = boot.state === 'ready' ? boot.api : null;
  const profileRequest = useRef(0);
  const refreshMe = useCallback(async () => {
    if (api === null) return;
    // Going home and returning to the foreground can overlap. An older
    // answer must never replace a more recent balance or eligibility.
    const request = ++profileRequest.current;
    const me = await api.get(MINIAPP_ROUTES.me, {}, miniAppMeResponseSchema);
    setBoot((current) =>
      current.state === 'ready' && current.api === api && profileRequest.current === request
        ? { ...current, me }
        : current,
    );
  }, [api]);

  const context = useMemo<AppContextValue | null>(
    () =>
      boot.state === 'ready'
        ? { api: boot.api, me: boot.me, outside: OUTSIDE, refreshMe, navigate, replace, back }
        : null,
    [boot, refreshMe, navigate, replace, back],
  );

  const design = context?.me.appearance?.design ?? DEFAULT_MINIAPP_DESIGN;
  const { mode, accent, cards, dock } = design;
  useLayoutEffect(() => applyStoreAppearance({ mode, accent }), [mode, accent]);
  useLayoutEffect(() => bindMiniAppViewport(webApp()), []);

  const route = stack[stack.length - 1] ?? { name: 'home' };
  const activeTab: Tab | null =
    route.name === 'home' ||
    route.name === 'store' ||
    route.name === 'services' ||
    route.name === 'wallet' ||
    route.name === 'profile'
      ? route.name
      : route.name === 'digital' && !OUTSIDE
        ? 'store'
        : null;
  const tab = context?.me.gate === null ? activeTab : null;
  const page = context === null ? boot.state : context.me.gate === null ? route.name : 'gate';

  return (
    <div
      className="screen app-shell"
      data-route={page}
      data-dock={tab !== null}
      data-card-variant={cards}
      data-dock-variant={dock}
    >
      <div className="app-scroll" key={`${page}:${stack.length}`}>
        {boot.state === 'loading' && <Message text={t('miniapp.loading')} />}
        {boot.state === 'outside' && <Message text={t('miniapp.open_from_telegram')} />}
        {boot.state === 'login' && <WebLogin botId={boot.botId} failed={boot.failed} />}
        {boot.state === 'failed' && <Message text={t(boot.message)} />}
        {context !== null && (
          <AppContext.Provider value={context}>
            {context.me.gate !== null ? (
              <Gate gate={context.me.gate} />
            ) : (
              <>
                {OUTSIDE && stack.length > 1 && (
                  <div className="web-back">
                    <Button small onClick={back}>
                      {t('miniapp.digital_back')}
                    </Button>
                  </div>
                )}
                {tab !== null && route.name !== 'home' && <NotificationBell />}
                {route.name === 'home' && <Home refreshOnMount={stack !== initialStack} />}
                {route.name === 'store' && <Store />}
                {route.name === 'services' && <Services />}
                {route.name === 'checkout' && <Checkout orderId={route.orderId} />}
                {route.name === 'card' && <CardPay instruction={route.instruction} />}
                {route.name === 'pay' && (
                  <PayStatus paymentId={route.paymentId} openInvoice={route.openInvoice === true} />
                )}
                {route.name === 'service' && <ServiceDetail serviceId={route.serviceId} />}
                {route.name === 'wallet' && <Wallet />}
                {route.name === 'profile' && <Profile />}
                {route.name === 'referral' && <Referral />}
                {route.name === 'trial' && <Trial />}
                {route.name === 'support' && <Support />}
                {route.name === 'ticket-new' && (
                  <NewTicket
                    {...(route.previousTicketId === undefined
                      ? {}
                      : { previousTicketId: route.previousTicketId })}
                  />
                )}
                {route.name === 'ticket' && <Ticket ticketId={route.ticketId} />}
                {route.name === 'apps' && <Apps />}
                {route.name === 'notifications' && <Notifications />}
                {route.name === 'digital' && <DigitalShop />}
                {route.name === 'digital-product' && <DigitalProduct productId={route.productId} />}
                {route.name === 'digital-orders' && <DigitalOrders />}
                {route.name === 'digital-order' && <DigitalOrder orderId={route.orderId} />}
              </>
            )}
          </AppContext.Provider>
        )}
      </div>
      {tab !== null && <TabBar current={tab} onSelect={(next) => setStack([{ name: next }])} />}
    </div>
  );
}
