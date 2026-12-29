import { createHash } from 'node:crypto';
import {
  CATALOG_IMAGE_MAX_SIDE,
  COMMERCE_ERROR_CODES,
  NexaError,
  CONTROL_ERROR_CODES,
  DEFAULT_MINIAPP_DESIGN,
  MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
  MINIAPP_IMAGE_SLOTS,
  PLATFORM_ERROR_CODES,
  errors,
  miniAppAppearanceSchema,
  type ActorContext,
  type ArtShop,
  type ProductArtwork,
  type SaveCatalogArt,
  type AuditWriter,
  type BotInstanceId,
  type Clock,
  type IdempotencyStore,
  type MiniAppAppearance,
  type MiniAppImageSlot,
  type OperationalEventRecorder,
  type SaveMiniAppAppearance,
  type SaveMiniAppAppearanceResponse,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import { assignArtwork, artKey, resolveArtwork } from './catalog-art.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { decodeVerified } from '../../media/application/tenant-media.service.js';
import type {
  AppearanceImage,
  AppearanceImageChanges,
  MiniAppAppearanceRepository,
} from './ports.js';

interface Dependencies {
  readonly normalizeCatalogImage: (
    bytes: Uint8Array,
  ) => Promise<
    | { outcome: 'NORMALIZED'; bytes: Buffer }
    | { outcome: 'SKIPPED'; reason: 'UNSUPPORTED_TYPE' | 'TOO_LARGE' | 'OVER_LIMIT' }
  >;
  readonly repository: MiniAppAppearanceRepository;
  readonly guard: PermissionGuard;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

// Design slots keep original bytes and do not enter the catalogue decoder.
const DESIGN_IMAGE_MAX_SIDE = 4096;

function pngDimensions(bytes: Buffer): readonly [number, number] | null {
  if (
    bytes.length < 45 ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    bytes.readUInt32BE(bytes.length - 12) !== 0 ||
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND'
  )
    return null;
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function jpegDimensions(bytes: Buffer): readonly [number, number] | null {
  if (bytes.length < 10 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  for (let cursor = 2; cursor + 4 <= bytes.length;) {
    if (bytes[cursor++] !== 0xff) return null;
    while (bytes[cursor] === 0xff) cursor += 1;
    if (cursor + 3 > bytes.length) return null;
    const marker = bytes[cursor++]!;
    const size = bytes.readUInt16BE(cursor);
    if (size < 2 || cursor + size > bytes.length) return null;
    // The image bounds are in a Start Of Frame before the compressed scan.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return size >= 8 ? [bytes.readUInt16BE(cursor + 5), bytes.readUInt16BE(cursor + 3)] : null;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    cursor += size;
  }
  return null;
}

function unpackImages(
  input: SaveMiniAppAppearance['images'],
  maxSide: number,
): AppearanceImageChanges {
  const changes: AppearanceImageChanges = {};
  for (const slot of MINIAPP_IMAGE_SLOTS) {
    const upload = input[slot];
    if (upload === undefined) continue;
    if (upload === null) {
      changes[slot] = null;
      continue;
    }
    const bytes = decodeVerified(upload.mimeType, upload.contentBase64);
    if (bytes.byteLength > MINIAPP_APPEARANCE_IMAGE_MAX_BYTES) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.MEDIA_INVALID,
        'The image exceeds the size limit.',
        {
          reason: 'TOO_LARGE',
          maxBytes: MINIAPP_APPEARANCE_IMAGE_MAX_BYTES,
        },
      );
    }
    const buffer = Buffer.from(bytes);
    if (buffer.toString('base64') !== upload.contentBase64) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.MEDIA_INVALID,
        'The image must be valid Base64.',
        {
          reason: 'INVALID_BASE64',
        },
      );
    }
    const dimensions =
      upload.mimeType === 'image/png' ? pngDimensions(buffer) : jpegDimensions(buffer);
    if (dimensions === null || dimensions.some((side) => side < 1)) {
      throw errors.validation(COMMERCE_ERROR_CODES.MEDIA_INVALID, 'Invalid image header.', {
        reason: 'UNREADABLE',
      });
    }
    if (dimensions.some((side) => side > maxSide)) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.MEDIA_INVALID,
        'The image header or dimensions are invalid.',
        {
          reason: 'IMAGE_DIMENSIONS_INVALID',
          maxSide,
        },
      );
    }
    changes[slot] = {
      bytes,
      mimeType: upload.mimeType,
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  return changes;
}

const DEFAULT_APPEARANCE: MiniAppAppearance = {
  version: 0,
  design: DEFAULT_MINIAPP_DESIGN,
  images: { banner: null, vpn: null, digital: null },
};

export class MiniAppAppearanceService {
  constructor(private readonly deps: Dependencies) {}

  async catalog(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
    shop: ArtShop,
    preview = false,
  ) {
    await this.deps.guard.check(scope, actor, 'settings.view');
    await this.deps.guard.check(
      scope,
      actor,
      shop === 'vpn' ? 'catalog.view' : 'digital.catalog.view',
    );
    await this.requireBot(scope, botId);
    const state = await this.deps.repository.art(scope, botId, shop);
    const targets = await this.deps.repository.targets(scope, shop, undefined, undefined, preview);
    const resolve = resolveArtwork(state, targets);
    return {
      version: state.version,
      enabled: state.enabled,
      entries: targets.map(({ id, title, category, variant, parent }) => {
        const digest = state.bindings[artKey(category, id, variant)] ?? null;
        const inherited =
          preview && !category && !digest
            ? resolve(variant && parent ? parent : id)?.[0]
            : undefined;
        return {
          id,
          title,
          category,
          digest,
          ...(variant ? { variant } : {}),
          ...(inherited ? { inherited } : {}),
        };
      }),
    };
  }

  async decorateOrders<T extends { id: string }>(
    scope: TenantContext,
    botId: BotInstanceId,
    orders: T[],
  ) {
    const products = await this.deps.repository.digitalProductsForOrders(
      scope,
      orders.map((row) => row.id),
    );
    const images = await this.decorate(
      scope,
      botId,
      'digital',
      [...products].map(([orderId, { productId, variantId }]) => ({
        id: productId,
        orderId,
        variantId,
      })),
    );
    const byId = new Map(images.map((row) => [row.orderId, row.artwork]));
    return orders.map((row) => ({ ...row, artwork: byId.get(row.id) }));
  }

  async decorate<T extends { id: string; variantId?: string; variants?: { id: string }[] }>(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    rows: T[],
    includeVariants = false,
  ): Promise<(T & { artwork: ProductArtwork })[]> {
    if (!rows.length) return [];
    const state = await this.deps.repository.art(scope, botId, shop);
    const targets =
      state.enabled && Object.keys(state.bindings).length
        ? await this.deps.repository.targets(
            scope,
            shop,
            undefined,
            rows.map((row) => row.id),
          )
        : [];
    const resolve = resolveArtwork(state, targets);
    return rows.map((row) => {
      const artwork = resolve(row.id, shop === 'digital' ? row.variantId : undefined);
      if (!includeVariants || !state.enabled || shop !== 'digital' || !row.variants)
        return { ...row, artwork };
      const variants = row.variants.map((item) => {
        const imageDigest = state.bindings[artKey(false, item.id, true)];
        return imageDigest ? { ...item, imageDigest } : item;
      });
      return { ...row, artwork, variants };
    });
  }

  async adminCatalogImage(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
    shop: ArtShop,
    digest: string,
  ) {
    await this.deps.guard.check(scope, actor, 'settings.view');
    await this.deps.guard.check(
      scope,
      actor,
      shop === 'vpn' ? 'catalog.view' : 'digital.catalog.view',
    );
    await this.requireBot(scope, botId);
    return this.readCatalogImage(scope, botId, shop, digest, 'ADMIN');
  }

  async catalogImage(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    digest: string,
    revalidate = false,
  ): Promise<Buffer | 'NOT_MODIFIED' | null> {
    if (revalidate) {
      const current = await this.deps.repository.asset(scope, botId, shop, digest, 'REVALIDATE');
      return current ? 'NOT_MODIFIED' : null;
    }
    return this.readCatalogImage(scope, botId, shop, digest, 'PUBLIC');
  }

  private async readCatalogImage(
    scope: TenantContext,
    botId: BotInstanceId,
    shop: ArtShop,
    digest: string,
    audience: 'ADMIN' | 'PUBLIC',
  ) {
    const bytes = (await this.deps.repository.asset(scope, botId, shop, digest, audience))?.bytes;
    return bytes && createHash('sha256').update(bytes).digest('hex') === digest ? bytes : null;
  }

  async saveCatalog(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
    shop: ArtShop,
    input: SaveCatalogArt,
  ) {
    const permission: 'catalog.edit' | 'digital.catalog.edit' =
      shop === 'vpn' ? 'catalog.edit' : 'digital.catalog.edit';
    const denial = {
      action: 'miniapp_catalog_art.save',
      entityType: 'MiniAppCatalogArt',
      entityId: botId,
      relatedPermissions: [permission] as const,
    };
    try {
      await this.deps.guard.check(scope, actor, 'settings.edit');
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, 'settings.edit', denial, error);
      throw error;
    }
    await this.requireBot(scope, botId);
    const change = input.change;
    const upload = change.kind === 'assign' ? change.image : null;
    const raw = upload ? unpackImages({ [shop]: upload }, CATALOG_IMAGE_MAX_SIDE)[shop] : null;
    const requestHash = hashRequest({
      action: denial.action,
      botId,
      shop,
      actor: actor.id,
      version: input.expectedVersion,
      change: change.kind === 'assign' ? { ...change, image: raw?.sha256 ?? null } : change,
    });
    const replay = (tx?: TransactionScope) =>
      this.deps.idempotency.find<{ version: number; changed: number }>(
        scope,
        actor.surface,
        input.idempotencyKey,
        requestHash,
        tx,
      );
    const prior = await replay();
    if (prior) return prior.result;
    let image = null;
    if (raw) {
      const decoded = await this.deps.normalizeCatalogImage(raw.bytes);
      if (decoded.outcome === 'SKIPPED') {
        if (decoded.reason === 'OVER_LIMIT') {
          throw new NexaError({
            kind: 'UPSTREAM_UNAVAILABLE',
            code: CONTROL_ERROR_CODES.IMAGE_PROCESSOR_UNAVAILABLE,
            message: 'The image processor is temporarily unavailable.',
          });
        }
        throw errors.validation(COMMERCE_ERROR_CODES.MEDIA_INVALID, 'Image normalization failed.', {
          reason: decoded.reason === 'TOO_LARGE' ? 'TOO_LARGE' : 'UNREADABLE',
        });
      }
      image = {
        digest: createHash('sha256').update(decoded.bytes).digest('hex'),
        bytes: decoded.bytes,
      };
    }
    const asset = image;
    return runAuthorizedMutation(this.deps, scope, actor, 'settings.edit', denial, async (tx) => {
      await this.deps.guard.check(scope, actor, permission, tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx)))
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'Inactive installation.',
        );
      await this.requireBot(scope, botId, tx);
      const before = await this.deps.repository.art(scope, botId, shop, tx);
      const recorded = await replay(tx);
      if (recorded) return recorded.result;
      const targets =
        change.kind === 'assign'
          ? await this.deps.repository.targets(scope, shop, tx, undefined, change.variant)
          : [];
      const { next, changed, removed } = assignArtwork(
        before,
        targets,
        input,
        asset?.digest ?? null,
      );
      if (
        changed &&
        !(await this.deps.repository.setArt(
          scope,
          botId,
          shop,
          next,
          asset,
          removed,
          this.deps.clock.now(),
          tx,
        ))
      ) {
        const concurrent = await replay(tx);
        if (concurrent) return concurrent.result;
        throw errors.conflict(
          CONTROL_ERROR_CODES.VERSION_CONFLICT,
          'Catalogue artwork has changed.',
        );
      }
      const result = { version: next.version, changed };
      if (changed)
        await this.deps.audit.record(
          scope,
          actor,
          {
            ...denial,
            before: { version: before.version },
            after: {
              shop,
              ...result,
              enabled: next.enabled,
              digest: asset?.digest ?? null,
              targets: change.kind === 'assign' ? change.ids : [],
              ...(change.kind === 'assign'
                ? { target: change.category ? 'category' : change.variant ? 'variant' : 'product' }
                : {}),
            },
            result: 'SUCCESS',
          },
          tx,
        );
      await rememberOnce(
        this.deps.idempotency,
        scope,
        actor.surface,
        input.idempotencyKey,
        requestHash,
        result,
        tx,
      );
      return result;
    });
  }

  async view(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
  ): Promise<MiniAppAppearance> {
    await this.deps.guard.check(scope, actor, 'settings.view');
    await this.requireBot(scope, botId);
    return (await this.deps.repository.read(scope, botId)) ?? DEFAULT_APPEARANCE;
  }

  async forShop(scope: TenantContext, botId: BotInstanceId): Promise<MiniAppAppearance | null> {
    const saved = miniAppAppearanceSchema.safeParse(await this.deps.repository.read(scope, botId));
    return saved.success ? saved.data : null;
  }

  async imageForAdmin(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
    slot: MiniAppImageSlot,
  ): Promise<AppearanceImage | null> {
    await this.deps.guard.check(scope, actor, 'settings.view');
    await this.requireBot(scope, botId);
    return this.deps.repository.image(scope, botId, slot);
  }

  async publishedImage(
    scope: TenantContext,
    botId: BotInstanceId,
    slot: MiniAppImageSlot,
    digest: string,
  ): Promise<AppearanceImage | null> {
    const image = await this.deps.repository.image(scope, botId, slot);
    return image?.sha256 === digest ? image : null;
  }

  async save(
    scope: TenantContext,
    actor: ActorContext,
    botId: BotInstanceId,
    input: SaveMiniAppAppearance,
  ): Promise<SaveMiniAppAppearanceResponse> {
    const denial = {
      action: 'miniapp_appearance.save',
      entityType: 'MiniAppAppearance',
      entityId: botId,
    };
    try {
      await this.deps.guard.check(scope, actor, 'settings.edit');
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, 'settings.edit', denial, error);
      throw error;
    }
    await this.requireBot(scope, botId);
    const changes = unpackImages(input.images, DESIGN_IMAGE_MAX_SIDE);
    // Retain only metadata in hashes, audit and idempotency responses.
    const imageMetadata: Partial<MiniAppAppearance['images']> = {};
    for (const slot of MINIAPP_IMAGE_SLOTS) {
      const change = changes[slot];
      if (change !== undefined) {
        imageMetadata[slot] =
          change === null
            ? null
            : {
                mimeType: change.mimeType,
                byteLength: change.byteLength,
                sha256: change.sha256,
              };
      }
    }
    const requestHash = hashRequest({
      action: denial.action,
      botId,
      expectedVersion: input.expectedVersion,
      design: input.design,
      images: imageMetadata,
    });
    const replay = (tx?: TransactionScope) =>
      this.deps.idempotency.find<SaveMiniAppAppearanceResponse>(
        scope,
        actor.surface,
        input.idempotencyKey,
        requestHash,
        tx,
      );
    const recorded = await replay();
    if (recorded !== null) return recorded.result;

    return runAuthorizedMutation(this.deps, scope, actor, 'settings.edit', denial, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
          'This installation has stopped accepting work.',
        );
      }
      await this.requireBot(scope, botId, tx);
      const before = (await this.deps.repository.read(scope, botId, tx)) ?? DEFAULT_APPEARANCE;
      if (before.version !== input.expectedVersion) return this.concurrent(replay, tx);
      const next = {
        version: before.version + 1,
        design: input.design,
        images: { ...before.images, ...imageMetadata },
      };
      if (
        hashRequest({ design: before.design, images: before.images }) ===
        hashRequest({ design: next.design, images: next.images })
      ) {
        const result = { ...before, changed: false };
        await rememberOnce(
          this.deps.idempotency,
          scope,
          actor.surface,
          input.idempotencyKey,
          requestHash,
          result,
          tx,
        );
        return result;
      }
      if (
        !(await this.deps.repository.save(
          scope,
          botId,
          before.version,
          next,
          changes,
          this.deps.clock.now(),
          tx,
        ))
      ) {
        return this.concurrent(replay, tx);
      }
      await this.deps.audit.record(
        scope,
        actor,
        { ...denial, before, after: next, result: 'SUCCESS' },
        tx,
      );
      const result = { ...next, changed: true };
      await rememberOnce(
        this.deps.idempotency,
        scope,
        actor.surface,
        input.idempotencyKey,
        requestHash,
        result,
        tx,
      );
      return result;
    });
  }

  private async concurrent(
    replay: (tx: TransactionScope) => Promise<{ result: SaveMiniAppAppearanceResponse } | null>,
    tx: TransactionScope,
  ): Promise<SaveMiniAppAppearanceResponse> {
    const recorded = await replay(tx);
    if (recorded !== null) return recorded.result;
    throw errors.conflict(
      CONTROL_ERROR_CODES.VERSION_CONFLICT,
      'The Mini App design changed since it was opened.',
    );
  }

  private async requireBot(
    scope: TenantContext,
    botId: BotInstanceId,
    tx?: TransactionScope,
  ): Promise<void> {
    if (!(await this.deps.repository.botExists(scope, botId, tx))) {
      throw errors.notFound(PLATFORM_ERROR_CODES.TENANT_NOT_FOUND, 'Unknown bot instance.');
    }
  }
}
