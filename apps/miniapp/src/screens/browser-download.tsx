import { useEffect, useState } from 'react';
import { MINIAPP_API_PREFIX, MINIAPP_ROUTES, miniAppFileGrantSchema } from '@nexa/contracts';
import { validateArchive } from '../api.js';
import { t } from '../i18n/t.js';

export function BrowserDownload({ ticket }: { ticket: string }) {
  const [pin, setPin] = useState('');
  const [status, setStatus] = useState<'ready' | 'loading' | 'failed' | 'done' | 'expired'>(
    'ready',
  );
  const [url, setUrl] = useState('');
  const [partial, setPartial] = useState('');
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
                  onChange={(event) =>
                    setPin(
                      event.target.value.replace(/[۰-۹]/gu, (c) => String(c.charCodeAt(0) - 1776)),
                    )
                  }
                />
              </label>
              <button className="btn btn-primary" disabled={!/^[0-9]{6}$/u.test(pin)}>
                {t('miniapp.service_files_download')}
              </button>
            </form>
          )}
          {status === 'loading' && <p role="status">{t('miniapp.files_loading')}</p>}
          {status === 'expired' && <p role="status">{t('miniapp.files_expired')}</p>}
          {status === 'failed' && <p role="alert">{t('miniapp.files_failed')}</p>}
          {url && (
            <a className="btn btn-primary" href={url} download="nexa-connection-files.zip">
              {t('miniapp.files_save')}
            </a>
          )}
          {url && partial && <p role="alert">{partial}</p>}
        </main>
      </div>
    </div>
  );
}
