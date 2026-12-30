import { useEffect, useState } from 'react';
import {
  CATALOG_IMAGE_MAX_SIDE,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  MINIAPP_APPEARANCE_IMAGE_TYPES,
  COMMERCE_ERROR_CODES,
} from '@nexa/contracts';
import { ApiError } from '../api/client';
import { t } from '../i18n/web.fa';

export function draftImageError(file: File): string | null {
  if (file.size > MINIAPP_APPEARANCE_IMAGE_MAX_BYTES) return t('web.appearance_image_large');
  if (file.size === 0 || !MINIAPP_APPEARANCE_IMAGE_TYPES.some((type) => type === file.type))
    return t('web.miniapp_appearance_image_invalid');
  return null;
}

export function imageSaveError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code !== COMMERCE_ERROR_CODES.MEDIA_INVALID) return null;
  if (error.details?.reason === 'TOO_LARGE') return t('web.appearance_image_large');
  if (error.details?.reason === 'IMAGE_DIMENSIONS_INVALID') {
    return error.details.maxSide === CATALOG_IMAGE_MAX_SIDE
      ? t('web.catalog_image_dimensions')
      : t('web.appearance_image_dimensions');
  }
  return t('web.miniapp_appearance_image_invalid');
}

export function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string')
        return reject(new Error('Could not read the selected image.'));
      const comma = result.indexOf(',');
      if (comma < 0) return reject(new Error('Could not encode the selected image.'));
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function useObjectUrl(file: File | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!(file instanceof File)) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

export function DraftImage({ file, alt }: { file: File; alt: string }) {
  const url = useObjectUrl(file);
  return url === null ? null : <img alt={alt} src={url} />;
}
