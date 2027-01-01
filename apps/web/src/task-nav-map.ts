import type { WebKey } from './i18n/web.fa';
import { t } from './i18n/web.fa';
import type { NavEntry } from './nav';
import type { IconName } from './ui/icons';
import { foldText } from './ui/search-text';

/**
 * The task-based menu's arrangement of the SAME entries (`nav.ts`), and how either menu is
 * searched. Pure data: it neither adds a page nor decides a permission — it is given the entries
 * the session may see and says where each is drawn. An entry it does not name still appears, in
 * the last group, so a page added to `NAV` can never go missing from one menu alone
 * (`tests/web/task-nav.test.tsx` asks for a deliberate place).
 */
export interface TaskSection {
  readonly title: WebKey | null;
  readonly ids: readonly string[];
}
export interface TaskGroup {
  readonly key: string;
  readonly title: WebKey;
  readonly icon: IconName;
  readonly sections: readonly TaskSection[];
}
export interface TaskBand {
  readonly title: WebKey;
  readonly groups: readonly TaskGroup[];
}

const one = (ids: string): readonly TaskSection[] => [{ title: null, ids: ids.split(' ') }];
const section = (title: WebKey, ids: string): TaskSection => ({ title, ids: ids.split(' ') });

/** Drawn as plain links above the groups: one click from anywhere. */
export const TASK_LINKS_GROUP = 'dashboard';
const LAST_GROUP = 'system';

export const TASK_BANDS: readonly TaskBand[] = [
  {
    title: 'web.tn_band_daily',
    groups: [
      {
        key: 'dashboard',
        title: 'web.tn_dashboard',
        icon: 'dashboard',
        sections: one('dashboard reports'),
      },
      {
        key: 'customers',
        title: 'web.tn_customers',
        icon: 'users',
        sections: one('users orders services'),
      },
      {
        key: 'finance',
        title: 'web.tn_finance',
        icon: 'wallet',
        sections: one('payments compensations payment-gateways'),
      },
      {
        key: 'support',
        title: 'web.tn_support',
        icon: 'message',
        sections: [
          section('web.tn_sec_care', 'tickets business-chats support support-analytics'),
          section(
            'web.tn_sec_assistant',
            'support-assistant support-ai support-knowledge learning-candidates knowledge-build',
          ),
        ],
      },
    ],
  },
  {
    title: 'web.tn_band_growth',
    groups: [
      {
        key: 'sales',
        title: 'web.tn_sales',
        icon: 'products',
        sections: [
          section('web.tn_sec_shop', 'products product-categories'),
          section('web.tn_sec_options', 'custom-service extra-devices service-locations trials'),
        ],
      },
      {
        key: 'virtual',
        title: 'web.tn_virtual',
        icon: 'layers',
        sections: [
          section(
            'web.tn_sec_orders',
            'digital-overview digital-orders digital-subscriptions digital-deliveries',
          ),
          section(
            'web.tn_sec_stock',
            'virtual-services-products virtual-services-categories virtual-services-forms digital-inventory digital-suppliers',
          ),
          section(
            'web.tn_sec_dpay',
            'digital-payments digital-payment-receipts digital-refund-requests digital-payment-settings',
          ),
        ],
      },
      {
        key: 'marketing',
        title: 'web.tn_marketing',
        icon: 'megaphone',
        sections: [
          section('web.tn_sec_contact', 'campaigns broadcasts reminders'),
          section('web.tn_sec_loyalty', 'discounts gift-cards referrals lucky-wheel'),
        ],
      },
      {
        key: 'resellers',
        title: 'web.tn_resellers',
        icon: 'resellers',
        sections: one('resellers reseller-requests reseller-tiers reseller-plans'),
      },
    ],
  },
  {
    title: 'web.tn_band_manage',
    groups: [
      {
        key: 'bot',
        title: 'web.tn_bot',
        icon: 'bots',
        sections: [
          section('web.tn_sec_look', 'bots bot-buttons appearance miniapp-appearance'),
          section('web.tn_sec_content', 'welcome-message content terms client-apps'),
        ],
      },
      {
        key: 'infra',
        title: 'web.tn_infra',
        icon: 'panels',
        sections: one('panels panel-health providers hosting'),
      },
      {
        key: 'monitor',
        title: 'web.tn_monitor',
        icon: 'activity',
        sections: [
          section('web.tn_sec_watch', 'inbox incidents system ops-group'),
          section('web.tn_sec_run', 'bulk-operations'),
        ],
      },
      {
        key: 'system',
        title: 'web.tn_system',
        icon: 'settings',
        sections: [
          section('web.tn_sec_config', 'settings features admin-themes'),
          section('web.tn_sec_data', 'recovery data-export'),
        ],
      },
    ],
  },
];

const LABELS: Readonly<Record<string, WebKey>> = {
  orders: 'web.tn_label_orders',
  services: 'web.tn_label_services',
  support: 'web.tn_label_support',
  tickets: 'web.tn_label_tickets',
  'business-chats': 'web.tn_label_business_chats',
  'support-ai': 'web.tn_label_support_ai',
  'support-knowledge': 'web.tn_label_support_knowledge',
  'digital-overview': 'web.tn_label_digital_overview',
  'digital-orders': 'web.tn_label_digital_orders',
  'digital-subscriptions': 'web.tn_label_digital_subscriptions',
  'digital-inventory': 'web.tn_label_digital_inventory',
  'digital-refund-requests': 'web.tn_label_digital_refunds',
  'digital-payment-settings': 'web.tn_label_digital_settings',
  products: 'web.tn_label_products',
  'product-categories': 'web.tn_label_categories',
  resellers: 'web.tn_label_resellers',
  panels: 'web.tn_label_panels',
  settings: 'web.tn_label_settings',
  hosting: 'web.tn_label_hosting',
  bots: 'web.tn_label_bots',
};

const FINDERS: Readonly<Record<string, WebKey>> = {
  orders: 'web.tn_find_orders',
  users: 'web.tn_find_users',
  services: 'web.tn_find_services',
  support: 'web.tn_find_support',
  'business-chats': 'web.tn_find_business_chats',
  inbox: 'web.tn_find_inbox',
  'ops-group': 'web.tn_find_ops_group',
  incidents: 'web.tn_find_incidents',
  'bulk-operations': 'web.tn_find_bulk',
  system: 'web.tn_find_system',
  'payment-gateways': 'web.tn_find_gateways',
  payments: 'web.tn_find_payments',
  'digital-payment-receipts': 'web.tn_find_digital_receipts',
  'digital-orders': 'web.tn_find_digital_orders',
  'admin-themes': 'web.tn_find_admin_themes',
  hosting: 'web.tn_find_hosting',
  recovery: 'web.tn_find_recovery',
  'digital-inventory': 'web.tn_find_digital_inventory',
  features: 'web.tn_find_features',
  'gift-cards': 'web.tn_find_gift_cards',
  'extra-devices': 'web.tn_find_extra_devices',
  trials: 'web.tn_find_trials',
  'service-locations': 'web.tn_find_locations',
  'miniapp-appearance': 'web.tn_find_miniapp',
  'data-export': 'web.tn_find_export',
};

/** Glyphs that tell apart pages standing next to one another in this arrangement. */
const ICONS: Readonly<Record<string, IconName>> = {
  'virtual-services-categories': 'folder',
  'virtual-services-forms': 'content',
  'digital-suppliers': 'users',
  'digital-payment-receipts': 'content',
  'reseller-requests': 'userPlus',
  'miniapp-appearance': 'devices',
  'lucky-wheel': 'target',
};

/** The name this menu alone gives an entry; undefined where it keeps the entry's own. */
export const taskOwnLabel = (entry: NavEntry): WebKey | undefined => LABELS[entry.id];
export const taskLabel = (entry: NavEntry): string => t(LABELS[entry.id] ?? entry.label);
/** The group an entry is drawn in, the last one for an entry nobody placed. */
export function taskGroupTitle(entry: NavEntry): WebKey {
  const groups = TASK_BANDS.flatMap((band) => band.groups);
  const holds = (group: TaskGroup) => group.sections.some((one) => one.ids.includes(entry.id));
  const group = groups.find(holds) ?? groups.find((one) => one.key === LAST_GROUP);
  return group?.title ?? entry.group;
}
export const taskIcon = (entry: NavEntry): IconName => ICONS[entry.id] ?? entry.icon;

export interface PlacedSection {
  readonly title: WebKey | null;
  readonly entries: readonly NavEntry[];
}
export interface PlacedGroup {
  readonly key: string;
  readonly title: WebKey;
  readonly icon: IconName;
  readonly sections: readonly PlacedSection[];
  /** Every entry of the group, in order. */
  readonly entries: readonly NavEntry[];
}
export interface PlacedBand {
  readonly title: WebKey;
  readonly groups: readonly PlacedGroup[];
}

const NAMED = new Set(
  TASK_BANDS.flatMap((band) => band.groups.flatMap((g) => g.sections.flatMap((s) => s.ids))),
);

/** The given entries in the task arrangement. Empty sections, groups and bands are left out. */
export function arrangeByTask(entries: readonly NavEntry[]): readonly PlacedBand[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const unplaced = entries.filter((entry) => !NAMED.has(entry.id));
  return TASK_BANDS.map((band) => ({
    title: band.title,
    groups: band.groups
      .map((group) => {
        const sections: PlacedSection[] = group.sections
          .map((part) => ({
            title: part.title,
            entries: part.ids.flatMap((id) => byId.get(id) ?? []),
          }))
          .filter((part) => part.entries.length > 0);
        if (group.key === LAST_GROUP && unplaced.length > 0)
          sections.push({ title: null, entries: unplaced });
        return { ...group, sections, entries: sections.flatMap((part) => part.entries) };
      })
      .filter((group) => group.entries.length > 0),
  })).filter((band) => band.groups.length > 0);
}

/**
 * Everything a page may be looked up by, folded: its names and groups in BOTH menus, its path,
 * and other words for it. One text for the two menus and the command search, so a search finds
 * the same pages whichever menu is chosen.
 */
const TASK_WORDS: ReadonlyMap<string, readonly WebKey[]> = new Map(
  TASK_BANDS.flatMap((band) =>
    band.groups.flatMap((group) =>
      group.sections.flatMap((part) =>
        part.ids.map((id): [string, readonly WebKey[]] => [
          id,
          [
            group.title,
            band.title,
            ...(part.title === null ? [] : [part.title]),
            ...(LABELS[id] === undefined ? [] : [LABELS[id]]),
            ...(FINDERS[id] === undefined ? [] : [FINDERS[id]]),
          ],
        ]),
      ),
    ),
  ),
);

export function navMatches(entry: NavEntry, query: string): boolean {
  const words = query.trim().split(/\s+/u).map(foldText).filter(Boolean);
  if (words.length === 0) return true;
  const text = [
    t(entry.label),
    t(entry.group),
    entry.path,
    ...(TASK_WORDS.get(entry.id) ?? []).map((key) => t(key)),
  ]
    .map(foldText)
    .join('|');
  return words.every((word) => text.includes(word));
}
