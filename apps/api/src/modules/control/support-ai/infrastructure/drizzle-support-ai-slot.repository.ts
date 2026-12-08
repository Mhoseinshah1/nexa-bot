import { sql } from 'drizzle-orm';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  ScopeBound,
  withSystemScope,
} from '../../../../infrastructure/persistence/database-scope.js';

interface SlotScope {
  readonly kind: 'INSTALLATION' | 'TENANT' | 'PROVIDER';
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
        UPDATE support_ai_slots SET lease_until = GREATEST(
          lease_until, statement_timestamp() + ${leaseMs}::integer * interval '1 millisecond'
        )
        WHERE ${this.exactClaim(claim)} AND lease_until > statement_timestamp()
        RETURNING slot
      `),
    );
    return result.rows.length === 1;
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
