#!/usr/bin/env bash
# Used in the installer release job before and after GitHub freezes the draft.
wait_for_release_draft() {
  local attempt pages drafts
  for attempt in 1 2 3 4 5 6; do
    pages="$(gh api --paginate "repos/${GH_REPO}/releases?per_page=100")" || return 1
    drafts="$(jq -s -c --arg tag "$TAG" '
      if length > 0 and all(.[]; type == "array") then [.[][] | select(.tag_name == $tag)]
      else error("invalid release listing") end
    ' <<<"$pages")" || return 1
    case "$(jq length <<<"$drafts")" in
      0)
        # A newly written draft can briefly be missing from the release list.
        if [ "$attempt" -lt 6 ]; then sleep 2; fi
        ;;
      1)
        jq -e -c '.[0] | if .draft == true then . else error("expected an unpublished draft") end' \
          <<<"$drafts"
        return
        ;;
      *)
        printf 'release %s has an ambiguous draft inventory.\n' "$TAG" >&2
        return 1
        ;;
    esac
  done
  printf 'release %s draft is still missing after the visibility check.\n' "$TAG" >&2
  return 1
}

verify_release_assets() {
  local release="$1" phase="$2" name computed
  if ! jq -e --arg tag "$TAG" --arg phase "$phase" '
    .tag_name == $tag and (.assets | length == 3) and
    (if $phase == "draft" then .draft == true else .draft == false and .immutable == true end)
  ' <<<"$release" >/dev/null; then
    printf 'release %s has an unexpected tag, status or asset inventory (%s).\n' "$TAG" "$phase" >&2
    return 1
  fi

  for name in install.sh install.sh.sha256 "nexa-deploy-${TAG}.tar.gz"; do
    computed="$(sha256sum "release-assets/${name}")" || return 1
    if ! jq -e --arg name "$name" --arg digest "sha256:${computed%% *}" \
      '[.assets[] | select(.name == $name and .state == "uploaded") | .digest] == [$digest]' \
      <<<"$release" >/dev/null; then
      printf 'release asset %s is missing or has an unexpected digest (%s).\n' "$name" "$phase" >&2
      return 1
    fi
  done
}
