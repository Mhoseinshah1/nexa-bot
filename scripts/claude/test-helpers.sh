#!/usr/bin/env bash
# test-helpers.sh
#
# Runs the self-test of every AI-workflow helper (scripts/claude and the skills' scripts)
# and prints one line per file, with the failing lines only when one fails. The helpers
# decide what an agent reads and which tests it runs, so a broken one is a silent error.
# Needs node, python3 and an installed node_modules; touches no database and no network.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2
status=0
while IFS= read -r t; do
  case "$t" in
    *.sh) cmd=(bash "$t") ;;
    *.mjs) cmd=(node --test "$t") ;;
    *.py) cmd=(python3 -B "$t") ;;
  esac
  if out="$("${cmd[@]}" 2>&1)"; then
    echo "ok   $t"
  else
    echo "FAIL $t"
    grep -E '^(FAIL|not ok|AssertionError|.*Error:)' <<<"$out" | sed -n '1,10{s/^/     /;p;}'
    status=1
  fi
done < <(git ls-files -co --exclude-standard -- '.claude/skills/*/scripts/*.test.sh' \
  'scripts/claude/*.test.sh' 'scripts/claude/*.test.mjs' 'scripts/claude/*.test.py' | sort)
exit "$status"
