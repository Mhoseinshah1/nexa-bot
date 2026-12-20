import { and, desc, eq, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  CUSTOM_MENU_BUTTON_AUDIT_ENTITY,
  CUSTOM_MENU_BUTTON_AUDIT_ACTIONS,
  MAIN_MENU_BUTTONS,
  RESELLER_PANEL_MENU_LABEL,
  RESELLER_REQUEST_MENU_COMMAND,
  customMenuIdOfRoute,
  customMenuRouteValue,
  isSystemContext,
  type ScopeContext,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  admins,
  mainMenuLayouts,
  mainMenuRevisions,
  settingValues,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  MainMenuBuilderRepository,
  MainMenuStateRead,
  StoredMainMenuLayout,
  StoredMainMenuRevision,
} from '../application/ports.js';
import type { MainMenuRouteHistory } from '../../../commerce/messaging/application/main-menu.js';
import {
  ScopeBound,
  withSystemScope,
} from '../../../../infrastructure/persistence/database-scope.js';
import {
  MENU_CUSTOM_LABEL_HISTORY_PREDICATE,
  MENU_TEMPLATE_HISTORY_PREDICATE,
  menuLabelCore,
  menuLabelIndexKey,
  trimMenuLabel,
} from '../../../../infrastructure/persistence/menu-label-lookup.js';
import type { MainMenuLabelOwnership } from '../../../commerce/messaging/application/main-menu.js';

function executorOf(db: Database, tx?: unknown): Executor {
  return (tx as TransactionScope | undefined)?.tx ?? db;
}

/** The restored-from revision of a draft, joined for its number. */
const draftOrigin = alias(mainMenuRevisions, 'draft_origin');
/** The restored-from revision of a revision. */
const revisionOrigin = alias(mainMenuRevisions, 'revision_origin');

const LAYOUT_SELECTION = {
  draft: mainMenuLayouts.draft,
  draftVersion: mainMenuLayouts.draftVersion,
  draftUpdatedAt: mainMenuLayouts.draftUpdatedAt,
  draftUpdatedByAdminId: mainMenuLayouts.draftUpdatedByAdminId,
  draftLegacySettingVersion: mainMenuLayouts.draftLegacySettingVersion,
  originId: draftOrigin.id,
  originRevision: draftOrigin.revision,
  published: mainMenuLayouts.published,
  publishedRevision: mainMenuLayouts.publishedRevision,
  publishedAt: mainMenuLayouts.publishedAt,
  publishedByAdminId: mainMenuLayouts.publishedByAdminId,
  projectionSettingVersion: mainMenuLayouts.projectionSettingVersion,
} as const;

interface LayoutRow {
  draft: unknown;
  draftVersion: number;
  draftUpdatedAt: Date;
  draftUpdatedByAdminId: string | null;
  draftLegacySettingVersion: number | null;
  originId: string | null;
  originRevision: number | null;
  published: unknown;
  publishedRevision: number | null;
  publishedAt: Date | null;
  publishedByAdminId: string | null;
  projectionSettingVersion: number | null;
}

function toLayout(row: LayoutRow): StoredMainMenuLayout {
  return {
    draft: row.draft,
    draftVersion: row.draftVersion,
    draftUpdatedAt: row.draftUpdatedAt,
    draftUpdatedByAdminId: row.draftUpdatedByAdminId,
    draftRestoredFrom:
      row.originId === null || row.originRevision === null
        ? null
        : { id: row.originId, revision: row.originRevision },
    draftLegacySettingVersion: row.draftLegacySettingVersion,
    published: row.published,
    publishedRevision: row.publishedRevision,
    publishedAt: row.publishedAt,
    publishedByAdminId: row.publishedByAdminId,
    projectionSettingVersion: row.projectionSettingVersion,
  };
}

/** A jsonb object, encoded once. Layouts are always objects (CHECKed). */
function encode(value: unknown): SQL {
  return sql`${JSON.stringify(value)}::jsonb`;
}

/**
 * Round T — the builder's rows (`main_menu_layouts`, `main_menu_revisions`).
 *
 * Every write carries its own predicate: the first draft is an insert that does nothing on
 * conflict, every later one an UPDATE naming the version read, a publish names the draft
 * version AND the published revision. Zero rows is a conflict the caller reports; a lock the
 * caller holds is a courtesy, the predicate is the rule.
 */
@ScopeBound()
export class DrizzleMainMenuBuilderRepository implements MainMenuBuilderRepository {
  constructor(private readonly db: Database) {}

  async recentRouteHistory(scope: ScopeContext, candidate?: string): Promise<MainMenuRouteHistory> {
    if (isSystemContext(scope)) return { labels: [], layouts: [] };
    const tenantId = requireTenantId(scope);
    const targets = new Map(
      MAIN_MENU_BUTTONS.map((button) => [
        String(button.label),
        {
          target: `/${button.command}`,
          defaultLabel: CATALOGUE_FA[button.label],
        },
      ]),
    );
    targets.set(RESELLER_PANEL_MENU_LABEL, {
      target: `/${RESELLER_REQUEST_MENU_COMMAND}`,
      defaultLabel: CATALOGUE_FA[RESELLER_PANEL_MENU_LABEL],
    });
    const keys = sql.join(
      [...targets.keys()].map((key) => sql`${key}::text`),
      sql`, `,
    );
    // Impersonation audit records sit in the installation's audit log even when the renamed
    // button belongs to a hosted tenant. Project only labels from proven tenant-owned buttons.
    const result = await withSystemScope('historical menu label projection', () =>
      this.db.execute<{
        key: string | null;
        label: string | null;
        custom: boolean | null;
        since: string | null;
        until: string | null;
        template_revision: number | null;
      }>(sql`
      SELECT key, revision.body AS label, false AS custom,
        revision.created_at AS since, revision.until, revision.revision AS template_revision
      FROM unnest(ARRAY[${keys}]) AS k(key)
      CROSS JOIN LATERAL (
        WITH latest AS (
          SELECT body, revision, created_at FROM template_revisions
          WHERE tenant_id = ${tenantId} AND template_key = k.key AND locale = 'fa'
          ORDER BY revision DESC LIMIT 8
        )
        SELECT body, created_at, lead(created_at) OVER (ORDER BY revision) AS until, revision FROM latest
        UNION ALL
        SELECT NULL, NULL, created_at, 0 FROM latest WHERE revision = 1 AND body IS NOT NULL
      ) AS revision
      UNION ALL
      SELECT button.id::text, labels.label, true, labels.since, labels.until, NULL
      FROM (
        SELECT id, created_at FROM custom_menu_buttons
        WHERE tenant_id = ${tenantId} AND version > 1
        ORDER BY created_at DESC, id DESC LIMIT 128
      ) AS button
      CROSS JOIN LATERAL (
        WITH changes AS (
          SELECT
            previous_label, next_label, occurred_at,
            lag(occurred_at, 1, button.created_at) OVER (ORDER BY occurred_at, id) AS prior_change,
            row_number() OVER (ORDER BY occurred_at DESC, id DESC) AS position
          FROM (
            SELECT audit.id, audit.occurred_at,
              audit.before ->> 'label' AS previous_label, audit.after ->> 'label' AS next_label
            FROM audit_logs AS audit
            WHERE entity_type = ${CUSTOM_MENU_BUTTON_AUDIT_ENTITY} AND entity_id = button.id::text
              AND COALESCE(acted_in_tenant_id, tenant_id) = ${tenantId}
              AND action = ${CUSTOM_MENU_BUTTON_AUDIT_ACTIONS.UPDATED}
              AND result = 'SUCCESS' AND audit.before ->> 'label' <> audit.after ->> 'label'
            ORDER BY occurred_at DESC, id DESC LIMIT 9
          ) AS recent_changes
        )
        SELECT previous_label AS label, prior_change AS since, occurred_at AS until
        FROM changes WHERE position <= 8
        UNION ALL
        SELECT next_label AS label, occurred_at AS since, NULL AS until
        FROM changes WHERE position = 1
      ) AS labels
      WHERE ${candidate ?? null}::text IS NULL OR strpos(btrim(labels.label), ${candidate ?? ''}) > 0
        OR strpos(${candidate ?? ''}, btrim(labels.label)) > 0
      UNION ALL
      (SELECT history.revision::text, history.snapshot::text, NULL, history.created_at, NULL, NULL
       FROM main_menu_revisions AS history WHERE history.tenant_id = ${tenantId}
       ORDER BY history.revision DESC LIMIT 8)
    `),
    );
    const labels: MainMenuRouteHistory['labels'][number][] = [];
    const layouts: (MainMenuRouteHistory['layouts'][number] & { revision: number })[] = [];
    for (const row of result.rows) {
      if (row.custom === null) {
        if (row.since !== null && row.label !== null)
          layouts.push({
            snapshot: JSON.parse(row.label) as unknown,
            createdAt: new Date(row.since),
            revision: Number(row.key),
          });
        continue;
      }
      if (row.key === null) continue;
      const builtIn = targets.get(row.key);
      const target = row.custom === true ? customMenuRouteValue(row.key) : builtIn?.target;
      const label = row.label ?? builtIn?.defaultLabel;
      if (target !== undefined && label !== undefined)
        labels.push({
          label,
          target,
          since: row.since === null ? null : new Date(row.since),
          until: row.until === null ? null : new Date(row.until),
          ...(row.template_revision === null ? {} : { templateRevision: row.template_revision }),
        });
    }
    return { labels, layouts: layouts.sort((a, b) => b.revision - a.revision) };
  }

  /**
   * An age-independent veto for an otherwise routable label. This never selects a
   * target, reads old layout snapshots or returns historical rows. The live keyboard
   * carries text, so a prior owner must be treated as ambiguous even after its
   * alias has left the recent rendering window.
   */
  async hasConflictingLabelOwner(
    scope: ScopeContext,
    ownership: MainMenuLabelOwnership,
  ): Promise<boolean> {
    if (isSystemContext(scope)) return false;
    const tenantId = requireTenantId(scope);
    const builtIns = [
      ...MAIN_MENU_BUTTONS,
      { command: RESELLER_REQUEST_MENU_COMMAND, label: RESELLER_PANEL_MENU_LABEL } as const,
    ].filter((button) => `/${button.command}` !== ownership.target);
    const definitions = sql.join(
      builtIns.map(
        (button) => sql`
      (${button.label}::text, ${CATALOGUE_FA[button.label]}::text, ${`/${button.command}`}::text)
    `,
      ),
      sql`, `,
    );
    const candidate = ownership.candidate;
    const ordinary = ownership.ordinaryPrefix;
    const raw = sql`candidate.input`;
    const labelKey = (expression: string) => sql.raw(menuLabelIndexKey(expression));
    const knownIcons = ownership.knownIcons.map(({ target, icon, since, until }) => ({
      target,
      fallback: icon.fallback,
      edge: icon.cleanup?.edge,
      emoji: icon.cleanup?.emoji,
      since: since?.toISOString(),
      until: until?.toISOString(),
    }));
    const matches = (expression: string, target: SQL, since: SQL, until: SQL): SQL => {
      const trimmed = trimMenuLabel(expression);
      const label = sql.raw(trimmed);
      const fringeOf = (edge: 'left' | 'right'): string =>
        `${edge}(${trimmed}, char_length(${trimmed}) - char_length(candidate.input))`;
      const fringeMatches = (edge: 'left' | 'right', constraint: SQL): SQL => {
        const remaining = edge === 'left' ? 'right' : 'left';
        return sql`
          char_length(${label}) > char_length(${raw})
          AND ${sql.raw(`${remaining}(${trimmed}, char_length(candidate.input))`)} = ${raw}
          AND ${constraint}
        `;
      };
      const possibleFringe = (edge: 'left' | 'right'): SQL => {
        const fringe = fringeOf(edge);
        const fragment = sql.raw(trimMenuLabel(fringe));
        return fringeMatches(
          edge,
          sql`
          char_length(${fragment}) BETWEEN 1 AND 24
          AND ${sql.raw(menuLabelCore(fringe))} = ''
          AND ${fragment} COLLATE "C" ~ ${sql.raw(String.raw`U&'[\00A9\00AE\203C-\3299\+01F000-\+01FFFD]'`)}
        `,
        );
      };
      const prefixMatch = sql`${label} = ${ordinary?.label ?? null} AND strpos(${label}, ${ordinary?.emoji ?? ''}) = 0`;
      return sql`
        ${label} = ${raw}
        OR (candidate.unknown_layout_before IS NOT NULL AND
          (${since} IS NULL OR ${since} < candidate.unknown_layout_before) AND (
          (${prefixMatch}) OR (${possibleFringe('left')}) OR (${possibleFringe('right')})
        )) OR EXISTS (
          SELECT 1 FROM known_icons AS icon
          WHERE icon.target = ${target}
          AND (${since} IS NULL OR icon.until IS NULL OR ${since} < icon.until)
          AND (${until} IS NULL OR icon.since IS NULL OR icon.since < ${until})
          AND (
            (icon.fallback = ${ordinary?.emoji ?? null} AND ${prefixMatch})
            OR (icon.edge = 'START' AND ${fringeMatches('left', sql`${sql.raw(trimMenuLabel(fringeOf('left')))} = icon.emoji`)})
            OR (icon.edge = 'END' AND ${fringeMatches('right', sql`${sql.raw(trimMenuLabel(fringeOf('right')))} = icon.emoji`)})
          )
        )
      `;
    };
    const result = await withSystemScope('historical menu label projection', () =>
      this.db.execute<{ conflict: boolean }>(sql`
        WITH candidate AS (
          SELECT ${candidate}::text AS input, ${ownership.unknownLayoutBefore?.toISOString() ?? null}::timestamptz AS unknown_layout_before
        ), definitions (template_key, default_label, target) AS (VALUES ${definitions}),
        known_icons AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(knownIcons)}::jsonb)
            AS icon(target text, fallback text, edge text, emoji text, since timestamptz, until timestamptz)
        )
        SELECT (
          EXISTS (
            SELECT 1 FROM candidate, definitions
            WHERE ${labelKey('definitions.default_label')} = ${labelKey('candidate.input')}
              AND (${matches('definitions.default_label', sql`definitions.target`, sql`NULL::timestamptz`, sql`NULL::timestamptz`)})
          ) OR EXISTS (
            SELECT 1 FROM candidate, template_revisions AS history
            JOIN definitions ON definitions.template_key = history.template_key
            WHERE history.tenant_id = ${tenantId}
              AND ${sql.raw(MENU_TEMPLATE_HISTORY_PREDICATE.replace('"template_key"', 'history.template_key'))}
              AND ${labelKey('history.body')} = ${labelKey('candidate.input')}
              AND (${matches(
                'history.body',
                sql`definitions.target`,
                sql`history.created_at`,
                sql`
                (SELECT next.created_at FROM template_revisions AS next
                 WHERE next.tenant_id = history.tenant_id AND next.template_key = history.template_key
                   AND next.locale = history.locale AND next.revision > history.revision
                 ORDER BY next.revision LIMIT 1)
              `,
              )})
          ) OR EXISTS (
            SELECT 1 FROM candidate, audit_logs AS history
            JOIN custom_menu_buttons AS button ON button.id::text = history.entity_id
            WHERE coalesce(history.acted_in_tenant_id, history.tenant_id) = ${tenantId}
              AND button.tenant_id = ${tenantId}
              AND ${sql.raw(MENU_CUSTOM_LABEL_HISTORY_PREDICATE)}
              AND history.entity_id <> ${customMenuIdOfRoute(ownership.target) ?? ''}
              AND ${labelKey(`history."before" ->> 'label'`)} = ${labelKey('candidate.input')}
              AND (${matches(`history."before" ->> 'label'`, sql`'mb:' || history.entity_id`, sql`button.created_at`, sql`history.occurred_at`)})
          )
        ) AS conflict
      `),
    );
    return result.rows[0]?.conflict === true;
  }

  async findLayout(
    scope: ScopeContext,
    tx?: unknown,
    forUpdate = false,
  ): Promise<StoredMainMenuLayout | null> {
    const tenantId = requireTenantId(scope);
    const executor = executorOf(this.db, tx);
    if (forUpdate) {
      // Lock the row alone — `FOR UPDATE` over an outer join locks nothing on the null side
      // and is refused by PostgreSQL — then read it whole.
      const locked = await executor
        .select({ tenantId: mainMenuLayouts.tenantId })
        .from(mainMenuLayouts)
        .where(eq(mainMenuLayouts.tenantId, tenantId))
        .for('update');
      if (locked.length === 0) return null;
    }
    const [row] = await executor
      .select(LAYOUT_SELECTION)
      .from(mainMenuLayouts)
      .leftJoin(
        draftOrigin,
        and(
          eq(draftOrigin.tenantId, mainMenuLayouts.tenantId),
          eq(draftOrigin.id, mainMenuLayouts.draftRestoredFromRevisionId),
        ),
      )
      .where(eq(mainMenuLayouts.tenantId, tenantId))
      .limit(1);
    return row === undefined ? null : toLayout(row);
  }

  async insertDraft(
    scope: ScopeContext,
    input: {
      readonly draft: unknown;
      readonly now: Date;
      readonly adminId: string | null;
      readonly restoredFromRevisionId: string | null;
      readonly legacySettingVersion: number | null;
    },
    tx: unknown,
  ): Promise<StoredMainMenuLayout | null> {
    const tenantId = requireTenantId(scope);
    const inserted = await executorOf(this.db, tx)
      .insert(mainMenuLayouts)
      .values({
        tenantId,
        draft: encode(input.draft),
        draftVersion: 1,
        draftUpdatedAt: input.now,
        draftUpdatedByAdminId: input.adminId,
        draftRestoredFromRevisionId: input.restoredFromRevisionId,
        draftLegacySettingVersion: input.legacySettingVersion,
      })
      .onConflictDoNothing()
      .returning({ tenantId: mainMenuLayouts.tenantId });
    if (inserted.length === 0) return null;
    return this.findLayout(scope, tx);
  }

  async updateDraft(
    scope: ScopeContext,
    input: {
      readonly expectedDraftVersion: number;
      readonly draft: unknown;
      readonly now: Date;
      readonly adminId: string | null;
      readonly restoredFromRevisionId: string | null;
      readonly legacySettingVersion?: number | null;
    },
    tx: unknown,
  ): Promise<StoredMainMenuLayout | null> {
    const tenantId = requireTenantId(scope);
    const updated = await executorOf(this.db, tx)
      .update(mainMenuLayouts)
      .set({
        ...(input.legacySettingVersion === undefined
          ? {}
          : { draftLegacySettingVersion: input.legacySettingVersion }),
        draft: encode(input.draft),
        draftVersion: sql`${mainMenuLayouts.draftVersion} + 1`,
        draftUpdatedAt: input.now,
        draftUpdatedByAdminId: input.adminId,
        draftRestoredFromRevisionId: input.restoredFromRevisionId,
      })
      .where(
        and(
          eq(mainMenuLayouts.tenantId, tenantId),
          eq(mainMenuLayouts.draftVersion, input.expectedDraftVersion),
        ),
      )
      .returning({ tenantId: mainMenuLayouts.tenantId });
    if (updated.length === 0) return null;
    return this.findLayout(scope, tx);
  }

  async publish(
    scope: ScopeContext,
    input: {
      readonly expectedDraftVersion: number;
      readonly expectedPublishedRevision: number | null;
      readonly published: unknown;
      readonly revision: number;
      readonly now: Date;
      readonly adminId: string | null;
      readonly projectionSettingVersion: number;
    },
    tx: unknown,
  ): Promise<StoredMainMenuLayout | null> {
    const tenantId = requireTenantId(scope);
    const updated = await executorOf(this.db, tx)
      .update(mainMenuLayouts)
      .set({
        published: encode(input.published),
        publishedRevision: input.revision,
        publishedAt: input.now,
        publishedByAdminId: input.adminId,
        projectionSettingVersion: input.projectionSettingVersion,
        draftRestoredFromRevisionId: null,
        draftLegacySettingVersion: input.projectionSettingVersion,
      })
      .where(
        and(
          eq(mainMenuLayouts.tenantId, tenantId),
          eq(mainMenuLayouts.draftVersion, input.expectedDraftVersion),
          sql`${mainMenuLayouts.publishedRevision} IS NOT DISTINCT FROM ${input.expectedPublishedRevision}::integer`,
        ),
      )
      .returning({ tenantId: mainMenuLayouts.tenantId });
    if (updated.length === 0) return null;
    return this.findLayout(scope, tx);
  }

  async insertRevision(
    scope: ScopeContext,
    input: {
      readonly id: string;
      readonly revision: number;
      readonly snapshot: unknown;
      readonly restoredFromRevisionId: string | null;
      readonly now: Date;
      readonly adminId: string | null;
    },
    tx: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await executorOf(this.db, tx)
      .insert(mainMenuRevisions)
      .values({
        id: input.id,
        tenantId,
        revision: input.revision,
        snapshot: encode(input.snapshot),
        restoredFromRevisionId: input.restoredFromRevisionId,
        createdAt: input.now,
        createdByAdminId: input.adminId,
      });
  }

  async findRevision(
    scope: ScopeContext,
    id: string,
    tx?: unknown,
  ): Promise<StoredMainMenuRevision | null> {
    const tenantId = requireTenantId(scope);
    // Not a uuid is not a revision: answered as not found rather than as a cast error.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const [row] = await this.revisionQuery(executorOf(this.db, tx))
      .where(and(eq(mainMenuRevisions.tenantId, tenantId), eq(mainMenuRevisions.id, id)))
      .limit(1);
    return row === undefined ? null : toRevision(row);
  }

  async listRevisions(
    scope: ScopeContext,
    page: { readonly before: number | null; readonly limit: number },
  ): Promise<StoredMainMenuRevision[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.revisionQuery(this.db)
      .where(
        and(
          eq(mainMenuRevisions.tenantId, tenantId),
          page.before === null ? undefined : lt(mainMenuRevisions.revision, page.before),
        ),
      )
      .orderBy(desc(mainMenuRevisions.revision))
      .limit(page.limit);
    return rows.map(toRevision);
  }

  async readMenuState(scope: ScopeContext, tx?: unknown): Promise<MainMenuStateRead> {
    const tenantId = requireTenantId(scope);
    /*
     * ONE statement, so ONE snapshot even at READ COMMITTED: the builder row (with its
     * restored-from revision's number) and the `bot.main_menu` row, each optional, joined
     * on a one-row anchor. Two statements could straddle a publish's commit and pair an old
     * published head with the new setting version — a false "superseded".
     */
    const result = await executorOf(this.db, tx).execute<StateRow>(sql`
      SELECT l.tenant_id IS NOT NULL AS has_layout,
             l.draft::text AS draft, l.draft_version, l.draft_updated_at,
             l.draft_updated_by_admin_id, l.draft_legacy_setting_version,
             o.id AS origin_id, o.revision AS origin_revision,
             l.published::text AS published, l.published_revision, l.published_at,
             l.published_by_admin_id, l.projection_setting_version,
             s.value::text AS setting_value, s.version AS setting_version,
             s.updated_at AS setting_updated_at, s.updated_by_admin_id AS setting_updated_by
        FROM (SELECT ${tenantId}::uuid AS tenant_id) AS anchor
        LEFT JOIN ${mainMenuLayouts} AS l ON l.tenant_id = anchor.tenant_id
        LEFT JOIN ${mainMenuRevisions} AS o
               ON o.tenant_id = l.tenant_id AND o.id = l.draft_restored_from_revision_id
        LEFT JOIN ${settingValues} AS s
               ON s.tenant_id = anchor.tenant_id AND s.setting_key = 'bot.main_menu'`);
    const row = result.rows[0];
    if (row === undefined) return { layout: null, setting: null };
    return {
      layout: row.has_layout
        ? toLayout({
            draft: parseJson(row.draft),
            draftVersion: Number(row.draft_version),
            draftUpdatedAt: toDate(row.draft_updated_at) ?? new Date(0),
            draftUpdatedByAdminId: row.draft_updated_by_admin_id,
            draftLegacySettingVersion: toInt(row.draft_legacy_setting_version),
            originId: row.origin_id,
            originRevision: toInt(row.origin_revision),
            published: parseJson(row.published),
            publishedRevision: toInt(row.published_revision),
            publishedAt: toDate(row.published_at),
            publishedByAdminId: row.published_by_admin_id,
            projectionSettingVersion: toInt(row.projection_setting_version),
          })
        : null,
      setting:
        row.setting_version === null
          ? null
          : {
              value: parseJson(row.setting_value),
              version: Number(row.setting_version),
              updatedAt: toDate(row.setting_updated_at) ?? new Date(0),
              updatedByAdminId: row.setting_updated_by,
            },
    };
  }

  /** A revision with its origin's number and its publisher's name now (round-T QA-4), same tenant only. */
  private revisionQuery(executor: Executor) {
    return executor
      .select({
        id: mainMenuRevisions.id,
        revision: mainMenuRevisions.revision,
        snapshot: mainMenuRevisions.snapshot,
        createdAt: mainMenuRevisions.createdAt,
        createdByAdminId: mainMenuRevisions.createdByAdminId,
        createdByAdminName: admins.displayName,
        originId: revisionOrigin.id,
        originRevision: revisionOrigin.revision,
      })
      .from(mainMenuRevisions)
      .leftJoin(
        revisionOrigin,
        and(
          eq(revisionOrigin.tenantId, mainMenuRevisions.tenantId),
          eq(revisionOrigin.id, mainMenuRevisions.restoredFromRevisionId),
        ),
      )
      .leftJoin(
        admins,
        and(
          eq(admins.tenantId, mainMenuRevisions.tenantId),
          eq(admins.id, mainMenuRevisions.createdByAdminId),
        ),
      )
      .$dynamic();
  }
}

function toRevision(row: {
  id: string;
  revision: number;
  snapshot: unknown;
  createdAt: Date;
  createdByAdminId: string | null;
  createdByAdminName: string | null;
  originId: string | null;
  originRevision: number | null;
}): StoredMainMenuRevision {
  return {
    id: row.id,
    revision: row.revision,
    snapshot: row.snapshot,
    createdAt: row.createdAt,
    createdByAdminId: row.createdByAdminId,
    createdByAdminName: row.createdByAdminName,
    restoredFrom:
      row.originId === null || row.originRevision === null
        ? null
        : { id: row.originId, revision: row.originRevision },
  };
}

/** The raw row of `readMenuState`. Text for jsonb (parsed once, here); numbers may arrive as strings. */
interface StateRow extends Record<string, unknown> {
  has_layout: boolean;
  draft: string | null;
  draft_version: number | string | null;
  draft_updated_at: Date | string | null;
  draft_updated_by_admin_id: string | null;
  draft_legacy_setting_version: number | string | null;
  origin_id: string | null;
  origin_revision: number | string | null;
  published: string | null;
  published_revision: number | string | null;
  published_at: Date | string | null;
  published_by_admin_id: string | null;
  projection_setting_version: number | string | null;
  setting_value: string | null;
  setting_version: number | string | null;
  setting_updated_at: Date | string | null;
  setting_updated_by: string | null;
}

function parseJson(text: string | null): unknown {
  return text === null ? null : (JSON.parse(text) as unknown);
}

function toInt(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}
