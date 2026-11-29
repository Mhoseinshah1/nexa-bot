import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchPaymentGateways } from '../api/client';
import { PaymentAppearanceCard } from './payment-appearance-card';
import { t } from '../i18n/web.fa';
import {
  PAYMENT_METHODS_PATH,
  WALLET_PAYMENT_METHOD_SLUG,
  providerOfSlug,
} from '../payment-method-routes';
import { useLinkHandler, type Route } from '../router';
import { Empty, PageHead } from '../ui/kit';
import { Icon } from '../ui/icons';
import { GatewayHealthPanel, PROVIDER_LABELS } from './gateway-health';
import { CardAccountsSection } from './payment-accounts';
import { PaymentGatewaysPage } from './payment-gateways';
import { LateCreditCard } from './late-credit-card';
import { CardSwitchLimitsCard } from './card-switch-limits-card';

/**
 * One payment method's own view, at `/payment-gateways/<slug>` (UX Batch 01, items 7 and 8).
 *
 * The list used to be one long page — every route's settings, every form at its foot, and
 * every route's health on a second tab — so opening one provider meant scrolling past the
 * others. Each provider now has a URL of its own: a deep link, a refresh and Back all land
 * on the same provider, and a clear «بازگشت» returns to the list.
 *
 * What is on it, each gated by the key the server charges for it, passed separately:
 * - the route's settings, actions and the forms those open (`payments.gateways.view` reads,
 *   `payments.gateways.edit` writes);
 * - for card-to-card only, the cards customers are told to pay into
 *   (`payments.accounts.view` reads, `payments.accounts.edit` writes) — the screen that was
 *   «حساب‌های دریافت», moved here with its API, permissions and semantics unchanged;
 * - the route's recorded health (`payments.gateways.view`, the key the health report
 *   charges), from the same report the list's health tab reads.
 */
export function PaymentMethodPage({
  route,
  slug,
  mayViewGateways,
  mayEditGateways,
  mayViewCards,
  mayEditCards,
  maySettingsView,
  maySettingsEdit,
}: {
  route: Route;
  slug: string;
  mayViewGateways: boolean;
  mayEditGateways: boolean;
  mayViewCards: boolean;
  mayEditCards: boolean;
  /** R5A item 4: the late-credit switch is a registry setting, charged on the settings keys. */
  maySettingsView: boolean;
  maySettingsEdit: boolean;
}) {
  const onLink = useLinkHandler();
  /*
   * A request counter, not an open/closed flag: each press asks the cards section to open
   * its new-card form through its own path, which also closes a card being edited.
   */
  const [addCardRequest, setAddCardRequest] = useState(0);
  const [cardsBusy, setCardsBusy] = useState(false);
  const provider = providerOfSlug(slug);
  const gateways = useQuery({
    queryKey: ['payment-gateways'],
    queryFn: () => fetchPaymentGateways(),
    enabled: mayViewGateways && maySettingsView && provider !== null,
  });

  const back = (
    <a className="btn" href={PAYMENT_METHODS_PATH} onClick={onLink}>
      <Icon name="chevronRight" />
      {t('web.payment_method_back')}
    </a>
  );

  if (slug === WALLET_PAYMENT_METHOD_SLUG) {
    const name = t('web.payment_method_wallet');
    return (
      <>
        <PageHead title={name} actions={back} />
        {maySettingsView ? (
          <PaymentAppearanceCard method="WALLET" name={name} mayEdit={maySettingsEdit} />
        ) : (
          <Empty title={t('web.payment_method_missing')} />
        )}
      </>
    );
  }

  if (provider === null) {
    return (
      <>
        <PageHead title={t('web.payment_method_unknown')} actions={back} />
        <Empty title={t('web.payment_method_missing')} />
      </>
    );
  }

  const cards = provider === 'MANUAL_TRANSFER' && (mayViewCards || mayEditCards);
  /*
   * The route's own section is drawn whenever the reader may see the route, and ALSO when
   * they may see nothing here at all — so a reader with neither key gets the ordinary
   * refusal rather than an empty page.
   */
  /*
   * R5C-1: the card-switch limits are registry settings, charged on `settings.view`/`edit`,
   * not on the cards' keys — a settings-only administrator reaches them here too.
   */
  const limits = provider === 'MANUAL_TRANSFER' && maySettingsView;
  const routeSection = mayViewGateways || !(cards || limits || maySettingsView);

  return (
    <>
      <PageHead title={t(PROVIDER_LABELS[provider])} actions={back} />
      {routeSection && (
        <PaymentGatewaysPage
          provider={provider}
          denied={!mayViewGateways}
          mayEdit={mayEditGateways}
          {...(cards && mayEditCards
            ? {
                extraActions: (
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={cardsBusy}
                    onClick={() => setAddCardRequest((count) => count + 1)}
                  >
                    <Icon name="plus" />
                    {t('web.payment_account_add')}
                  </button>
                ),
              }
            : {})}
        />
      )}
      {maySettingsView && (
        <PaymentAppearanceCard
          method={provider}
          name={
            gateways.data?.gateways.find((gateway) => gateway.provider === provider)?.displayName ??
            t(PROVIDER_LABELS[provider])
          }
          mayEdit={maySettingsEdit}
        />
      )}
      {mayViewGateways && (
        <LateCreditCard
          provider={provider}
          maySettingsView={maySettingsView}
          maySettingsEdit={maySettingsEdit}
        />
      )}
      {provider === 'MANUAL_TRANSFER' && (
        <CardSwitchLimitsCard
          provider={provider}
          maySettingsView={maySettingsView}
          maySettingsEdit={maySettingsEdit}
        />
      )}
      {cards && (
        <CardAccountsSection
          denied={!mayViewCards}
          mayEdit={mayEditCards}
          addRequest={addCardRequest}
          onBusyChange={setCardsBusy}
        />
      )}
      {mayViewGateways && <GatewayHealthPanel route={route} denied={false} provider={provider} />}
    </>
  );
}
