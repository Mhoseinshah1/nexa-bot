#!/usr/bin/env bash
# handoff-check.sh <handoff.md | ->
#
# On resume: which facts in a handoff still hold. Every `path` or `path:line` the handoff
# names is compared between the commit it was written at (the first "@ `<sha>`", which
# handoff-facts.sh prints) and the working tree. An unchanged file needs no second
# investigation; a changed one is re-read at the lines the diff touches, not searched for.
#
# Read-only, fetches nothing. The map is still a claim about the code: this checks that the
# code is the same, not that the claim was right.
# Exit: 0 all unchanged, 1 something moved, 2 usage, no sha, or the sha is not here.
set -euo pipefail
export LC_ALL=C

[[ $# -eq 1 ]] || { echo "usage: handoff-check.sh <handoff.md | ->" >&2; exit 2; }
if [[ "$1" == - ]]; then text="$(cat)"; else
  [[ -f "$1" ]] || { echo "handoff-check: no file $1" >&2; exit 2; }
  text="$(cat "$1")"
fi
cd "$(git rev-parse --show-toplevel)"

sha="$(grep -oE '@ `[0-9a-f]{7,40}`' <<<"$text" | sed -n '1s/^@ `//;1s/`$//p' || true)"
[[ -n "$sha" ]] || { echo 'handoff-check: no "@ `<sha>`" in the handoff' >&2; exit 2; }
if ! git cat-file -e "$sha^{commit}" 2>/dev/null; then
  echo "handoff-check: commit $sha is not in this checkout (git fetch origin <branch>)" >&2
  exit 2
fi

# Backticked repository paths, with or without :line.
mapfile -t paths < <(grep -oE '`[A-Za-z0-9_.][A-Za-z0-9_./-]*(:[0-9]+(-[0-9]+)?)?`' <<<"$text" \
  | tr -d '`' | sed -E 's/:[0-9]+(-[0-9]+)?$//' | sort -u)
same=0 moved=0 unknown=0
for p in "${paths[@]}"; do
  if git cat-file -e "$sha:$p" 2>/dev/null; then
    if [[ ! -e "$p" ]]; then
      echo "GONE     $p"; moved=$((moved + 1))
    elif git diff --quiet "$sha" -- "$p"; then
      same=$((same + 1))
    else
      hunks="$(git diff -U0 "$sha" -- "$p" | sed -nE 's/^@@ -([0-9]+)(,[0-9]+)? \+.*/\1/p' | sed -n '1,8p' | paste -sd, -)"
      echo "CHANGED  $p  (old lines ${hunks:-?})"; moved=$((moved + 1))
    fi
  elif [[ "$p" == */* || "$p" == *.* ]]; then
    # Keep path-like misses while ignoring bare words and the handoff commit ID.
    unknown=$((unknown + 1))
  fi
done
echo "since $sha: $same unchanged, $moved changed or gone, $unknown not a file at that commit"
(( moved == 0 ))
