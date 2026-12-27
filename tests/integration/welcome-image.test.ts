import { createServer, type Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  TELEGRAM_SECRET_TOKEN_HEADER,
  WELCOME_IMAGE_FLAG,
  type ActorContext,
  type BotInstanceId,
  type TemplateKey,
} from '@nexa/contracts';
import type { ApiApp } from '../../apps/api/src/bootstrap';
import { seed, SEED_IDS } from '../../apps/api/src/infrastructure/persistence/seed';
import {
  adminActorFor,
  createAdmin,
  createApiApp,
  migrateOnce,
  resetDatabase,
  tenantA,
  tenantB,
  testConfig,
} from './harness';

const SECRET = 'a-sufficiently-long-secret-for-the-welcome';
const BOT = SEED_IDS.botA1 as BotInstanceId;
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('a picture for a test'),
]);

/** The `/start` answer with its picture: the real app and its webhook, over a stand-in Telegram. */
describe('the picture of the /start message', () => {
  let api: ApiApp;
  let telegram: Server;
  let owner: ActorContext;
  /** What reached the customer's chat, and what the stand-in answers `sendPhoto`. */
  let calls: { method: string; text: string }[] = [];
  let answer: 'OK' | 'REFUSE' | 'BROKEN' | 'LIMIT' = 'OK';
  let update = 710_000;
  let user = 961_000;
  let keys = 0;
  const key = () => `welcome-${String((keys += 1)).padStart(8, '0')}`;

  beforeAll(async () => {
    telegram = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const method = (request.url ?? '').split('/').at(-1) ?? '';
        if (method.startsWith('send')) {
          calls.push({ method, text: Buffer.concat(chunks).toString('utf8') });
        }
        const say = (status: number, body: object) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        };
        if (method === 'sendPhoto' && answer !== 'OK') {
          if (answer === 'REFUSE') {
            say(400, { ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID' });
          } else if (answer === 'LIMIT') {
            say(429, { ok: false, error_code: 429, parameters: { retry_after: 3 } });
          } else say(502, { ok: false });
          return;
        }
        say(200, {
          ok: true,
          result:
            method === 'getMe'
              ? { id: 7001, is_bot: true, username: 'welcome_bot' }
              : { message_id: 9, photo: [{ file_id: 'HANDLE', file_unique_id: 'U' }] },
        });
      });
    });
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const address = telegram.address();
    if (address === null || typeof address === 'string') throw new Error('no address');
    const config = testConfig({
      TELEGRAM_WEBHOOK_ENABLED: 'true',
      TELEGRAM_WEBHOOK_SECRET: SECRET,
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${String(address.port)}`,
    });
    await migrateOnce(config.DATABASE_URL);
    api = await createApiApp(config);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });
  beforeEach(async () => {
    const { db } = api.container.database;
    await resetDatabase(db);
    await seed(db, api.container.cipher);
    api.container.setInstallationTenant(tenantA.tenantId);
    owner = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'welcome', roleKeys: ['owner'] }),
    );
    calls = [];
    answer = 'OK';
  });

  /** Another picture each time: Telegram's handle for one outlives a test, as it outlives a turn. */
  const upload = (bytes: Buffer = Buffer.concat([PNG, Buffer.from(` #${key()}`)])) =>
    api.container.tenantMedia.upload(tenantA, owner, 'START_WELCOME', {
      mimeType: 'image/png',
      contentBase64: bytes.toString('base64'),
      idempotencyKey: key(),
    });
  const turnOn = (enabled = true) =>
    api.container.featureFlags.set(tenantA, owner, {
      key: WELCOME_IMAGE_FLAG,
      enabled,
      expectedVersion: null,
      idempotencyKey: key(),
    });
  const start = async (from = (user += 1), text = '/start') => {
    const at = calls.length;
    const response = await api.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: `/telegram/webhook/${BOT}`,
        headers: { [TELEGRAM_SECRET_TOKEN_HEADER]: SECRET },
        payload: {
          update_id: (update += 1),
          message: {
            message_id: update,
            date: 1,
            text,
            from: { id: from, is_bot: false, first_name: 'مینا' },
            chat: { id: from, type: 'private' },
          },
        },
      } as never);
    expect(response.statusCode).toBe(201);
    return calls.slice(at);
  };
  const methods = (sent: readonly { method: string }[]) => sent.map((one) => one.method);

  it('is the text message it always was until a picture is stored AND switched on', async () => {
    expect(methods(await start())).toEqual(['sendMessage']);
    await upload();
    expect(methods(await start())).toEqual(['sendMessage']);
    await turnOn();
    expect(methods(await start())).toEqual(['sendPhoto']);
    await api.container.tenantMedia.clear(tenantA, owner, 'START_WELCOME', {
      idempotencyKey: key(),
    });
    expect(methods(await start())).toEqual(['sendMessage']);
  });

  it('is one photo with the greeting, its variables and the same main menu under it', async () => {
    const [plain] = await start();
    await upload();
    await turnOn();
    const sent = await start();
    expect(methods(sent)).toEqual(['sendPhoto']);
    const photo = sent[0]?.text ?? '';
    expect(photo).toContain('a picture for a test');
    expect(photo).toContain('مینا');
    const keyboard = (JSON.parse(plain?.text ?? '{}') as { reply_markup: { keyboard: unknown } })
      .reply_markup;
    expect(photo).toContain(JSON.stringify(keyboard));
    // The next one names the picture by the handle Telegram gave, and uploads nothing.
    const again = await start();
    expect(JSON.parse(again[0]?.text ?? '{}')).toMatchObject({
      photo: 'HANDLE',
      reply_markup: keyboard,
    });
    // Another picture has no handle yet.
    await upload(Buffer.concat([PNG, Buffer.from('2')]));
    expect((await start())[0]?.text).toContain('a picture for a test2');
  });

  it('sends the words alone only when the photo was definitely not taken', async () => {
    await upload();
    await turnOn();
    answer = 'REFUSE';
    expect(methods(await start())).toEqual(['sendPhoto', 'sendMessage']);
    // A handle Telegram no longer takes: the bytes are tried once before the words.
    answer = 'OK';
    await start();
    answer = 'REFUSE';
    expect(methods(await start())).toEqual(['sendPhoto', 'sendPhoto', 'sendMessage']);
    // It may have arrived: nothing is sent again.
    answer = 'BROKEN';
    expect(methods(await start())).toEqual(['sendPhoto']);
    answer = 'LIMIT';
    expect(methods(await start())).toEqual(['sendPhoto']);
  });

  it('sends a greeting too long for a caption as text, whole, without asking for a photo', async () => {
    await upload();
    await turnOn();
    const long = `${'سلام '.repeat(260)}پایان`;
    for (const template of ['bot.start.welcome', 'bot.start.welcome_back'] as TemplateKey[]) {
      await api.container.templatesService.set(tenantA, owner, {
        idempotencyKey: key(),
        key: template,
        body: long,
        expectedVersion: null,
        expectedRevision: null,
      });
    }
    const sent = await start();
    expect(methods(sent)).toEqual(['sendMessage']);
    expect(sent[0]?.text).toContain('پایان');
    const state = await api.container.welcomeMessage.state(tenantA, owner);
    expect(state.messages.map((one) => one.fits)).toEqual([false, false]);
  });

  it('is one shop’s own, and only its editors’ to test, to themselves', async () => {
    await upload();
    await turnOn();
    expect(await api.container.welcomeMessage.imageFor(tenantA)).not.toBeNull();
    expect(await api.container.welcomeMessage.imageFor(tenantB)).toBeNull();
    const press = (idempotencyKey = key()) =>
      api.container.welcomeMessage.test(tenantA, owner, {
        key: 'bot.start.welcome',
        idempotencyKey,
      });
    await expect(press()).rejects.toMatchObject({ details: { reason: 'NO_TEST_CHAT' } });
    expect(await api.container.welcomeMessage.state(tenantA, owner)).toMatchObject({
      enabled: true,
      mayTest: false,
      image: { mimeType: 'image/png' },
    });

    await start(961_999);
    await api.container.database.db.execute(
      sql`UPDATE admins SET telegram_user_id = '961999' WHERE id = ${owner.id}`,
    );
    calls = [];
    const one = key();
    expect(await press(one)).toEqual({ outcome: 'SENT' });
    // The same press again sends nothing more.
    await expect(press(one)).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toContain('961999');
    expect(calls[0]?.text).toContain('مشتری نمونه');
    answer = 'REFUSE';
    expect(await press()).toEqual({ outcome: 'TEXT_ONLY' });
    answer = 'BROKEN';
    expect(await press()).toEqual({ outcome: 'UNCONFIRMED' });

    const reader = adminActorFor(
      await createAdmin(api.container, tenantA, { username: 'reader', roleKeys: ['observer'] }),
    );
    calls = [];
    await expect(
      api.container.welcomeMessage.test(tenantA, reader, {
        key: 'bot.start.welcome',
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ kind: 'PERMISSION_DENIED' });
    expect(calls).toHaveLength(0);
  });
});
