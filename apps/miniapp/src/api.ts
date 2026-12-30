import {
  DIGITAL_SHOP_ROUTES,
  CATALOG_ART_HEADER,
  VARIANT_ART_HEADER,
  MINIAPP_FILE_RESULT_HEADER,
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

/** The bot this document was opened for: `/miniapp/<botInstanceId>/…`. */
export function botIdFromLocation(pathname: string): string | null {
  const match = /^\/miniapp\/([0-9a-f-]{36})(?:\/|$)/u.exec(pathname);
  return match?.[1] ?? null;
}

/** The shop's web address: `/miniapp/<botInstanceId>/shop`, opened in an ordinary browser. */
export function isWebShop(pathname: string): boolean {
  return /^\/miniapp\/[0-9a-f-]{36}\/shop\/?$/u.test(pathname);
}

/** What Telegram Login put in the address when it sent the visitor back, or null. */
export function loginFromHash(hash: string): unknown {
  const encoded = /^#tgAuthResult=([A-Za-z0-9_-]+)=*$/u.exec(hash)?.[1];
  if (encoded === undefined) return null;
  try {
    const bytes = atob(encoded.replace(/-/gu, '+').replace(/_/gu, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0))));
  } catch (error) {
    // Not Telegram's: the visitor is asked to sign in, as if nothing had come back.
    if (error instanceof SyntaxError || error instanceof DOMException) return null;
    throw error;
  }
}

export function newKey(): string {
  return crypto.randomUUID();
}

export class MiniAppApi {
  private token: string | null;

  constructor(private readonly botId: string) {
    this.token = readToken(botId);
  }

  hasSession(): boolean {
    return this.token !== null;
  }

  /** One Telegram launch for one session. A launch already used is refused by the server. */
  async signIn(initData: string): Promise<void> {
    const response = await fetch(
      `${MINIAPP_API_PREFIX}${miniAppPath(MINIAPP_ROUTES.session, { botInstanceId: this.botId })}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData }),
      },
    );
    const body = await this.read(response, miniAppSessionResponseSchema);
    this.token = body.token;
    writeToken(this.botId, body.token);
  }

  /** Telegram Login's signed answer at the shop's web address, for a session of its own kind. */
  async signInWeb(login: unknown): Promise<void> {
    const response = await fetch(
      `${MINIAPP_API_PREFIX}${miniAppPath(DIGITAL_SHOP_ROUTES.webSession, { botInstanceId: this.botId })}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(login),
      },
    );
    const body = await this.read(response, miniAppSessionResponseSchema);
    this.token = body.token;
    writeToken(this.botId, body.token);
  }

  forget(): void {
    this.token = null;
    writeToken(this.botId, null);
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

  put<T>(route: string, params: Record<string, string>, schema: Schema<T>, body: unknown) {
    return this.send('PUT', route, params, schema, body);
  }

  async connectionFiles(serviceId: string, report?: (response: Response) => void): Promise<File[]> {
    const path = miniAppPath(MINIAPP_ROUTES.serviceFiles, { serviceId });
    const response = await fetch(`${MINIAPP_API_PREFIX}${path}`, {
      headers: this.headers(false),
      cache: 'no-store',
    });
    if (!response.ok) await this.read(response, { parse: () => null });
    const files = (await response.formData())
      .getAll('file')
      .filter((file): file is File => typeof file !== 'string' && file.size > 0);
    if (!files.length) throw new Error('Empty download');
    report?.(response);
    return files;
  }

  /** The caller revokes the resulting image or archive URL. */
  async blob(
    route: string,
    params: Record<string, string>,
    report?: (response: Response) => void,
  ): Promise<string> {
    const response = await fetch(`${MINIAPP_API_PREFIX}${miniAppPath(route, params)}`, {
      headers: this.headers(false),
      cache: 'no-store',
    });
    if (!response.ok) await this.read(response, { parse: () => null });
    const blob = await response.blob();
    if (route === MINIAPP_ROUTES.serviceFilesZip) await validateArchive(blob);
    report?.(response);
    return URL.createObjectURL(blob);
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
    const response = await fetch(url, {
      method,
      headers: {
        ...this.headers(method !== 'GET', idempotencyKey),
        ...(route === DIGITAL_SHOP_ROUTES.product ? { [VARIANT_ART_HEADER]: '1' } : {}),
        ...(route === MINIAPP_ROUTES.serviceFilesSend ? { [MINIAPP_FILE_RESULT_HEADER]: '1' } : {}),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    return this.read(response, schema);
  }

  private headers(write: boolean, idempotencyKey?: string): Record<string, string> {
    return {
      ...(!write ? { [CATALOG_ART_HEADER]: '1' } : {}),
      ...(this.token === null ? {} : { authorization: `Bearer ${this.token}` }),
      ...(write
        ? {
            'content-type': 'application/json',
            [MINIAPP_IDEMPOTENCY_HEADER]: idempotencyKey ?? newKey(),
          }
        : {}),
    };
  }

  private async read<T>(response: Response, schema: Schema<T>): Promise<T> {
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
      if (code === 'miniapp.session_invalid') this.forget();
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

export async function validateArchive(blob: Blob) {
  const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (blob.type !== 'application/zip' || signature.join(',') !== '80,75,3,4')
    throw new Error('Invalid archive');
}
