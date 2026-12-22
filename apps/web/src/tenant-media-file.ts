import {
  TENANT_MEDIA_MAX_BYTES,
  TENANT_MEDIA_PURPOSE_MIME_TYPES,
  type TenantMediaMimeType,
  type TenantMediaPurpose,
} from '@nexa/contracts';

/** A file read into the shape the upload route takes, or the reason it was not. */
export type PickedFile =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'INVALID'; readonly reason: 'TYPE' | 'SIZE' | 'UNREADABLE' }
  | {
      readonly kind: 'READY';
      readonly name: string;
      readonly mimeType: TenantMediaMimeType;
      readonly byteLength: number;
      readonly contentBase64: string;
    };

export type ReadyFile = Extract<PickedFile, { readonly kind: 'READY' }>;

/**
 * Reads the chosen file as base64 in the browser. The type and the size are checked
 * HERE before a megabyte is read, and again by the server against the bytes' own magic
 * number — this check only spares the operator a round trip for a file that cannot be
 * accepted.
 */
export function readTenantMedia(file: File, purpose: TenantMediaPurpose): Promise<PickedFile> {
  const mimeType = TENANT_MEDIA_PURPOSE_MIME_TYPES[purpose].find((type) => type === file.type);
  if (mimeType === undefined) return Promise.resolve({ kind: 'INVALID', reason: 'TYPE' });
  if (file.size > TENANT_MEDIA_MAX_BYTES) {
    return Promise.resolve({ kind: 'INVALID', reason: 'SIZE' });
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve({ kind: 'INVALID', reason: 'UNREADABLE' });
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      // A data URL is `data:<type>;base64,<payload>`; the payload is what the route takes.
      const comma = url.indexOf(',');
      if (comma < 0) {
        resolve({ kind: 'INVALID', reason: 'UNREADABLE' });
        return;
      }
      resolve({
        kind: 'READY',
        name: file.name,
        mimeType,
        byteLength: file.size,
        contentBase64: url.slice(comma + 1),
      });
    };
    reader.readAsDataURL(file);
  });
}
