#!/bin/sh
# Prints one version's part of CHANGELOG.md, for its release on GitHub:  sh .github/release-notes.sh 0.1.0
# A release shows every line break, so a paragraph or bullet that goes on over several lines there becomes one line here.
set -eu
notes=$(awk -v v="$1" '
  /^## / {on = ($2 == v); next}
  !on {next}
  /^[ \t]*$/ || /^[-*#>|]/ || /^ *[-*] / {if (line != "") print line; line = $0; if (line == "") print ""; next}
  {sub(/^ +/, ""); line = (line == "" ? $0 : line " " $0)}
  END {if (line != "") print line}' "$(dirname "$0")/../CHANGELOG.md")
if [ -z "$(echo "$notes" | tr -d '[:space:]')" ]; then
  echo "CHANGELOG.md says nothing about $1" >&2
  exit 1
fi
echo "$notes"
