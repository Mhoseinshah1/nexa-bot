# Mirza converter compatibility

Nexa runs the normal migration and automatic post-import compaction over a
contract 1.5.0 package emitted by Mirza2Nexa. The test reads the source snapshot,
binds synthetic RickPanel accounts, interrupts and resumes the import, checks
wallet reconciliation, adopts services, and verifies history and customer
links after PostgreSQL compaction. It also checks tenant isolation,
authorization and the result of retrying the same package. PostgreSQL, Redis
and the local fake panels are isolated test services. Backup delivery is
simulated so the test can exercise the cleanup's delivery gate without an
external dependency.

The original contract 1.4.0 packages still run in the reader, history and
import suites. The [fixture README](../../tests/fixtures/nxpkg/README.md)
explains how both fixture sets were produced.

## CI

The required Nexa test aggregate includes this job whenever integration is in
scope. It checks a pinned converter commit named in
`.github/workflows/mirza-compatibility.yml`, logs the two checked-out SHAs, and
generates fresh raw-key and passphrase packages for the run. The ordinary unit
and integration suites exercise the same test code with the committed
fixtures. An explicit `MIRZA_COMPAT_FIXTURE_DIR` selects the freshly generated
files, and missing files fail the check.

The standalone workflow runs weekly against converter main. It can also be
dispatched against a specific converter SHA to confirm the final commits from
both repositories. The workflow runs on GitHub-hosted runners with read-only
repository access, ephemeral PostgreSQL and Redis, and synthetic test
credentials. The converter and Nexa checks can run independently.

## Updating the contract or converter pin

1. Review the converter's package contract and Nexa's reader, schema and
   file allowlists together. Retain prior supported fixture sets.
2. Check out the proposed converter commit, create a Python 3.12 virtual
   environment and install the converter into it.
3. From the Nexa root, run the generator and format the expected counts.

   ```sh
   "$CONVERTER_VENV/bin/python" -I tests/fixtures/nxpkg/generate-current.py tests/fixtures/nxpkg/v1.5
   pnpm exec prettier --write tests/fixtures/nxpkg/v1.5/expected.json
   ```

   Source values and counts are reproducible. Encryption uses random keys,
   salts and nonces, so the encrypted bytes vary.

4. Run the reader and integration tests using an isolated PostgreSQL database
   and Redis instance. Set `DATABASE_URL` and `TEST_DATABASE_URL` to the same
   private test database with `test` in its name, such as `nexa_test`. Use
   `scripts/dev-services.sh` to provision the application database role, and
   export `REDIS_URL` for the isolated Redis.

   ```sh
   pnpm --filter @nexa/api... build
   pnpm exec vitest run --project unit tests/unit/nxpkg-current-converter.test.ts
   pnpm exec vitest run --project integration tests/integration/nxpkg-converter-compatibility.test.ts
   ```

5. Update the pinned converter SHA in the workflow with the fixture changes.
   Verify the cross-repository job at the reviewed revisions. If a package
   contract changes, update the generator, package assertions and both
   repositories' compatibility references in the corresponding changes.
