import { normalizePersian } from '../../../commerce/support-context/domain/persian-text.js';

/** Ignore courtesy and register. Preserve parameters, step order and negation. */
export function adviceKey(text: string): string {
  return normalizePersian(text)
    .replace(/[\s،,؛.!؟?]+/gu, ' ')
    .trim()
    .replace(/^(?:(?:لطفا|خواهشا|اگر ممکن است|میشه|می شود|ممنون میشم|please) )+/u, '')
    .replace(/(?<!\p{L})(کن|بزن|ببند|بازکن|بفرست|بگو|ده)(?:ید|ین)(?!\p{L})/gu, '$1')
    .replace(/(?<!\p{L})رو(?!\p{L})/gu, 'را')
    .trim();
}
