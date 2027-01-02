import {
  RICKPANEL_TICKET_FILES_MAX,
  RICKPANEL_TICKET_FILE_BYTES_MAX,
  RICKPANEL_TICKET_FILE_TYPES,
  type RickpanelAttachment,
} from '@nexa/contracts';
import type { RickpanelTicketDetailWire } from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';

export type RemoteMessage = NonNullable<RickpanelTicketDetailWire['messages']>[number];

/** The start of every key a message mirrored from RickPanel carries into a NEXA ticket. */
export const RICKPANEL_MESSAGE_KEY = 'rickpanel:';
export const remoteMessageKey = (ticketRowId: string, remoteId: number) =>
  `${RICKPANEL_MESSAGE_KEY}${ticketRowId}:${String(remoteId)}`;

/**
 * Only a sender the contract names as the subscriber is the customer. Anything else, a new
 * word included, is read as staff: the safe mistake is an assistant that stays silent.
 */
export const isCustomerMessage = (message: RemoteMessage) =>
  (message.sender_admin_username ?? null) === null &&
  ['user', 'customer', 'subscriber'].includes(message.sender.toLowerCase());

const extensionOf = (name: string) => /\.([a-z0-9]{1,5})$/iu.exec(name)?.[1]?.toLowerCase() ?? '';

export function attachmentAllowed(file: {
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
}): boolean {
  const type = file.contentType.split(';')[0]?.trim().toLowerCase();
  return (
    file.size > 0 &&
    file.size <= RICKPANEL_TICKET_FILE_BYTES_MAX &&
    RICKPANEL_TICKET_FILE_TYPES[extensionOf(file.filename)] === type
  );
}

/** What is kept of a remote file: its name, type and size. Never its bytes. */
export function attachmentsOf(message: RemoteMessage): RickpanelAttachment[] {
  return (message.attachments ?? []).slice(0, 10).map((file, index) => {
    const kept = {
      id: file.id,
      filename: file.filename.replace(/[/\\\p{Cc}]/gu, '_').slice(0, 255),
      contentType: file.content_type.slice(0, 120),
      size: file.size,
    };
    return { ...kept, allowed: index < RICKPANEL_TICKET_FILES_MAX && attachmentAllowed(kept) };
  });
}

/** The bytes are what the type says, as far as a signature can tell. */
export function signatureMatches(contentType: string, bytes: Uint8Array): boolean {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  switch (contentType.split(';')[0]?.trim().toLowerCase()) {
    case 'image/png':
      return starts(0x89, 0x50, 0x4e, 0x47);
    case 'image/jpeg':
      return starts(0xff, 0xd8, 0xff);
    case 'image/gif':
      return starts(0x47, 0x49, 0x46, 0x38);
    case 'image/webp':
      return starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45;
    case 'application/pdf':
      return starts(0x25, 0x50, 0x44, 0x46);
    case 'application/zip':
      return starts(0x50, 0x4b);
    default:
      // Text has no signature. A NUL byte is enough to say it is not text.
      return !bytes.subarray(0, 4096).includes(0);
  }
}

const settledText = (text: string) => text.replace(/\r\n/gu, '\n').trim();
export const sameText = (a: string, b: string) => settledText(a) === settledText(b);
