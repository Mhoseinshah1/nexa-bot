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

/** What this needs from the container, named so the file does not import it. */
export interface StepUpVerifier {
  readonly config: { readonly TRUSTED_PROXY_IPS: Parameters<typeof ipThrottleSubject>[1] };
  readonly guard: {
    permissionsOf(scope: ScopeContext, actor: ActorContext): Promise<ReadonlySet<PermissionKey>>;
  };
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
 * An administrator without the permission is let through to the service, which refuses them
 * and leaves the denial record it always left. Asking for their password first would only spend
 * their attempts on something they may not do.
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
  need: { readonly action: string; readonly anyOf: readonly PermissionKey[] },
): Promise<void> {
  const held = await container.guard.permissionsOf(scope, actor);
  if (!need.anyOf.some((permission) => held.has(permission))) return;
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
