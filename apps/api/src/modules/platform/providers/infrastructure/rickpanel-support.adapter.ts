import {
  RICKPANEL_TICKET_FILE_BYTES_MAX,
  RICKPANEL_TICKET_TEXT_MAX,
  assertSendableProviderUsername,
  type ProviderFailureResult,
  type ProviderHttpClient,
  type ProviderHttpRequest,
  type ProviderHttpResult,
  type ProviderTarget,
} from '@nexa/contracts';
import { z } from 'zod';
import { authenticatedHttp, type ProviderBearerSessions } from './provider-bearer-sessions.js';
import {
  TOKEN_PATH,
  USER_PATH,
  exchangeRickpanelToken,
  outcomeFromStatus,
  outcomeFromTransport,
} from './rickpanel-protocol.js';
import { retryAfterMs } from './subscription-files.js';

/**
 * The support desk, connection words and emergency recharge of one RickPanel.
 *
 * Written from the supplied per-account OpenAPI extract, whose descriptions are the contract
 * and whose generated schemas are not: login is form-encoded, a ticket reply is
 * `multipart/form-data`, and the error lists are incomplete. It has NOT been run against a
 * live panel. A shape it does not recognise is a failure, never an empty success.
 */
const instant = z.string().transform((value, context) => {
  // FastAPI answers naive UTC. A zone that is present is kept; one that is absent is UTC.
  const at = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/u.test(value) ? value : value + 'Z');
  if (Number.isNaN(at.getTime())) {
    context.addIssue({ code: 'custom', message: 'not a date' });
    return z.NEVER;
  }
  return at;
});
const summary = z.object({
  id: z.number().int().positive(),
  subject: z.string(),
  status: z.string(),
  username: z.string().nullish(),
  opened_by: z.string().nullish(),
  unread: z.boolean().optional(),
  message_count: z.number().int().optional(),
  last_from: z.string().nullish(),
  created_at: instant,
  updated_at: instant,
});
const attachment = z.object({
  id: z.number().int().positive(),
  filename: z.string(),
  content_type: z.string(),
  size: z.number().int().nonnegative(),
  is_image: z.boolean().optional(),
});
const message = z.object({
  id: z.number().int().positive(),
  sender: z.string(),
  sender_admin_username: z.string().nullish(),
  body: z.string(),
  created_at: instant,
  attachments: z.array(attachment).optional(),
});
const detail = summary.extend({ messages: z.array(message).optional() });
const account = z.object({
  username: z.string(),
  status: z.enum(['active', 'disabled', 'limited', 'expired', 'on_hold']),
  // Absent is unknown. It is never read as «eligible».
  emergency_eligible: z.boolean().optional(),
  expire: z.number().int().nullish(),
  data_limit: z.number().int().nullish(),
  used_traffic: z.number().int().nonnegative(),
  created_at: z.string(),
  sub_updated_at: z.string().nullish(),
  sub_token: z.string().nullish(),
  subscription_url: z.string().optional(),
});
const words = z.object({
  phrase: z.string(),
  words: z.array(z.string()),
  address_words: z.array(z.string()),
});

export type RickpanelTicketSummary = z.infer<typeof summary>;
export type RickpanelTicketDetailWire = z.infer<typeof detail>;
export type RickpanelAccount = z.infer<typeof account>;

export type RickpanelAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | (ProviderFailureResult & {
      /** Set for 429: how long the panel asked to be left alone. */
      readonly retryAfterMs?: number | null;
      /** The request may have reached the panel, so it may have taken effect. */
      readonly uncertain?: boolean;
    });

export interface RickpanelConnection {
  readonly target: ProviderTarget;
  readonly http: ProviderHttpClient;
}

/** The ten connection words, in the order the panel gives them, or null when it gave others. */
export function exactPhrase(value: z.infer<typeof words>): string | null {
  const phrase = value.phrase.trim().replace(/\s+/gu, ' ');
  const list = phrase.split(' ');
  return list.length === 10 &&
    value.words.length === 6 &&
    value.address_words.length === 4 &&
    [...value.words, ...value.address_words].every((word) => list.includes(word))
    ? phrase
    : null;
}

export class RickpanelSupportAdapter {
  constructor(private readonly sessions?: ProviderBearerSessions) {}

  private async call<T>(
    connection: RickpanelConnection,
    request: Omit<ProviderHttpRequest, 'headers'>,
    schema: z.ZodType<T>,
  ): Promise<RickpanelAnswer<T>> {
    const answer = await this.send(connection, request);
    if (!answer.ok) return answer;
    return parsed(answer.value, schema, isWrite(request));
  }

  private async send(
    connection: RickpanelConnection,
    request: Omit<ProviderHttpRequest, 'headers'>,
  ): Promise<RickpanelAnswer<Extract<ProviderHttpResult, { ok: true }>>> {
    const { target, http } = connection;
    const auth = await authenticatedHttp(this.sessions, 'rickpanel', target, http, () =>
      exchangeRickpanelToken(target, (form) =>
        http.send({
          method: 'POST',
          effect: 'READ',
          path: TOKEN_PATH,
          body: { kind: 'form', value: form },
        }),
      ),
    );
    if (!auth.ok) return auth;
    return settled(
      await auth.http.send({ ...request, headers: { authorization: `Bearer ${auth.token}` } }),
      isWrite(request),
    );
  }

  /** Customers' tickets only: without `kind=user` the desk mixes in reseller requests. */
  list(connection: RickpanelConnection) {
    return this.call(
      connection,
      { method: 'GET', path: 'api/support/tickets?kind=user' },
      z.array(summary),
    );
  }

  /** Reading a ticket marks it read on the panel. Callers must have disclosed that. */
  detail(connection: RickpanelConnection, id: number) {
    return this.call(
      connection,
      { method: 'GET', path: `api/support/tickets/${String(id)}` },
      detail,
    );
  }

  reply(
    connection: RickpanelConnection,
    id: number,
    body: string,
    file: {
      readonly fileName: string;
      readonly contentType: string;
      readonly bytes: Uint8Array;
    } | null = null,
  ): Promise<RickpanelAnswer<RickpanelTicketDetailWire>> {
    if (!body.trim() || Array.from(body).length > RICKPANEL_TICKET_TEXT_MAX)
      return Promise.resolve({ ok: false, failure: 'PROVIDER_REFUSED', status: null });
    return this.call(
      connection,
      {
        method: 'POST',
        effect: 'WRITE',
        path: `api/support/tickets/${String(id)}/messages`,
        body: {
          kind: 'multipart',
          parts: [
            { name: 'body', value: body },
            ...(file === null ? [] : [{ name: 'files', ...file }]),
          ],
        },
      },
      detail,
    );
  }

  close(connection: RickpanelConnection, id: number) {
    return this.state(connection, id, 'close');
  }
  reopen(connection: RickpanelConnection, id: number) {
    return this.state(connection, id, 'reopen');
  }
  private state(connection: RickpanelConnection, id: number, action: 'close' | 'reopen') {
    return this.call(
      connection,
      {
        method: 'POST',
        effect: 'WRITE',
        path: `api/support/tickets/${String(id)}/${action}`,
      },
      detail,
    );
  }

  async attachment(
    connection: RickpanelConnection,
    id: number,
  ): Promise<RickpanelAnswer<Uint8Array>> {
    const answer = await this.send(connection, {
      method: 'GET',
      path: `api/support/attachments/${String(id)}`,
      file: { maxBytes: RICKPANEL_TICKET_FILE_BYTES_MAX },
    });
    if (!answer.ok) return answer;
    const { bodyBytes } = answer.value;
    return bodyBytes === undefined || bodyBytes.byteLength === 0
      ? { ok: false, failure: 'MALFORMED_RESPONSE', status: answer.value.status }
      : { ok: true, value: bodyBytes };
  }

  account(connection: RickpanelConnection, username: string) {
    assertSendableProviderUsername(username);
    return this.call(
      connection,
      { method: 'GET', path: `${USER_PATH}/${encodeURIComponent(username)}` },
      account,
    );
  }

  async phrase(
    connection: RickpanelConnection,
    username: string,
  ): Promise<RickpanelAnswer<string>> {
    assertSendableProviderUsername(username);
    const answer = await this.call(
      connection,
      { method: 'GET', path: `${USER_PATH}/${encodeURIComponent(username)}/words` },
      words,
    );
    if (!answer.ok) return answer;
    const phrase = exactPhrase(answer.value);
    return phrase === null
      ? { ok: false, failure: 'MALFORMED_RESPONSE', status: 200 }
      : { ok: true, value: phrase };
  }

  /**
   * The subscriber's own one-time grant. It goes to the configured panel origin with the
   * subscriber's token and WITHOUT the management credential, which a subscription path has
   * no business receiving. Its success body is undocumented, so only the status is read and
   * the caller confirms the effect from the account.
   */
  async emergency(connection: RickpanelConnection, token: string): Promise<RickpanelAnswer<null>> {
    if (!/^[A-Za-z0-9._~-]{8,512}$/u.test(token))
      return { ok: false, failure: 'MALFORMED_RESPONSE', status: null };
    const answer = settled(
      await connection.http.send({
        method: 'POST',
        effect: 'WRITE',
        path: `sub/${token}/emergency`,
      }),
      true,
    );
    return answer.ok ? { ok: true, value: null } : answer;
  }
}

/** The bearer part of a subscription link: its last path segment, whichever form it has. */
export function subscriptionTokenOf(url: string | null | undefined): string | null {
  // A panel may give its own link as a path. Only the last segment is read either way.
  if (url == null || !URL.canParse(url, 'https://panel.invalid')) return null;
  const last = new URL(url, 'https://panel.invalid').pathname
    .split('/')
    .findLast((part) => part !== '');
  return last !== undefined && last.length >= 8 ? last : null;
}

/** The panel's own record names the token of this exact link: the account is this service's. */
export function sameSubscription(account: RickpanelAccount, url: string | null): boolean {
  const ours = subscriptionTokenOf(url);
  const theirs = account.sub_token ?? subscriptionTokenOf(account.subscription_url);
  return ours !== null && theirs !== null && ours === theirs;
}

const isWrite = (request: Pick<ProviderHttpRequest, 'method' | 'effect'>) =>
  (request.effect ?? (request.method === 'GET' ? 'READ' : 'WRITE')) === 'WRITE';

function settled(
  response: ProviderHttpResult,
  write: boolean,
): RickpanelAnswer<Extract<ProviderHttpResult, { ok: true }>> {
  if (!response.ok) {
    const failure = outcomeFromTransport(response);
    // A write whose answer was lost may have happened. Only a refusal to connect did not.
    return { ...failure, uncertain: write && !neverSent(failure.failure) };
  }
  if (response.status >= 200 && response.status < 300) return { ok: true, value: response };
  const refused: ProviderFailureResult =
    response.status === 403
      ? { ok: false, failure: 'PROVIDER_REFUSED', status: 403 }
      : outcomeFromStatus(response.status);
  return {
    ...refused,
    ...(response.status === 429
      ? { retryAfterMs: retryAfterMs(response.headers['retry-after']) }
      : {}),
    uncertain: write && response.status >= 500,
  };
}
const neverSent = (failure: string) =>
  [
    'UNREACHABLE',
    'TLS_FAILED',
    'BLOCKED_BY_POLICY',
    'AUTHENTICATION_FAILED',
    'UNSUPPORTED_CAPABILITY',
  ].includes(failure);

function parsed<T>(
  response: Extract<ProviderHttpResult, { ok: true }>,
  schema: z.ZodType<T>,
  write: boolean,
): RickpanelAnswer<T> {
  let json: unknown;
  try {
    json = JSON.parse(response.bodyText);
  } catch {
    return { ok: false, failure: 'MALFORMED_RESPONSE', status: response.status, uncertain: write };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, failure: 'MALFORMED_RESPONSE', status: response.status, uncertain: write };
}
