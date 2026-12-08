#!/bin/sh
# C5 (D-164, review Q01): release guard. Exits 0 only when <name>@<version> is not on npm yet.
#   scripts/npm-unpublished.sh <name> <version>
# `npm view <name>@<version> version` prints the version when it is published, prints nothing (exit 0) when the package
# exists but that version does not, and fails with E404 when the package does not exist. Any other failure (network,
# registry, auth) is an error, never "not published".
set -u
if [ $# -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  echo "usage: npm-unpublished.sh <name> <version>" >&2
  exit 2
fi
spec="$1@$2"
err=$(mktemp)
trap 'rm -f "$err"' EXIT
out=$(npm view "$spec" version 2>"$err")
status=$?
out=$(printf '%s' "$out" | tr -d '[:space:]')
if [ "$status" -eq 0 ]; then
  if [ -n "$out" ]; then
    echo "FAIL $spec is already published ($out)" >&2
    exit 1
  fi
  echo "ok: $spec is not on npm (the package exists, this version does not)"
  exit 0
fi
if grep -q 'E404' "$err"; then
  echo "ok: $spec is not on npm (the package does not exist yet)"
  exit 0
fi
echo "FAIL npm view $spec failed (exit $status):" >&2
cat "$err" >&2
exit 1
