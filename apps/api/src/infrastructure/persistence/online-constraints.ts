import { sql } from 'drizzle-orm';
import type { DatabaseHandle } from './database.js';

const constraints = [
  ['ticket_messages', 'ticket_messages_reply_intent_check'],
  ['ticket_messages', 'ticket_messages_intent_version_check'],
  ['ticket_messages', 'ticket_messages_system_event_check'],
  ['tickets', 'tickets_resolution_signal_check'],
] as const;

/** Validate after the migration commits and releases its stronger DDL locks. */
export async function validateOnlineConstraints(handle: DatabaseHandle): Promise<void> {
  for (const [table, constraint] of constraints) {
    const result = await handle.db.execute(sql`
      SELECT convalidated FROM pg_catalog.pg_constraint
      WHERE conrelid = to_regclass(${`public.${table}`}) AND conname = ${constraint}
    `);
    if (result.rows[0]?.convalidated !== true) {
      await handle.db.execute(sql`
        ALTER TABLE ${sql.identifier('public')}.${sql.identifier(table)}
        VALIDATE CONSTRAINT ${sql.identifier(constraint)}
      `);
    }
  }
}
