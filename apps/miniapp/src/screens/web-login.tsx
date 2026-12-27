import { useState } from 'react';
import { DIGITAL_SHOP_ROUTES, digitalShopWebLoginSchema } from '@nexa/contracts';
import { MiniAppApi } from '../api.js';
import { t } from '../i18n/t.js';
import { Button, Message, errorText } from '../ui.js';

/** The web shop's door: the visitor signs in on Telegram's own page and comes back here. */
export function WebLogin({ botId, failed }: { botId: string; failed: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    failed ? t('miniapp.digital_login_failed') : null,
  );
  const go = () => {
    setBusy(true);
    new MiniAppApi(botId)
      .get(DIGITAL_SHOP_ROUTES.webLogin, { botInstanceId: botId }, digitalShopWebLoginSchema)
      .then(
        ({ url }) => window.location.assign(url),
        (failure: unknown) => {
          setBusy(false);
          setError(errorText(failure));
        },
      );
  };
  return (
    <Message
      text={t('miniapp.digital_login_lead')}
      action={
        <>
          <Button primary disabled={busy} onClick={go}>
            {t('miniapp.digital_login')}
          </Button>
          {error !== null && <p className="error">{error}</p>}
        </>
      }
    />
  );
}
