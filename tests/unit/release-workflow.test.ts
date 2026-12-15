import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The release workflow, as production supply-chain code.
 *
 * A pull request cannot run this file, and a tag runs it exactly once, so the
 * only place its invariants can be checked before they matter is here.
 */
describe('the release workflow', () => {
  const path = join(__dirname, '../../.github/workflows/release.yml');
  const raw = readFileSync(path, 'utf8');
  const workflow = parse(raw) as {
    permissions: Record<string, string>;
    jobs: Record<
      string,
      {
        needs?: string | string[];
        permissions?: Record<string, string>;
        'runs-on'?: string;
        strategy?: { matrix: { include: { arch: string; runner: string }[] } };
        steps: {
          name?: string;
          uses?: string;
          with?: Record<string, unknown>;
          run?: string;
          env?: Record<string, string>;
        }[];
      }
    >;
  };
  const needsOf = (job: string): string[] => {
    const needs = workflow.jobs[job]?.needs;
    return needs === undefined ? [] : Array.isArray(needs) ? needs : [needs];
  };
  const assetVerifier = join(__dirname, '../../scripts/release-verify-assets.sh');
  const tag = 'v1.8.0';
  const releaseAssets = () =>
    ['install.sh', 'install.sh.sha256', `nexa-deploy-${tag}.tar.gz`].map((name) => ({
      name,
      state: 'uploaded',
      digest: `sha256:${createHash('sha256').digest('hex')}`,
    }));

  it('publishes only after the gate job', () => {
    // The gate proves the exact source commit passed CI and that the version
    // has never been published. Without `needs`, the jobs run in parallel and
    // the image is pushed while the gate is still deciding.
    expect(needsOf('publish')).toContain('gate');
    expect(Object.keys(workflow.jobs)).toContain('gate');
  });

  it('refuses a published GitHub release before any image can be published', () => {
    const step = workflow.jobs.gate?.steps.find(
      ({ name }) => name === 'Refuse an existing published GitHub release',
    );
    expect(step?.env?.TAG).toBe('${{ steps.request.outputs.tag }}');
    expect(step?.run).toContain('gh api --include "repos/${GH_REPO}/releases/tags/${TAG}"');
    expect(step?.run).toMatch(/refusing to rebuild the published[^]*?exit 1/);
    expect(step?.run).toMatch(/\^HTTP\/\[0-9\.\]\+\[\[:space:\]\]404[^]*?exit 1/);
  });

  it.each([
    ['draft', 0],
    ['absent', 0],
    ['absent-then-visible', 0],
    ['stays-missing', 1],
    ['published', 1],
    ['unavailable', 1],
    ['moved', 1],
    ['unverified-assets', 1],
    ['staging-mismatch', 1],
    ['ambiguous-after-staging', 1],
  ])('publishes the installer only after staging assets (%s)', (scenario, status) => {
    const attach = workflow.jobs.installer?.steps.find(
      ({ name }) => name === 'Attach the assets to the release',
    )?.run;
    expect(attach).toBeDefined();
    const assets = releaseAssets();
    if (scenario === 'staging-mismatch') assets[0]!.digest = 'sha256:wrong';
    // Use real files and shell control flow with a fake CLI that never accesses GitHub.
    const result = spawnSync(
      'bash',
      [
        '-c',
        `scratch="$(mktemp -d)"
        trap 'rm -rf "$scratch"' EXIT
        cd "$scratch"
        mkdir -p release-assets release-workflow-tools/scripts
        cp "$VERIFY_SCRIPT" release-workflow-tools/scripts/release-verify-assets.sh
        touch release-assets/install.sh release-assets/install.sh.sha256 "release-assets/nexa-deploy-$TAG.tar.gz"
        sleep() { :; }
        gh() {
          if [[ "$2" == --paginate && -f staged ]]; then
            case "$SCENARIO" in
              absent-then-visible)
                if [[ ! -f delayed ]]; then
                  touch delayed
                  printf '%s\\n' '[]'
                  return
                fi
                ;;
              stays-missing) printf '%s\\n' '[]'; return ;;
              ambiguous-after-staging) printf '%s\\n' "$STAGED_RELEASE" "$STAGED_RELEASE"; return ;;
            esac
            printf '%s\\n' "$STAGED_RELEASE"
            return
          fi
          case "$2:$SCENARIO" in
            --paginate:draft|--paginate:moved|--paginate:staging-mismatch|--paginate:ambiguous-after-staging) printf '%s\\n' "[{\\"tag_name\\":\\"$TAG\\",\\"draft\\":true,\\"assets\\":[]}]" ;;
            --paginate:unverified-assets) printf '%s\\n' "[{\\"tag_name\\":\\"$TAG\\",\\"draft\\":true,\\"assets\\":[{}]}]" ;;
            --paginate:published) printf '%s\\n' "[{\\"tag_name\\":\\"$TAG\\",\\"draft\\":false}]" ;;
            --paginate:absent|--paginate:absent-then-visible|--paginate:stays-missing) printf '%s\\n' '[]' ;;
            --paginate:unavailable) printf '%s\\n' 'upstream unavailable' >&2; return 1 ;;
            repos/*/git/ref/tags/*:moved) printf '%s\\n' 'commit other' ;;
            repos/*/git/ref/tags/*:*) printf 'commit %s\\n' "$SHA" ;;
            upload:*|create:*) touch staged; printf '%s\\n' "$2" >&2 ;;
            *) printf '%s\\n' "$2" >&2 ;;
          esac
        }
        ${attach ?? ''}`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          TAG: tag,
          SHA: 'verified',
          GH_REPO: 'example/nexa',
          GITHUB_STEP_SUMMARY: '/dev/null',
          SCENARIO: scenario,
          VERIFY_SCRIPT: assetVerifier,
          STAGED_RELEASE: JSON.stringify([{ tag_name: tag, draft: true, assets }]),
        },
      },
    );
    expect(result.status).toBe(status);
    expect(result.stderr.match(/^(?:upload|create|edit)$/gmu) ?? []).toEqual(
      scenario === 'moved' ||
        scenario === 'staging-mismatch' ||
        scenario === 'ambiguous-after-staging'
        ? ['upload']
        : scenario === 'stays-missing'
          ? ['create']
          : status !== 0
            ? []
            : [scenario === 'draft' ? 'upload' : 'create', 'edit'],
    );
  });

  it('gives package write permission only to the native builders and index publisher', () => {
    // Declared empty at the top so nothing inherits by accident.
    expect(workflow.permissions).toEqual({});
    expect(
      Object.entries(workflow.jobs)
        .filter(([, job]) => job.permissions?.packages === 'write')
        .map(([name]) => name)
        .sort(),
    ).toEqual(['build-platform', 'publish']);
    expect(workflow.jobs['build-platform']?.permissions).toEqual({
      contents: 'read',
      packages: 'write',
    });
    expect(workflow.jobs.gate?.permissions?.packages).toBe('read');
    expect(workflow.jobs.verify?.permissions?.packages).toBe('read');
    // The gate reads workflow runs; that is the whole reason it exists.
    expect(workflow.jobs.gate?.permissions?.actions).toBe('read');
  });

  it.each([
    'verified',
    'mutable',
    'extra digest',
    'wrong digest',
    'missing checksum',
    'wrong tag',
    'still draft',
    'moved commit',
  ])(
    'verifies GitHub immutable release assets with a real checksum calculation (%s)',
    (scenario) => {
      const step = workflow.jobs.installer?.steps.find(
        ({ name }) => name === 'Verify the published immutable release and asset digests',
      );
      expect(step?.run).toBeDefined();
      const assets = releaseAssets();
      if (scenario === 'extra digest') assets.push({ ...assets[0]! });
      if (scenario === 'wrong digest') assets[0]!.digest = 'sha256:wrong';
      if (scenario === 'missing checksum') assets.splice(1, 1);
      const release = JSON.stringify({
        tag_name: scenario === 'wrong tag' ? 'v1.8.1' : tag,
        draft: scenario === 'still draft',
        immutable: scenario !== 'mutable',
        assets,
      });
      const result = spawnSync(
        'bash',
        [
          '-c',
          `scratch="$(mktemp -d)"
        trap 'rm -rf "$scratch"' EXIT
        cd "$scratch"
        mkdir -p release-assets release-workflow-tools/scripts
        cp "$VERIFY_SCRIPT" release-workflow-tools/scripts/release-verify-assets.sh
        touch release-assets/install.sh release-assets/install.sh.sha256 "release-assets/nexa-deploy-$TAG.tar.gz"
        gh() {
          case "$2" in
            repos/*/git/ref/tags/*) printf 'commit %s\\n' "$TAG_COMMIT" ;;
            *) printf '%s\\n' "$RELEASE_RESPONSE" ;;
          esac
        }
        ${step?.run ?? ''}`,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TAG: tag,
            SHA: 'verified',
            TAG_COMMIT: scenario === 'moved commit' ? 'other' : 'verified',
            GH_REPO: 'example/nexa',
            VERIFY_SCRIPT: assetVerifier,
            RELEASE_RESPONSE: release,
            GITHUB_STEP_SUMMARY: '/dev/null',
          },
        },
      );
      expect(result.status).toBe(scenario === 'verified' ? 0 : 1);
    },
  );

  it('requires a SUCCESSFUL run of the authoritative workflow for the exact SHA', () => {
    // The decision itself lives in scripts/release-ci-gate.mjs and is tested
    // rule by rule in release-ci-gate.test.ts (and end to end, against a fake
    // gh, in tests/deploy/release-ci-gate.test.sh). What THIS file pins is
    // that the workflow actually calls it, with the resolved SHA, before any
    // later step can run.
    const steps = workflow.jobs.gate?.steps ?? [];
    const index = steps.findIndex(
      (s) => s.name === 'Require CI to have passed for this exact commit',
    );
    expect(index, 'the CI gate step is gone').toBeGreaterThan(-1);
    const step = steps[index];
    expect(step?.run?.trim()).toBe('bash scripts/release-ci-gate.sh "$REPO" "$SHA"');
    expect(step?.env?.SHA, 'the gate is not asked about the resolved commit').toBe(
      '${{ steps.source.outputs.sha }}',
    );
    // A step that may fail without failing the job is decoration.
    expect(step).not.toHaveProperty('continue-on-error');
    expect(step).not.toHaveProperty('if');
    // It runs before the registry check and the login, so nothing downstream
    // of a refused gate even starts.
    const login = steps.findIndex((s) => s.uses?.startsWith('docker/login-action'));
    expect(index).toBeLessThan(login);
  });

  it('runs the gate logic from the workflow commit, never from the tag being judged', () => {
    // For workflow_dispatch the requested tag may point anywhere. If the gate
    // script came from that checkout, a commit could vouch for itself.
    const steps = workflow.jobs.gate?.steps ?? [];
    const checkouts = steps.filter((s) => s.uses?.startsWith('actions/checkout'));
    const own = checkouts.find((s) => s.with?.ref === '${{ github.workflow_sha }}');
    expect(own, 'the gate does not check out its own workflow commit').toBeDefined();
    expect(own?.with?.path, 'the workflow commit must be the working directory').toBeUndefined();
    const tagged = checkouts.find((s) =>
      String(s.with?.ref ?? '').startsWith('refs/tags/${{ steps.request.outputs.tag }}'),
    );
    expect(tagged?.with?.path, 'the tagged source must be checked out beside, not over').toBe(
      'source',
    );
    const resolve = steps.find((s) => s.name === 'Resolve the tag to an immutable commit');
    expect(resolve?.run).toContain("git -C source rev-parse 'HEAD^{commit}'");
    // The tag is validated before anything is checked out under it.
    const validate = steps.findIndex((s) => s.name === 'Validate the requested tag');
    expect(validate).toBeGreaterThan(-1);
    expect(steps[validate]?.run).toContain('release-ci-gate.mjs --validate-tag "$REQUESTED"');
    expect(validate).toBeLessThan(steps.indexOf(tagged!));
  });

  it('resolves the tag to a commit ONCE and pins every later job to it', () => {
    // A tag is a mutable pointer. If each job resolves it separately, the job
    // that checked CI and the job that builds can legitimately see different
    // commits — and only one of them passed.
    for (const job of ['build-platform', 'publish', 'verify', 'installer']) {
      const steps = workflow.jobs[job]?.steps ?? [];
      const checkout = steps.find((s) => s.uses?.startsWith('actions/checkout'));
      expect(checkout?.with?.ref, `${job} re-resolves the tag`).toBe(
        '${{ needs.gate.outputs.sha }}',
      );
    }
    expect(needsOf('verify')).toContain('gate');
  });

  it('refuses to republish a version that already exists', () => {
    const gate = workflow.jobs.gate?.steps.map((s) => s.run ?? '').join('\n') ?? '';
    expect(gate).toContain('already exists in the registry');
    expect(gate).toMatch(/docker manifest inspect/);
    // No escape hatch: the way to publish different bytes is a new version.
    // Asserted on the workflow's declared INPUTS, which is where a bypass
    // would actually have to live — the prose above may name the thing it
    // refuses to provide.
    const inputs = (
      parse(raw) as { on: { workflow_dispatch?: { inputs?: Record<string, unknown> } } }
    ).on.workflow_dispatch?.inputs;
    expect(Object.keys(inputs ?? {})).toEqual(['tag']);
  });

  it('treats an unresolved registry lookup as a stop, not as absence', () => {
    const gate = workflow.jobs.gate?.steps.map((s) => s.run ?? '').join('\n') ?? '';

    // `docker manifest inspect` exits non-zero for a missing manifest AND for
    // a registry that is down, a token that has expired, and a response it
    // cannot parse. The one-liner it replaced read all of those as "never
    // published", which publishes over an immutable version the moment the
    // registry comes back.
    expect(gate, 'a bare `if docker manifest inspect` reads any failure as absence').not.toMatch(
      /if docker manifest inspect[^\n]*then/,
    );

    // Absence has to be a positive determination by the registry.
    expect(gate).toContain('MANIFEST_UNKNOWN');
    const classification = gate.slice(gate.indexOf('status=$?'));
    expect(classification, 'the lookup output is captured but never classified').toContain(
      'could not determine whether',
    );
    // And the unclassified case must actually stop.
    const fallthrough = classification.slice(classification.indexOf('could not determine whether'));
    expect(fallthrough).toContain('exit 1');
  });

  it('serialises on the VERSION, so two trigger paths cannot publish it at once', () => {
    // `github.ref` is refs/tags/v1.0.0 for a tag push and refs/heads/main for a
    // workflow_dispatch launched from main, so keying on it put the two paths
    // in different groups. Both gates would then ask "has this version been
    // published?" before either publish job pushed, both would see no, and one
    // version would end up with two digests.
    const concurrency = (parse(raw) as { concurrency: { group: string } }).concurrency;
    expect(concurrency.group).toContain('github.event.inputs.tag');
    expect(concurrency.group).toContain('github.ref_name');
    expect(concurrency.group, 'keyed on the full ref, which differs per trigger').not.toMatch(
      /github\.ref\s*}}/,
    );
  });

  it('builds both architectures natively, publishing only digests before assembling the index', () => {
    const native = workflow.jobs['build-platform'];
    expect(needsOf('build-platform')).toEqual(['gate']);
    expect(needsOf('publish')).toEqual(['gate', 'build-platform']);
    expect(native?.['runs-on']).toBe('${{ matrix.runner }}');
    expect(native?.strategy?.matrix.include).toEqual([
      { arch: 'amd64', runner: 'ubuntu-24.04' },
      { arch: 'arm64', runner: 'ubuntu-24.04-arm' },
    ]);
    expect(
      native?.steps.find(({ name }) => name === 'Require a native build runner')?.run,
    ).toContain('amd64:x86_64|arm64:aarch64');
    const build = native?.steps.find(({ name }) => name === 'Build and push by digest');
    expect(build?.with?.platforms).toBe('linux/${{ matrix.arch }}');
    expect(build?.with?.outputs).toContain('push-by-digest=true,name-canonical=true,push=true');
    expect(build?.with?.tags).toBeUndefined();
    expect(build?.with?.provenance).toBe(true);
    expect(build?.with?.sbom).toBe(true);
    expect(raw).not.toContain('docker/setup-qemu-action');
    const index = workflow.jobs.publish?.steps.find(({ name }) =>
      name?.startsWith('Publish the index'),
    );
    expect(index?.run).toContain('for arch in amd64 arm64');
    expect(index?.run).toContain('manifests[]');
    expect(index?.run).toContain('select(.platform.architecture == $arch)');
    expect(index?.run).toContain('sort == [["amd64", $amd64], ["arm64", $arm64]]');
    expect(index?.run).toContain('"${refs[0]}" != "${refs[1]}"');
    expect(index?.run).toContain(
      'imagetools create --metadata-file "$metadata" --tag "${IMAGE}:${VERSION}" "${refs[@]}"',
    );
    expect(index?.run).toContain('."containerimage.descriptor".digest');
    expect(index?.run).toContain('[[ "$tagged_digest" == "$digest" ]]');
    expect(index?.run).toContain('imagetools inspect "${IMAGE}:${VERSION}"');
    const publish = workflow.jobs.publish!.steps;
    const recheck = publish.find(
      ({ name }) => name === 'Recheck the version tag immediately before publication',
    );
    const initial = workflow.jobs.gate!.steps.find(
      ({ name }) => name === 'Refuse to republish a version that already exists',
    );
    expect(index).toBeDefined();
    expect(recheck?.run).toBe(initial?.run);
    expect(publish.indexOf(recheck!)).toBe(publish.indexOf(index!) - 1);
  });

  it('keeps the installer and the published architectures in step', () => {
    // Two lists of the same fact, in two languages. This is the test that
    // notices when one of them moves.
    const installer = readFileSync(join(__dirname, '../../deploy/install.sh'), 'utf8');
    const declared = /SUPPORTED_ARCH=\(([^)]*)\)/.exec(installer)?.[1] ?? '';
    const accepted = [...declared.matchAll(/"([^"]+)"/g)].flatMap((m) => (m[1] ? [m[1]] : []));
    expect(accepted.length, 'the installer no longer declares SUPPORTED_ARCH').toBeGreaterThan(0);

    const dockerNames: Record<string, string> = { x86_64: 'amd64', aarch64: 'arm64' };
    const platforms = workflow.jobs['build-platform']?.strategy?.matrix.include.map(
      ({ arch }) => arch,
    );
    for (const arch of accepted) {
      const docker = dockerNames[arch];
      expect(docker, `no Docker platform name known for ${arch}`).toBeTruthy();
      expect(platforms, `the installer accepts ${arch} but no image is built for it`).toContain(
        docker,
      );
    }

    // And the published manifest is CHECKED at release time, not merely
    // printed. Asserting on the architecture names alone was satisfied by the
    // prose comment in the same run block, so deleting the entire enforcement
    // loop left this green.
    const verify = workflow.jobs.verify?.steps.map((s) => s.run ?? '').join('\n') ?? '';
    expect(verify).toContain('imagetools inspect "$reference" --raw');
    expect(verify, 'the manifest is read but nothing is enforced').toMatch(
      /for required in [^\n]*amd64[^\n]*arm64/,
    );
    expect(verify, 'a missing architecture does not fail the release').toMatch(
      /the published manifest has no unambiguous %s image/,
    );
    // The loop must be able to fail.
    const loop = verify.slice(verify.indexOf('for required in'));
    expect(loop).toContain('exit 1');
  });

  it('executes each signed platform digest on a native runner', () => {
    const verify = workflow.jobs.verify;
    expect(verify?.['runs-on']).toBe('${{ matrix.runner }}');
    expect(verify?.strategy?.matrix.include).toEqual([
      { arch: 'amd64', runner: 'ubuntu-24.04' },
      { arch: 'arm64', runner: 'ubuntu-24.04-arm' },
    ]);
    const steps = verify?.steps ?? [];
    const signature = steps.findIndex(
      (step) => step.name === 'Verify the signed OCI index provenance',
    );
    const runtime = steps.findIndex(
      (step) => step.name === 'Verify the artefact that was published',
    );
    expect(signature).toBeGreaterThan(-1);
    expect(runtime).toBeGreaterThan(signature);
    expect(steps[signature]?.run).toContain('gh attestation verify "oci://${IMAGE}@${DIGEST}"');
    expect(steps[signature]?.run).toContain('--bundle-from-oci');
    expect(steps[signature]?.run).toContain('--signer-workflow');
    expect(steps[signature]?.run).toContain('--signer-digest "$SIGNER_SHA"');
    expect(steps[signature]?.run).toContain('[ "$GITHUB_EVENT_NAME" = push ]');
    expect(steps[signature]?.run).toContain('--source-digest "$SHA"');
    expect(steps[runtime]?.run).toContain('amd64:x86_64|arm64:aarch64');
    expect(steps[runtime]?.run).toContain('imagetools inspect "${IMAGE}:${VERSION}"');
    expect(steps[runtime]?.run).toContain("--format '{{json .Manifest}}' | jq -er .digest");
    expect(steps[runtime]?.run).toContain('[ "$tagged_digest" != "$DIGEST" ]');
    expect(steps[runtime]?.run).toContain('platform_reference="${IMAGE}@${child}"');
    expect(steps[runtime]?.run).toContain('scripts/check-image.sh "$platform_reference"');
    const sign = workflow.jobs.publish?.steps.find(
      (step) => step.name === 'Sign the published OCI index provenance',
    );
    expect(sign?.uses).toMatch(/^actions\/attest-build-provenance@/);
    expect(sign?.with).toEqual({
      'subject-name': '${{ needs.gate.outputs.image }}',
      'subject-digest': '${{ steps.index.outputs.digest }}',
      'push-to-registry': true,
      'create-storage-record': false,
    });
  });

  it('attaches the installer only for a verified image, with only the permissions it needs', () => {
    // An installer pointing at an image nobody verified would be the first
    // thing an operator runs. Only the two attestation jobs may mint an OIDC token.
    expect(needsOf('installer')).toEqual(expect.arrayContaining(['gate', 'publish', 'verify']));
    expect(workflow.jobs.installer?.permissions).toEqual({
      contents: 'write',
      'id-token': 'write',
      attestations: 'write',
    });
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (name === 'installer') continue;
      expect(job.permissions?.contents, `${name} can write to the repository`).not.toBe('write');
      expect(job.permissions?.['id-token']).toBe(name === 'publish' ? 'write' : undefined);
      expect(job.permissions?.attestations).toBe(
        name === 'publish' ? 'write' : name === 'verify' ? 'read' : undefined,
      );
    }
  });

  it('builds the installer assets from the gate SHA, attests them, then attaches all three', () => {
    const steps = workflow.jobs.installer?.steps ?? [];
    const checkout = steps.find((s) => s.uses?.startsWith('actions/checkout'));
    expect(checkout?.with?.ref).toBe('${{ needs.gate.outputs.sha }}');
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    const verifierCheckout = steps.find(
      ({ name }) => name === 'Check out verification code from the workflow commit',
    );
    expect(verifierCheckout?.with).toMatchObject({
      ref: '${{ github.workflow_sha }}',
      'persist-credentials': false,
      path: 'release-workflow-tools',
      'sparse-checkout': 'scripts/release-verify-assets.sh',
    });

    const build = steps.findIndex((s) => s.name === 'Build the installer assets');
    expect(build, 'no build step').toBeGreaterThan(-1);
    expect(steps[build]?.run?.trim()).toBe(
      'bash scripts/release-installer-assets.sh build "$TAG" "$REPO" "$SHA" release-assets',
    );
    expect(steps[build]?.env?.SHA).toBe('${{ needs.gate.outputs.sha }}');
    expect(steps[build]?.env?.TAG).toBe('${{ needs.gate.outputs.tag }}');

    // Keyless: the attestation action and the job's OIDC token, never a key.
    const attest = steps.findIndex((s) => s.uses?.startsWith('actions/attest-build-provenance@'));
    expect(attest, 'no provenance attestation').toBeGreaterThan(build);
    const subjects = String(steps[attest]?.with?.['subject-path'] ?? '');
    expect(subjects).toContain('release-assets/install.sh');
    expect(subjects).toContain('release-assets/nexa-deploy-');
    expect(steps[attest]?.with ?? {}).not.toHaveProperty('github-token');
    expect(
      JSON.stringify(workflow.jobs.installer),
      'a secret reaches the installer job',
    ).not.toMatch(/secrets\./);

    const attach = steps.findIndex((s) => s.name === 'Attach the assets to the release');
    expect(attach, 'assets are attached before they are attested').toBeGreaterThan(attest);
    const verify = steps.findIndex((step) => step.name === 'Verify the signed installer assets');
    expect(verify).toBeGreaterThan(attest);
    expect(verify).toBeLessThan(attach);
    expect(steps[verify]?.run).toContain('gh attestation verify "$asset"');
    const run = steps[attach]?.run ?? '';
    for (const asset of [
      '"release-assets/install.sh"',
      '"release-assets/install.sh.sha256"',
      '"release-assets/nexa-deploy-${TAG}.tar.gz"',
    ]) {
      expect(run, `${asset} is not attached`).toContain(asset);
    }
    // Both paths stage the files on a draft. The owner can pre-populate its notes.
    expect(run).toContain(
      'elif length == 1 and .[0].draft == true and .[0].assets == [] then "draft"',
    );
    expect(run).toContain('gh release upload "$TAG" "${assets[@]}"');
    expect(run).not.toContain('--clobber');
    expect(run).toMatch(/gh release create "\$TAG" --draft --verify-tag [^\n]*"\$\{assets\[@\]\}"/);
    expect(
      run.lastIndexOf('gh release edit "$TAG" --tag "$TAG" --verify-tag --draft=false'),
    ).toBeGreaterThan(run.lastIndexOf('if [ "$object" != "commit ${SHA}" ]'));
    expect(run.lastIndexOf('if [ "$object" != "commit ${SHA}" ]')).toBeGreaterThan(
      run.lastIndexOf('gh release create'),
    );
    expect(run).toMatch(/refusing to change assets for a published or ambiguous[^\n]*exit 1/u);
    expect(steps[attach]?.env?.SHA).toBe('${{ needs.gate.outputs.sha }}');
    // The tag must still name the commit the assets came from, checked BEFORE
    // the attestation, so a tag that moved leaves no attestation behind.
    const tagCheck = steps.findIndex(
      (s) => s.name === 'Require the tag to still name the gate SHA',
    );
    expect(tagCheck, 'no tag check').toBeGreaterThan(build);
    expect(tagCheck, 'the tag is checked after the attestation').toBeLessThan(attest);
    expect(steps[tagCheck]?.run ?? '').toContain('if [ "$object" != "commit ${SHA}" ]; then');
    expect(steps[tagCheck]?.run ?? '').toMatch(/refusing: tag[^\n]*\n\s*exit 1/);
    expect(steps[tagCheck]?.env?.SHA).toBe('${{ needs.gate.outputs.sha }}');
    expect(steps[tagCheck]?.env?.TAG).toBe('${{ needs.gate.outputs.tag }}');
  });

  it('passes every expression to a run block through env, never by interpolation', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps) {
        if (step.run === undefined) continue;
        expect(step.run, `${name}: "${step.name ?? step.run}" interpolates \${{ }}`).not.toContain(
          '${{',
        );
      }
    }
  });

  it('pins every third-party action to an immutable commit', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps) {
        if (!step.uses) continue;
        expect(step.uses, `${name}: ${step.uses} is not pinned to a SHA`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });
});

/**
 * pnpm is provisioned before anything needs it, in every job of every workflow.
 *
 * v0.4.4's release stopped in the gate job, at actions/setup-node, with
 * "Unable to locate executable file: pnpm": #168 gave that job a checkout of
 * the workflow commit at the workspace root, and setup-node v5 — given no
 * `cache:` input — reads `packageManager` from that package.json, sees pnpm,
 * and restores a pnpm cache by running `pnpm store path`. No step had
 * installed pnpm. The publish and verify jobs were skipped and CI had been
 * green, so nothing before the tag could have shown it; this can.
 */
describe('pnpm provisioning in every workflow', () => {
  type Step = {
    name?: string;
    uses?: string;
    with?: Record<string, unknown>;
    run?: string;
  };
  const root = join(__dirname, '../..');
  const directory = join(root, '.github/workflows');
  const files = readdirSync(directory).filter((f) => /\.ya?ml$/.test(f));
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    packageManager?: string;
  };

  const action = (step: Step): string => step.uses?.split('@')[0] ?? '';
  const isProvisioning = (step: Step): boolean => action(step) === 'pnpm/action-setup';
  const isRootCheckout = (step: Step): boolean =>
    action(step) === 'actions/checkout' && step.with?.path === undefined;

  /** Why this step cannot run without pnpm on PATH, or null if it can. */
  const needsPnpm = (step: Step): string | null => {
    if (action(step) === 'actions/setup-node') {
      const cache = step.with?.cache;
      if (cache === 'pnpm') return 'setup-node with `cache: pnpm`';
      // setup-node v5: with no `cache:` input, the cache is chosen from
      // `packageManager` — pnpm here — unless `package-manager-cache` is off.
      const automatic = step.with?.['package-manager-cache'];
      if ((cache === undefined || cache === '') && automatic !== false && automatic !== 'false') {
        return 'setup-node with the automatic packageManager (pnpm) cache';
      }
      return null;
    }
    if (step.run === undefined) return null;
    const code = step.run
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    return /(^|[\s;&|(`])pnpm(\s|$)/m.test(code) ? 'a run step that calls pnpm' : null;
  };

  it('reads the pinned pnpm version from the root manifest', () => {
    // The one place the version lives. pnpm/action-setup reads it from here.
    expect(manifest.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  });

  it('is checked against the workflows that exist', () => {
    // A rename must not make the checks below vacuous.
    expect(files).toEqual(expect.arrayContaining(['ci.yml', 'nightly.yml', 'release.yml']));
  });

  for (const file of files) {
    const workflow = parse(readFileSync(join(directory, file), 'utf8')) as {
      env?: Record<string, unknown>;
      jobs: Record<string, { steps?: Step[] }>;
    };

    it(`${file}: every step that needs pnpm comes after a step that installs it`, () => {
      for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
        const provisioned = steps.findIndex(isProvisioning);
        steps.forEach((step, index) => {
          const reason = needsPnpm(step);
          if (reason === null) return;
          const label = step.name ?? step.uses ?? step.run?.split('\n')[0];
          const where = `${file} job "${job}" step ${index + 1} (${label}) is ${reason}`;
          expect(provisioned, `${where}, but no step in the job installs pnpm`).toBeGreaterThan(-1);
          expect(provisioned, `${where}, and runs before pnpm/action-setup`).toBeLessThan(index);
        });
      }
    });

    it(`${file}: pnpm/action-setup takes its version from packageManager`, () => {
      for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
        steps.forEach((step, index) => {
          if (!isProvisioning(step)) return;
          // A `version:` input is a second copy of the pin. Equal, it is
          // redundant; different, the action refuses to run. Either way the
          // repository's own field is the answer.
          expect(step.with?.version, `${file} job "${job}" pins pnpm in the workflow`).toBe(
            undefined,
          );
          expect(step.with?.package_json_file ?? 'package.json').toBe('package.json');
          // It reads package.json from the workspace root, so the root
          // checkout has to be there first.
          const checkout = steps.findIndex(isRootCheckout);
          expect(
            checkout,
            `${file} job "${job}": nothing is checked out at the root`,
          ).toBeGreaterThan(-1);
          expect(checkout).toBeLessThan(index);
        });
      }
      expect(
        workflow.env ?? {},
        `${file} keeps a second copy of the pnpm version`,
      ).not.toHaveProperty('PNPM_VERSION');
    });
  }
});
