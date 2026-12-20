import {
  CUSTOM_MENU_BUTTON_AUDIT_ACTIONS,
  CUSTOM_MENU_BUTTON_AUDIT_ENTITY,
  botButtonVisibleTo,
  customMenuButtonVisible,
  customMenuRefOf,
  type ActorContext,
  type AuditWriter,
  type CorrelationId,
  type CustomMenuRef,
  type FeatureFlagKey,
  type OperationalEventRecorder,
  type ScopeContext,
  type TenantContext,
} from '@nexa/contracts';
import type { MainMenuSource } from '../../../commerce/messaging/application/main-menu.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { CustomMenuButtonRepository } from './custom-menu-button.ports.js';

/**
 * R10 D2 — what the customer-facing side reads of the owner's main-menu buttons: which are
 * drawn on a keyboard, which labels route a tap, and what a tap answers.
 *
 * The keyboard and route reads describe available buttons. A tap also checks the
 * sender's audience and audits a denial when it reaches a restricted button.
 */

/** What a tap on a custom button resolves to, decided now from state. */
export type CustomMenuTap =
  | { readonly outcome: 'UNAVAILABLE' }
  | { readonly outcome: 'LINK'; readonly url: string; readonly note: string | null }
  | { readonly outcome: 'TEXT'; readonly text: string }
  | {
      readonly outcome: 'MEDIA';
      readonly kind: 'PHOTO' | 'DOCUMENT';
      readonly mimeType: string;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      readonly caption: string | null;
    };

export interface CustomMenuTapInput {
  readonly actor: ActorContext;
  readonly botInstanceId: string;
  readonly buttonId: string;
  readonly telegramUserId: string;
}

export interface CustomMenuButtonRuntimeDeps {
  readonly repository: Pick<CustomMenuButtonRepository, 'list' | 'find' | 'readMedia'>;
  readonly features: {
    isEnabled(scope: ScopeContext, key: FeatureFlagKey, tx?: unknown): Promise<boolean>;
  };
  /** The runtime's own selection of what the keyboard is drawn from (published, never a draft). */
  readonly source: MainMenuSource;
  readonly isTelegramAdmin: (
    scope: TenantContext,
    telegramUserId: string,
    correlationId: CorrelationId,
  ) => Promise<boolean>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly guard: Pick<PermissionGuard, 'denialEvent'>;
}

export class CustomMenuButtonRuntime {
  constructor(private readonly deps: CustomMenuButtonRuntimeDeps) {}

  private enabled(scope: ScopeContext): Promise<boolean> {
    return this.deps.features.isEnabled(scope, 'custom_menu_buttons');
  }

  /**
   * The buttons drawn for a bot, by reference, with their labels. Empty while the feature is
   * off (no row is read then). `botInstanceId` null is a view naming no bot: the bot filter is
   * ignored, the flag and the archive are not.
   */
  async visibleFor(
    scope: ScopeContext,
    botInstanceId: string | null,
  ): Promise<ReadonlyMap<CustomMenuRef, string>> {
    const visible = new Map<CustomMenuRef, string>();
    const featureEnabled = await this.enabled(scope);
    if (!featureEnabled) return visible;
    for (const button of await this.deps.repository.list(scope)) {
      if (customMenuButtonVisible(button, featureEnabled, botInstanceId)) {
        visible.set(customMenuRefOf(button.id), button.label);
      }
    }
    return visible;
  }

  /**
   * Include the archived rows so an old label is never mistaken for a different action.
   */
  async routeLabels(scope: ScopeContext): Promise<
    readonly {
      readonly id: string;
      readonly label: string;
      readonly since: Date;
      readonly version: number;
    }[]
  > {
    const all = await this.deps.repository.list(scope);
    return [...all]
      .sort((a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null))
      .map((one) => ({ id: one.id, label: one.label, since: one.createdAt, version: one.version }));
  }

  /**
   * THE answer to a tap. Routing granted nothing: every condition is decided again, from
   * state, for the SENDING bot — the feature is on, the button exists and is not archived,
   * it is shown on this bot, and the PUBLISHED layout (the one the keyboard is drawn from)
   * places it with its switch on.
   */
  async forTap(scope: TenantContext, input: CustomMenuTapInput): Promise<CustomMenuTap> {
    const { actor, botInstanceId, buttonId, telegramUserId } = input;
    const unavailable: CustomMenuTap = { outcome: 'UNAVAILABLE' };
    const featureEnabled = await this.enabled(scope);
    if (!featureEnabled) return unavailable;
    const button = await this.deps.repository.find(scope, buttonId);
    if (button === null || !customMenuButtonVisible(button, featureEnabled, botInstanceId)) {
      return unavailable;
    }
    const snapshot = await this.deps.source.snapshotFor(scope);
    if (snapshot.source.kind !== 'EXPLICIT') return unavailable;
    const layout = snapshot.source.layout;
    if (layout.v !== 2) return unavailable;
    const ref = customMenuRefOf(button.id);
    const placed = layout.rows.some((row) => row.includes(ref));
    const config = layout.customButtons.find((one) => one.ref === ref);
    if (!placed || config === undefined || !config.enabled) return unavailable;
    const audience = config.audience ?? 'ALL';
    const isAdmin =
      audience === 'ADMINS_ONLY' &&
      (await this.deps.isTelegramAdmin(scope, telegramUserId, actor.correlationId));
    if (!botButtonVisibleTo(audience, isAdmin)) {
      const action = CUSTOM_MENU_BUTTON_AUDIT_ACTIONS.TAPPED;
      await this.deps.audit.record(scope, actor, {
        action,
        entityType: CUSTOM_MENU_BUTTON_AUDIT_ENTITY,
        entityId: button.id,
        before: null,
        after: { telegramUserId },
        result: 'DENIED',
      });
      const event = this.deps.guard.denialEvent(actor, action);
      await this.deps.opsLog.record(scope, {
        ...event,
        dedupeKey: `access.permission_denied:${action}:${button.id}:${telegramUserId}`,
        context: { ...event.context, buttonId: button.id, telegramUserId },
      });
      return unavailable;
    }

    switch (button.kind) {
      case 'LINK':
        return button.url === null
          ? unavailable
          : { outcome: 'LINK', url: button.url, note: button.body };
      case 'TEXT':
        return button.body === null ? unavailable : { outcome: 'TEXT', text: button.body };
      case 'PHOTO':
      case 'DOCUMENT': {
        if (button.media === null) return unavailable;
        const media = await this.deps.repository.readMedia(scope, button.media.id);
        if (media === null) return unavailable;
        return {
          outcome: 'MEDIA',
          kind: media.kind,
          mimeType: media.mimeType,
          fileName: media.fileName,
          bytes: media.bytes,
          caption: button.body,
        };
      }
    }
  }
}
