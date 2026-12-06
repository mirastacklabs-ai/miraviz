#!/bin/sh
# Run any pnpm command inside node:22-bookworm. Usage: scripts/dev.sh <pnpm args>, e.g. scripts/dev.sh test
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
exec docker run --rm \
  -v "$root":/w \
  -v miraviz-pnpm-store:/pnpm-store \
  -w /w \
  -e CI="${CI:-}" \
  node:22-bookworm \
  sh -c 'corepack enable && pnpm config set store-dir /pnpm-store >/dev/null && { [ -d node_modules ] || pnpm install; } && pnpm "$@"' sh "$@"
