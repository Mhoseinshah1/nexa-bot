import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * W16: the writes the owner put behind a step-up, and the proof that no surface reaches one of
 * them any other way. A new caller in Telegram, the mini app, the reseller panel or another Web
 * controller fails here until it is decided.
 */
const ROOT = join(__dirname, '..', '..', 'apps', 'api', 'src', 'surfaces');
const WEB = 'web';

/** The service call, the one controller that may make it, and how often. */
const PROTECTED: readonly { readonly call: string; readonly file: string }[] = [
  { call: 'container.wallet.adjust(', file: 'wallet.controller.ts' },
  { call: 'paymentGateways.setCredential(', file: 'payment-gateways.controller.ts' },
  { call: 'paymentGateways.setWebhookSecret(', file: 'payment-gateways.controller.ts' },
  { call: 'paymentGateways.setVerifyKey(', file: 'payment-gateways.controller.ts' },
  { call: 'paymentGateways.setEndpoint(', file: 'payment-gateways.controller.ts' },
  { call: 'panelDeletion.execute(', file: 'panels.controller.ts' },
  { call: 'bulkOperations.create(', file: 'bulk-operations.controller.ts' },
  { call: 'bulkOperations.retry(', file: 'bulk-operations.controller.ts' },
  { call: 'adminManagement.create(', file: 'admins.controller.ts' },
  { call: 'adminManagement.setRoles(', file: 'admins.controller.ts' },
  { call: 'adminManagement.setPermissionOverride(', file: 'admins.controller.ts' },
  { call: 'adminManagement.removePermissionOverride(', file: 'admins.controller.ts' },
  { call: 'adminManagement.createRole(', file: 'rbac.controller.ts' },
  { call: 'adminManagement.updateRole(', file: 'rbac.controller.ts' },
  { call: 'adminManagement.deleteRole(', file: 'rbac.controller.ts' },
];

/** The method alone, so another receiver's name does not hide a second door. */
const ELSEWHERE =
  /\.(?:setRoles|setPermissionOverride|removePermissionOverride|createRole|updateRole|deleteRole)\(|wallet\.adjust\(/u;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(directory, entry.name))
      : entry.name.endsWith('.ts')
        ? [join(directory, entry.name)]
        : [],
  );
}

describe('W16: step-up covers every door to a sensitive write', () => {
  it('asks inside the same handler, before the write', () => {
    for (const { call, file } of PROTECTED) {
      const source = readFileSync(join(ROOT, WEB, file), 'utf8');
      const at = source.indexOf(call);
      expect(at, `${file} ${call}`).toBeGreaterThan(-1);
      expect(source.indexOf(call, at + 1), `${file} ${call} is called once`).toBe(-1);
      const handler = source.slice(source.lastIndexOf('authenticateAdmin(', at), at);
      expect(handler, `${file} ${call}`).toContain('await requireStepUp(');
    }
  });

  it('is reached from no other surface', () => {
    const allowed = new Set(PROTECTED.map(({ file }) => join(ROOT, WEB, file)));
    const others = sources(ROOT).filter(
      (path) => !allowed.has(path) && ELSEWHERE.test(readFileSync(path, 'utf8')),
    );
    expect(others).toEqual([]);
  });
});
