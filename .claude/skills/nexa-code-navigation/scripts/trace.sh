#!/usr/bin/env bash
# trace.sh <term> [max-per-layer] [--exact]
#
# Lists the files that mention <term> in each layer of the request path, in
# order: web page -> web API client -> surface (web/telegram/gateway) ->
# application -> domain -> infrastructure -> schema/migrations -> contracts
# -> tests -> docs. File names only, capped per layer, so the answer costs a
# few hundred tokens instead of a directory read.
#
# One spelling finds all of them: `LuckyWheel`, `lucky-wheel`, `lucky_wheel` and
# "lucky wheel" are the same search (case never matters). --exact turns that off.
# Within a layer the files with the most matching lines come first, with that count,
# so the cap cuts the passing mentions and not the implementation.
#
# Read-only. Needs ripgrep (rg) or falls back to grep -rE.
set -euo pipefail

usage() { echo "usage: trace.sh <term> [max-per-layer] [--exact]" >&2; exit 2; }
exact=0
args=()
for a in "$@"; do
  if [[ "$a" == --exact ]]; then exact=1; else args+=("$a"); fi
done
term="${args[0]:-}"
max="${args[1]:-8}"
[[ -n "$term" && "$max" =~ ^[1-9][0-9]*$ ]] || usage
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$root"

# The words of the term, joined by an optional separator. Everything else is literal.
pattern="$(sed -E 's/[][(){}.*+?^$|\\]/\\&/g' <<<"$term")"
if (( ! exact )); then
  pattern="$(sed -E 's/([a-z0-9])([A-Z])/\1 \2/g; s/([A-Z]+)([A-Z][a-z])/\1 \2/g; s/[ _-]+/[ _-]?/g' <<<"$pattern")"
fi

search() {
  # $1 = path (may not exist), remaining = glob filters for rg. Prints "count<TAB>file".
  local path="$1"; shift
  [[ -e "$path" ]] || return 0
  if command -v rg >/dev/null 2>&1; then
    rg -c -i --with-filename "$@" -e "$pattern" -- "$path" 2>/dev/null || true
  else
    grep -rciE -e "$pattern" -- "$path" 2>/dev/null | grep -v ':0$' || true
  fi | sed -E 's/^(.*):([0-9]+)$/\2\t\1/'
}

layer() {
  local label="$1"; shift
  local hits total
  hits="$(search "$@" | sort -t$'\t' -k1,1nr -k2,2)"
  if [[ -z "$hits" ]]; then
    return 0
  fi
  total="$(printf '%s\n' "$hits" | wc -l | tr -d ' ')"
  printf '## %s (%s)\n' "$label" "$total"
  # awk reads all input; `head` would close the pipe early and, under
  # pipefail, end the script.
  printf '%s\n' "$hits" | awk -F'\t' -v max="$max" 'NR <= max { print $2 " (" $1 ")" }'
  if (( total > max )); then
    printf '  ... %s more (narrow the term or raise the cap)\n' "$((total - max))"
  fi
}

layer "web page"          apps/web/src/pages
layer "web shell/client"  apps/web/src --glob '!**/pages/**'
layer "mini app"          apps/miniapp/src
layer "surface: web"      apps/api/src/surfaces/web
layer "surface: telegram" apps/api/src/surfaces/telegram
layer "surface: gateway"  apps/api/src/surfaces/gateway
# Only rg can stay at the top level; the grep fallback would list the whole tree here.
if command -v rg >/dev/null 2>&1; then
  layer "process/wiring"  apps/api/src --max-depth 1 --glob '*.ts'
fi
layer "application"       apps/api/src/modules --glob '**/application/**'
layer "domain"            apps/api/src/modules --glob '**/domain/**'
layer "module infra"      apps/api/src/modules --glob '**/infrastructure/**'
layer "infrastructure"    apps/api/src/infrastructure --glob '!**/persistence/schema.ts' --glob '!**/persistence/schema/**'
layer "schema"            apps/api/src/infrastructure/persistence/schema
layer "migrations"        apps/api/drizzle --glob '*.sql'
layer "contracts"         packages/contracts/src
layer "i18n"              packages/i18n/src
layer "tests: unit"       tests/unit
layer "tests: web"        tests/web
layer "tests: integration" tests/integration
layer "deploy"            deploy
layer "docs"              docs --glob '*.md' --glob '!**/research/**'
