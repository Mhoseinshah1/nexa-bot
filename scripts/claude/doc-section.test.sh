#!/usr/bin/env bash
# Self-test for doc-section.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
s="$here/doc-section.sh"
fail=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
doc="$tmp/d.md"
cat >"$doc" <<'MD'
# Title
intro
## Backup
rule one
### Backup detail
deep
```bash
# not a heading
```
## Recovery (ADR-0028)
rule two
## پشتیبان
last
MD
run() { set +e; out="$(bash "$s" "$@" 2>&1)"; rc=$?; set -e; }

run "$doc"
[[ "$rc" == 0 && "$(wc -l <<<"$out")" == 5 ]] && ok "lists every heading" || bad "heading list (rc=$rc): $out"
grep -q 'not a heading' <<<"$out" && bad "a comment in a fence became a heading" || ok "a fenced comment is not a heading"
run "$doc" recovery
[[ "$rc" == 0 && "$out" == $'## Recovery (ADR-0028)\nrule two' ]] && ok "prints one section, verbatim" || bad "section (rc=$rc): $out"
run "$doc" backup
[[ "$rc" == 0 && "$out" == *"deep"* && "$out" == *"# not a heading"* && "$out" != *"rule two"* ]] \
  && ok "an exact title wins and carries its subsections" || bad "exact title (rc=$rc): $out"
run "$doc" back
[[ "$rc" == 3 && "$out" == *"Backup detail"* ]] && ok "an ambiguous title lists the matches" || bad "ambiguous (rc=$rc): $out"
run "$doc" '## Recovery (ADR'
[[ "$rc" == 0 ]] && ok "a pasted ## prefix and a regex character are literal" || bad "literal title exits $rc"
run "$doc" پشتیبان
[[ "$rc" == 0 && "$out" == *last* ]] && ok "a Persian title" || bad "Persian title exits $rc"
run "$doc" nothing; [[ "$rc" == 4 ]] && ok "an unknown title is an error" || bad "unknown title exits $rc"
run "$tmp/none.md"; [[ "$rc" == 2 ]] && ok "a missing file is an error" || bad "missing file exits $rc"
run; [[ "$rc" == 2 ]] && ok "no argument is a usage error" || bad "no argument exits $rc"

# Against the real document: the parts add up to the whole, so no rule is dropped.
real="$here/../../docs/project-status.md"
total=0
while IFS= read -r title; do
  n="$(bash "$s" "$real" "$title" | wc -c)"; total=$((total + n))
done < <(grep -E '^## ' "$real" | sed 's/^## //')
first="$(grep -nE '^## ' "$real" | sed -n '1s/:.*//p')"
total=$((total + $(sed -n "1,$((first - 1))p" "$real" | wc -c)))
[[ "$total" == "$(wc -c <"$real")" ]] && ok "every byte of project-status.md is in some section" || bad "sections cover $total of $(wc -c <"$real") bytes"
exit "$fail"
