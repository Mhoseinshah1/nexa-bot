import { useCallback, useState } from 'react';
import {
  MINIAPP_ROUTES,
  SERVICE_SEARCH_MAX_LENGTH,
  miniAppServicesResponseSchema,
  type MiniAppServiceSummary,
} from '@nexa/contracts';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { Button, Loading, appendPage, errorText, useLoad, useReloadWhenVisible } from '../ui.js';
import { ServiceCard } from './service-card.js';
import '../styles/approved-services.css';

/**
 * The services list: the customer's services, the server's pages in the server's order.
 * «بیشتر» adds the next page under the ones already shown (R12 F3 item 5), and an empty list
 * leads to the store instead of ending on a sentence.
 */
export function Services() {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const term = text.trim();
  return (
    <main className="page approved-services">
      <h1 className="title">{t('miniapp.services_title')}</h1>
      <form
        className="glass service-search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(term);
        }}
      >
        <label className="field">
          {t('miniapp.services_search_label')}
          <input
            type="search"
            dir="auto"
            value={text}
            autoComplete="off"
            maxLength={SERVICE_SEARCH_MAX_LENGTH * 2}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="actions">
          <Button
            type="submit"
            primary
            small
            disabled={term === '' || [...term].length > SERVICE_SEARCH_MAX_LENGTH}
          >
            {t('miniapp.services_search')}
          </Button>
          {query !== '' && (
            <Button
              small
              onClick={() => {
                setText('');
                setQuery('');
              }}
            >
              {t('miniapp.services_search_clear')}
            </Button>
          )}
        </div>
      </form>
      <ServicePages key={query} query={query} />
    </main>
  );
}

function ServicePages({ query }: { query: string }) {
  const { api, navigate } = useApp();
  const [page, setPage] = useState(0);
  // What the pages before `page` showed; this page's rows are appended once they arrive.
  const [earlier, setEarlier] = useState<readonly ServiceRow[]>([]);
  const { loaded, reload } = useLoad(
    () =>
      query === ''
        ? api.get(
            MINIAPP_ROUTES.services,
            {},
            miniAppServicesResponseSchema,
            `page=${String(page)}`,
          )
        : api.post(MINIAPP_ROUTES.servicesSearch, {}, miniAppServicesResponseSchema, {
            page,
            query,
          }),
    [api, page, query],
  );
  const refresh = useCallback(() => {
    setEarlier([]);
    setPage(0);
    reload();
  }, [reload]);
  useReloadWhenVisible(refresh);
  const now = new Date();
  const ready = loaded.state === 'ready' ? loaded.data : null;
  const shown = appendPage(earlier, ready?.items ?? []);
  // Only from the page that was asked for: while the next one loads, the previous result is
  // still on screen, and advancing from it again would skip a page (Codex, #362).
  const more = ready !== null && ready.page === page && ready.page + 1 < ready.pages;
  return (
    <>
      {shown.length === 0 ? (
        <Loading loaded={loaded} reload={reload}>
          {() => (
            <>
              <p className="muted">
                {t(query === '' ? 'miniapp.home_no_services' : 'miniapp.services_search_empty')}
              </p>
              {query === '' && (
                <Button primary onClick={() => navigate({ name: 'store' })}>
                  {t('miniapp.home_buy')}
                </Button>
              )}
            </>
          )}
        </Loading>
      ) : (
        <>
          <div className="service-grid">
            {shown.map((service) => (
              <ServiceCard
                key={service.id}
                service={service}
                now={now}
                tank
                onOpen={() => navigate({ name: 'service', serviceId: service.id })}
              />
            ))}
          </div>
          {loaded.state === 'failed' && (
            <>
              <p className="error">{errorText(loaded.error)}</p>
              <Button onClick={reload}>{t('miniapp.retry')}</Button>
            </>
          )}
          {more && (
            <Button
              onClick={() => {
                setEarlier(shown);
                setPage(ready.page + 1);
              }}
            >
              {t('miniapp.store_more')}
            </Button>
          )}
        </>
      )}
    </>
  );
}

type ServiceRow = MiniAppServiceSummary;
