#!/usr/bin/env bash
# Self-test for handoff-check.sh in a throwaway repository.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cd "$tmp"; git init -q .; git config user.email t@t; git config user.name t
mkdir -p src docs; printf 'a\nb\nc\n' >src/same.ts; printf 'a\nb\nc\n' >src/edit.ts; echo x >src/gone.ts
printf 'a\nb\nc\n' >CLAUDE.md; echo x >Dockerfile; echo '{}' >package.json
git add -A; git commit -qm one; sha="$(git rev-parse --short HEAD)"
handoff() { printf -- '- Branch: `feat/x` @ `%s` — subject\n- entry — `src/same.ts:2`\n%b' "$1" "$2"; }
run() { set +e; out="$(bash "$here/handoff-check.sh" "$@" 2>&1)"; rc=$?; set -e; }

run - <<<"$(handoff "$sha" '')"
[[ "$rc" == 0 && "$out" == "since $sha: 1 unchanged, 0 changed or gone, 1 not a file at that commit" ]] \
  && ok "unchanged map exits 0; a branch name is not a file" || bad "unchanged map (rc=$rc: $out)"

printf 'a\nB\nc\n' >src/edit.ts; git rm -q src/gone.ts; git commit -qam two
run - <<<"$(handoff "$sha" '- `src/edit.ts:1-3`\n- `src/gone.ts`\n')"
[[ "$rc" == 1 ]] && ok "a moved file exits 1" || bad "a moved file exits $rc"
grep -qxF 'CHANGED  src/edit.ts  (old lines 2)' <<<"$out" && ok "names the changed file and line" || bad "changed line missing: $out"
grep -qxF 'GONE     src/gone.ts' <<<"$out" && ok "names the deleted file" || bad "deleted file missing: $out"

printf 'a\nB\nc\n' >CLAUDE.md; git rm -q Dockerfile
run - <<<"$(handoff "$sha" '- `CLAUDE.md:2` and `CLAUDE.md`\n- `Dockerfile`\n- `package.json`\n')"
[[ "$rc" == 1 ]] && ok "changed root files exit 1" || bad "changed root files exit $rc"
grep -qxF 'CHANGED  CLAUDE.md  (old lines 2)' <<<"$out" && ok "names the changed root file and line" || bad "root edit missing: $out"
grep -qxF 'GONE     Dockerfile' <<<"$out" && ok "names the deleted extensionless root file" || bad "root deletion missing: $out"
grep -qxF "since $sha: 2 unchanged, 2 changed or gone, 1 not a file at that commit" <<<"$out" \
  && ok "counts the unchanged root file and deduplicates citations" || bad "root file counts: $out"

echo more >>src/same.ts
run - <<<"$(handoff "$sha" '')"
[[ "$rc" == 1 ]] && ok "an uncommitted edit counts as changed" || bad "uncommitted edit exits $rc"
git checkout -q src/same.ts

handoff "$sha" '' >h.md; run h.md
[[ "$rc" == 0 ]] && ok "reads a file" || bad "file argument exits $rc"
run - <<<'no sha here `src/same.ts`'
[[ "$rc" == 2 ]] && ok "no sha is an error, not a clean result" || bad "no sha exits $rc"
run - <<<"$(handoff deadbeef1 '')"
[[ "$rc" == 2 && "$out" == *"git fetch"* ]] && ok "an unknown commit is an error" || bad "unknown commit exits $rc"
run; [[ "$rc" == 2 ]] && ok "no argument is a usage error" || bad "no argument exits $rc"
run missing.md; [[ "$rc" == 2 ]] && ok "a missing file is an error" || bad "missing file exits $rc"
exit "$fail"
