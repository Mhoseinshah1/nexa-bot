#!/usr/bin/env python3
"""Plan v3 §10.4 mutation checks for the legacy-service fixes and the repair tool.

Each mutation edits one source line, runs the tests that must kill it, and restores the file.
A mutation that SURVIVES (its tests still pass) fails this script. Run after `pnpm db:migrate`
with the integration services up (the CI workflow `legacy-repair.yml` does).

    python3 scripts/mutate-legacy-service-repair.py            # all mutations
    python3 scripts/mutate-legacy-service-repair.py --only R3  # one
    python3 scripts/mutate-legacy-service-repair.py --runner 'node harness/oracle/run.js .' --only R3
"""
from __future__ import annotations

import argparse
import shlex
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROOF = "apps/api/src/maintenance/legacy-service-repair/proof.ts"
UNIT = ["pnpm", "exec", "vitest", "run", "--project", "unit"]
INTEGRATION = ["pnpm", "exec", "vitest", "run", "--project", "integration"]
ORACLE = INTEGRATION + ["tests/maintenance/legacy-service-repair/oracle.test.ts"]
PANEL = "apps/api/src/maintenance/legacy-service-repair/panel.ts"
PANEL_UNIT = UNIT + ["tests/unit/legacy-service-repair-panel.test.ts"]

# (id, file, exact text, replacement, killing command)
MUTATIONS = [
    ("R3", PROOF, "if (otherOwners.length > 0 && !possibleReuse) return fail('OTHER_OWNER_CLAIMS_NAME');",
     "", ORACLE),  # S04
    ("R4", PROOF, "return fail('FOREIGN_ACTIVITY');", "void 0;", ORACLE),  # S10
    ("R5-any-verdict", PROOF, "if (!proven && (invoice.live || verdicts.length > 0)) return fail('CONVERTER_VERDICT');",
     "", ORACLE),  # S36
    ("R8", PROOF, "if (account.createdAt < sold - DAY || account.createdAt > last + 14 * DAY)",
     "if (false)", ORACLE),  # S06
    ("R9-case-sensitive", PROOF, "if (input.nameTaken(panel.id, canonical)) return fail('NAME_IN_USE');",
     "if (input.nameTaken(panel.id, account.exact)) return fail('NAME_IN_USE');", ORACLE),  # S26
    ("R10-exactly-one-ended", PROOF, "if (input.endedCount > 1 || input.orderCount !== input.endedCount)",
     "if (false)", ORACLE),  # S32
    ("NEWEST-CLAIMANT", PROOF, "return fail('NEWER_INVOICE_CLAIMS_NAME');", "void 0;", ORACLE),  # S02, S37
    ("CORRECT-TERMINATE", "apps/api/src/maintenance/legacy-service-repair/correct.ts",
     "    return { key, serviceId, outcome: 'CORRECTED' };",
     "    await container.provisioning.requestFromOperator(scope, actor, serviceId!, 'TERMINATE', "
     "{ idempotencyKey: `mutant:${serviceId}` });\n    return { key, serviceId, outcome: 'CORRECTED' };",
     UNIT + ["tests/unit/legacy-service-repair-boundary.test.ts"]),
    ("A1-gate", "apps/api/src/modules/platform/legacy-compaction/application/cleanup-rules.ts",
     "return unsettled === 0;", "return true;", UNIT + ["tests/unit/legacy-cleanup-rules.test.ts"]),
    ("A3-reconcile", "apps/api/src/modules/commerce/provisioning/infrastructure/drizzle-service.repository.ts",
     "return rows.rows[0]?.held === true;", "return false;",
     INTEGRATION + ["tests/integration/wp15-provider-safety.test.ts", "-t", "holds a legacy name"]),
    ("OWNER-BY-PERMISSION", "apps/api/src/maintenance/legacy-service-repair/apply.ts",
     "AND r.key = ${OWNER_ROLE_KEY} AND r.is_system", "AND true",
     INTEGRATION + ["tests/maintenance/legacy-service-repair/apply-drift.test.ts", "-t", "non-owner"]),
    # RickPanel blocker: the targeted read. GET api/users repairs listed users on the panel.
    ("LIST-ROUTE", PANEL,
     "            request.effect === 'READ' &&\n            SINGLE_USER_READ.test(path)\n",
     "            request.effect === 'READ'\n", PANEL_UNIT),
    ("UNREAD-NAME", PANEL, "if (read === null || !read.queried.has(name)) return null;",
     "if (read === null) return null;", PANEL_UNIT),
    ("LOOKUP-FAIL-OPEN", PANEL, "if (!lookup.ok) return null;", "if (!lookup.ok) continue;", PANEL_UNIT),
    ("TIME-NO-OFFSET", PANEL, "createdAtFormat(raw).base === 'OFFSET'", "true", PANEL_UNIT),
]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", action="append", default=[])
    parser.add_argument("--runner", help="replace every killing command with this one (local runs)")
    args = parser.parse_args()
    survived, results = [], []
    for mid, rel, text, replacement, command in MUTATIONS:
        if args.only and mid not in args.only:
            continue
        path = ROOT / rel
        original = path.read_text(encoding="utf-8")
        if original.count(text) != 1:
            print(f"{mid}: anchor not found exactly once in {rel}", file=sys.stderr)
            return 2
        cmd = shlex.split(args.runner) if args.runner else command
        try:
            path.write_text(original.replace(text, replacement, 1), encoding="utf-8")
            killed = subprocess.run(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode != 0
        finally:
            path.write_text(original, encoding="utf-8")
        results.append((mid, "killed" if killed else "SURVIVED"))
        if not killed:
            survived.append(mid)
    for mid, verdict in results:
        print(f"{mid:24} {verdict}")
    print(f"{len(results) - len(survived)}/{len(results)} mutations killed")
    return 1 if survived else 0


if __name__ == "__main__":
    sys.exit(main())
