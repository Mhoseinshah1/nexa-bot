import { diagnosticError } from '../redaction.js';
import { databaseFailureKind } from './database-failure.js';

/** How deep a cause chain is followed; the query layer wraps once. */
const MAX_DEPTH = 5;

/**
 * An error as a background loop may log it.
 *
 * A failed query's own message is `Failed query: <SQL> params: <values>`, and in the lanes that
 * carry conversations those values are what a customer wrote. The process log's redactor knows
 * the shape of a secret, not of a sentence, so the text would be kept. Such an error — or one
 * that wraps it — is replaced by its class (`database.deadlock`, `database.query_failed`) with
 * its own call sites; anything else is returned as it is.
 */
export function loggableError(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_DEPTH && current instanceof Error; depth += 1) {
    if (/^Failed query:/u.test(current.message)) {
      return diagnosticError(
        error,
        (cause) => databaseFailureKind(cause) ?? 'database.query_failed',
      );
    }
    current = current.cause;
  }
  return error;
}
