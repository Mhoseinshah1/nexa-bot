import { createHash } from 'node:crypto';
import {
  SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
  SUPPORT_AI_VISION_MAX_BYTES,
  isSystemContext,
  type BotInstanceId,
  type ScopeContext,
} from '@nexa/contracts';
import {
  telegramFetchFile,
  type TelegramFileOutcome,
  type TelegramFileRequest,
} from '../../../../infrastructure/telegram/fetch-file.js';
import type {
  BusinessConversationRepository,
  BusinessMessageRepository,
} from '../../../commerce/business-chats/application/ports.js';
import type {
  SupportImageLoad,
  SupportImageSource,
  TicketSupportPhotoIdentity,
  TicketSupportPhotoReader,
} from '../application/ports.js';
import {
  decodePngToRgb,
  encodeRgbPng,
  PngDecodeError,
} from '../../../../infrastructure/qr/png-codec.js';
import { sniffSupportImage } from '../domain/vision.js';
import { normalizeSupportJpeg } from '../../../../infrastructure/support-images/normalize-jpeg.js';
import type { ReviewedImageReference } from '../application/reviewed-support-media.js';

type TicketLocalImageLoad =
  | Extract<SupportImageLoad, { readonly outcome: 'SKIPPED' }>
  | (Extract<SupportImageLoad, { readonly outcome: 'LOADED' }> & {
      /** Local review evidence. Dispatch must revalidate it before any provider transfer. */
      readonly source: {
        readonly identity: TicketSupportPhotoIdentity;
        readonly tenantId: string;
        readonly botInstanceId: string;
        readonly messageSequence: bigint;
        readonly fileUniqueId: string;
        readonly normalizedSha256: string;
      };
    });

/**
 * TB6 — a customer's photo, fetched for a model (program §28).
 *
 * The transport is `telegramFetchFile`, the one Telegram file download this codebase has: it
 * refuses to run inside a transaction, sets `redirect: 'error'` on both legs (the token is in
 * the PATH of each), validates `file_path` against an allow-list before concatenating it,
 * enforces the byte bound on the declared size, the declared length AND while streaming, and
 * times each leg out. This class adds what is specific to support:
 *
 * - **Tenant scope.** The reference is read by tenant + conversation + message id together,
 *   and the token is the token of the bot THAT conversation belongs to, read by tenant. A
 *   message id from another conversation or tenant has no reference here, so it is never
 *   fetched with anybody's token.
 * - **The bound is `SUPPORT_AI_VISION_MAX_BYTES`**, and a declared size over it is refused
 *   before any network call.
 * - **Only a bounded PNG raster is prepared.** PNG uses checked inflate limits. JPEG uses
 *   a separate limited decoder and produces a fresh PNG without metadata. Preparing pixels
 *   does not authorize them for provider transfer. Telegram's declared type is ignored.
 * - **Nothing is logged and nothing is stored.** The URL holds the token; the outcome holds a
 *   closed reason and never the transport's text.
 */
export class TelegramSupportImageSource implements SupportImageSource {
  constructor(
    private readonly deps: {
      readonly conversations: Pick<BusinessConversationRepository, 'findById'>;
      readonly messages: Pick<BusinessMessageRepository, 'photoReference'>;
      readonly tickets?: TicketSupportPhotoReader;
      /** The ONE read this needs: an ACTIVE bot's token, by tenant and id. */
      readonly bots: {
        tokenForBotInstance(scope: ScopeContext, id: BotInstanceId): Promise<string | null>;
      };
      readonly apiBaseUrl: string;
      readonly fileBaseUrl: string;
      readonly timeoutMs?: number;
      readonly jpegNetworkSandbox?: string;
      /** The transport; injectable so a unit test does not need a socket. */
      readonly fetchFile?: (request: TelegramFileRequest) => Promise<TelegramFileOutcome>;
    },
  ) {}

  /** The caller resolves and rechecks the native reference on both sides of this local read. */
  loadForReview(scope: ScopeContext, reference: ReviewedImageReference): Promise<SupportImageLoad> {
    if (
      isSystemContext(scope) ||
      (scope.botInstanceId !== null && scope.botInstanceId !== reference.source.botInstanceId)
    )
      return Promise.resolve({ outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' });
    return this.fetchNormalized(scope, reference.source.botInstanceId, reference);
  }

  async load(
    scope: ScopeContext,
    input: {
      readonly conversationId: string;
      readonly messageId: string;
      readonly contentVersion?: number;
    },
  ): Promise<SupportImageLoad> {
    if (isSystemContext(scope)) return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    const conversation = await this.deps.conversations.findById(scope, input.conversationId);
    if (
      conversation === null ||
      (scope.botInstanceId !== null && conversation.botInstanceId !== scope.botInstanceId)
    ) {
      return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    }
    const identity = {
      conversationId: conversation.id,
      messageId: input.messageId,
      ...(input.contentVersion === undefined ? {} : { contentVersion: input.contentVersion }),
    };
    const reference = await this.deps.messages.photoReference(scope, identity);
    if (reference === null) return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    const loaded = await this.fetchNormalized(scope, conversation.botInstanceId, reference);
    if (loaded.outcome !== 'LOADED') return loaded;

    // A Telegram download can outlive an edit, deletion, or change in conversation control.
    const [current, currentConversation] = await Promise.all([
      this.deps.messages.photoReference(scope, identity),
      this.deps.conversations.findById(scope, conversation.id),
    ]);
    if (
      current === null ||
      current.fileId !== reference.fileId ||
      current.fileUniqueId !== reference.fileUniqueId ||
      current.fileSize !== reference.fileSize ||
      currentConversation === null ||
      currentConversation.botInstanceId !== conversation.botInstanceId ||
      currentConversation.customerId !== conversation.customerId ||
      currentConversation.controlEpoch !== conversation.controlEpoch ||
      currentConversation.state !== conversation.state
    )
      return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    return loaded;
  }

  /** Load an eligible Ticket photo locally. Normalization confers no provider permission. */
  async loadTicket(
    scope: ScopeContext,
    input: TicketSupportPhotoIdentity,
  ): Promise<TicketLocalImageLoad> {
    if (isSystemContext(scope)) return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    const identity = {
      ticketId: input.ticketId,
      messageId: input.messageId,
      customerId: input.customerId,
    };
    const reference = await this.deps.tickets?.photoReference(scope, identity);
    if (
      reference == null ||
      (scope.botInstanceId !== null && scope.botInstanceId !== reference.botInstanceId)
    ) {
      return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };
    }
    const loaded = await this.fetchNormalized(scope, reference.botInstanceId, reference);
    if (loaded.outcome !== 'LOADED') return loaded;
    const current = await this.deps.tickets?.photoReference(scope, identity);
    if (
      current?.botInstanceId !== reference.botInstanceId ||
      current.fileId !== reference.fileId ||
      current.fileUniqueId !== reference.fileUniqueId ||
      current.messageSequence !== reference.messageSequence ||
      current.fileSize !== reference.fileSize
    )
      return { outcome: 'SKIPPED', reason: 'NO_FILE_REFERENCE' };

    return {
      ...loaded,
      source: {
        identity,
        tenantId: scope.tenantId,
        botInstanceId: reference.botInstanceId,
        messageSequence: reference.messageSequence,
        fileUniqueId: reference.fileUniqueId,
        normalizedSha256: createHash('sha256').update(loaded.image.base64, 'base64').digest('hex'),
      },
    };
  }

  private async fetchNormalized(
    scope: ScopeContext,
    botInstanceId: string,
    reference: { readonly fileId: string; readonly fileSize: number | bigint | null },
  ): Promise<SupportImageLoad> {
    if (
      reference.fileSize !== null &&
      (reference.fileSize < 0 || reference.fileSize > SUPPORT_AI_VISION_MAX_BYTES)
    ) {
      return { outcome: 'SKIPPED', reason: 'TOO_LARGE' };
    }
    const token = await this.deps.bots.tokenForBotInstance(scope, botInstanceId as BotInstanceId);
    if (token === null) return { outcome: 'SKIPPED', reason: 'DOWNLOAD_FAILED' };
    const fetched = await (this.deps.fetchFile ?? telegramFetchFile)({
      token,
      apiBaseUrl: this.deps.apiBaseUrl,
      fileBaseUrl: this.deps.fileBaseUrl,
      timeoutMs: this.deps.timeoutMs ?? SUPPORT_AI_VISION_FETCH_TIMEOUT_MS,
      fileId: reference.fileId,
      maxBytes: SUPPORT_AI_VISION_MAX_BYTES,
    });
    if (fetched.outcome !== 'SUCCEEDED') {
      return {
        outcome: 'SKIPPED',
        reason: fetched.tooLarge === true ? 'TOO_LARGE' : 'DOWNLOAD_FAILED',
      };
    }
    // Defence in depth: the transport bounds the read, and the bound is re-checked here.
    if (fetched.bytes.byteLength > SUPPORT_AI_VISION_MAX_BYTES) {
      return { outcome: 'SKIPPED', reason: 'TOO_LARGE' };
    }
    const format = sniffSupportImage(fetched.bytes);
    if (format === 'image/jpeg') {
      const normalized = await normalizeSupportJpeg(fetched.bytes, this.deps.jpegNetworkSandbox);
      if (normalized.outcome === 'SKIPPED') return normalized;
      return {
        outcome: 'LOADED',
        image: { mediaType: 'image/png', base64: normalized.bytes.toString('base64') },
        byteSize: normalized.bytes.length,
      };
    }
    if (format !== 'image/png') {
      return { outcome: 'SKIPPED', reason: 'UNSUPPORTED_TYPE' };
    }
    let prepared: Uint8Array;
    try {
      prepared = encodeRgbPng(decodePngToRgb(fetched.bytes, 'STATIC_SCREENSHOT'));
    } catch (error) {
      if (!(error instanceof PngDecodeError)) throw error;
      return {
        outcome: 'SKIPPED',
        reason:
          error.problem === 'TOO_LARGE' ||
          error.problem === 'DIMENSIONS' ||
          error.problem === 'DECOMPRESSION_BOUND'
            ? 'TOO_LARGE'
            : 'UNSUPPORTED_TYPE',
      };
    }
    if (prepared.byteLength > SUPPORT_AI_VISION_MAX_BYTES) {
      return { outcome: 'SKIPPED', reason: 'TOO_LARGE' };
    }
    return {
      outcome: 'LOADED',
      image: { mediaType: 'image/png', base64: Buffer.from(prepared).toString('base64') },
      byteSize: prepared.byteLength,
    };
  }
}
