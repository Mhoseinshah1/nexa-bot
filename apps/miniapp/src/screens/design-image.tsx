import { useState } from 'react';
import { MINIAPP_PATH, type ProductArtwork, type MiniAppImageSlot } from '@nexa/contracts';
import { botIdFromLocation } from '../api.js';
import { useApp } from '../app.js';

export function DesignImage({
  slot,
  artwork,
  fallbackSlot,
  fallback,
  width,
  height,
}: {
  slot: MiniAppImageSlot;
  artwork?: ProductArtwork | undefined;
  fallbackSlot?: MiniAppImageSlot;
  fallback?: string;
  width: number;
  height: number;
}) {
  const { me } = useApp();
  const images = me.appearance?.images;
  const botId = botIdFromLocation(window.location.pathname);
  const [failed, setFailed] = useState<string[]>([]);
  if (artwork === null) return null;
  const root = MINIAPP_PATH + '/' + botId;
  const candidates =
    botId === null
      ? []
      : [
          ...(artwork ?? []).map((digest) => root + '/catalog-images/' + slot + '/' + digest),
          ...[slot, fallbackSlot].flatMap((key) =>
            key && images?.[key] ? [root + '/design-images/' + key + '/' + images[key].sha256] : [],
          ),
        ];
  const configured = candidates.find((url) => !failed.includes(url));
  const src = configured ?? fallback;
  if (src === undefined) return null;
  return (
    <img
      src={src}
      alt=""
      width={width}
      height={height}
      loading={artwork !== undefined ? 'lazy' : undefined}
      decoding="async"
      data-custom-art={src === configured}
      onError={
        configured !== undefined ? () => setFailed((old) => [...old, configured]) : undefined
      }
    />
  );
}
