#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s <exact 40-hex writer SHA> [exact 40-hex reader SHA]\n' "${0##*/}" >&2
  exit 2
}

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || usage
writer_sha=$1
reader_sha=${2:-e34fc8ffea440687cece0db0c4e49ae4fb9af968}
[[ $reader_sha =~ ^[0-9a-f]{40}$ && $writer_sha =~ ^[0-9a-f]{40}$ ]] || usage
[ "$reader_sha" != "$writer_sha" ] || usage
[ "$(uname -m)" = x86_64 ] || { printf 'Use a native AMD64 runner.\n' >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
recipe=$(cd "$(dirname "$0")" && pwd)
# The staged driver declares the format-compatible strict reader tested by this recipe.
[ "$reader_sha" = e34fc8ffea440687cece0db0c4e49ae4fb9af968 ] || {
  printf 'Update the audited reader identity in run-installed.sh before choosing another SHA.\n' >&2
  exit 2
}
git -C "$repo" merge-base --is-ancestor 3a292312bd192fab5f69aa99828bcfb5a7fae2a9 "$reader_sha"
git -C "$repo" merge-base --is-ancestor 3a292312bd192fab5f69aa99828bcfb5a7fae2a9 "$writer_sha"
[ "$(git -C "$repo" rev-parse "$reader_sha:apps/api/drizzle")" = "$(git -C "$repo" rev-parse "$writer_sha:apps/api/drizzle")" ]
if [ "$(docker info --format '{{.Driver}}')" = vfs ]; then
  printf 'Use an overlay-backed runner for the installed-role rehearsal.\n' >&2
  exit 2
fi

workspace=$(mktemp -d "${RUNNER_TEMP:-/tmp}/nexa-staged-packages.XXXXXXXX")
cleanup() {
  git -C "$repo" worktree remove "$workspace/reader" >/dev/null 2>&1 || true
  git -C "$repo" worktree remove "$workspace/writer" >/dev/null 2>&1 || true
  rmdir "$workspace" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$repo" worktree add --detach "$workspace/reader" "$reader_sha"
git -C "$repo" worktree add --detach "$workspace/writer" "$writer_sha"
for stage in reader writer; do
  case "$stage" in
    reader) sha=$reader_sha; version=v1.7.1-rehearsal ;;
    writer) sha=$writer_sha; version=v1.7.2-rehearsal ;;
  esac
  (
    cd "$workspace/$stage"
    [ "$(git rev-parse HEAD)" = "$sha" ] && [ -z "$(git status --porcelain)" ]
    docker buildx build --load --platform linux/amd64 --progress plain \
      --build-arg "BUILD_COMMIT=$sha" --build-arg "BUILD_VERSION=$version" \
      --build-arg "BUILD_TIME=$(git show -s --format=%cI "$sha")" \
      --tag "nexa-pr596-local:$stage" .
    DOCKER_DEFAULT_PLATFORM=linux/amd64 bash scripts/check-image.sh "nexa-pr596-local:$stage" "$version" "$sha"
  )
done

docker pull --platform linux/amd64 ghcr.io/mhoseinshah1/nexa-bot@sha256:bff6065c431b169ae19c93af09f471f9cd75706e062eaca7176b9779dfbea7ba
docker pull registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373
NEXA_REHEARSAL_WRITER_SHA="$writer_sha" bash "$recipe/run-installed.sh"
