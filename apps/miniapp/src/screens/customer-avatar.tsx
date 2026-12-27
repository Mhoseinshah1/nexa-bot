import { useState } from 'react';
import { webApp } from '../telegram.js';

function photoUrl(): string | null {
  const app = webApp();
  if (app === null || app.initData === '') return null;
  try {
    const raw = new URLSearchParams(app.initData).get('user');
    if (raw === null) return null;
    const user = JSON.parse(raw) as { photo_url?: unknown } | null;
    if (typeof user?.photo_url !== 'string') return null;
    const url = new URL(user.photo_url);
    if (
      url.origin !== 'https://t.me' ||
      url.username !== '' ||
      url.password !== '' ||
      !url.pathname.startsWith('/i/userpic/')
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The current Telegram client can provide its own photo; no identity or permission uses it. */
export function CustomerAvatar({ name, className }: { name: string | null; className: string }) {
  const photo = photoUrl();
  const [failed, setFailed] = useState<string | null>(null);
  const initial = name?.trim().match(/^\p{L}/u)?.[0];

  return (
    <span className={`${className} customer-avatar`} aria-hidden="true">
      {photo !== null && failed !== photo ? (
        <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setFailed(photo)} />
      ) : (
        (initial ?? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21a8 8 0 0 1 16 0" />
          </svg>
        ))
      )}
    </span>
  );
}
