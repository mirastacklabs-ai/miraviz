#!/bin/sh
# Browser tests (C1, D-119): Playwright in the official container. Usage: scripts/browser.sh [playwright test args]
# Builds the CLI and renders the gallery in the node container first (scripts/dev.sh), then runs Chromium in
# mcr.microsoft.com/playwright:v<version>-noble with the repo bind-mounted. Nothing is installed on the host.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
version=$(sed -n 's/.*"@playwright\/test": "\([0-9][0-9.]*\)".*/\1/p' "$root/package.json")
[ -n "$version" ] || {
  echo "browser.sh: @playwright/test must be an exact version in package.json" >&2
  exit 1
}
tty=""
if [ -t 0 ]; then tty="-t"; fi
if [ "${BROWSER_SKIP_BUILD:-}" != 1 ]; then
  "$root/scripts/dev.sh" build
  "$root/scripts/dev.sh" gallery
fi
# shellcheck disable=SC2086
exec docker run --rm $tty --ipc=host \
  -v "$root":/w \
  -w /w \
  -e CI=true \
  "mcr.microsoft.com/playwright:v${version}-noble" \
  ./node_modules/.bin/playwright test "$@"
