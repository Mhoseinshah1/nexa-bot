/** Shared by the browser router and formatters also loaded in a Node-only context. */
export function isResellerPath(pathname: string): boolean {
  return pathname === '/r' || pathname.startsWith('/r/');
}

export function onResellerPath(): boolean {
  const location: unknown = Reflect.get(globalThis, 'location');
  return (
    typeof location === 'object' &&
    location !== null &&
    'pathname' in location &&
    typeof location.pathname === 'string' &&
    isResellerPath(location.pathname)
  );
}
