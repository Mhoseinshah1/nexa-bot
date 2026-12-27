import { useState } from 'react';
import { MINIAPP_PATH, type MiniAppImageSlot } from '@nexa/contracts';
import { botIdFromLocation } from '../api.js';
import { useApp } from '../app.js';

export function DesignImage({
  slot,
  fallback,
  width,
  height,
}: {
  slot: MiniAppImageSlot;
  fallback?: string;
  width: number;
  height: number;
}) {
  const { me } = useApp();
  const asset = me.appearance?.images[slot];
  const botId = botIdFromLocation(window.location.pathname);
  const [failed, setFailed] = useState<string | null>(null);
  const configured =
    asset != null && botId !== null
      ? `${MINIAPP_PATH}/${botId}/design-images/${slot}/${asset.sha256}`
      : null;
  const src = configured !== failed && configured !== null ? configured : fallback;
  if (src === undefined) return null;
  return (
    <img
      src={src}
      alt=""
      width={width}
      height={height}
      decoding="async"
      data-custom-art={src === configured}
      onError={configured !== null && src === configured ? () => setFailed(configured) : undefined}
    />
  );
}
