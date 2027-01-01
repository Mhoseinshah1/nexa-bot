import { useEffect, useState, type ComponentType } from 'react';
import { t } from './i18n/web.fa';
import { allowPrefetch } from './nav-prefetch';
import { prepareCode, usedCode } from './performance';
import { leaveGuarded } from './router';

function LoadFailure() {
  // A stale deployment must never cause a reload loop or discard another open form.
  return (
    <section className="card" role="alert">
      <p>{t('web.load_version')}</p>
      <button
        className="btn"
        type="button"
        onClick={() => {
          if (!leaveGuarded()) window.location.reload();
        }}
      >
        {t('web.load_again')}
      </button>
    </section>
  );
}

/** A boundary per page, so the shell and any other open forms stay mounted.
 * Catch the import only. Errors thrown by the component are still real errors. */
export function deferredPage<P extends object>(
  name: string,
  load: () => Promise<ComponentType<P>>,
) {
  let pending: Promise<ComponentType<P>> | undefined;
  let loaded: ComponentType<P> | undefined;
  const start = () => (pending ??= load().then((component) => (loaded = component)));
  function DeferredPage(props: P) {
    const [Page, setPage] = useState(() => loaded);
    useEffect(() => {
      usedCode(DeferredPage);
      if (Page) return undefined;
      let active = true;
      void start().then(
        (component) => {
          if (active) setPage(() => component);
        },
        () => {
          if (active) setPage(() => LoadFailure);
        },
      );
      return () => {
        active = false;
      };
    }, [Page]);
    if (Page) return <Page {...props} />;
    return (
      <div className="route-loading" role="status" aria-busy="true">
        {t('web.loading')}
      </div>
    );
  }
  DeferredPage.displayName = name;
  DeferredPage.preload = () => {
    if (!pending && allowPrefetch()) {
      const finish = prepareCode(DeferredPage);
      void start().then(finish, () => {
        pending = undefined;
        finish?.();
      });
    }
  };
  return DeferredPage;
}
