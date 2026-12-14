#!/usr/bin/env bash
# Used in the installer release job before and after GitHub freezes the draft.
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
