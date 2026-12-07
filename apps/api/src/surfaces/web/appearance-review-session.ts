import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { APPEARANCE_REVIEW_SESSION_HEADER, CONTROL_ERROR_CODES, errors } from '@nexa/contracts';
import { authenticateAdmin, type AdminRequestAuthenticator } from './authenticated-request.js';

/** Binds a review to a session row without returning the row ID or bearer credential. */
export function appearanceReviewSession(sessionId: string): string {
  return createHash('sha256').update('nexa.appearance.review.v1\0').update(sessionId).digest('hex');
}

/** Only the four write routes used by the workbench opt into this precondition. */
export async function authenticateAppearanceWrite(
  container: AdminRequestAuthenticator,
  request: FastifyRequest,
) {
  const context = await authenticateAdmin(container, request);
  const reviewedSession = request.headers[APPEARANCE_REVIEW_SESSION_HEADER];
  if (
    reviewedSession !== undefined &&
    (context.actor.sessionId === undefined ||
      reviewedSession !== appearanceReviewSession(context.actor.sessionId))
  ) {
    throw errors.permissionDenied(
      CONTROL_ERROR_CODES.APPEARANCE_REVIEW_SESSION_CHANGED,
      'The appearance review belongs to a different admin session. Review the changes again.',
    );
  }
  return context;
}
