import {
  COMMERCE_ERROR_CODES,
  WELCOME_CAPTION_MAX,
  WELCOME_IMAGE_FLAG,
  WELCOME_MESSAGE_KEYS,
  errors,
  templateDefinition,
  welcomeMessageTestSchema,
  type ActorContext,
  type BotInstanceId,
  type CurrencyCode,
  type FeatureFlagKey,
  type IdempotencyStore,
  type ScopeContext,
  type TemplateKey,
  type TemplateValues,
  type TenantContext,
  type TenantMediaMimeType,
  type WelcomeMessageState,
  type WelcomeMessageTested,
  money,
} from '@nexa/contracts';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type {
  TenantMediaRecord,
  TenantMediaRepository,
} from '../../../control/media/application/ports.js';
import { NO_DECORATION, decorateAppearance } from './appearance-render.js';
import type { CustomerFileSource, CustomerMessenger, CustomerSendResult } from './ports.js';
import { startGreetingValues, type StartGreetingKey } from './start-greeting.js';

const SLOT = 'START_WELCOME';
const VIEW = 'settings.view';
const EDIT = 'settings.edit';

interface Deps extends AuthorizedMutationDeps {
  readonly media: Pick<TenantMediaRepository, 'find' | 'content'>;
  readonly features: {
    isEnabled(scope: ScopeContext, key: FeatureFlagKey, tx?: unknown): Promise<boolean>;
  };
  readonly render: (
    scope: TenantContext,
    key: TemplateKey,
    values: TemplateValues,
  ) => Promise<string>;
  readonly messenger: Pick<CustomerMessenger, 'send' | 'sendFile'>;
  /** The administrator's own chat with the bot they wrote to. */
  readonly testTargetFor: (
    scope: TenantContext,
    adminId: string,
  ) => Promise<{ readonly chatId: string; readonly botInstanceId: string } | null>;
  readonly salesCurrency: (scope: TenantContext) => Promise<CurrencyCode>;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
}

/** The picture `/start` carries, resolved for one shop. */
export interface WelcomeImage {
  readonly sha256: string;
  readonly mimeType: TenantMediaMimeType;
  bytes(): Promise<Uint8Array | null>;
}

const fileName = (mimeType: TenantMediaMimeType) =>
  mimeType === 'image/png' ? 'welcome.png' : 'welcome.jpg';

/**
 * Sends one photo with its words as the caption and the keyboard on it, and the words alone only
 * when Telegram DEFINITELY did not take the photo: refused, or over the caption bound and so never
 * asked. After a timeout or an unread answer the photo may be there, and nothing is sent again.
 *
 * Telegram's handle for a delivered picture is remembered for this process, so the bytes go up once
 * per bot and picture. A handle it no longer takes is a definite refusal: the bytes are sent.
 */
export class WelcomeImageSender {
  /** By bot and picture. Bounded: the oldest is let go. */
  private readonly handles = new Map<string, string>();
  constructor(
    private readonly messenger: Pick<CustomerMessenger, 'sendFile'>,
    private readonly limit = 500,
  ) {}

  async send(
    scope: TenantContext,
    message: {
      readonly chatId: string;
      readonly botInstanceId: BotInstanceId;
      readonly key: TemplateKey;
      readonly values: TemplateValues;
      readonly keyboard?: Parameters<CustomerMessenger['send']>[1]['keyboard'];
    },
    image: WelcomeImage,
    asText: () => Promise<CustomerSendResult>,
  ): Promise<{ readonly result: CustomerSendResult; readonly asText: boolean }> {
    const slot = `${message.botInstanceId}:${image.sha256}`;
    const photo = (source: CustomerFileSource) =>
      this.messenger.sendFile(scope, {
        chatId: message.chatId,
        botInstanceId: message.botInstanceId,
        kind: 'PHOTO',
        source,
        caption: { templateKey: message.key, values: message.values },
        captionWhole: true,
        ...(message.keyboard === undefined ? {} : { keyboard: message.keyboard }),
      });
    const words = async () => ({ result: await asText(), asText: true });
    const settled = (sent: CustomerSendResult): boolean =>
      sent.outcome !== 'REFUSED' || sent.reason === 'RECIPIENT_UNAVAILABLE';

    const handle = this.handles.get(slot);
    if (handle !== undefined) {
      const again = await photo({ kind: 'FILE_ID', fileId: handle });
      if (settled(again)) return { result: again, asText: false };
      this.handles.delete(slot);
      if (again.reason === 'CAPTION_OVER_BOUND') return words();
    }
    const bytes = await image.bytes();
    if (bytes === null) return words();
    const sent = await photo({
      kind: 'BYTES',
      bytes,
      fileName: fileName(image.mimeType),
      mimeType: image.mimeType,
    });
    if (sent.outcome === 'DELIVERED' && sent.file !== undefined) {
      if (this.handles.size >= this.limit) {
        const [oldest] = this.handles.keys();
        if (oldest !== undefined) this.handles.delete(oldest);
      }
      this.handles.set(slot, sent.file.fileId);
    }
    return settled(sent) ? { result: sent, asText: false } : words();
  }
}

/** The `/start` message's picture: whether it is used, how it reads, and a test to oneself. */
export class WelcomeMessageService {
  private readonly sender: WelcomeImageSender;
  constructor(private readonly deps: Deps) {
    this.sender = new WelcomeImageSender(deps.messenger);
  }

  /** For the bot's own turn: null is the ordinary text message. */
  async imageFor(scope: TenantContext): Promise<WelcomeImage | null> {
    if (!(await this.deps.features.isEnabled(scope, WELCOME_IMAGE_FLAG))) return null;
    return this.stored(scope);
  }

  send(...input: Parameters<WelcomeImageSender['send']>) {
    return this.sender.send(...input);
  }

  async state(scope: TenantContext, actor: ActorContext): Promise<WelcomeMessageState> {
    await this.deps.guard.check(scope, actor, VIEW);
    const [enabled, image, target, values] = await Promise.all([
      this.deps.features.isEnabled(scope, WELCOME_IMAGE_FLAG),
      this.deps.media.find(scope, SLOT),
      actor.id === null ? null : this.deps.testTargetFor(scope, actor.id),
      this.sample(scope),
    ]);
    return {
      enabled,
      image: image === null ? null : imageView(image),
      messages: await Promise.all(
        WELCOME_MESSAGE_KEYS.map(async (key) => {
          const { text } = decorateAppearance(
            await this.deps.render(scope, key, values),
            templateDefinition(key).format,
            NO_DECORATION,
          );
          return { key, text, length: text.length, fits: text.length <= WELCOME_CAPTION_MAX };
        }),
      ),
      mayTest: target !== null,
    };
  }

  /** The stored picture, for the page that shows it. */
  async image(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, VIEW);
    const found = await this.deps.media.content(scope, SLOT);
    if (found === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, 'No picture is stored.');
    }
    return found;
  }

  /** To the administrator who asks, and nobody else: the message with its picture, on or off. */
  async test(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<WelcomeMessageTested> {
    const { key, idempotencyKey } = welcomeMessageTestSchema.parse(input);
    const denial = { action: 'welcome_message.test', entityType: 'BotInstance', entityId: null };
    const requestHash = hashRequest({ key });
    const stored = `welcome_message.test:${String(actor.id)}:${idempotencyKey}`;
    // Claimed in its own transaction before the send: the same press never sends a second one.
    const claimed = await runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      EDIT,
      denial,
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return null;
        const { idempotency } = this.deps;
        if ((await idempotency.find(scope, 'WEB', stored, requestHash, tx)) !== null) return null;
        await rememberOnce(idempotency, scope, 'WEB', stored, requestHash, { claimed: true }, tx);
        return actor.id === null ? null : this.deps.testTargetFor(scope, actor.id);
      },
    );
    if (claimed === null) {
      throw errors.preconditionFailed(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Link your Telegram account and start the bot once to receive a test.',
        { reason: 'NO_TEST_CHAT' },
      );
    }
    const message = {
      chatId: claimed.chatId,
      botInstanceId: claimed.botInstanceId as BotInstanceId,
      key: key as StartGreetingKey,
      values: await this.sample(scope),
      keyboard: 'MAIN_MENU' as const,
    };
    const asText = () =>
      this.deps.messenger.send(scope, {
        chatId: message.chatId,
        botInstanceId: message.botInstanceId,
        templateKey: message.key,
        values: message.values,
        keyboard: message.keyboard,
      });
    const image = await this.stored(scope);
    const sent =
      image === null
        ? { result: await asText(), asText: false }
        : await this.sender.send(scope, message, image, asText);
    const outcome = outcomeOf(sent);
    await runAuthorizedMutation(this.deps, scope, actor, EDIT, denial, (tx) =>
      this.deps.audit.record(
        scope,
        actor,
        {
          ...denial,
          entityId: claimed.botInstanceId,
          before: null,
          after: { key, outcome },
          result: 'SUCCESS',
        },
        tx,
      ),
    );
    return { outcome };
  }

  private async stored(scope: TenantContext): Promise<WelcomeImage | null> {
    const found = await this.deps.media.find(scope, SLOT);
    if (found === null) return null;
    return {
      sha256: found.sha256,
      mimeType: found.mimeType,
      bytes: async () => (await this.deps.media.content(scope, SLOT))?.bytes ?? null,
    };
  }

  /** A made-up customer: nobody's name or balance is shown to an administrator here. */
  private async sample(scope: TenantContext): Promise<TemplateValues> {
    const now = this.deps.clock.now();
    return startGreetingValues({
      telegramUserId: '123456789',
      username: 'example_user',
      firstName: 'مشتری نمونه',
      balance: money(250_000n, await this.deps.salesCurrency(scope)),
      activeServices: 2,
      nearestExpiresAt: new Date(now.getTime() + 5 * 86_400_000),
      now,
    });
  }
}

function outcomeOf(sent: {
  readonly result: CustomerSendResult;
  readonly asText: boolean;
}): WelcomeMessageTested['outcome'] {
  switch (sent.result.outcome) {
    case 'DELIVERED':
      return sent.asText ? 'TEXT_ONLY' : 'SENT';
    case 'UNKNOWN':
      return 'UNCONFIRMED';
    case 'RATE_LIMITED':
      return 'RATE_LIMITED';
    case 'REFUSED':
      return 'NOT_SENT';
  }
}

const imageView = (row: TenantMediaRecord) => ({
  purpose: row.purpose,
  mimeType: row.mimeType,
  byteLength: row.byteLength,
  sha256: row.sha256,
  version: row.version,
  updatedAt: row.updatedAt.toISOString(),
});
