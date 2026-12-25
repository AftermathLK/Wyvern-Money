#!/bin/sh
# Build (or rebuild) the Wyvern Money image on Unraid, from the project folder this script lives in, instead of downloading it.
# For an update, get the new code first: git -C /mnt/user/appdata/wyvern-money/source pull
#   sh /mnt/user/appdata/wyvern-money/source/deploy/unraid/build-image.sh
# Optional first argument: image tag (default wyvern-money:latest). The container's Repository field must say the same.
set -eu

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
TAG="${1:-wyvern-money:latest}"

if [ ! -f "$SRC/package.json" ] || [ ! -f "$SRC/Dockerfile" ]; then
  echo "Can't find package.json and Dockerfile in $SRC" >&2
  exit 1
fi
if ! grep -q '"name": "wyvern-money"' "$SRC/package.json"; then
  echo "$SRC/package.json is not readable as plain text (a half-copied folder?). Copy the source folder again." >&2
  exit 1
fi

echo "Building $TAG from $SRC"
if docker buildx version >/dev/null 2>&1; then
  docker build -t "$TAG" "$SRC"
else
  # No buildx on this server: use the classic builder (the Dockerfile supports both).
  DOCKER_BUILDKIT=0 docker build -t "$TAG" "$SRC"
fi

echo
echo "Built $TAG."
echo "Docker tab: click the wyvern-money container's icon, choose Edit, check that Repository says $TAG, then Apply,"
echo "so it is recreated from the new image. Then remove the old untagged image with: docker image prune -f"
