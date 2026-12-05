import { databaseErrorCode } from '../persistence/sqlstate.js';

const FAILURE_BY_SQLSTATE = new Map([
  ['40001', 'database.serialization_failure'],
  ['40P01', 'database.deadlock'],
  ['53300', 'database.connections_exhausted'],
  ['55P03', 'database.lock_unavailable'],
  ['57014', 'database.query_cancelled'],
  ['57P01', 'database.shutdown'],
  ['57P03', 'database.not_ready'],
]);

export function databaseFailureKind(exception: unknown): string | undefined {
  const code = databaseErrorCode(exception);
  if (code === undefined) return undefined;
  const failure = FAILURE_BY_SQLSTATE.get(code);
  if (failure !== undefined) return failure;
  if (/^08[0-9A-Z]{3}$/u.test(code)) return 'database.connection_failed';
  if (/^23[0-9A-Z]{3}$/u.test(code)) return 'database.constraint_violation';
  return undefined;
}
