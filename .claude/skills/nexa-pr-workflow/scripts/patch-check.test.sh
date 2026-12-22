#!/usr/bin/env bash
# Self-test for patch-check.sh in a throwaway repository.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/r"; cd "$tmp/r"; git init -q .; git config user.email t@t; git config user.name t
mkdir -p src apps/api/drizzle packages/contracts/src
printf 'a\nb\nc\n' >src/one.ts; printf 'x\n' >src/two.ts; echo 'select 1;' >apps/api/drizzle/0005_old.sql
git add -A; git commit -qm base; base="$(git rev-parse HEAD)"
printf 'a\nB\nc\n' >src/one.ts; git commit -qam p1; git diff HEAD~1 >"$tmp/1.patch"
printf 'a\nBB\nc\n' >src/one.ts; echo y >>src/two.ts; git commit -qam p2; git diff HEAD~1 >"$tmp/2.patch"
echo 1 >packages/contracts/src/x.ts; echo 'select 2;' >apps/api/drizzle/0005_new.sql
git add -A; git commit -qm p3; git diff HEAD~1 >"$tmp/3.patch"
run() { set +e; out="$(bash "$here/patch-check.sh" "$@" 2>&1)"; rc=$?; set -e; }

run "$tmp/1.patch" "$tmp/2.patch" "$tmp/3.patch"
[[ "$rc" == 3 ]] && ok "an applied series is recognised" || bad "applied series (rc=$rc): $out"
git checkout -q "$base"
run "$tmp/1.patch" "$tmp/2.patch"
[[ "$rc" == 0 && "$out" == *"files:    2"* ]] && ok "a series is judged in order" || bad "series (rc=$rc): $out"
[[ -z "$(git status --porcelain)" ]] && ok "nothing in the repository changed" || bad "the check changed the repository"
run "$tmp/2.patch"
[[ "$rc" == 1 && "$out" == *"src/one.ts: patch does not apply"* && "$out" != *"src/two.ts:"* ]] \
  && ok "names only the conflicting file" || bad "conflict (rc=$rc): $out"
run "$tmp/3.patch"
[[ "$rc" == 1 && "$out" == *"RENUMBER  apps/api/drizzle/0005_new.sql"* && "$out" == *"NOTE contracts"* ]] \
  && ok "a taken migration number and a contracts change are flagged" || bad "migration (rc=$rc): $out"
run; [[ "$rc" == 2 ]] && ok "no argument is a usage error" || bad "no argument exits $rc"
run "$tmp/none.patch"; [[ "$rc" == 2 ]] && ok "a missing patch is an error" || bad "missing patch exits $rc"
exit "$fail"
