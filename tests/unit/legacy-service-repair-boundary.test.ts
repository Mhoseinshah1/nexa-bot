import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Plan v3 §6.1 / §6.6: the temporary repair tool imports no provider write adapter or
 * method, and nothing in the runtime depends on it, so the tool can be removed without
 * touching a restored service.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/u.test(name) ? [path] : [];
  });
}

const TOOL = [...sources('apps/api/src/maintenance'), 'apps/api/src/legacy-service-repair.cli.ts'];
const imports = (text: string) => [...text.matchAll(/from '([^']+)'/gu)].map((match) => match[1]!);

describe('the legacy service repair boundary', () => {
  it('imports no provider adapter, provisioning writer, transport or network API', () => {
    expect(TOOL.length).toBeGreaterThanOrEqual(10);
    const forbidden = [
      /\.adapter(\.js)?$/u,
      /provider-http|safe-http|provider-transport/u,
      /provisioner\.service|provision-executor|provisioning\.service|operation\.repository/u,
      /^node:(http|https|net|tls|dgram)$/u,
    ];
    // Read-only exceptions, each audited: the inventory walk and the bearer-cache read.
    const providerAllowed = [/providers\/infrastructure\/rickpanel-inventory(\.js)?$/u];
    const offenders = TOOL.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const bad = imports(text).filter(
        (path) =>
          forbidden.some((rule) => rule.test(path)) ||
          (/modules\/platform\/providers\//u.test(path) &&
            !providerAllowed.some((rule) => rule.test(path))),
      );
      const symbols =
        /\b(ProviderAdapter|AdapterRegistry|adapterFor|RickpanelAdapter|fetch\s*\()/u.exec(text);
      return [
        ...bad.map((path) => `${file}: ${path}`),
        ...(symbols ? [`${file}: ${symbols[0]}`] : []),
      ];
    });
    expect(offenders).toEqual([]);
  });

  it('never walks the RickPanel user list (GET api/users repairs listed users on the panel)', () => {
    const offenders = TOOL.flatMap((file) => {
      const hit =
        /\b(listUsersPage|walkRickpanelUsage|legacyPanelInventory|USERS_LIST_PATH)\b|\.walk\(|\.read\(\s*scope|['"`]\/?api\/users/u.exec(
          readFileSync(file, 'utf8'),
        );
      return hit === null ? [] : [`${file}: ${hit[0]}`];
    });
    expect(offenders).toEqual([]);
  });

  it('is referenced by no runtime module, surface or web page', () => {
    const runtime = [
      ...sources('apps/api/src').filter(
        (file) =>
          !file.startsWith(join('apps/api/src/maintenance')) &&
          file !== join('apps/api/src/legacy-service-repair.cli.ts'),
      ),
      ...sources('apps/web/src'),
    ];
    const offenders = runtime.filter((file) =>
      /maintenance\/legacy-service-repair|legacy-service-repair\.cli/u.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('writes no money table and calls no provider-writing service method', () => {
    const offenders = TOOL.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const hits = [
        /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(wallet_entries|wallet_|ledger|payments?|legacy_wallet_debts|refunds?)\b/iu,
        /\.requestFromOperator\(|\.requestFromCustomer\(|\.terminate\(|\.provision\(/u,
      ].filter((rule) => rule.test(text));
      return hits.map((rule) => `${file}: ${String(rule)}`);
    });
    expect(offenders).toEqual([]);
  });
});
