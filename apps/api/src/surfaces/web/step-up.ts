import {
  errors,
  IDENTITY_ERROR_CODES,
  stepUpEnvelopeSchema,
  type ActorContext,
  type PermissionKey,
  type ScopeContext,
  type StepUp,
  type TenantContext,
  type TenantId,
} from '@nexa/contracts';
import type { FastifyRequest } from 'fastify';
import { ipThrottleSubject } from '../../infrastructure/trusted-proxy.js';
import {
  recordMutationDenial,
  type AuthorizedMutationDeps,
  type MutationDenial,
} from '../../modules/platform/access/application/authorized-mutation.js';

/** What this needs from the container, named so the file does not import it. */
export interface StepUpVerifier extends Pick<AuthorizedMutationDeps, 'audit' | 'guard' | 'opsLog'> {
  readonly config: { readonly TRUSTED_PROXY_IPS: Parameters<typeof ipThrottleSubject>[1] };
  readonly adminManagement: {
    verifyStepUp(
      scope: ScopeContext,
      actor: ActorContext,
      input: StepUp,
      context: { readonly ip: string | null },
      action: string,
    ): Promise<void>;
  };
}

/**
 * W16: the acting administrator proves who they are before a sensitive write runs.
 *
 * The routes that call it are listed in `tests/unit/step-up-routes.test.ts`, which also proves
 * that none of the writes they protect is reached from another surface. Two-step sign-in stays
 * optional: without it the password is the whole proof, with it the code is needed too
 * (`AdminManagementService.verifyStepUp`).
 *
 * An administrator without the permission is refused and audited before their password is
 * requested. The application service still authorizes the write inside its transaction.
 *
 * An ENTERED session (`ActorImpersonation`) acts as a principal that has no password. The
 * person is the installation's owner, so it is the owner's own password and code that count,
 * checked and throttled in the installation's tenant.
 */
export async function requireStepUp(
  container: StepUpVerifier,
  request: FastifyRequest,
  scope: TenantContext,
  actor: ActorContext,
  body: unknown,
  need: MutationDenial & { readonly permission: PermissionKey },
): Promise<void> {
  try {
    await container.guard.check(scope, actor, need.permission);
  } catch (error) {
    await recordMutationDenial(container, scope, actor, need.permission, need, error);
    throw error;
  }
  const { stepUp } = stepUpEnvelopeSchema.parse(body ?? {});
  if (stepUp === undefined) {
    throw errors.validation(
      IDENTITY_ERROR_CODES.AUTH_STEP_UP_REQUIRED,
      'Confirm your own password to do this.',
    );
  }
  const person = personBehind(scope, actor);
  await container.adminManagement.verifyStepUp(
    person.scope,
    person.actor,
    stepUp,
    { ip: ipThrottleSubject(request.ip, container.config.TRUSTED_PROXY_IPS) },
    need.action,
  );
}

/** The command alone, for a schema that refuses unknown fields. */
export function withoutStepUp(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return body;
  const { stepUp: _stepUp, ...command } = body as Record<string, unknown>;
  return command;
}

function personBehind(
  scope: TenantContext,
  actor: ActorContext,
): { readonly scope: TenantContext; readonly actor: ActorContext } {
  if (actor.impersonation === undefined) return { scope, actor };
  const { impersonation, ...rest } = actor;
  return {
    scope: { tenantId: impersonation.installationTenantId as TenantId, botInstanceId: null },
    actor: { ...rest, id: impersonation.ownerAdminId, label: impersonation.ownerLabel },
  };
}
