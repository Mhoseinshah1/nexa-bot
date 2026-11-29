import { useEffect, useState } from 'react';
import { MINIAPP_ROUTES, serviceBlocksResponseSchema } from '@nexa/contracts';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { Button, Card, errorText, useLoad } from '../ui.js';

export function ServiceBlocks({ serviceId }: { serviceId: string }) {
  const { api } = useApp();
  const [open, setOpen] = useState(false);
  const { loaded, reload } = useLoad(
    async () => ({
      response: await api.get(
        MINIAPP_ROUTES.serviceBlocks,
        { serviceId },
        serviceBlocksResponseSchema,
      ),
      fetchedAt: Date.now(),
    }),
    [api, serviceId],
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [open]);

  const change = async (category: string, blocked: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.put(
        MINIAPP_ROUTES.serviceBlocks,
        { serviceId },
        serviceBlocksResponseSchema,
        { category, blocked },
      );
      if (result.outcome === 'CHANGED') setNotice(t('miniapp.blocks_changed'));
      else if (!('state' in result)) setNotice(t('miniapp.blocks_unconfirmed'));
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      reload();
      setBusy(false);
    }
  };

  if (loaded.state === 'loading') return <p role="status">{t('miniapp.loading')}</p>;
  if (loaded.state === 'failed')
    return (
      <Card>
        <p role="alert">{errorText(loaded.error)}</p>
        <Button onClick={reload}>{t('miniapp.retry')}</Button>
      </Card>
    );
  const { response, fetchedAt } = loaded.data;
  if (response.outcome === 'UNAVAILABLE') return null;
  return (
    <Card>
      {!open ? (
        <Button onClick={() => setOpen(true)}>{t('miniapp.blocks_title')}</Button>
      ) : (
        <>
          <h2>{t('miniapp.blocks_title')}</h2>
          {notice !== null && <p role="status">{notice}</p>}
          {'state' in response ? (
            <>
              {response.categories.length === 0 && <p>{t('miniapp.blocks_none')}</p>}
              {response.categories.map(({ key, name }) => {
                const inherited = response.state.inherited.includes(key);
                const blocked = response.state.categories.includes(key);
                const effective = response.state.effective.includes(key);
                const cooldown = response.state.cooldown;
                const seconds = Math.max(
                  0,
                  (Object.hasOwn(cooldown ?? {}, key) ? (cooldown?.[key] ?? 0) : 0) -
                    Math.max(0, Math.floor((now - fetchedAt) / 1000)),
                );
                return (
                  <div key={key} className="method">
                    <span>
                      <bdi>{name}</bdi>{' '}
                      {t(
                        inherited
                          ? 'miniapp.blocks_inherited'
                          : effective
                            ? 'miniapp.blocks_denied'
                            : 'miniapp.blocks_allowed',
                      )}
                      {seconds > 0 && (
                        <small>
                          {t('miniapp.blocks_wait', {
                            seconds: new Intl.NumberFormat('fa-IR').format(seconds),
                          })}
                        </small>
                      )}
                    </span>
                    {!inherited && (
                      <Button
                        disabled={busy || seconds > 0}
                        onClick={() => void change(key, !blocked)}
                      >
                        {t(blocked ? 'miniapp.blocks_enable' : 'miniapp.blocks_disable')}
                      </Button>
                    )}
                  </div>
                );
              })}
            </>
          ) : (
            <p>{t('miniapp.blocks_unavailable')}</p>
          )}
          <Button disabled={busy} onClick={reload}>
            {t('miniapp.blocks_refresh')}
          </Button>
        </>
      )}
    </Card>
  );
}
