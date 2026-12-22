#!/usr/bin/env bash
# module-map.sh --all | <module> | --who-writes <table> | --who-calls <symbol>
#               | --bot [<handler>] | --big [<path-part>] | -h
#
# A compact map of apps/api/src/modules, built from grep/find/awk alone (no
# LLM, no node), so "what does this module own" costs tens of lines, not a tree
# read. Read-only.
#
# Module = a directory under apps/api/src/modules that directly holds an
# application/, domain/ or infrastructure/ directory. The repo nests them one
# level (modules/<group>/<module>); the key is the path below modules/, e.g.
# commerce/orders. <module> accepts the key or the bare name when unambiguous.
#
# services = *.service.ts files under application/ (the repo's real naming).
# writes   = SQL tables named by .insert(X) / .update(X) / .delete(X) (also
#            tx.insert(...), multi-line calls), X mapped to its SQL name through
#            `export const X = pgTable('sql_name'` in schema.ts and the per-module
#            parts under schema/ that it re-exports. An identifier
#            that is not a schema table (a Map.delete(key)) is dropped.
# tests    = files under tests/ that import modules/<key>/..., or whose file
#            name contains the module name as a whole -/./_-delimited word.
#
# --who-writes / --who-calls search all production code (surfaces, infrastructure, the
#            composition root, web, contracts), not only modules/, and say what they cut.
#            They are text searches: scripts/claude/refs.mjs gives exact references.
#
# --bot    = the Telegram surface since the R9 split: the router
#            (surfaces/telegram/bot-runtime.ts) and every surfaces/telegram/runtime/
#            file with its line count and exported functions. With a handler name,
#            the file:line that defines it and the lines that call it, so a bot
#            screen is found without opening the router.
#
# Root: git toplevel, or $MODULE_MAP_ROOT. Exit 2: usage error, unknown module.
set -euo pipefail
export LC_ALL=C

TESTS_CAP=8
CONTRACTS_CAP=16
SERVICES_CAP=12

usage() {
  cat <<'USAGE'
usage: module-map.sh --all
       module-map.sh <module>            (commerce/orders, or just orders)
       module-map.sh --who-writes <table> (SQL name or schema identifier)
       module-map.sh --who-calls <symbol>
       module-map.sh --bot               (the Telegram router and runtime/ files)
       module-map.sh --bot <handler>     (where a bot handler is defined, who calls it)
       module-map.sh --big [<path-part>] (files over 800 lines, live, largest first)
       module-map.sh -h
env:   MODULE_MAP_ROOT  repository root (default: git toplevel)
USAGE
}

if [[ $# -lt 1 ]]; then usage >&2; exit 2; fi
case "$1" in -h|--help) usage; exit 0 ;; esac

root="${MODULE_MAP_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root"
mods=apps/api/src/modules
schema=apps/api/src/infrastructure/persistence/schema.ts
schema_dir=apps/api/src/infrastructure/persistence/schema
if [[ ! -d "$mods" ]]; then echo "module-map: no $mods under $root" >&2; exit 2; fi

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# identifier -> sql name ("ident<TAB>sql"), name may sit on the line after pgTable(
build_tables() {
  local files=()
  [[ -f "$schema" ]] && files+=("$schema")
  [[ -d "$schema_dir" ]] && files+=("$schema_dir"/*.ts)
  ((${#files[@]})) || { : >"$tmp/tables"; return 0; }
  awk '
    FNR == 1 { pend = "" }
    pend != "" { if (match($0, /\047[^\047]+\047/)) { print pend "\t" substr($0, RSTART+1, RLENGTH-2); pend = "" } else if ($0 !~ /^[ \t]*$/) pend = ""; next }
    match($0, /^export const [A-Za-z0-9_]+ = pgTable\(/) {
      s = substr($0, RSTART, RLENGTH); sub(/^export const /, "", s); sub(/ =.*/, "", s)
      rest = substr($0, RSTART + RLENGTH)
      if (match(rest, /\047[^\047]+\047/)) print s "\t" substr(rest, RSTART+1, RLENGTH-2); else pend = s
    }' "${files[@]}" >"$tmp/tables"
}

list_modules() {
  find "$mods" -type d \( -name application -o -name domain -o -name infrastructure \) -prune 2>/dev/null \
    | sed -e 's|/[^/]*$||' -e "s|^$mods/||" | sort -u
}

# tables written by the files of one module key (sorted, comma separated)
writes_of() {
  local dir="$mods/$1"
  find "$dir" -type f -name '*.ts' -print0 2>/dev/null | xargs -0 cat 2>/dev/null | tr '\n' ' ' \
    | grep -oE '\.(insert|update|delete)\( *[A-Za-z_][A-Za-z0-9_.]*' 2>/dev/null \
    | sed -E 's/^[^(]*\( *//; s/.*\.//' | sort -u \
    | awk -F'\t' 'NR==FNR { m[$1] = $2; next } ($0 in m) { print m[$0] }' "$tmp/tables" - \
    | sort -u | paste -sd, - || true
}

services_of() {
  find "$mods/$1/application" -type f -name '*.service.ts' 2>/dev/null | sed 's|.*/||' | sort
}

# "key<TAB>testfile" for every module, once per run
build_tests() {
  local list="$tmp/modules"
  list_modules >"$list"
  [[ -d tests ]] || { : >"$tmp/testmap"; return 0; }
  { grep -rEo --include='*.ts' --include='*.tsx' 'modules/[a-z0-9-]+/[a-z0-9-]+/' tests 2>/dev/null \
      | sed -E 's|^([^:]*):modules/([^/]+/[^/]+)/$|\2\t\1|' || true
    find tests -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) 2>/dev/null \
      | awk -v mf="$list" '
          BEGIN { while ((getline k < mf) > 0) { n = k; sub(/.*\//, "", n); key[n] = k; names[++c] = n } }
          { b = $0; sub(/.*\//, "", b)
            for (i = 1; i <= c; i++) if (("-" b "-") ~ ("[-._]" names[i] "[-._]")) print key[names[i]] "\t" $0 }'
  } | sort -u >"$tmp/testmap"
}

tests_of() { awk -F'\t' -v k="$1" '$1 == k { print $2 }' "$tmp/testmap"; }

contracts_of() {
  find "$mods/$1" -type f -name '*.ts' -print0 2>/dev/null | xargs -0 cat 2>/dev/null | tr '\n' ' ' \
    | grep -oE "\{[^}]*\} *from '@nexa/contracts[^']*'" 2>/dev/null \
    | awk '{
        line = $0; sp = line; sub(/.*from \047/, "", sp); sub(/\047$/, "", sp)
        if (sp != "@nexa/contracts") print sp
        body = line; sub(/^\{/, "", body); sub(/\}.*/, "", body)
        n = split(body, a, ",")
        for (i = 1; i <= n; i++) { s = a[i]; gsub(/^[ \t]+|[ \t]+$/, "", s); sub(/^type[ \t]+/, "", s); sub(/[ \t]+as[ \t]+.*/, "", s); if (s != "") print s }
      }' | sort -u || true
}

capjoin() { # cap, then stdin lines -> "a, b, … N more"
  awk -v cap="$1" '{ if (NR <= cap) { out = out (NR > 1 ? ", " : "") $0 } } END { if (NR > cap) out = out ", … " (NR - cap) " more"; print (NR ? out : "-") }'
}

resolve() { # name -> key, exit 2 when unknown/ambiguous
  local want="$1" hit
  hit="$(list_modules | awk -v w="$want" '$0 == w { print; exit } { n = $0; sub(/.*\//, "", n); if (n == w) print }')"
  local count; count="$(printf '%s' "$hit" | grep -c . || true)"
  if [[ "$count" == 0 ]]; then echo "module-map: unknown module '$want' (try --all)" >&2; exit 2; fi
  if [[ "$count" -gt 1 ]]; then
    # an exact key wins even when its bare name also matches others
    if [[ "$(printf '%s\n' "$hit" | grep -cxF "$want" || true)" != 0 ]]; then printf '%s\n' "$want"; return; fi
    echo "module-map: '$want' is ambiguous: $(printf '%s' "$hit" | paste -sd' ' -)" >&2; exit 2
  fi
  printf '%s\n' "$hit"
}

all() {
  build_tables; build_tests
  local k s w t
  while IFS= read -r k; do
    s="$(services_of "$k" | grep -c . || true)"
    w="$(writes_of "$k")"
    t="$(tests_of "$k" | grep -c . || true)"
    printf '%s services=%s writes=%s tests=%s\n' "$mods/$k" "$s" "$w" "$t"
  done <"$tmp/modules"
}

one() {
  local key; key="$(resolve "$1")"
  build_tables; build_tests
  local w tl total
  printf 'module %s/%s\n' "$mods" "$key"
  printf 'services: %s\n' "$(services_of "$key" | capjoin "$SERVICES_CAP")"
  w="$(writes_of "$key")"
  w="${w//,/, }"
  printf 'writes: %s\n' "${w:--}"
  printf 'contracts: %s\n' "$(contracts_of "$key" | capjoin "$CONTRACTS_CAP")"
  tl="$(tests_of "$key")"
  total="$(printf '%s' "$tl" | grep -c . || true)"
  printf 'tests (%s):\n' "$total"
  [[ "$total" == 0 ]] || printf '%s\n' "$tl" | sed -n "1,${TESTS_CAP}p" | sed 's/^/  /'
  if (( total > TESTS_CAP )); then printf '  … %s more\n' "$((total - TESTS_CAP))"; fi
}

src_dirs() { # every place production code lives, not only modules/
  local d
  for d in apps/api/src apps/web/src apps/miniapp/src packages/contracts/src packages/i18n/src; do
    [[ -d "$d" ]] && printf '%s\n' "$d"
  done
}

# Writers of a table anywhere under apps/api/src: drizzle calls and raw SQL
# (`UPDATE ${table}`, `INSERT INTO table`). The schema files define, they do not write.
who_writes() {
  build_tables
  local term="$1" ident sql
  read -r ident sql < <(awk -F'\t' -v t="$term" '$1 == t || $2 == t { print $1, $2; exit }' "$tmp/tables") || true
  if [[ -z "${ident:-}" ]]; then echo "module-map: no table '$term' in the schema" >&2; exit 2; fi
  local f flat hits=0
  local orm="\\.(insert|update|delete)\\( *([A-Za-z_]+\\.)?${ident} *[,)]"
  local raw="(insert +into|update|delete +from) +(only +)?(\\$\\{ *([A-Za-z_]+\\.)?${ident} *\\}|\"?${sql}\"?([^A-Za-z0-9_]|\$))"
  while IFS= read -r f; do
    [[ "$f" == "$schema" || "$f" == "$schema_dir"/* ]] && continue
    flat="$(tr '\n' ' ' <"$f")"
    if grep -qE "$orm" <<<"$flat"; then
      printf '%s\n' "$f"; hits=$((hits + 1))
    elif grep -qiE "$raw" <<<"$flat"; then
      printf '%s  (raw SQL)\n' "$f"; hits=$((hits + 1))
    fi
  done < <(grep -rlwE --include='*.ts' "$ident|$sql" apps/api/src 2>/dev/null | sort)
  (( hits > 0 )) || echo "no file under apps/api/src writes '$term'" >&2
}

CALLS_CAP=40
CALLS_PER_FILE=5

# Text search for `symbol(` in all production code, comments dropped. Every cut is counted:
# a caller this leaves out must never look like a caller that does not exist.
who_calls() {
  local sym="$1" dirs all files total shown tests
  if [[ ! "$sym" =~ ^[A-Za-z_$][A-Za-z0-9_$]*$ ]]; then usage >&2; exit 2; fi
  mapfile -t dirs < <(src_dirs)
  all="$(grep -rnE --include='*.ts' --include='*.tsx' "(^|[^A-Za-z0-9_\$])${sym//\$/\\$}(<[^()]*>)?\\(" "${dirs[@]}" 2>/dev/null \
    | grep -vE '^[^:]+:[0-9]+: *(\*|//|/\*)' | sort -t: -k1,1 -k2,2n || true)"
  tests="$(grep -rlE --include='*.ts' --include='*.tsx' "(^|[^A-Za-z0-9_\$])${sym//\$/\\$}\\(" tests 2>/dev/null | grep -c . || true)"
  if [[ -z "$all" ]]; then
    echo "no '$sym(' in production code; $tests test file(s) call it" >&2
    return 0
  fi
  total="$(grep -c . <<<"$all")"
  files="$(cut -d: -f1 <<<"$all" | sort -u | grep -c .)"
  shown="$(awk -F: -v per="$CALLS_PER_FILE" -v cap="$CALLS_CAP" '++n[$1] <= per && ++k <= cap' <<<"$all")"
  cut -c1-200 <<<"$shown"
  printf '# %s line(s) in %s file(s), %s test file(s)' "$total" "$files" "$tests"
  shown="$(grep -c . <<<"$shown")"
  (( shown == total )) || printf '; %s not shown' "$((total - shown))"
  # The same name on several classes is the case text cannot decide.
  (( files <= 6 )) || printf '; common name: use scripts/claude/refs.mjs <Class>.%s' "$sym"
  printf '\n'
}

tg=apps/api/src/surfaces/telegram

bot_files() { # the router first, then runtime/ in name order
  [[ -f "$tg/bot-runtime.ts" ]] && printf '%s\n' "$tg/bot-runtime.ts"
  find "$tg/runtime" -maxdepth 1 -type f -name '*.ts' 2>/dev/null | sort
}

bot_map() {
  [[ -d "$tg/runtime" ]] || { echo "module-map: no $tg/runtime under $root" >&2; exit 2; }
  local f lines fns
  while IFS= read -r f; do
    lines="$(wc -l <"$f" | tr -d ' ')"
    fns="$(grep -cE '^export (async )?function ' "$f" || true)"
    printf '%s lines=%s functions=%s\n' "$f" "$lines" "$fns"
  done < <(bot_files)
}

bot_handler() {
  local sym="$1"
  [[ "$sym" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { usage >&2; exit 2; }
  [[ -d "$tg/runtime" ]] || { echo "module-map: no $tg/runtime under $root" >&2; exit 2; }
  local files; files="$(bot_files)"
  local defs
  # a flow's free function, or one of the router's own methods
  defs="$(xargs grep -nE "^(export )?(async )?function ${sym}\(|^  (async )?${sym}\(" <<<"$files" || true)"
  if [[ -z "$defs" ]]; then echo "module-map: no bot handler '$sym'" >&2; exit 2; fi
  printf 'defined:\n%s\n' "$(sed 's/^/  /' <<<"$defs" | cut -c1-160)"
  printf 'called from:\n'
  xargs grep -nE "(^|[^A-Za-z0-9_])${sym}\(" <<<"$files" \
    | grep -vE "^[^:]+:[0-9]+:((export )?(async )?function ${sym}\(|  (async )?${sym}\()" \
    | sed -n '1,12p' | cut -c1-160 | sed 's/^/  /' || true
}

# Files nobody reads whole (the 800-line rule), counted now instead of from a snapshot.
big_files() {
  local part="${1:-}" cap=40 list total
  list="$(git ls-files -- apps packages tests scripts deploy docs 2>/dev/null \
    | grep -vE '^docs/research/|/meta/[0-9]+_snapshot\.json$|\.(png|jpe?g|webp|gif|ico|woff2?|ttf|zip|gz)$' \
    | awk -v p="$part" 'p == "" || index($0, p)' | tr '\n' '\0' | xargs -0 -r wc -l 2>/dev/null \
    | awk '$2 != "total" && $1 > 800 { printf "%7d %s\n", $1, $2 }' | sort -k1,1nr -k2,2)"
  [[ -n "$list" ]] || { echo "no file over 800 lines${part:+ under '$part'}"; return 0; }
  total="$(grep -c . <<<"$list")"
  sed -n "1,${cap}p" <<<"$list"
  (( total <= cap )) || printf '# %s files over 800 lines, %s not shown (add a path part)\n' "$total" "$((total - cap))"
}

case "$1" in
  --all) all ;;
  --big) big_files "${2:-}" ;;
  --bot) if [[ $# -ge 2 ]]; then bot_handler "$2"; else bot_map; fi ;;
  --who-writes) [[ $# -ge 2 && -n "$2" ]] || { usage >&2; exit 2; }; who_writes "$2" ;;
  --who-calls)  [[ $# -ge 2 && -n "$2" ]] || { usage >&2; exit 2; }; who_calls "$2" ;;
  -*) usage >&2; exit 2 ;;
  *) one "$1" ;;
esac
