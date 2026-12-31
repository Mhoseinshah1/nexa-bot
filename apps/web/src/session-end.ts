/**
 * Signing out in one tab ends the console in the others.
 *
 * The cookie is shared, so the other tabs' sessions are already gone; without this they keep the
 * console drawn until their next session poll. The message carries a time and nothing else, and
 * a tab that hears it asks the SERVER whether it still has a session — it never takes the
 * message's word for it.
 */
const key = (host: string): string => `nexa.signed-out:${host}`;

export function announceSignOut(): void {
  try {
    window.localStorage.setItem(key(window.location.host), String(Date.now()));
  } catch {
    // The other tabs learn it at their next poll or when they are looked at.
  }
}

export function onSignOutElsewhere(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key(window.location.host) && event.newValue !== null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
