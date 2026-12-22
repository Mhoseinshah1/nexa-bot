#!/usr/bin/env bash
# doc-section.sh <file.md>                 the headings: line, bytes in the section, title
# doc-section.sh <file.md> <heading text>  one section, whole, with its subsections
#
# docs/project-status.md is binding and over 80 KB, so reading it whole to apply one rule
# costs more context than the change usually does. List its headings, then print the section
# the work touches. Nothing is summarised: a section is printed verbatim.
#
# The heading text is matched without regard to case, anywhere in the title. More than one
# match lists the matches and exits 3; an exact title always wins. Lines inside a fenced
# code block are never headings. Read-only.
# Exit: 0 printed, 2 usage or missing file, 3 ambiguous, 4 no such heading.
set -euo pipefail
export LC_ALL=C

if [[ $# -lt 1 || $# -gt 2 || "$1" == -* || ( $# -eq 2 && -z "$2" ) ]]; then
  sed -n '2,3s/^# //p' "$0" >&2
  exit 2
fi
file="$1"
[[ -f "$file" ]] || { echo "doc-section: no file $file" >&2; exit 2; }

# line <TAB> level <TAB> last line <TAB> bytes <TAB> title, one row per heading
index="$(awk '
  { size[NR] = length($0) + 1 }
  /^ ? ? ?(```|~~~)/ { m = $0; sub(/^ */, "", m); m = substr(m, 1, 3)
                       if (!fence) fence = m; else if (fence == m) fence = ""; next }
  !fence && /^#+ / { n++; at[n] = NR; match($0, /^#+/); level[n] = RLENGTH
                     t = $0; sub(/^#+ +/, "", t); title[n] = t }
  END {
    for (i = 1; i <= n; i++) {
      last = NR
      for (j = i + 1; j <= n; j++) if (level[j] <= level[i]) { last = at[j] - 1; break }
      bytes = 0; for (l = at[i]; l <= last; l++) bytes += size[l]
      printf "%d\t%d\t%d\t%d\t%s\n", at[i], level[i], last, bytes, title[i]
    }
  }' "$file")"

show() { awk -F'\t' '{ printf "%5d  %6d B  %*s%s\n", $1, $4, ($2 - 1) * 2, "", $5 }'; }

if [[ $# -eq 1 ]]; then
  [[ -n "$index" ]] || { echo "doc-section: $file has no headings" >&2; exit 4; }
  show <<<"$index"
  exit 0
fi

want="$(sed -E 's/^#+ +//' <<<"$2")" # a pasted "## Title" works too
hits="$(WANT="$want" awk -F'\t' '
  BEGIN { w = tolower(ENVIRON["WANT"]) }
  { t = tolower($5) }
  t == w { exact = exact $0 "\n" }
  index(t, w) { any = any $0 "\n" }
  END { printf "%s", (exact != "" ? exact : any) }' <<<"$index")"
if [[ -z "$hits" ]]; then
  echo "doc-section: no heading contains '$want' in $file" >&2
  exit 4
fi
if [[ "$(grep -c . <<<"$hits")" -gt 1 ]]; then
  echo "doc-section: '$want' matches several headings; use more of the title:" >&2
  show <<<"$hits" >&2
  exit 3
fi
IFS=$'\t' read -r from _ to _ _ <<<"$hits"
sed -n "${from},${to}p" "$file"
