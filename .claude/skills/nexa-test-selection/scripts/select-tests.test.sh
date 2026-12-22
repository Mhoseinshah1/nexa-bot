#!/usr/bin/env bash
# Self-test for select-tests.sh. Run: bash .claude/skills/nexa-test-selection/scripts/select-tests.test.sh
# Asserts against real files in this repository, so a rename that breaks a
# selection rule fails here instead of silently selecting nothing.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sel="$here/select-tests.sh"
fail=0
expect_line() { # description, exact line, output
  if grep -qxF -- "$2" <<<"$3"; then echo "ok   $1"; else echo "FAIL $1 (missing line: $2)"; fail=1; fi
}
expect() { # description, needle, output
  if grep -qF -- "$2" <<<"$3"; then echo "ok   $1"; else echo "FAIL $1 (missing: $2)"; fail=1; fi
}
reject() {
  if grep -qF -- "$2" <<<"$3"; then echo "FAIL $1 (unexpected: $2)"; fail=1; else echo "ok   $1"; fi
}

out="$(bash "$sel" --files tests/unit/gateway-health.test.ts)"
expect "a changed test selects itself" "--project unit tests/unit/gateway-health.test.ts" "$out"
reject "a test-only change adds no integration" "--project integration" "$out"

out="$(bash "$sel" --files apps/api/src/modules/commerce/payments/application/gateway-payment-loop.ts)"
expect "a source file selects its direct unit importer" "tests/unit/gateway-payment-loop.test.ts" "$out"
expect "payments is a money change" "# money:" "$out"
expect "payments keeps the refund suite" "tests/integration/refunds.test.ts" "$out"

out="$(bash "$sel" --files apps/api/drizzle/0247_gateway_row_failures.sql)"
expect "a migration asks for db:check" "pnpm db:check" "$out"
expect "a migration runs migration-* suites" "tests/integration/migration-ordering.test.ts" "$out"
reject "a NEXA migration does not pull the legacy importer suites" "legacy-migration.test.ts" "$out"

out="$(bash "$sel" --files apps/api/src/infrastructure/persistence/schema/wallet.ts)"
expect "a schema part asks for db:check" "pnpm db:check" "$out"
expect "a schema part selects the importers of the schema index" "tests/integration/outbox.test.ts" "$out"

out="$(bash "$sel" --files apps/web/src/i18n/web.fa/errors.ts)"
expect "a selection of most of a project names the project" "pnpm test:web   #" "$out"
reject "and does not list its files" "tests/web/error-text.test.tsx" "$out"
out="$(SELECT_TESTS_COLLAPSE=100000 bash "$sel" --files apps/web/src/i18n/web.fa/errors.ts)"
expect "a web catalogue slice selects the importers of web.fa.ts" "tests/web/error-text.test.tsx" "$out"

out="$(bash "$sel" --files apps/api/src/modules/commerce/digital-orders/application/digital-admin-orders.service.ts)"
expect "a file no test imports is named, not passed over" "#   apps/api/src/modules/commerce/digital-orders/application/digital-admin-orders.service.ts" "$out"
out="$(bash "$sel" --files apps/api/src/modules/commerce/lucky-wheel/domain/draw.ts)"
reject "a file with a direct test is not reported as untested" "no test imports" "$out"

out="$(bash "$sel" --files deploy/bin/botctl)"
expect "deploy runs the shell and botctl logic" "pnpm check:shell && pnpm test:deploy" "$out"

out="$(bash "$sel" --files packages/contracts/src/payments.ts)"
expect "contracts run the whole unit project" "pnpm check:i18n && pnpm test" "$out"

out="$(bash "$sel" --files apps/api/src/modules/platform/recovery/application/recovery.service.ts)"
expect "recovery is a security change" "# security/recovery" "$out"
expect "recovery keeps the executor suite" "tests/integration/recovery-executor.test.ts" "$out"

out="$(bash "$sel" --files apps/web/src/theme.ts)"
expect "web runs check:i18n" "pnpm check:i18n" "$out"

out="$(bash "$sel" --files README.md)"
expect "every selection ends with the full gate" "pnpm verify" "$out"

out="$(bash "$sel" --files apps/api/src/modules/commerce/pricing/application/cashback.service.ts)"
expect "a pricing change keeps the cashback suite" "tests/integration/cashback.test.ts" "$out"
expect "a pricing change keeps the discount suite" "tests/integration/pricing-discounts.test.ts" "$out"

out="$(bash "$sel" --files apps/api/src/surfaces/web/account-security.controller.ts)"
expect "the account-security controller is a security change" "tests/integration/admin-security-http.test.ts" "$out"

out="$(bash "$sel" --files apps/api/src/modules/commerce/bulk-operations/application/bulk-operation.service.ts)"
expect "a NodeNext .js import is a direct importer" "tests/unit/bulk-service-kinds.test.ts" "$out"

out="$(bash "$sel" --files tests/integration/harness.ts)"
expect_line "a shared integration helper selects the whole project" "pnpm test:integration" "$out"
reject "a whole project replaces the file list" "--project integration" "$out"

out="$(bash "$sel" --files tests/support/database-fingerprint.ts)"
expect "tests/support selects the unit project" "pnpm test   #" "$out"
expect "tests/support selects the web project" "pnpm test:web   #" "$out"

set +e; out="$(bash "$sel" --base no-such-ref-for-select-tests 2>&1)"; rc=$?; set -e
if [[ "$rc" == 2 ]] && grep -qF "cannot find a merge-base" <<<"$out"; then
  echo "ok   an unresolvable base is an error, not an empty change"
else
  echo "FAIL an unresolvable base is an error, not an empty change (exit $rc)"; fail=1
fi

exit "$fail"
