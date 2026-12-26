import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { digitalInventoryRevealSchema } from '@nexa/contracts';
import type { MiniAppApi } from '../api.js';
import { t } from '../i18n/t.js';
import { Button, Card, Ltr, Row } from '../ui.js';

type RevealTarget = ReturnType<typeof digitalInventoryRevealSchema.parse>;

type View =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'revealed'; code: string };

/**
 * An order-detail screen may mount this only for an allocation identified by
 * its authenticated customer projection. The reveal endpoint verifies entitlement.
 */
export function DigitalOrderReveal({ api, ...target }: RevealTarget & { api: MiniAppApi }) {
  const context = useSyncExternalStore(api.subscribeSession, api.getSessionContext);
  const valid = digitalInventoryRevealSchema.safeParse(target);
  if (context === null || !valid.success) return null;
  return (
    <RevealCard
      key={`${context}/${target.orderId}/${target.allocationId}`}
      api={api}
      context={context}
      target={valid.data}
    />
  );
}

function RevealCard({
  api,
  context,
  target,
}: {
  api: MiniAppApi;
  context: number;
  target: RevealTarget;
}) {
  const [view, setView] = useState<View>({ kind: 'closed' });
  const sequence = useRef(0);
  const pending = useRef(false);

  useEffect(() => {
    const hide = () => {
      if (!document.hidden) return;
      sequence.current += 1;
      pending.current = false;
      setView({ kind: 'closed' });
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      sequence.current += 1;
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);

  useEffect(() => {
    if (view.kind !== 'revealed') return;
    const timeout = window.setTimeout(() => setView({ kind: 'closed' }), 30_000);
    return () => window.clearTimeout(timeout);
  }, [view.kind]);

  async function reveal() {
    if (pending.current || document.hidden || api.getSessionContext() !== context) return;
    pending.current = true;
    const attempt = ++sequence.current;
    setView({ kind: 'loading' });
    try {
      const { code } = await api.revealDigitalInventory(target);
      if (attempt === sequence.current && api.getSessionContext() === context && !document.hidden) {
        setView({ kind: 'revealed', code });
      }
    } catch {
      if (attempt === sequence.current) setView({ kind: 'failed' });
    } finally {
      if (attempt === sequence.current) pending.current = false;
    }
  }

  return (
    <Card>
      {view.kind === 'revealed' ? (
        <>
          <Row label={t('miniapp.digital_delivery_value')} value={<Ltr>{view.code}</Ltr>} />
          <Button onClick={() => setView({ kind: 'closed' })}>
            {t('miniapp.digital_delivery_hide')}
          </Button>
        </>
      ) : (
        <>
          {view.kind === 'loading' && <p role="status">{t('miniapp.loading')}</p>}
          {view.kind === 'failed' && (
            <p role="alert">{t('miniapp.digital_delivery_unavailable')}</p>
          )}
          <Button disabled={view.kind === 'loading'} onClick={() => void reveal()}>
            {t('miniapp.digital_delivery_reveal')}
          </Button>
        </>
      )}
    </Card>
  );
}
