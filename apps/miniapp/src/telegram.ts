import {
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_APPEARANCE_ACCENTS as APPEARANCE_ACCENTS,
  MINIAPP_APPEARANCE_MODES as APPEARANCE_MODES,
} from '@nexa/contracts';
import { botIdFromLocation } from './api.js';

export { APPEARANCE_ACCENTS, APPEARANCE_MODES };

/**
 * Telegram's Mini App object (`telegram-web-app.js`), typed for the few members this app
 * uses. Absent outside Telegram: the app then says it must be opened from the bot and
 * draws nothing else — there is no stand-in identity and no demo mode.
 */
interface TelegramBackButton {
  show(): void;
  hide(): void;
  onClick(handler: () => void): void;
  offClick(handler: () => void): void;
}

/** What `openInvoice` reports when the invoice closes (Bot API, Mini Apps). */
export type InvoiceStatus = 'paid' | 'cancelled' | 'failed' | 'pending';

export type TelegramInsets = Readonly<Record<'top' | 'right' | 'bottom' | 'left', number>>;
export type TelegramLayoutEvent =
  'safeAreaChanged' | 'contentSafeAreaChanged' | 'viewportChanged' | 'fullscreenChanged';

export interface TelegramWebApp {
  readonly initData: string;
  readonly colorScheme: 'light' | 'dark';
  readonly BackButton: TelegramBackButton;
  ready(): void;
  expand(): void;
  openLink(url: string): void;
  openTelegramLink(url: string): void;
  /** Absent on a Telegram client older than Bot API 6.1. */
  openInvoice?(url: string, callback?: (status: InvoiceStatus) => void): void;
  /**
   * NEXA v095 PR-4: asks the customer to share their own phone number with the bot (Bot API
   * 6.9). Telegram then sends their contact to the bot's chat as an ordinary message from
   * them, which the bot verifies; `shared` only says what the client saw. Absent on older
   * clients.
   */
  requestContact?(callback?: (shared: boolean) => void): void;
  /**
   * Whether the client implements Bot API `version` or later. An older client's SDK still
   * exposes `requestContact`, and calling it there throws `WebAppMethodUnsupported`.
   */
  isVersionAtLeast?(version: string): boolean;
  readonly safeAreaInset?: TelegramInsets;
  readonly contentSafeAreaInset?: TelegramInsets;
  onEvent(event: 'themeChanged' | TelegramLayoutEvent, handler: () => void): void;
  offEvent?(event: 'themeChanged' | TelegramLayoutEvent, handler: () => void): void;
}

declare global {
  interface Window {
    readonly Telegram?: { readonly WebApp?: TelegramWebApp };
  }
}

export function webApp(): TelegramWebApp | null {
  const app = window.Telegram?.WebApp;
  return app !== undefined && typeof app.initData === 'string' ? app : null;
}

export interface Appearance {
  readonly mode: (typeof APPEARANCE_MODES)[number];
  readonly accent: (typeof APPEARANCE_ACCENTS)[number];
}

const appearanceKey = 'nexa.miniapp.appearance';
function preferenceKey(): string {
  const bot = botIdFromLocation(window.location.pathname);
  return bot === null ? appearanceKey : `${appearanceKey}.${bot}`;
}

let storeDefault: Appearance = DEFAULT_MINIAPP_DESIGN;
let personal: Appearance | null = null;

export function readAppearance(): Appearance {
  return personal ?? storeDefault;
}

export function initializeAppearance(): void {
  try {
    const saved =
      window.localStorage.getItem(preferenceKey()) ?? window.localStorage.getItem(appearanceKey);
    personal = null;
    if (saved !== null && saved !== 'default') {
      const [savedMode, savedAccent] = saved.split(':');
      personal = {
        mode: APPEARANCE_MODES.find((mode) => mode === savedMode) ?? 'telegram',
        accent: APPEARANCE_ACCENTS.find((accent) => accent === savedAccent) ?? 'mono',
      };
    }
  } catch {
    // Telegram can restrict storage; appearance still works for the open app.
  }
}

export function setAppearance(next: Appearance): void {
  personal = next;
  applyTheme(webApp());
  try {
    window.localStorage.setItem(preferenceKey(), `${next.mode}:${next.accent}`);
  } catch {
    // The local appearance setting is optional.
  }
}

export function resetAppearance(): void {
  personal = null;
  applyTheme(webApp());
  try {
    window.localStorage.setItem(preferenceKey(), 'default');
  } catch {
    // The local appearance setting is optional.
  }
}

/** Telegram controls the light/dark mode until the customer chooses an override. */
export function applyTheme(app: TelegramWebApp | null): void {
  const appearance = readAppearance();
  const resolved = appearance.mode === 'telegram' ? (app?.colorScheme ?? 'dark') : appearance.mode;
  document.documentElement.dataset['theme'] = resolved;
  document.documentElement.dataset['accent'] = appearance.accent;
}

export function applyStoreAppearance(defaultAppearance: Appearance): void {
  storeDefault = defaultAppearance;
  applyTheme(webApp());
}

/**
 * Reject invalid destinations and surface a client opening failure. Returning from the
 * opener does not establish that the invoice opened, or that a payment was made.
 */
export function openPaymentLink(url: string, unavailable: () => void): void {
  try {
    const destination = new URL(url);
    if (destination.protocol !== 'https:') return unavailable();
    if (destination.hostname === 't.me') openTelegram(url);
    else openExternal(url);
  } catch {
    unavailable();
  }
}

/** Opens a provider's payment page or any other link the server handed back. */
export function openExternal(url: string): void {
  const app = webApp();
  if (app !== null) app.openLink(url);
  else window.open(url, '_blank', 'noopener');
}

/** Opens a `t.me` link (the bot's chat) inside Telegram. */
export function openTelegram(url: string): void {
  const app = webApp();
  if (app !== null) app.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}

/**
 * R11 B5: opens a Stars invoice link in place (`Telegram.WebApp.openInvoice`) and resolves
 * with the status Telegram's client reports when it closes, or `unsupported` where there is
 * no such method (outside Telegram, or an old client).
 *
 * The status is what the CLIENT saw and is never proof of payment: `paid` only means "ask the
 * server", which decides from the charge its webhook recorded.
 */
export function openStarsInvoice(url: string): Promise<InvoiceStatus | 'unsupported'> {
  const app = webApp();
  if (app === null || typeof app.openInvoice !== 'function') {
    return Promise.resolve('unsupported');
  }
  const open = app.openInvoice.bind(app);
  return new Promise((resolve) => {
    open(url, (status) => resolve(status));
  });
}

/**
 * NEXA v095 PR-4 A/C: asks for the customer's own contact (`Telegram.WebApp.requestContact`).
 * `shared` is what the CLIENT saw and proves nothing: the contact arrives in the bot's chat and
 * the server decides — the caller polls `/me` for it. `unsupported` where there is no method,
 * the client is older than Bot API 6.9, or the call throws: the caller then opens the bot.
 */
export function requestOwnContact(): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const app = webApp();
  if (app === null || !canRequestContact(app) || typeof app.requestContact !== 'function') {
    return Promise.resolve('unsupported');
  }
  const request = app.requestContact.bind(app);
  return new Promise((resolve) => {
    try {
      request((shared) => resolve(shared ? 'shared' : 'cancelled'));
    } catch {
      // `WebAppMethodUnsupported` (or any other refusal by the client): the bot's own prompt.
      resolve('unsupported');
    }
  });
}

/**
 * Whether this client can ask for the contact in place: `requestContact` exists AND the client
 * reports Bot API 6.9 or later. The SDK defines the method on every client and throws on an
 * older one, so its presence alone proves nothing; a client without `isVersionAtLeast` is
 * treated as too old.
 */
export function contactRequestAvailable(): boolean {
  const app = webApp();
  return app !== null && canRequestContact(app);
}

function canRequestContact(app: TelegramWebApp): boolean {
  return typeof app.requestContact === 'function' && app.isVersionAtLeast?.('6.9') === true;
}

/** The bot's chat, opened on its contact prompt (`/start verify_phone`), for a client without it. */
export function botPhonePromptLink(botLink: string): string {
  return `${botLink}?start=verify_phone`;
}
