import { sql } from 'drizzle-orm';
import { isSystemContext, type TenantContext, type TenantId } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  ScopeBound,
  withSystemScope,
  withSystemScopeIn,
} from '../../../../infrastructure/persistence/database-scope.js';

interface SlotScope {
  readonly kind:
    'INSTALLATION' | 'TENANT' | 'PROVIDER' | 'DISPATCH_INSTALLATION' | 'DISPATCH_TENANT';
  /** Installation constant, tenant UUID, or opaque provider credential fingerprint. */
  readonly key: string;
}

interface SlotOwner {
  readonly holder: string;
  readonly jobId: string;
  /** New for every acquisition, including a retry by the same holder for the same job. */
  readonly claimToken: string;
}

export interface SupportAiSlotClaim extends SlotScope, SlotOwner {
  readonly slot: number;
}

@ScopeBound()
export class DrizzleSupportAiSlotRepository {
  constructor(private readonly db: Database) {}

  /** Order only active requested tenants by durable dispatch time, retaining no job text. */
  async dueTenants(tenantIds: readonly TenantId[]): Promise<readonly TenantId[]> {
    if (tenantIds.length === 0) return [];
    const tenantList = sql.join(
      tenantIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const result = await withSystemScope('read tenant identifiers for due support work', () =>
      this.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '250ms'`);
        return tx.execute(sql`
        WITH active(tenant_id) AS (SELECT unnest(ARRAY[${tenantList}])),
        live_dispatch AS (
          SELECT scope_key, claim_token FROM support_ai_slots
          WHERE scope_kind = 'DISPATCH_TENANT' AND slot = 1
            AND scope_key IN (SELECT tenant_id::text FROM active)
            AND lease_until > statement_timestamp()
        ),
        due AS (
          SELECT tenant_id, min(coalesce(due_at, created_at)) AS oldest
          FROM support_ai_jobs AS work JOIN active USING (tenant_id)
          LEFT JOIN live_dispatch AS live ON live.scope_key = work.tenant_id::text
          WHERE state = 'QUEUED' AND kind IN ('AUTO_DECISION', 'ASSIST_DRAFT')
            AND coalesce(due_at, created_at) <= statement_timestamp()
            AND (claimed_until IS NULL OR claimed_until <= statement_timestamp()
              OR (work.dispatch_claim_token IS NOT NULL AND live.claim_token IS DISTINCT FROM work.dispatch_claim_token))
          GROUP BY tenant_id
          UNION ALL
          SELECT tenant_id, min(due_at)
          FROM support_ai_ticket_jobs AS work JOIN active USING (tenant_id)
          LEFT JOIN live_dispatch AS live ON live.scope_key = work.tenant_id::text
          WHERE state = 'QUEUED' AND due_at <= statement_timestamp()
            AND (claimed_until IS NULL OR claimed_until <= statement_timestamp()
              OR (work.dispatch_claim_token IS NOT NULL AND live.claim_token IS DISTINCT FROM work.dispatch_claim_token))
          GROUP BY tenant_id
          ), waiting AS (
          SELECT tenant_id, min(oldest) AS oldest FROM due GROUP BY tenant_id
        )
        SELECT waiting.tenant_id FROM waiting
        LEFT JOIN support_ai_slots AS dispatch ON dispatch.scope_kind = 'TENANT'
          AND dispatch.scope_key = waiting.tenant_id::text AND dispatch.slot = 1
        ORDER BY dispatch.last_dispatch_at NULLS FIRST, waiting.oldest, waiting.tenant_id
      `);
      }),
    );
    return result.rows.map((row) => row.tenant_id as TenantId);
  }

  /** Stamp dispatch after a scoped claim, including work that never needed a provider. */
  async noteDispatch(scope: TenantContext): Promise<void> {
    await withSystemScope('stamp dispatch time for the claimed support tenant', () =>
      this.db.execute(sql`
        INSERT INTO support_ai_slots (scope_kind, scope_key, slot, last_dispatch_at)
        VALUES ('TENANT', ${scope.tenantId}, 1, clock_timestamp())
        ON CONFLICT (scope_kind, scope_key, slot) DO UPDATE
        SET last_dispatch_at = greatest(support_ai_slots.last_dispatch_at, excluded.last_dispatch_at)
      `),
    );
  }

  async acquire(
    scope: SlotScope,
    owner: SlotOwner,
    cap: number,
    leaseMs: number,
  ): Promise<SupportAiSlotClaim | null> {
    if (!Number.isInteger(cap) || cap < 1 || cap > 32 || !validLease(leaseMs)) {
      throw new RangeError('Invalid support assistant slot capacity or lease.');
    }
    return withSystemScope('acquire assistant capacity for a job attempt', async () => {
      const available = await this.db.execute(sql`
        SELECT count(*)::int AS slot_count FROM support_ai_slots
        WHERE scope_kind = ${scope.kind} AND scope_key = ${scope.key} AND slot <= ${cap}
      `);
      if (available.rows[0]?.slot_count !== cap) {
        await this.db.execute(sql`
          INSERT INTO support_ai_slots (scope_kind, scope_key, slot)
          SELECT ${scope.kind}, ${scope.key}, slot FROM generate_series(1, ${cap}::integer) AS slot
          ON CONFLICT DO NOTHING
        `);
      }
      // Materialize the selected row so the UPDATE cannot re-evaluate the locking LIMIT
      // for another target row after the first row is changed.
      const result = await this.db.execute(sql`
        WITH free AS MATERIALIZED (
          SELECT slot FROM support_ai_slots
          WHERE scope_kind = ${scope.kind} AND scope_key = ${scope.key} AND slot <= ${cap}
            AND (lease_until IS NULL OR lease_until <= statement_timestamp())
            AND NOT EXISTS (
              SELECT 1 FROM support_ai_slots AS draining
              WHERE draining.scope_kind = ${scope.kind} AND draining.scope_key = ${scope.key}
                AND draining.slot > ${cap} AND draining.lease_until > statement_timestamp()
            )
          ORDER BY last_dispatch_at NULLS FIRST, slot
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE support_ai_slots AS held
          SET holder = ${owner.holder}, job_id = ${owner.jobId}, claim_token = ${owner.claimToken},
              lease_until = statement_timestamp() + ${leaseMs}::integer * interval '1 millisecond',
              last_dispatch_at = statement_timestamp()
        FROM free
        WHERE held.scope_kind = ${scope.kind} AND held.scope_key = ${scope.key} AND held.slot = free.slot
        RETURNING held.slot
      `);
      const slot = result.rows[0]?.slot;
      return typeof slot === 'number' ? { ...scope, ...owner, slot } : null;
    });
  }

  async renew(claim: SupportAiSlotClaim, leaseMs: number): Promise<boolean> {
    if (!validLease(leaseMs)) throw new RangeError('Invalid support assistant lease.');
    const result = await withSystemScope('renew the current assistant capacity claim', () =>
      this.db.execute(sql`
        WITH held AS MATERIALIZED (
          SELECT slot, lease_until FROM support_ai_slots
          WHERE ${this.exactClaim(claim)}
          FOR UPDATE
        )
        UPDATE support_ai_slots AS target
        SET lease_until = GREATEST(
          held.lease_until, clock_timestamp() + ${leaseMs}::integer * interval '1 millisecond'
        )
        FROM held
        WHERE target.scope_kind = ${claim.kind} AND target.scope_key = ${claim.key}
          AND target.slot = held.slot AND held.lease_until > clock_timestamp()
        RETURNING target.slot
      `),
    );
    return result.rows.length === 1;
  }

  /** Locks only this dispatch's two rows until the already-scoped result transaction commits. */
  async lockDispatch(
    scope: TenantContext,
    claims: readonly SupportAiSlotClaim[],
    tx: TransactionScope,
  ): Promise<boolean> {
    const [installation, tenant] = claims;
    if (
      isSystemContext(tx.scope) ||
      tx.scope.tenantId !== scope.tenantId ||
      (scope.botInstanceId !== null && tx.scope.botInstanceId !== scope.botInstanceId) ||
      claims.length !== 2 ||
      installation?.kind !== 'DISPATCH_INSTALLATION' ||
      installation.key !== 'installation' ||
      tenant?.kind !== 'DISPATCH_TENANT' ||
      tenant.key !== scope.tenantId ||
      tenant.slot !== 1 ||
      tenant.holder !== installation.holder ||
      tenant.jobId !== installation.jobId ||
      tenant.claimToken !== installation.claimToken
    )
      return false;
    const result = await withSystemScopeIn(
      tx.tx,
      'lock exact assistant dispatch ownership for a tenant result',
      () =>
        tx.tx.execute<{ held: boolean }>(sql`
        WITH held AS MATERIALIZED (
          SELECT lease_until FROM support_ai_slots
          WHERE (${this.exactClaim(installation)}) OR (${this.exactClaim(tenant)})
          ORDER BY scope_kind, scope_key, slot
          FOR SHARE
        )
        SELECT count(*) = 2 AND bool_and(lease_until > clock_timestamp()) AS held FROM held
      `),
    );
    return result.rows[0]?.held === true;
  }

  async release(claim: SupportAiSlotClaim): Promise<boolean> {
    const result = await withSystemScope('release the current assistant capacity claim', () =>
      this.db.execute(sql`
        UPDATE support_ai_slots SET holder = NULL, job_id = NULL, claim_token = NULL, lease_until = NULL
        WHERE ${this.exactClaim(claim)}
        RETURNING slot
      `),
    );
    return result.rows.length === 1;
  }

  private exactClaim(claim: SupportAiSlotClaim) {
    return sql`scope_kind = ${claim.kind} AND scope_key = ${claim.key} AND slot = ${claim.slot}
      AND holder = ${claim.holder} AND job_id = ${claim.jobId} AND claim_token = ${claim.claimToken}`;
  }
}

function validLease(leaseMs: number): boolean {
  return Number.isInteger(leaseMs) && leaseMs >= 1 && leaseMs <= 60_000;
}
