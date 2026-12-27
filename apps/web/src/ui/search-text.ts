import { normalizeSearchText } from '../template-copy';

/**
 * Text folded for a CLIENT-side match over what is already on the screen: menu entries, page
 * sections, settings, icons. Never used for a list the server searches.
 */
export function foldText(text: string): string {
  return normalizeSearchText(text).replace(/[\s\u200c]/gu, '');
}

/** Whether every typed character run is somewhere in one of the given texts. */
export function matchesText(query: string, ...texts: (string | null | undefined)[]): boolean {
  return foldText(texts.filter((text) => text != null).join(' ')).includes(foldText(query));
}
