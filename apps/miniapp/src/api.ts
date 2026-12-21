import {
  digitalInventoryRevealSchema,
  type DigitalInventoryReveal,
  MINIAPP_API_PREFIX,
  MINIAPP_IDEMPOTENCY_HEADER,
  MINIAPP_ROUTES,
  miniAppErrorSchema,
  miniAppPath,
  miniAppSessionResponseSchema,
} from '@nexa/contracts';

/** A contract schema, structurally: this app depends on `@nexa/contracts`, not on zod. */
export interface Schema<T> {
  parse(value: unknown): T;
}

/**
 * The mini app's one way to the API: the session token, an idempotency key on every write,
 * a contract schema on every answer, and refusals as `ApiError` carrying the server's code.
 * The caller can reuse a submission key after an unanswered request.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Readonly<Record<string, unknown>>,
  ) {
    super(code);
  }
}

const TOKEN_KEY = (botId: string) => `nexa.miniapp.session.${botId}`;
let nextSessionContext = 0;

/** The bot this document was opened for: `/miniapp/<botInstanceId>/…`. */
export function botIdFromLocation(pathname: string): string | null {
  const match = /^\/miniapp\/([0-9a-f-]{36})(?:\/|$)/u.exec(pathname);
  return match?.[1] ?? null;
}

export function newKey(): string {
  return crypto.randomUUID();
}

export class MiniAppApi {
  private token: string | null;
  private sessionContext: number | null;
  private readonly sessionListeners = new Set<() => void>();

  constructor(private readonly botId: string) {
    this.token = readToken(botId);
    this.sessionContext = this.token === null ? null : ++nextSessionContext;
  }

  hasSession(): boolean {
    return this.token !== null;
  }

  // Identifies this in-memory API session without sending or exposing its credential.
  getSessionContext = (): number | null => this.sessionContext;

  subscribeSession = (listener: () => void): (() => void) => {
    this.sessionListeners.add(listener);
    return () => {
      this.sessionListeners.delete(listener);
    };
  };

  /** One Telegram launch for one session. A launch already used is refused by the server. */
  async signIn(initData: string): Promise<void> {
    const context = this.sessionContext;
    const response = await fetch(
      `${MINIAPP_API_PREFIX}${miniAppPath(MINIAPP_ROUTES.session, { botInstanceId: this.botId })}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData }),
      },
    );
    const body = await this.read(response, miniAppSessionResponseSchema, context);
    this.setSession(body.token);
  }

  forget(): void {
    this.setSession(null);
  }

  private setSession(token: string | null): void {
    if (token === this.token) return;
    this.token = token;
    this.sessionContext = token === null ? null : ++nextSessionContext;
    writeToken(this.botId, token);
    this.sessionListeners.forEach((listener) => listener());
  }

  get<T>(route: string, params: Record<string, string>, schema: Schema<T>, query?: string) {
    return this.send('GET', route, params, schema, undefined, query);
  }

  post<T>(
    route: string,
    params: Record<string, string>,
    schema: Schema<T>,
    body?: unknown,
    idempotencyKey?: string,
  ) {
    return this.send('POST', route, params, schema, body ?? {}, undefined, idempotencyKey);
  }

  revealDigitalInventory(target: ReturnType<typeof digitalInventoryRevealSchema.parse>) {
    return this.post(
      '/digital-orders/:orderId/allocations/:allocationId/reveal',
      digitalInventoryRevealSchema.parse(target),
      {
        parse(value: unknown): DigitalInventoryReveal {
          if (
            typeof value !== 'object' ||
            value === null ||
            !('code' in value) ||
            typeof value.code !== 'string' ||
            value.code.length === 0
          ) {
            throw new TypeError('Invalid digital delivery response.');
          }
          return { code: value.code };
        },
      },
    );
  }

  put<T>(route: string, params: Record<string, string>, schema: Schema<T>, body: unknown) {
    return this.send('PUT', route, params, schema, body);
  }

  /** A binary answer (the QR image) as an object URL; the caller revokes it. */
  async blob(route: string, params: Record<string, string>): Promise<string> {
    const context = this.sessionContext;
    const response = await fetch(`${MINIAPP_API_PREFIX}${miniAppPath(route, params)}`, {
      headers: this.headers(false),
      cache: 'no-store',
    });
    if (!response.ok) await this.read(response, { parse: () => null }, context);
    return URL.createObjectURL(await response.blob());
  }

  private async send<T>(
    method: 'GET' | 'POST' | 'PUT',
    route: string,
    params: Record<string, string>,
    schema: Schema<T>,
    body: unknown,
    query?: string,
    idempotencyKey?: string,
  ): Promise<T> {
    const url = `${MINIAPP_API_PREFIX}${miniAppPath(route, params)}${query === undefined ? '' : `?${query}`}`;
    const context = this.sessionContext;
    const response = await fetch(url, {
      method,
      headers: this.headers(method !== 'GET', idempotencyKey),
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    return this.read(response, schema, context);
  }

  private headers(write: boolean, idempotencyKey?: string): Record<string, string> {
    return {
      ...(this.token === null ? {} : { authorization: `Bearer ${this.token}` }),
      ...(write
        ? {
            'content-type': 'application/json',
            [MINIAPP_IDEMPOTENCY_HEADER]: idempotencyKey ?? newKey(),
          }
        : {}),
    };
  }

  private async read<T>(response: Response, schema: Schema<T>, context: number | null): Promise<T> {
    const text = await response.text();
    let json: unknown = null;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (!response.ok) {
      const parsed = miniAppErrorSchema.safeParse(json);
      const code = parsed.success ? parsed.data.error.code : 'http.error';
      if (code === 'miniapp.session_invalid' && context === this.sessionContext) this.forget();
      throw new ApiError(
        response.status,
        code,
        parsed.success ? (parsed.data.error.details ?? {}) : {},
      );
    }
    return schema.parse(json);
  }
}

/** The token lives for the tab: a reload keeps it, a new launch replaces it. */
function readToken(botId: string): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY(botId));
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
}

function writeToken(botId: string, token: string | null): void {
  try {
    if (token === null) sessionStorage.removeItem(TOKEN_KEY(botId));
    else sessionStorage.setItem(TOKEN_KEY(botId), token);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}
