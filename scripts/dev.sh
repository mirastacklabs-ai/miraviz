#!/bin/sh
# Run any pnpm command inside node:22-bookworm. Usage: scripts/dev.sh <pnpm args>, e.g. scripts/dev.sh test
# Runs `pnpm install --frozen-lockfile` first (fast no-op when unchanged), serialised across worktrees by flock.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tty=""
if [ -t 0 ]; then tty="-t"; fi
# DEV_IT=1 (scripts/it.sh test): host network and the integration env names, nothing else.
it_args=""
if [ "${DEV_IT:-}" = 1 ]; then it_args="--network host -e MIRAVIZ_IT -e IT_ANCHOR -e IT_ENDPOINTS"; fi
# shellcheck disable=SC2086
exec docker run --rm $tty $it_args \
  -v "$root":/w \
  -v miraviz-pnpm-store:/pnpm-store \
  -w /w \
  -e CI=true \
  -e COREPACK_HOME=/pnpm-store/corepack \
  -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
  node:22-bookworm \
  sh -c 'mkdir -p /pnpm-store && corepack enable && pnpm config set store-dir /pnpm-store/store >/dev/null && flock /pnpm-store/install.lock pnpm install --frozen-lockfile && pnpm "$@"' sh "$@"
