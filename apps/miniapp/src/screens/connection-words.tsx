import { useEffect, useState } from 'react';
import { MINIAPP_ROUTES, miniAppServiceWordsSchema } from '@nexa/contracts';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { Button, Card, Ltr, errorText } from '../ui.js';

/** Long enough to type ten words into another app, short enough not to be left on screen. */
const SHOWN_MS = 180_000;

/**
 * «کلمات اتصال»: read from the panel when the customer asks, kept only in this component and
 * taken off the screen by a tap, by leaving the page, or after three minutes.
 */
export function ConnectionWords({ serviceId }: { serviceId: string }) {
  const { api } = useApp();
  const [phrase, setPhrase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (phrase === null) return;
    const timer = window.setTimeout(() => setPhrase(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [phrase]);
  const reveal = async () => {
    setBusy(true);
    setProblem(null);
    setCopy('idle');
    try {
      const answer = await api.post(
        MINIAPP_ROUTES.serviceWords,
        { serviceId },
        miniAppServiceWordsSchema,
      );
      setPhrase(answer.phrase);
      if (answer.phrase === null)
        setProblem(
          t(answer.linkAllowed ? 'miniapp.words_unavailable_link' : 'miniapp.words_unavailable'),
        );
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const copyWords = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };
  return (
    <Card>
      <h2>{t('miniapp.words_title')}</h2>
      <p>{t('miniapp.words_intro')}</p>
      {phrase === null ? (
        <Button disabled={busy} onClick={() => void reveal()}>
          {t('miniapp.words_show')}
        </Button>
      ) : (
        <>
          <p className="secret" data-testid="connection-words">
            <Ltr>{phrase}</Ltr>
          </p>
          <p className="muted">{t('miniapp.words_hint')}</p>
          {copy === 'failed' && <p role="alert">{t('miniapp.service_copy_failed')}</p>}
          <div className="actions">
            <Button primary onClick={() => void copyWords(phrase)}>
              {copy === 'copied' ? t('miniapp.service_copied') : t('miniapp.words_copy')}
            </Button>
            <Button onClick={() => setPhrase(null)}>{t('miniapp.words_hide')}</Button>
          </div>
        </>
      )}
      {problem !== null && <p role="alert">{problem}</p>}
    </Card>
  );
}
