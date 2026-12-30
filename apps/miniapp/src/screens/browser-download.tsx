import { useEffect, useLayoutEffect, useState } from 'react';
import {
  MINIAPP_API_PREFIX,
  MINIAPP_ROUTES,
  miniAppErrorSchema,
  miniAppFileGrantSchema,
} from '@nexa/contracts';
import { validateArchive } from '../api.js';
import { asciiDigits } from '../format.js';
import { t } from '../i18n/t.js';

export function BrowserDownload({ ticket }: { ticket: string }) {
  const [pin, setPin] = useState('');
  const [status, setStatus] = useState<'ready' | 'loading' | 'failed' | 'done' | 'expired'>(
    'ready',
  );
  const [url, setUrl] = useState('');
  const [partial, setPartial] = useState('');
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  // The standalone download page has no Telegram SDK or Mini App preferences.
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const root = document.documentElement;
    const previous = root.dataset['theme'];
    const light = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      root.dataset['theme'] = light.matches ? 'light' : 'dark';
    };
    apply();
    light.addEventListener?.('change', apply);
    return () => {
      light.removeEventListener?.('change', apply);
      if (previous === undefined) delete root.dataset['theme'];
      else root.dataset['theme'] = previous;
    };
  }, []);

  useEffect(() => {
    if (!url) return;
    const timer = window.setTimeout(() => {
      setUrl('');
      setStatus('expired');
    }, 90_000);
    return () => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    };
  }, [url]);
  const save = () => {
    // This browser page may save only its own validated ZIP, never follow a supplied URL.
    const link = document.createElement('a');
    if (!url.startsWith('blob:') || !('download' in link)) {
      setStatus('failed');
      setUrl('');
      return;
    }
    link.download = 'nexa-connection-files.zip';
    link.href = url;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  };
  const receive = async () => {
    setStatus('loading');
    setPin('');
    const controller = new AbortController();
    const deadline = window.setTimeout(() => controller.abort(), 45_000);
    try {
      const result = await fetch(MINIAPP_API_PREFIX + MINIAPP_ROUTES.serviceFilesRedeem, {
        method: 'POST',
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(miniAppFileGrantSchema.parse({ token: ticket, secret: pin })),
      });
      if (result.status === 429) {
        const parsed = miniAppErrorSchema.safeParse(await result.json());
        const seconds = parsed.success ? parsed.data.error.details?.['retryAfterSeconds'] : null;
        if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0)
          setRetryAfter(seconds);
      }
      if (!result.ok) throw new Error('Unavailable');
      const archive = await result.blob();
      await validateArchive(archive);
      const failed = Number(result.headers.get('X-Files-Failed'));
      if (failed > 0)
        setPartial(
          t('miniapp.files_partial', {
            failed,
            count: Number(result.headers.get('X-Files-Count')),
          }),
        );
      setUrl(URL.createObjectURL(archive));
      setStatus('done');
    } catch {
      setStatus('failed');
    } finally {
      window.clearTimeout(deadline);
    }
  };
  return (
    <div className="screen app-shell">
      <div className="app-scroll">
        <main className="page">
          <h1>{t('miniapp.service_files')}</h1>
          {status === 'ready' && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void receive();
              }}
            >
              <label className="field">
                {t('miniapp.files_pin_prompt')}
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(event) => setPin(asciiDigits(event.target.value))}
                />
              </label>
              <button className="btn btn-primary" disabled={!/^[0-9]{6}$/u.test(pin)}>
                {t('miniapp.service_files_download')}
              </button>
            </form>
          )}
          {status === 'loading' && <p role="status">{t('miniapp.files_loading')}</p>}
          {status === 'expired' && <p role="status">{t('miniapp.files_expired')}</p>}
          {status === 'failed' && (
            <p role="alert">
              {retryAfter === null
                ? t('miniapp.files_failed')
                : t('miniapp.files_browser_wait', { seconds: retryAfter })}
            </p>
          )}
          {url && (
            <button type="button" className="btn btn-primary" onClick={save}>
              {t('miniapp.files_save')}
            </button>
          )}
          {url && partial && <p role="alert">{partial}</p>}
        </main>
      </div>
    </div>
  );
}
