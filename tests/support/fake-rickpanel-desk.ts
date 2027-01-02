import type { FakeRickpanelRoutes, FakeRickpanelUser } from './fake-rickpanel';

/**
 * A RickPanel support desk, its connection words and its emergency recharge, on the fake
 * panel's socket. Written from the supplied OpenAPI extract alone. Where the extract is
 * silent (the sender words, the emergency's success body) this is an ASSUMPTION a live panel
 * can contradict, so nothing proven against it is a statement about a real installation.
 */
export interface FakeDeskMessage {
  readonly id: number;
  readonly sender: string;
  readonly sender_admin_username: string | null;
  readonly body: string;
  readonly created_at: string;
  readonly attachments: readonly {
    readonly id: number;
    readonly filename: string;
    readonly content_type: string;
    readonly size: number;
    readonly is_image: boolean;
  }[];
}
interface FakeDeskTicket {
  readonly id: number;
  readonly kind: 'user' | 'reseller';
  readonly subject: string;
  status: string;
  readonly username: string | null;
  unread: boolean;
  updated_at: string;
  readonly created_at: string;
  readonly messages: FakeDeskMessage[];
}

/** FastAPI's naive UTC: no zone at the end. */
const naive = (at: Date) => at.toISOString().slice(0, 23).replace('Z', '');

export class FakeRickpanelDesk {
  readonly tickets = new Map<number, FakeDeskTicket>();
  readonly files = new Map<number, { bytes: Uint8Array; contentType: string }>();
  /** Every request this desk answered, without any body. */
  readonly calls: string[] = [];
  /** Multipart bodies as they arrived, for the contract tests. */
  readonly replies: { ticket: number; contentType: string; raw: Buffer }[] = [];
  readonly emergencies: { path: string; hadManagementBearer: boolean }[] = [];
  readonly spent = new Set<string>();
  eligible = new Map<string, boolean | undefined>();
  words: (user: FakeRickpanelUser) => unknown = (user) => defaultWords(user);
  /** What the next reply does instead of answering. */
  nextReply: 'ok' | 'posted-then-500' | 'posted-then-drops' | 'not-posted-500' | '429' | '404' =
    'ok';
  emergency:
    'grants' | 'grants-then-drops' | 'drops' | 'ok-no-effect' | 400 | 403 | 404 | 409 | 429 =
    'grants';
  listStatus = 200;
  private ids = 100;
  next = () => (this.ids += 1);

  open(username: string | null, body: string, at = new Date(), kind: 'user' | 'reseller' = 'user') {
    const ticket: FakeDeskTicket = {
      id: this.next(),
      kind,
      subject: 'مشکل اتصال',
      status: 'open',
      username,
      unread: true,
      created_at: naive(at),
      updated_at: naive(at),
      messages: [],
    };
    this.tickets.set(ticket.id, ticket);
    this.say(ticket.id, 'user', body, at);
    return ticket.id;
  }

  say(
    id: number,
    sender: string,
    body: string,
    at = new Date(),
    attachments: FakeDeskMessage['attachments'] = [],
  ): number {
    const ticket = this.tickets.get(id);
    if (ticket === undefined) throw new Error('no such ticket');
    const message: FakeDeskMessage = {
      id: this.next(),
      sender,
      sender_admin_username: sender === 'admin' ? 'rick-admin' : null,
      body,
      created_at: naive(at),
      attachments,
    };
    ticket.messages.push(message);
    ticket.updated_at = naive(at);
    if (sender !== 'admin') {
      ticket.unread = true;
      // The contract: a customer's reply may reopen, an administrator's does not.
      if (ticket.status === 'closed') ticket.status = 'open';
    }
    return message.id;
  }

  private summary(ticket: FakeDeskTicket) {
    const last = ticket.messages.at(-1);
    return {
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      username: ticket.username,
      opened_by: ticket.username,
      unread: ticket.unread,
      message_count: ticket.messages.length,
      preview: last?.body.slice(0, 40) ?? null,
      last_from: last?.sender ?? null,
      created_at: ticket.created_at,
      updated_at: ticket.updated_at,
    };
  }
  private detail(ticket: FakeDeskTicket) {
    return { ...this.summary(ticket), messages: ticket.messages };
  }

  readonly routes: FakeRickpanelRoutes = (request) => {
    const { method, path } = request;
    const emergency = /^\/sub\/([^/]+)\/emergency$/u.exec(path);
    if (emergency !== null && method === 'POST') {
      this.emergencies.push({
        path,
        hadManagementBearer: request.hasAuthorization,
      });
      const user = [...request.users.values()].find((one) => one.subToken === emergency[1]);
      if (user === undefined) return { status: 404, json: { detail: 'Not Found' } };
      const grant = () => {
        user.status = 'active';
        this.spent.add(user.username);
        this.eligible.set(user.username, false);
      };
      const mode = this.emergency;
      if (mode === 'drops') return 'drop';
      if (mode === 'ok-no-effect') return { status: 200, json: {} };
      if (mode === 429) return { status: 429, json: {}, headers: { 'retry-after': '30' } };
      if (typeof mode === 'number') return { status: mode, json: { detail: 'refused' } };
      if (this.spent.has(user.username)) return { status: 409, json: { detail: 'already used' } };
      grant();
      return mode === 'grants-then-drops' ? 'drop' : { status: 200, json: 'ok' };
    }
    const support = path.startsWith('/api/support/');
    const words = /^\/api\/user\/([^/]+)\/words$/u.exec(path);
    const single = /^\/api\/user\/([^/]+)$/u.exec(path);
    if (!support && words === null && single === null) return null;
    if (!request.bearer) return { status: 401, json: { detail: 'Could not validate credentials' } };
    if (single !== null) {
      const user = request.users.get(decodeURIComponent(single[1] ?? ''));
      if (method !== 'GET' || user === undefined || !this.eligible.has(user.username)) return null;
      const eligible = this.eligible.get(user.username);
      return {
        status: 200,
        json: {
          username: user.username,
          status: user.status,
          created_at: '2026-01-01T00:00:00',
          expire: user.expire,
          data_limit: user.dataLimit,
          used_traffic: user.usedTraffic,
          subscription_url: `/sub/${user.username}/${user.subToken}`,
          sub_token: user.subToken,
          ...(eligible === undefined ? {} : { emergency_eligible: eligible }),
        },
      };
    }
    this.calls.push(`${method} ${path}`);
    if (words !== null) {
      const user = request.users.get(decodeURIComponent(words[1] ?? ''));
      return user === undefined
        ? { status: 404, json: { detail: 'User not found' } }
        : { status: 200, json: this.words(user) };
    }
    if (path === '/api/support/tickets' && method === 'GET') {
      if (this.listStatus !== 200)
        return { status: this.listStatus, json: {}, headers: { 'retry-after': '120' } };
      const kind = request.query.get('kind');
      return {
        status: 200,
        json: [...this.tickets.values()]
          .filter((ticket) => kind === null || ticket.kind === kind)
          .map((ticket) => this.summary(ticket)),
      };
    }
    const file = /^\/api\/support\/attachments\/(\d+)$/u.exec(path);
    if (file !== null) {
      const held = this.files.get(Number(file[1]));
      return held === undefined
        ? { status: 404, json: { detail: 'Not Found' } }
        : { status: 200, ...held };
    }
    const one = /^\/api\/support\/tickets\/(\d+)(?:\/(messages|close|reopen))?$/u.exec(path);
    const ticket = this.tickets.get(Number(one?.[1]));
    if (one === null || ticket === undefined) return { status: 404, json: { detail: 'Not Found' } };
    if (one[2] === undefined) {
      // Reading the conversation marks it read, which is the disclosed side effect.
      ticket.unread = false;
      return { status: 200, json: this.detail(ticket) };
    }
    if (one[2] === 'close' || one[2] === 'reopen') {
      ticket.status = one[2] === 'close' ? 'closed' : 'open';
      ticket.updated_at = naive(new Date());
      return { status: 200, json: this.detail(ticket) };
    }
    const mode = this.nextReply;
    this.nextReply = 'ok';
    if (mode === '429') return { status: 429, json: {}, headers: { 'retry-after': '60' } };
    if (mode === '404') return { status: 404, json: { detail: 'Not Found' } };
    if (mode === 'not-posted-500') return { status: 500, json: { detail: 'boom' } };
    // `multipart/form-data`, as the description says. JSON is refused like FastAPI refuses it.
    if (!request.contentType.startsWith('multipart/form-data'))
      return { status: 422, json: { detail: 'form required' } };
    this.replies.push({ ticket: ticket.id, contentType: request.contentType, raw: request.body });
    const body = /name="body"\r\n\r\n([\s\S]*?)\r\n--/u.exec(request.body.toString('utf8'))?.[1];
    this.say(ticket.id, 'admin', body ?? '');
    if (mode === 'posted-then-500') return { status: 500, json: { detail: 'boom' } };
    if (mode === 'posted-then-drops') return 'drop';
    return { status: 200, json: this.detail(ticket) };
  };
}

export function defaultWords(user: FakeRickpanelUser) {
  const personal = ['river', 'lamp', 'stone', 'paper', 'green', user.subToken.replace(/\W/gu, '')];
  const address = ['north', 'harbor', 'cloud', 'seven'];
  return {
    words: personal,
    address_words: address,
    phrase: [...address, ...personal].join(' '),
    tester: 'com.example.tester',
  };
}
