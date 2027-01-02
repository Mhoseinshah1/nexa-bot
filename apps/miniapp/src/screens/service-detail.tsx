import globe from '../assets/vpn-globe.webp';
import { DesignImage } from './design-image.js';
import { ApiError, newKey } from '../api.js';
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import {
  MINIAPP_ROUTES,
  SERVICE_NOTE_MAX_LENGTH,
  miniAppFilesSentSchema,
  miniAppFileGrantSchema,
  miniAppAutoRenewSchema,
  miniAppOrderSchema,
  miniAppServiceDetailSchema,
  miniAppServiceOfferSchema,
  RENEWAL_BROWSE_MAX_PAGE,
  miniAppServiceNoteResponseSchema,
  supportAiStartPayload,
  type MiniAppAutoRenew,
  type MiniAppServiceAction,
  type MiniAppServiceDetail,
  type MiniAppServiceOffer,
  addonQuantityAllowed,
  parseAddonQuantity,
  type CustomAddonRange,
} from '@nexa/contracts';
import { useApp } from '../app.js';
import { t } from '../i18n/t.js';
import { dateTime, money, relativePast, traffic } from '../format.js';
import { openTelegram, openExternal, webApp } from '../telegram.js';
import {
  Button,
  Card,
  Loading,
  Ltr,
  PersonalPrice,
  errorText,
  useLoad,
  useReloadWhenVisible,
} from '../ui.js';
import { ConnectionWords } from './connection-words.js';
import { ServiceBlocks } from './service-blocks.js';
import { ServiceCard } from './service-card.js';
import { ResellerSavings } from './reseller-savings.js';
import { QrSheet } from './qr-sheet.js';
import { LocationSheet } from './location-sheet.js';
import { UsageChart } from './usage-chart.js';
import '../styles/approved-services.css';

/**
 * جزئیات سرویس: the same facts the bot's service card shows — usage with the moment it was
 * read, expiry, the device limit, the location label — the subscription link (copy, QR),
 * and the renew / extra traffic / extra time the server offers now, each quoted into a
 * DRAFT and paid through the same checkout as a purchase.
 *
 * The usage chart (R11 B2, behind `service_usage_chart`) draws the used volume over 7 or 30
 * days from stored snapshots. Not drawn: a connected-device count (only the stored usage and
 * the device LIMIT exist), «افزودن خودکار به برنامه» (client apps carry no import
 * link), and «حذف سرویس» (a customer can suspend or resume, never delete). Suspend, rotate,
 * transfer and refund request arrive with their screens. On a files-only panel, the
 * connection files are received in the bot. The QR and location change are sheets over this
 * page, and the connection guide and support are links.
 */
export function ServiceDetail({ serviceId }: { serviceId: string }) {
  const { api } = useApp();
  const { loaded, reload } = useLoad(
    () => api.get(MINIAPP_ROUTES.service, { serviceId }, miniAppServiceDetailSchema),
    [api, serviceId],
    true,
  );
  useReloadWhenVisible(reload);
  return (
    <main className="page approved-service-detail">
      <Loading loaded={loaded} reload={reload}>
        {(service) => (
          <Detail
            key={JSON.stringify([
              service.id,
              service.subscriptionUrl,
              service.connectionFiles,
              service.connectionFilesDownload,
              service.connectionWords,
              service.qr,
              service.qrKinds,
              service.working,
            ])}
            service={service}
            onChanged={reload}
          />
        )}
      </Loading>
    </main>
  );
}

function Detail({
  service,
  onChanged,
}: {
  service: MiniAppServiceDetail;
  /** Re-reads the service: a location change was accepted, so the remaining count moved. */
  onChanged: () => void;
}) {
  const {
    api,
    navigate,
    me: { botLink },
  } = useApp();
  const subscriptionUrl = service.connectionFiles === undefined ? service.subscriptionUrl : null;
  const serviceBotLink =
    service.connectionFiles === 'TELEGRAM' && botLink !== null
      ? `${botLink}?start=${supportAiStartPayload('service', service.id)}`
      : null;
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };
  const [sheet, setSheet] = useState<'qr' | 'location' | null>(null);
  const [action, setAction] = useState<MiniAppServiceAction | null>(null);
  const [grant, setGrant] = useState<{ secret: string; token: string } | null>(null);
  const external =
    webApp() !== null ||
    /iPhone|iPad|iPod|Android/iu.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  useEffect(() => {
    if (!grant) return;
    const timer = window.setTimeout(() => setGrant(null), 90_000);
    return () => window.clearTimeout(timer);
  }, [grant]);
  const sendKey = useRef<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<
    'idle' | 'sending' | 'sent' | 'uncertain' | 'PARTIAL' | 'UNAVAILABLE'
  >('idle');
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [partial, setPartial] = useState<string | null>(null);
  const report = (response: Response) => {
    const failed = Number(response.headers.get('X-Files-Failed'));
    const count = Number(response.headers.get('X-Files-Count'));
    setPartial(failed > 0 ? t('miniapp.files_partial', { count, failed }) : null);
  };
  const [until, setUntil] = useState(0);
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (!until) return;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) setUntil(0);
    };
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [until]);
  const blocked = downloading || delivery === 'sending' || remaining > 0;
  const fileError = (failure: unknown) => {
    const seconds = failure instanceof ApiError ? failure.details['retryAfterSeconds'] : null;
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
      setUntil(Date.now() + seconds * 1000);
      setRemaining(Math.ceil(seconds));
      return null;
    }
    return errorText(failure);
  };
  const sendFiles = async () => {
    sendKey.current ??= newKey();
    setDelivery('sending');
    setDownloadError(null);
    try {
      const result = await api.post(
        MINIAPP_ROUTES.serviceFilesSend,
        { serviceId: service.id },
        miniAppFilesSentSchema,
        {},
        sendKey.current,
      );
      setDelivery(result.delivered ? 'sent' : (result.issue ?? 'uncertain'));
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'miniapp.rate_limited') {
        sendKey.current = null;
        setDelivery('idle');
        setDownloadError(fileError(failure));
        return;
      }
      setDelivery('uncertain');
    }
  };
  const [files, setFiles] = useState<File[]>([]);
  const loadFiles = async () => {
    setDownloadError(null);
    setDownloading(true);
    try {
      setFiles([]);
      setPartial(null);
      setFiles(await api.connectionFiles(service.id, report));
    } catch (failure) {
      setDownloadError(fileError(failure));
    } finally {
      setDownloading(false);
    }
  };
  const saveFile = async (file: File) => {
    setDownloadError(null);
    setDownloading(true);
    try {
      if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      if (
        external ||
        typeof URL.createObjectURL !== 'function' ||
        !('download' in document.createElement('a'))
      ) {
        setDownloadError(t('miniapp.service_files_unsupported'));
        return;
      }
      saveUrl(URL.createObjectURL(file), file.name);
    } catch (error) {
      if (!(error && typeof error === 'object' && 'name' in error && error.name === 'AbortError'))
        setDownloadError(t('miniapp.service_files_unsupported'));
    } finally {
      setDownloading(false);
    }
  };
  const saveUrl = (url: string, name: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  const downloadFiles = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      if (external) {
        setGrant(null);
        setGrant(
          await api.post(
            MINIAPP_ROUTES.serviceFilesGrant,
            { serviceId: service.id },
            miniAppFileGrantSchema,
          ),
        );
        return;
      }
      if (
        !('download' in document.createElement('a')) ||
        typeof URL.createObjectURL !== 'function'
      ) {
        setDownloadError(t('miniapp.service_files_unsupported'));
        return;
      }
      setPartial(null);
      const url = await api.blob(MINIAPP_ROUTES.serviceFilesZip, { serviceId: service.id }, report);
      if (!live.current) {
        URL.revokeObjectURL(url);
        return;
      }
      saveUrl(url, 'nexa-connection-files.zip');
    } catch (failure) {
      setDownloadError(fileError(failure));
    } finally {
      setDownloading(false);
    }
  };
  const left =
    BigInt(service.trafficLimitBytes) > 0n
      ? BigInt(service.trafficLimitBytes) - BigInt(service.trafficUsedBytes)
      : null;
  return (
    <div className="approved-service-content">
      {service.customerNote !== undefined && (
        <NoteEditor serviceId={service.id} note={service.customerNote} onChanged={onChanged} />
      )}
      <ServiceCard service={service} now={new Date()} />
      <Card>
        {left !== null && left >= 0n && <p>{t('miniapp.service_left', { left: traffic(left) })}</p>}
        <p className="muted">
          {service.usageSyncedAt === null
            ? t('miniapp.service_not_synced')
            : t('miniapp.service_synced', { at: dateTime(service.usageSyncedAt) })}
        </p>
        <p>
          {t('miniapp.service_last_connection')}{' '}
          {service.lastConnection?.kind === 'AT' ? (
            <time dateTime={service.lastConnection.at}>
              {relativePast(service.lastConnection.at)} ({dateTime(service.lastConnection.at)})
            </time>
          ) : service.lastConnection?.kind === 'NEVER' ? (
            t('miniapp.service_last_connection_never')
          ) : (
            t('miniapp.service_last_connection_unavailable')
          )}
        </p>
      </Card>
      {(service.connectionFiles !== undefined || service.connectionFilesDownload === true) && (
        <Card>
          <h2>{t('miniapp.service_files')}</h2>
          <p>
            {t(
              service.connectionFilesDownload === true
                ? 'miniapp.service_files_download_hint'
                : service.connectionFiles === 'UNAVAILABLE'
                  ? 'miniapp.service_files_unavailable'
                  : serviceBotLink === null
                    ? 'miniapp.service_files_manual'
                    : 'miniapp.service_files_in_bot',
            )}
          </p>
          <div className="actions">
            {service.connectionFilesDownload === true && (
              <Button primary disabled={blocked} onClick={() => void downloadFiles()}>
                {t('miniapp.service_files_download')}
              </Button>
            )}
            {grant && (
              <>
                <p role="status">{t('miniapp.files_pin', { pin: grant.secret })}</p>
                <Button
                  onClick={() => {
                    try {
                      openExternal(
                        new URL(
                          '/miniapp/connection-download#' + grant.token,
                          window.location.origin,
                        ).href,
                      );
                    } catch {
                      setDownloadError(t('miniapp.service_files_unsupported'));
                    }
                  }}
                >
                  {t('miniapp.files_browser')}
                </Button>
              </>
            )}
            {service.connectionFilesDownload === true && (
              <Button disabled={blocked} onClick={() => void loadFiles()}>
                {t(files.length ? 'miniapp.files_refresh' : 'miniapp.service_files_single')}
              </Button>
            )}
            {service.connectionFilesDownload === true &&
              files.map((file) => (
                <Button disabled={downloading} key={file.name} onClick={() => void saveFile(file)}>
                  <Ltr>{file.name}</Ltr>
                </Button>
              ))}
            {service.connectionFilesDownload === true &&
              delivery !== 'sent' &&
              delivery !== 'PARTIAL' &&
              delivery !== 'UNAVAILABLE' && (
                <Button disabled={blocked} onClick={() => void sendFiles()}>
                  {t('miniapp.service_files_send')}
                </Button>
              )}
            {['uncertain', 'PARTIAL'].includes(delivery) && botLink !== null && (
              <Button onClick={() => openTelegram(botLink)}>
                {t('miniapp.service_files_open_bot')}
              </Button>
            )}
            {delivery === 'sent' && botLink !== null && (
              <Button onClick={() => openTelegram(botLink)}>
                {t('miniapp.service_files_bot')}
              </Button>
            )}
            {delivery === 'idle' && serviceBotLink !== null && !service.connectionFilesDownload && (
              <Button onClick={() => openTelegram(serviceBotLink)}>
                {t('miniapp.service_files_open_bot')}
              </Button>
            )}
          </div>
          {(downloading || delivery === 'sending') && (
            <p role="status">{t('miniapp.files_loading')}</p>
          )}
          {delivery === 'sent' && <p role="status">{t('miniapp.service_files_sent')}</p>}
          {delivery === 'PARTIAL' && <p role="alert">{t('miniapp.files_send_partial')}</p>}
          {delivery === 'UNAVAILABLE' && (
            <p role="alert">{t('miniapp.service_files_unavailable')}</p>
          )}
          {delivery === 'uncertain' && <p role="alert">{t('miniapp.service_files_check_bot')}</p>}
          {remaining > 0 && (
            <p role="status">{t('miniapp.service_files_wait', { seconds: remaining })}</p>
          )}
          {partial && <p role="alert">{partial}</p>}
          {downloadError !== null && <p className="error">{downloadError}</p>}
        </Card>
      )}
      {subscriptionUrl !== null && (
        <Card>
          <h2>{t('miniapp.service_link')}</h2>
          <p className="secret">
            <Ltr>{subscriptionUrl}</Ltr>
          </p>
          {copy === 'failed' && <p role="alert">{t('miniapp.service_copy_failed')}</p>}
          <Button onClick={() => void copyLink(subscriptionUrl)}>
            {copy === 'copied' ? t('miniapp.service_copied') : t('miniapp.service_copy_link')}
          </Button>
          {service.qr && (
            <Button onClick={() => setSheet('qr')}>{t('miniapp.service_show_qr')}</Button>
          )}
        </Card>
      )}
      {service.connectionWords === true && <ConnectionWords serviceId={service.id} />}
      {service.working && <p className="muted">{t('miniapp.service_working')}</p>}
      {service.actions.length > 0 && (
        <Card>
          <h2>{t('miniapp.service_actions')}</h2>
          <div className="actions">
            {service.actions.map((kind) => (
              <Button key={kind} primary={kind === action} onClick={() => setAction(kind)}>
                {t(`miniapp.service_action_${kind}`)}
              </Button>
            ))}
          </div>
          {action !== null && <Offer key={action} serviceId={service.id} kind={action} />}
        </Card>
      )}
      {(service.autoRenew.offered || service.autoRenew.enabled) && (
        <AutoRenew serviceId={service.id} initial={service.autoRenew} />
      )}
      <Card>
        {service.locationRemaining !== null && (
          <p className="muted">
            {t('miniapp.location_remaining', {
              remaining: service.locationRemaining.remaining,
              max: service.locationRemaining.max,
            })}
          </p>
        )}
        <div className="actions">
          {service.canChangeLocation && (
            <Button onClick={() => setSheet('location')}>{t('miniapp.location_open')}</Button>
          )}
          <Button onClick={() => navigate({ name: 'apps' })}>{t('miniapp.service_guide')}</Button>
          <Button onClick={() => navigate({ name: 'support' })}>
            {t('miniapp.service_support')}
          </Button>
        </div>
      </Card>
      {service.usageChart && <UsageChart serviceId={service.id} />}
      {service.blockManagement === true && (
        <ServiceBlocks key={service.id} serviceId={service.id} />
      )}
      {sheet === 'qr' && service.qr && subscriptionUrl !== null && (
        <QrSheet
          serviceId={service.id}
          link={subscriptionUrl}
          kinds={service.qrKinds}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'location' && (
        <LocationSheet
          serviceId={service.id}
          onClose={() => setSheet(null)}
          onRequested={onChanged}
        />
      )}
    </div>
  );
}

function NoteEditor({
  serviceId,
  note,
  onChanged,
}: {
  serviceId: string;
  note: string | null;
  onChanged: () => void;
}) {
  const { api } = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const length = [...draft].length;

  const save = async (value: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.put(MINIAPP_ROUTES.serviceNote, { serviceId }, miniAppServiceNoteResponseSchema, {
        note: value,
      });
      setEditing(false);
      onChanged();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      {editing ? (
        <form
          className="service-note-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() !== '' && length <= SERVICE_NOTE_MAX_LENGTH) void save(draft);
          }}
        >
          <label className="field">
            {t('miniapp.service_note')}
            <textarea
              dir="auto"
              value={draft}
              maxLength={SERVICE_NOTE_MAX_LENGTH * 2}
              onChange={(event) => setDraft(event.target.value)}
              disabled={busy}
            />
          </label>
          {length > SERVICE_NOTE_MAX_LENGTH && (
            <p className="error">
              {t('miniapp.service_note_limit', { max: SERVICE_NOTE_MAX_LENGTH })}
            </p>
          )}
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <Button
              type="submit"
              primary
              small
              disabled={busy || draft.trim() === '' || length > SERVICE_NOTE_MAX_LENGTH}
            >
              {t('miniapp.service_note_save')}
            </Button>
            {note !== null && (
              <Button small disabled={busy} onClick={() => void save(null)}>
                {t('miniapp.service_note_delete')}
              </Button>
            )}
            <Button small disabled={busy} onClick={() => setEditing(false)}>
              {t('miniapp.service_note_cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <Button
          small
          onClick={() => {
            setDraft(note ?? '');
            setError(null);
            setEditing(true);
          }}
        >
          {t(note === null ? 'miniapp.service_note_add' : 'miniapp.service_note_edit')}
        </Button>
      )}
    </Card>
  );
}

const wholeNumber = new Intl.NumberFormat('fa-IR');

/**
 * W01, W02: the customer names an amount instead of picking a package. The figures shown are the
 * limits the server sent; the total is NOT worked out here — the server quotes it, and the
 * checkout that opens next is what shows it.
 */
function CustomAmount({
  custom,
  onQuote,
}: {
  custom: NonNullable<MiniAppServiceOffer['custom']>;
  onQuote: (custom: { trafficGb?: number; days?: number }) => Promise<void>;
}) {
  const [trafficText, setTraffic] = useState('');
  const [timeText, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const { traffic: trafficRange, time: timeRange } = custom;
  const trafficGb = trafficRange === null ? null : parseAddonQuantity(trafficText);
  const days = timeRange === null ? null : parseAddonQuantity(timeText);
  const ready =
    (trafficRange === null ||
      (trafficGb !== null && addonQuantityAllowed(trafficRange, trafficGb))) &&
    (timeRange === null || (days !== null && addonQuantityAllowed(timeRange, days)));
  const field = (
    range: CustomAddonRange,
    name: 'traffic' | 'time',
    value: string,
    set: (next: string) => void,
  ) => (
    <label className="field">
      <span>{t(`miniapp.custom_${name}_label`)}</span>
      <input
        dir="ltr"
        inputMode="numeric"
        maxLength={9}
        autoComplete="off"
        value={value}
        onChange={(event) => set(event.target.value)}
      />
      <span className="muted">
        {t(`miniapp.custom_${name}_hint`, {
          min: wholeNumber.format(range.min),
          max: wholeNumber.format(range.max),
          price: money(range.unitPrice),
        })}
      </span>
    </label>
  );
  return (
    <form
      className="method"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || busy) return;
        setBusy(true);
        void onQuote({
          ...(trafficGb === null ? {} : { trafficGb }),
          ...(days === null ? {} : { days }),
        }).finally(() => setBusy(false));
      }}
    >
      <strong>{t('miniapp.custom_title')}</strong>
      {trafficRange !== null && field(trafficRange, 'traffic', trafficText, setTraffic)}
      {timeRange !== null && field(timeRange, 'time', timeText, setTime)}
      <Button type="submit" disabled={!ready || busy}>
        {t('miniapp.custom_quote')}
      </Button>
    </form>
  );
}

function Offer({ serviceId, kind }: { serviceId: string; kind: MiniAppServiceAction }) {
  const { api, navigate } = useApp();
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [categoryPage, setCategoryPage] = useState(0);
  const selectCategory = (categoryId: string | null) => {
    setError(null);
    setCategoryId(categoryId);
    if (categoryId !== null) setCategoryPage(page);
    setPage(categoryId === null ? categoryPage : 0);
  };
  const query =
    kind === 'RENEW'
      ? new URLSearchParams({
          browse: '1',
          page: String(page),
          ...(categoryId === null ? {} : { categoryId }),
        }).toString()
      : undefined;
  const [error, setError] = useState<string | null>(null);
  const { loaded, reload } = useLoad(
    () =>
      api.get(MINIAPP_ROUTES.serviceOffer, { serviceId, kind }, miniAppServiceOfferSchema, query),
    [api, serviceId, kind, query],
  );
  const quote = async (option: {
    addonId: string | null;
    planId: string | null;
    custom?: { trafficGb?: number; days?: number };
  }) => {
    setError(null);
    try {
      const order = await api.post(MINIAPP_ROUTES.serviceQuote, { serviceId }, miniAppOrderSchema, {
        kind,
        addonId: option.addonId,
        planId: option.planId,
        ...(option.custom === undefined ? {} : { custom: option.custom }),
      });
      navigate({ name: 'checkout', orderId: order.id });
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Loading loaded={loaded} reload={reload}>
      {(offer) => {
        const browse = offer.renewalBrowse;
        const pagePending =
          browse !== undefined && (page !== browse.page || categoryId !== browse.categoryId);
        return (
          <div className="options">
            {(offer.renewalBrowse?.categories ?? []).map((category) => (
              <button
                key={category.id}
                type="button"
                className="method"
                disabled={pagePending}
                onClick={() => selectCategory(category.id)}
              >
                <strong>
                  {category.emoji === null ? category.name : `${category.emoji} ${category.name}`}
                </strong>
              </button>
            ))}
            {offer.options.length === 0 &&
              offer.custom === undefined &&
              (offer.renewalBrowse?.categories.length ?? 0) === 0 && (
                <p className="muted">{t('miniapp.service_offer_empty')}</p>
              )}
            {offer.options.map((option) => (
              <button
                key={`${option.addonId ?? ''}:${option.planId ?? ''}`}
                type="button"
                className="method"
                disabled={pagePending}
                onClick={() => void quote(option)}
              >
                {option.artwork != null && (
                  <span className="offer-thumbnail">
                    <DesignImage
                      slot="vpn"
                      artwork={option.artwork}
                      fallback={globe}
                      width={56}
                      height={56}
                    />
                  </span>
                )}
                <strong>{option.title}</strong>
                {option.personalDiscount === null ? (
                  <span>{money(option.price)}</span>
                ) : (
                  <PersonalPrice price={option.price} discount={option.personalDiscount} />
                )}
                <ResellerSavings compact value={option.resellerSavings} />
              </button>
            ))}
            {offer.custom !== undefined && (
              <CustomAmount
                custom={offer.custom}
                onQuote={(custom) => quote({ addonId: null, planId: null, custom })}
              />
            )}
            {browse !== undefined && (
              <div className="actions">
                {browse.page > 0 && (
                  <Button disabled={pagePending} onClick={() => setPage(browse.page - 1)}>
                    {t('miniapp.renew_previous')}
                  </Button>
                )}
                {browse.hasMore && browse.page < RENEWAL_BROWSE_MAX_PAGE && (
                  <Button disabled={pagePending} onClick={() => setPage(browse.page + 1)}>
                    {t('miniapp.renew_next')}
                  </Button>
                )}
                {browse.categoryId !== null && (
                  <Button disabled={pagePending} onClick={() => selectCategory(null)}>
                    {t('miniapp.renew_categories')}
                  </Button>
                )}
              </div>
            )}
            {error !== null && <p className="error">{error}</p>}
          </div>
        );
      }}
    </Loading>
  );
}

/**
 * Round 10, D1: «تمدید خودکار». Switching on asks first, naming the renewal total the server
 * quoted (the most it will charge); the confirm sends that figure back, and the server quotes
 * again and records its quote only when it is no higher. A higher one is recorded nowhere: the
 * answer carries the new price and the question stays open on it, to be confirmed again.
 * Switching off acts at once. Every refusal is the server's, in Persian.
 */
function AutoRenew({ serviceId, initial }: { serviceId: string; initial: MiniAppAutoRenew }) {
  const { api } = useApp();
  const [state, setState] = useState<MiniAppAutoRenew>(initial);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = async (enabled: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const next = await api.post(
        MINIAPP_ROUTES.serviceAutoRenew,
        { serviceId },
        miniAppAutoRenewSchema,
        enabled && state.price !== null ? { enabled, expected: state.price } : { enabled },
      );
      setState(next);
      // Not recorded because the price moved: still asking, now at the new figure.
      setAsking(enabled && !next.enabled && next.offered);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const values = { price: money(state.price), hours: String(state.leadHours) };
  return (
    <Card>
      <h2>{t('miniapp.auto_renew_title')}</h2>
      <p>{t(state.enabled ? 'miniapp.auto_renew_on' : 'miniapp.auto_renew_off', values)}</p>
      <div className="actions">
        {state.enabled ? (
          <Button disabled={busy} onClick={() => void set(false)}>
            {t('miniapp.auto_renew_disable')}
          </Button>
        ) : asking ? (
          <Button primary disabled={busy} onClick={() => void set(true)}>
            {t('miniapp.auto_renew_confirm', values)}
          </Button>
        ) : (
          state.offered && (
            <Button onClick={() => setAsking(true)}>{t('miniapp.auto_renew_enable')}</Button>
          )
        )}
      </div>
      {error !== null && <p className="error">{error}</p>}
    </Card>
  );
}
