import {
  CUSTOM_MENU_BUTTON_AUDIT_ACTIONS,
  CUSTOM_MENU_BUTTON_AUDIT_ENTITY,
  MAIN_MENU_BUTTONS,
} from '@nexa/contracts';

/**
 * The unchanged center of a reply keyboard label. The edge alphabet is limited to
 * ASCII and Arabic/Persian letters and digits, which cannot form the base of a
 * supported emoji apart from numbered keycaps. Match ranges under the C collation
 * so a locale's idea of a letter cannot include enclosed pictographs.
 */
export function menuLabelCore(column: string): string {
  const alphabet = String.raw`0-9A-Za-z\0621-\064A\0660-\0669\0671-\06D3\06F0-\06F9`;
  return String.raw`regexp_replace(regexp_replace((${column}) COLLATE "C", U&'[0-9][\FE0E\FE0F]?\20E3', '', 'g'), U&'^[^${alphabet}]+|[^${alphabet}]+$', '', 'g')`;
}

/** Fixed-width prefilter for exact comparisons, never a routing identity on its own. */
export function menuLabelIndexKey(column: string): string {
  return `md5(${menuLabelCore(column)})`;
}

/** JS String.trim whitespace, including Unicode spaces ignored by PostgreSQL's btrim default. */
export function trimMenuLabel(column: string): string {
  return String.raw`btrim(${column}, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')`;
}

export const MENU_TEMPLATE_HISTORY_PREDICATE =
  `"locale" = 'fa' AND "body" IS NOT NULL AND "template_key" IN (` +
  MAIN_MENU_BUTTONS.map(({ label }) => `'${label}'`).join(', ') +
  ')';
export const MENU_CUSTOM_LABEL_HISTORY_PREDICATE =
  `"entity_type" = '${CUSTOM_MENU_BUTTON_AUDIT_ENTITY}' AND "action" = '${CUSTOM_MENU_BUTTON_AUDIT_ACTIONS.UPDATED}' ` +
  `AND "result" = 'SUCCESS' AND "before" ->> 'label' <> "after" ->> 'label'`;
