import {
  COMMERCE_ERROR_CODES,
  DIGITAL_STOCK_MAX_UPLOAD_BYTES,
  MINIAPP_ERROR_CODES,
  NexaError,
  digitalInventoryConfirmSchema,
  digitalInventoryPreviewSchema,
  errors,
  type ActorContext,
  type Clock,
  type DigitalInventoryPreview,
  type DigitalInventoryReceipt,
  type DigitalInventoryReveal,
  type EncryptedSecret,
  type IdGenerator,
  type IdempotencyStore,
  type SecretCipher,
  type TenantContext,
} from '@nexa/contracts';
import { z } from 'zod';
import {
  type DrizzleUnitOfWork,
  type TransactionScope,
  requireTenantId,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
  type MutationDenial,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { refuseImpersonatedSecretWrite } from '../../../platform/identity/application/impersonation.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { CustomerRecord } from '../../customers/application/ports.js';
import type { MiniAppContext } from '../../miniapp/application/miniapp-session.service.js';
import type { InventoryRepository } from './ports.js';

const PREVIEW_TTL_SECONDS = 10 * 60;
const REVEALS_PER_MINUTE = 10;
const TELEGRAM_DELIVERY_PAGE_SIZE = 6;
const INTAKE_ACTION = 'digital.inventory.ingest';
const INTAKE_ENTITY = 'DigitalInventoryIntake';
const INTAKE_DENIAL = { action: INTAKE_ACTION, entityType: INTAKE_ENTITY, entityId: null };
const REVEAL_ACTION = 'digital_inventory.reveal';
const sealedPreview = digitalInventoryPreviewSchema.extend({
  actorId: z.uuid(),
  expectedCount: z.number().int().nonnegative(),
  expiresPreviewAt: z.number().int(),
});
type PreviewInput = z.infer<typeof digitalInventoryPreviewSchema>;

interface TelegramDeliveryContext {
  scope: TenantContext;
  customer: Pick<CustomerRecord, 'id' | 'telegramUserId'>;
  privateChatId: string;
  updateKey: string;
}

interface RevealInput {
  orderId: string;
  allocationId: string;
  requestKey: string;
}

interface PreviewCache {
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
  get(key: string): Promise<string | null>;
}

interface InventoryDeps extends AuthorizedMutationDeps {
  uow: DrizzleUnitOfWork;
  repository: InventoryRepository;
  cipher: SecretCipher;
  cache: PreviewCache;
  idempotency: IdempotencyStore;
  scopeActivity: ScopeActivityReader;
  outbox: OutboxWriter;
  clock: Clock;
  ids: IdGenerator;
}

export class DigitalInventoryService {
  constructor(private readonly deps: InventoryDeps) {}

  async list(scope: TenantContext, actor: ActorContext) {
    const tenantId = requireTenantId(scope);
    await this.deps.guard.check(scope, actor, 'digital.inventory.view');
    return this.deps.uow.runSnapshot(scope, (tx) =>
      this.deps.repository.list(tenantId, this.deps.clock.now(), tx),
    );
  }

  async preview(
    scope: TenantContext,
    actor: ActorContext,
    command: unknown,
  ): Promise<DigitalInventoryPreview> {
    const tenantId = requireTenantId(scope);
    await this.assertIntakePermission(scope, actor, INTAKE_DENIAL);
    const parsed = digitalInventoryPreviewSchema.safeParse(command);
    if (!parsed.success) throw invalidIntake();
    const input = parsed.data;
    const actorId = adminId(actor);
    validateInput(input, this.deps.clock.now());
    const fresh = await this.deps.uow.runSnapshot(scope, (tx) => this.unseen(tenantId, input, tx));
    const previewId = this.deps.ids.uuid();
    const sealed = this.deps.cipher.encrypt(
      JSON.stringify({
        ...input,
        actorId,
        expectedCount: fresh.size,
        expiresPreviewAt: this.deps.clock.now().getTime() + PREVIEW_TTL_SECONDS * 1000,
      }),
      previewCipherContext(tenantId, previewId),
    );
    await this.deps.cache.put(
      cacheKey(tenantId, previewId),
      JSON.stringify(sealed),
      PREVIEW_TTL_SECONDS,
    );
    return { previewId, newCount: fresh.size, duplicateCount: input.codes.length - fresh.size };
  }

  async confirm(
    scope: TenantContext,
    actor: ActorContext,
    command: unknown,
  ): Promise<DigitalInventoryReceipt> {
    const tenantId = requireTenantId(scope);
    await this.assertIntakePermission(scope, actor, INTAKE_DENIAL);
    const parsed = digitalInventoryConfirmSchema.safeParse(command);
    if (!parsed.success) throw invalidIntake();
    const { previewId, typedCount } = parsed.data;
    const denial = { ...INTAKE_DENIAL, entityId: previewId };
    const actorId = adminId(actor);
    const requestKey = `digital.inventory:${previewId}`;
    const requestHash = hashRequest({ actorId, previewId, typedCount });
    const committed = await this.deps.idempotency.find<DigitalInventoryReceipt>(
      scope,
      'WEB',
      requestKey,
      requestHash,
    );
    if (committed !== null) return committed.result;

    // Redis is a bounded, encrypted scratchpad. Never call it inside the database transaction.
    const raw = await this.deps.cache.get(cacheKey(tenantId, previewId));

    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'digital.inventory.ingest',
      denial,
      async (tx) => {
        await this.deps.repository.lock(tx, `digital-intake-request:${tenantId}:${previewId}`);
        const replay = await this.deps.idempotency.find<DigitalInventoryReceipt>(
          scope,
          'WEB',
          requestKey,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw intakeConflict();
        if (raw === null) throw intakeConflict();

        const draft = openPreview(this.deps.cipher, raw, tenantId, previewId);
        if (draft.actorId !== actorId || draft.expectedCount !== typedCount || typedCount < 1)
          throw intakeConflict();
        await this.deps.repository.lock(
          tx,
          `digital-intake-variant:${tenantId}:${draft.variantId}`,
        );
        const fresh = await this.unseen(tenantId, draft, tx);
        const now = this.deps.clock.now();
        if (fresh.size !== typedCount || draft.expiresPreviewAt <= now.getTime())
          throw intakeConflict();
        validateInput(draft, now);

        const rows = [...fresh].map((code) => {
          const id = this.deps.ids.uuid();
          const sealed = this.deps.cipher.encrypt(code, cipherContext(tenantId, id));
          return {
            id,
            tenantId,
            variantId: draft.variantId,
            codeCiphertext: sealed.ciphertext,
            codeKeyId: sealed.keyId,
            expiresAt: draft.expiresAt === null ? null : new Date(draft.expiresAt),
            createdAt: now,
          };
        });
        await this.deps.repository.insert(rows, tx);
        const result = { insertedCount: rows.length };
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: INTAKE_ACTION,
            entityType: INTAKE_ENTITY,
            entityId: previewId,
            before: null,
            after: { variantId: draft.variantId, count: result.insertedCount },
            result: 'SUCCESS',
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'DigitalInventoryIngested',
          aggregateType: 'DigitalVariant',
          aggregateId: tenantAggregateId(tenantId, draft.variantId),
          payload: { variantId: draft.variantId, count: result.insertedCount },
        });
        await rememberOnce(
          this.deps.idempotency,
          scope,
          'WEB',
          requestKey,
          requestHash,
          result,
          tx,
        );
        return result;
      },
    );
  }

  async reveal(
    context: Pick<MiniAppContext, 'scope' | 'customer' | 'botInstanceId' | 'sessionId'>,
    actor: ActorContext,
    input: RevealInput,
  ): Promise<DigitalInventoryReveal> {
    const { scope, botInstanceId, sessionId, customer } = context;
    if (
      actor.type !== 'SYSTEM_JOB' ||
      actor.surface !== 'MINI_APP' ||
      actor.id !== `miniapp:${sessionId}`
    ) {
      throw revealNotFound();
    }
    return this.disclose(scope, actor, customer.id, botInstanceId, input);
  }

  async telegramDeliveryPage(
    context: TelegramDeliveryContext,
    actor: ActorContext,
    input: { orderId: string; after: string | null },
  ) {
    const botInstanceId = this.telegramDeliveryBot(context, actor);
    const { scope, customer } = context;
    const tenantId = requireTenantId(scope);
    return this.deps.uow.runSnapshot(scope, async (tx) => {
      await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw revealNotFound();
      const rows = await this.deps.repository.deliveredAllocationIds(
        {
          tenantId,
          customerId: customer.id,
          botInstanceId,
          orderId: input.orderId,
          now: this.deps.clock.now(),
        },
        input.after,
        TELEGRAM_DELIVERY_PAGE_SIZE + 1,
        tx,
      );
      const items = rows.slice(0, TELEGRAM_DELIVERY_PAGE_SIZE);
      return {
        items,
        next: rows.length > TELEGRAM_DELIVERY_PAGE_SIZE ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  revealForTelegram(
    context: TelegramDeliveryContext,
    actor: ActorContext,
    input: Omit<RevealInput, 'requestKey'>,
  ): Promise<DigitalInventoryReveal> {
    const botInstanceId = this.telegramDeliveryBot(context, actor);
    return this.disclose(context.scope, actor, context.customer.id, botInstanceId, {
      ...input,
      requestKey: context.updateKey,
    });
  }

  private telegramDeliveryBot(context: TelegramDeliveryContext, actor: ActorContext): string {
    const { botInstanceId } = context.scope;
    if (botInstanceId === null || context.privateChatId !== context.customer.telegramUserId) {
      throw revealNotFound();
    }
    const prefix = `telegram:${botInstanceId}:update:`;
    const updateId = context.updateKey.startsWith(prefix)
      ? context.updateKey.slice(prefix.length)
      : '';
    if (
      actor.type !== 'SYSTEM_JOB' ||
      actor.surface !== 'TELEGRAM' ||
      !/^\d{1,20}$/u.test(updateId) ||
      actor.id !== `telegram-update:${botInstanceId}:${updateId}`
    ) {
      throw revealNotFound();
    }
    return botInstanceId;
  }

  private async disclose(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    botInstanceId: string,
    input: RevealInput,
  ): Promise<DigitalInventoryReveal> {
    const tenantId = requireTenantId(scope);
    const { allocationId } = input;
    // The audit stores a stable reference, never a request-header value supplied by the browser.
    const requestKey = hashRequest(input.requestKey);
    const result = await this.deps.uow.run(scope, async (tx) => {
      await this.deps.guard.check(scope, actor, 'maintenance.run', tx);
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw revealNotFound();
      await this.deps.repository.lock(tx, `digital-reveal:${tenantId}:${customerId}`);
      const now = this.deps.clock.now();
      const item = await this.deps.repository.findDelivered(
        { ...input, tenantId, customerId, botInstanceId, now },
        tx,
      );
      if (item === undefined) {
        // Use the same response and audit shape for absent, unowned and undelivered allocations.
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: REVEAL_ACTION,
            entityType: 'DigitalAllocation',
            entityId: null,
            before: null,
            after: null,
            result: 'DENIED',
          },
          tx,
        );
        return null;
      }

      const replay = await this.deps.repository.revealReplay(tenantId, customerId, requestKey, tx);
      if (replay !== undefined && replay.allocationId !== allocationId) {
        throw errors.conflict(
          MINIAPP_ERROR_CODES.MINIAPP_REQUEST_INVALID,
          'This reveal request key was already used.',
        );
      }

      // Every disclosure, including a retry, gets its own audit entry and consumes the budget.
      if (
        (await this.deps.repository.revealCount(
          tenantId,
          customerId,
          new Date(now.getTime() - 60_000),
          tx,
        )) >= REVEALS_PER_MINUTE
      ) {
        throw new NexaError({
          kind: 'RATE_LIMITED',
          code: MINIAPP_ERROR_CODES.MINIAPP_RATE_LIMITED,
          message: 'Please wait before revealing inventory again.',
        });
      }
      const code = this.deps.cipher.decrypt(item, cipherContext(tenantId, item.id));
      await this.deps.repository.recordReveal(
        {
          tenantId,
          id: this.deps.ids.uuid(),
          customerId,
          allocationId,
          requestKey,
          viewedAt: now,
        },
        tx,
      );
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: REVEAL_ACTION,
          entityType: 'DigitalAllocation',
          entityId: allocationId,
          before: null,
          after: { orderId: input.orderId },
          result: 'SUCCESS',
        },
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'DigitalInventoryRevealed',
        aggregateType: 'DigitalAllocation',
        aggregateId: tenantAggregateId(tenantId, allocationId),
        payload: { allocationId },
      });
      return { code };
    });
    if (result === null) throw revealNotFound();
    return result;
  }

  private async assertIntakePermission(
    scope: TenantContext,
    actor: ActorContext,
    denial: MutationDenial,
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, 'digital.inventory.ingest');
      refuseImpersonatedSecretWrite(actor, 'digital_inventory.code');
    } catch (error) {
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        'digital.inventory.ingest',
        denial,
        error,
      );
      throw error;
    }
  }

  private async unseen(
    tenantId: string,
    input: PreviewInput,
    tx: TransactionScope,
  ): Promise<Set<string>> {
    if (!(await this.deps.repository.hasVariant(tenantId, input.variantId, tx)))
      throw intakeConflict();
    const unseen = new Set(input.codes);
    let cursor: string | undefined;
    while (unseen.size > 0) {
      const rows = await this.deps.repository.stockPage(tenantId, input.variantId, cursor, tx);
      for (const row of rows) {
        unseen.delete(this.deps.cipher.decrypt(row, cipherContext(tenantId, row.id)));
      }
      cursor = rows.at(-1)?.id;
      if (cursor === undefined) break;
    }
    return unseen;
  }
}

function adminId(actor: ActorContext): string {
  if (actor.type !== 'WEB_ADMIN' || actor.id === null) throw intakeConflict();
  return actor.id;
}

function cipherContext(tenantId: string, entityId: string) {
  return { purpose: 'digital_inventory.code', tenantId, entityId } as const;
}

function previewCipherContext(tenantId: string, previewId: string) {
  // A ciphertext copied from a stock row must never open as a preview, even
  // if that row's ID is submitted as the preview ID and cache key.
  return cipherContext(tenantId, `preview:${previewId}`);
}

function openPreview(cipher: SecretCipher, raw: string, tenantId: string, previewId: string) {
  try {
    const plaintext = cipher.decrypt(parseSecret(raw), previewCipherContext(tenantId, previewId));
    return sealedPreview.parse(JSON.parse(plaintext));
  } catch {
    // JSON.parse errors can include input fragments. Do not retain or log
    // either plaintext or malformed cache material in this error.
    throw intakeConflict();
  }
}

function parseSecret(raw: string): EncryptedSecret {
  return z.object({ keyId: z.string(), ciphertext: z.string() }).parse(JSON.parse(raw));
}

// Inventory entity IDs are only unique within a tenant; outbox sequence keys are global.
function tenantAggregateId(tenantId: string, entityId: string): string {
  return `${tenantId}:${entityId}`;
}

function cacheKey(tenantId: string, previewId: string): string {
  return `digital:intake:v1:${tenantId}:${previewId}`;
}

function validateInput(input: PreviewInput, now: Date): void {
  if (
    input.codes.reduce((bytes, code) => bytes + Buffer.byteLength(code), 0) >
      DIGITAL_STOCK_MAX_UPLOAD_BYTES ||
    input.codes.some((code) => /[\p{Cc}]/u.test(code)) ||
    (input.expiresAt !== null && Date.parse(input.expiresAt) <= now.getTime())
  )
    throw errors.validation(
      COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      'The inventory upload is invalid.',
    );
}

function invalidIntake() {
  return errors.validation(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'The inventory request is invalid.',
  );
}

function intakeConflict() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Refresh the inventory preview and confirm its current count.',
  );
}

function revealNotFound() {
  return errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND, 'Not found.');
}
