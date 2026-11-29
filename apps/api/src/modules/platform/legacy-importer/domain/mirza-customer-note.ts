import { SERVICE_NOTE_MAX_LENGTH } from '@nexa/contracts';
import { cleanCustomerNote } from '../../../commerce/provisioning/domain/customer-note.js';

const placeholders = new Set(['', '0', 'null', '-', '.']);

export function mirzaCustomerNote(raw: string | null): {
  readonly note: string | null;
  readonly overLimit: boolean;
} {
  const cleaned = cleanCustomerNote(raw ?? '');
  if (placeholders.has(cleaned.toLowerCase())) return { note: null, overLimit: false };
  const overLimit = [...cleaned].length > SERVICE_NOTE_MAX_LENGTH;
  return { note: overLimit ? null : cleaned, overLimit };
}
