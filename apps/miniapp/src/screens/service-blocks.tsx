import { useEffect, useRef, useState } from 'react';
import { MINIAPP_ROUTES, serviceBlocksResponseSchema } from '@nexa/contracts';
import { restrictionCategoryFa, restrictionCooldownFa, restrictionCopyFa } from '@nexa/i18n';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { Button, Card, errorText, useLoad } from '../ui.js';

export function ServiceBlocks({ serviceId }: { serviceId: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <ServiceBlocksDetails serviceId={serviceId} onBack={() => setOpen(false)} />;
  return (
    <Card>
      <Button onClick={() => setOpen(true)}>{t('miniapp.blocks_title')}</Button>
    </Card>
  );
}

type View = {
  response: ReturnType<typeof serviceBlocksResponseSchema.parse>;
  fetchedAt: number;
};

const number = new Intl.NumberFormat('fa-IR-u-nu-latn');

function ServiceBlocksDetails({ serviceId, onBack }: { serviceId: string; onBack: () => void }) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(
    async (): Promise<View> => ({
      response: await api.get(
        MINIAPP_ROUTES.serviceBlocks,
        { serviceId },
        serviceBlocksResponseSchema,
      ),
      fetchedAt: Date.now(),
    }),
    [api, serviceId],
  );
  const [latest, setLatest] = useState<View>();
  const [draft, setDraft] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const inFlight = useRef(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const save = async () => {
    if (inFlight.current || draft.size === 0) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const changes = [...draft].map(([category, blocked]) => ({ category, blocked }));
      const result = await api.put(
        MINIAPP_ROUTES.serviceBlocks,
        { serviceId },
        serviceBlocksResponseSchema,
        { changes },
      );
      if ('state' in result) setLatest({ response: result, fetchedAt: Date.now() });
      switch (result.outcome) {
        case 'CHANGED':
        case 'UNCHANGED':
          setDraft(new Map());
          setNotice(
            result.outcome === 'CHANGED'
              ? [
                  restrictionCopyFa.changed,
                  restrictionCopyFa.updated,
                  restrictionCopyFa.successReminder,
                ].join('\n\n')
              : restrictionCopyFa.unchanged,
          );
          break;
        case 'LOCKED':
        case 'RATE_LIMITED':
          setNotice(restrictionCopyFa.locked);
          break;
        case 'BUSY':
          setNotice(t('miniapp.blocks_busy'));
          break;
        case 'REFUSED':
          setNotice(restrictionCopyFa.refused);
          break;
        default:
          setNeedsRefresh(true);
          setNotice(t('miniapp.blocks_unconfirmed'));
      }
    } catch (error) {
      setNeedsRefresh(true);
      setNotice(errorText(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (loaded.state === 'loading') return <p role="status">{t('miniapp.loading')}</p>;
  if (loaded.state === 'failed') {
    return (
      <Card>
        <p role="alert">{errorText(loaded.error)}</p>
        <Button onClick={reload}>{t('miniapp.retry')}</Button>
        <Button onClick={onBack}>🔙 {restrictionCopyFa.back}</Button>
      </Card>
    );
  }
  const { response, fetchedAt } = latest ?? loaded.data;
  const refresh = () => {
    setLatest(undefined);
    setNotice(null);
    setNeedsRefresh(false);
    reload();
  };
  const elapsed = Math.max(0, Math.floor((now - fetchedAt) / 1000));
  const categories =
    'state' in response
      ? response.categories.map(({ key, name }) => {
          const inherited = response.state.inherited.includes(key);
          const cooldown = response.state.cooldown;
          const seconds = Object.hasOwn(cooldown ?? {}, key)
            ? Math.max(0, (cooldown?.[key] ?? 0) - elapsed)
            : 0;
          const actual = response.state.effective.includes(key);
          return {
            key,
            name: restrictionCategoryFa(key, name),
            inherited,
            seconds,
            personal: response.state.categories.includes(key),
            blocked: inherited || (seconds > 0 ? actual : (draft.get(key) ?? actual)),
          };
        })
      : [];
  const activeCooldowns = categories.filter(({ seconds }) => seconds > 0);
  const editableKeys = new Set(
    categories
      .filter(({ inherited, seconds }) => !inherited && seconds === 0)
      .map(({ key }) => key),
  );
  const unavailable = [...draft.keys()].some((key) => !editableKeys.has(key));
  return (
    <Card>
      <h2>{t('miniapp.blocks_title')}</h2>
      <p>{restrictionCopyFa.instructions}</p>
      <p>{restrictionCopyFa.legend}</p>
      {notice !== null && (
        <p role="status" className="restriction-notice">
          {notice}
        </p>
      )}
      {'state' in response ? (
        <>
          {categories.length === 0 && <p>{t('miniapp.blocks_none')}</p>}
          <div className="restriction-grid">
            {categories.map(({ key, name, blocked, personal, inherited, seconds }) => {
              const fixed = inherited || seconds > 0;
              return (
                <button
                  key={key}
                  className="restriction-choice"
                  data-state={fixed ? 'locked' : blocked ? 'blocked' : 'allowed'}
                  type="button"
                  aria-pressed={blocked}
                  disabled={busy || needsRefresh || fixed}
                  onClick={() =>
                    setDraft((previous) => {
                      const next = new Map(previous);
                      if (next.has(key)) next.delete(key);
                      else next.set(key, !personal);
                      return next;
                    })
                  }
                >
                  <bdi>{name}</bdi>
                  <small>
                    {blocked ? '🔴' : '🟢'}{' '}
                    {blocked ? restrictionCopyFa.blocked : restrictionCopyFa.allowed}
                    {inherited
                      ? ` · 🔐 ${restrictionCopyFa.inherited}`
                      : seconds > 0
                        ? ` · 🔒 ${restrictionCopyFa.cooldown}`
                        : ''}
                  </small>
                </button>
              );
            })}
          </div>
          {activeCooldowns.length > 0 && (
            <div>
              <p>{restrictionCopyFa.cooldownHeading}</p>
              <ul>
                {activeCooldowns.map(({ key, name, seconds }) => (
                  <li key={key}>
                    <bdi>{name}</bdi>
                    {' · '}
                    {restrictionCooldownFa(seconds).replace(/[\u06f0-\u06f9]/gu, (digit) =>
                      String(digit.charCodeAt(0) - 0x06f0),
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="restriction-actions">
            {unavailable && !needsRefresh && (
              <Button
                disabled={busy}
                onClick={() => {
                  setDraft(
                    (previous) => new Map([...previous].filter(([key]) => editableKeys.has(key))),
                  );
                  setNotice(null);
                }}
              >
                {restrictionCopyFa.discardLocked}
              </Button>
            )}
            <button
              type="button"
              className="btn restriction-save"
              disabled={busy || needsRefresh || draft.size === 0 || unavailable}
              onClick={() => void save()}
            >
              ✅ {restrictionCopyFa.save} ({number.format(draft.size)})
            </button>
            <button
              type="button"
              className="btn restriction-cancel"
              disabled={busy || draft.size === 0}
              onClick={() => {
                setDraft(new Map());
                if (!needsRefresh) setNotice(null);
              }}
            >
              ❌ {restrictionCopyFa.cancel}
            </button>
          </div>
          <p>{restrictionCopyFa.refreshSubscription}</p>
        </>
      ) : (
        <p>
          {t(response.outcome === 'BUSY' ? 'miniapp.blocks_busy' : 'miniapp.blocks_unavailable')}
        </p>
      )}
      {(needsRefresh || !('state' in response)) && (
        <Button disabled={busy || draft.size > 0} onClick={refresh}>
          {t('miniapp.blocks_refresh')}
        </Button>
      )}
      <Button
        disabled={busy}
        onClick={() => {
          if (draft.size === 0) onBack();
          else setNotice(restrictionCopyFa.backPending);
        }}
      >
        🔙 {restrictionCopyFa.back}
      </Button>
    </Card>
  );
}
