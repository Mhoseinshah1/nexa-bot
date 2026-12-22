#!/usr/bin/env bash
# patch-check.sh <patch>...
#
# What a prepared patch (or an ordered series) would do to HEAD, before anything is applied:
# whether it applies, which files conflict, whether it is already in, and which project
# rules its files bring in. Works in a throwaway index: the working tree, the real index
# and the branch are not touched. Read the patch itself as well; this bounds the review.
# Exit: 0 applies, 1 conflicts or needs attention, 2 usage, 3 already applied.
set -euo pipefail

[[ $# -ge 1 ]] || { echo "usage: patch-check.sh <patch>..." >&2; exit 2; }
patches=()
for p in "$@"; do
  [[ -s "$p" ]] || { echo "patch-check: no patch at $p" >&2; exit 2; }
  patches+=("$(cd "$(dirname "$p")" && pwd)/$(basename "$p")")
done
cd "$(git rev-parse --show-toplevel)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
export GIT_INDEX_FILE="$tmp/index"

# Already in: the whole series comes off HEAD again, last patch first.
git read-tree HEAD
undone=1
for ((i = ${#patches[@]} - 1; i >= 0; i--)); do
  git apply -R --cached "${patches[i]}" 2>/dev/null || { undone=0; break; }
done
if [[ "$undone" == 1 ]]; then echo "ALREADY APPLIED to $(git rev-parse --short HEAD)"; exit 3; fi

git read-tree HEAD
status=0
for p in "${patches[@]}"; do
  if git apply --cached "$p" 2>"$tmp/err"; then
    echo "applies   $(basename "$p")"
  else
    status=1
    echo "CONFLICT  $(basename "$p")"
    # Only these files need a person; the rest of the series is not in question.
    sed -nE 's/^error: (.*): (patch does not apply|does not exist in index|already exists in index)$/  \1: \2/p' "$tmp/err" | sort -u
    grep -qE '^error: ' "$tmp/err" || sed 's/^/  /' "$tmp/err"
    # Take what does apply, so later patches are judged on their own changes.
    git apply --numstat "$p" 2>/dev/null | cut -f3 >"$tmp/files" || true
    while IFS= read -r f; do git apply --cached --include="$f" "$p" 2>/dev/null || true; done <"$tmp/files"
  fi
done

for p in "${patches[@]}"; do git apply --numstat "$p" | cut -f3; done | sort -u >"$tmp/all"
echo "files:    $(grep -c . "$tmp/all" || true)"
has() { grep -E "$1" "$tmp/all" >"$tmp/hit"; }
if has '^packages/contracts/'; then echo "NOTE contracts change: its own commit, with the reason"; fi
if has '^apps/api/src/modules/commerce/(payments|wallet|orders|pricing|resellers|referrals|provisioning)/'; then
  echo "NOTE money paths ($(grep -c . "$tmp/hit") files): full verify and guard suites (nexa-test-selection)"
fi
if has '^(AGENTS\.md|CLAUDE\.md|\.claude/settings|\.codex/|\.github/)'; then
  echo "NOTE agent or CI configuration:"; sed 's/^/  /' "$tmp/hit"
fi
top="$(git ls-tree --name-only HEAD apps/api/drizzle/ | sed -nE 's#^.*/([0-9]{4})_[^/]*\.sql$#\1#p' | sort | tail -n 1)"
if has '^apps/api/drizzle/[0-9]{4}_[^/]*\.sql$'; then
  while IFS= read -r f; do
    git cat-file -e "HEAD:$f" 2>/dev/null && { echo "EDITS AN EXISTING MIGRATION $f"; status=1; continue; }
    n="${f##*/}"; n="${n%%_*}"
    if [[ -n "$top" && $((10#$n)) -le $((10#$top)) ]]; then
      echo "RENUMBER  $f (HEAD already reaches $top; nexa-migrations)"; status=1
    fi
  done <"$tmp/hit"
fi
echo "tests:    select-tests.sh after applying, or --files with the $(grep -c . "$tmp/all" || true) paths"
exit "$status"
