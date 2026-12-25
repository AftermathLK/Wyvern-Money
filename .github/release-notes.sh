#!/bin/sh
# Prints one version's part of CHANGELOG.md, for its release on GitHub:  sh .github/release-notes.sh 0.1.0
set -eu
notes=$(awk -v v="$1" '/^## /{on = ($2 == v); next} on' "$(dirname "$0")/../CHANGELOG.md")
if [ -z "$(echo "$notes" | tr -d '[:space:]')" ]; then
  echo "CHANGELOG.md says nothing about $1" >&2
  exit 1
fi
echo "$notes"
