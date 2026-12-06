#!/bin/sh
# Integration backends (P11). Usage: scripts/it.sh <up|seed|smoke|down|status|anchor> [profile]
# Profiles: metrics | logs | logs-compat | traces | profiles. One profile at a time (D-10).
# Seeders and smoke tests run in node:22-bookworm containers on the compose network. Nothing is installed on the host.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
it="$root/tests/integration"
project=miraviz-it
net=${project}_default
anchor_file="$it/.anchor"
dc() { docker compose -p "$project" -f "$it/compose.yaml" "$@"; }

die() {
  echo "it.sh: $*" >&2
  exit 1
}
need_profile() {
  case "${1:-}" in
    metrics | logs | logs-compat | traces | profiles) ;;
    *) die "profile required: metrics | logs | logs-compat | traces | profiles" ;;
  esac
}
running() { docker ps -q --filter "label=com.docker.compose.project=$project"; }
node_run() { # node_run <script> [args]
  [ -f "$anchor_file" ] || die "not seeded: run 'seed <profile>' first"
  docker run --rm --network "$net" -e IT_ANCHOR="$(cat "$anchor_file")" \
    -v "$it":/it:ro -w /it node:22-bookworm node "$@"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  up)
    need_profile "${1:-}"
    if [ -n "$(running)" ]; then
      echo "it.sh: a $project profile is already running (one at a time, D-10); run 'scripts/it.sh down' first:" >&2
      docker ps --filter "label=com.docker.compose.project=$project" --format '  {{.Names}} {{.Status}}' >&2
      exit 1
    fi
    dc --profile "$1" up -d --build --wait --wait-timeout 300
    ;;
  seed)
    need_profile "${1:-}"
    date +%s >"$anchor_file"
    case "$1" in
      metrics) s=seed/metrics.mjs ;;
      logs | logs-compat) s=seed/logs.mjs ;;
      traces) s=seed/traces.mjs ;;
      profiles) s=seed/profiles.mjs ;;
    esac
    node_run "$s"
    ;;
  smoke)
    need_profile "${1:-}"
    node_run smoke.mjs "$1"
    ;;
  down)
    dc --profile '*' down -v --remove-orphans
    rm -f "$anchor_file"
    ;;
  status)
    dc --profile '*' ps -a
    # shellcheck disable=SC2046
    docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}' $(running) 2>/dev/null || true
    ;;
  anchor)
    [ -f "$anchor_file" ] || die "not seeded"
    cat "$anchor_file"
    ;;
  *)
    echo "usage: scripts/it.sh <up|seed|smoke|down|status|anchor> [metrics|logs|logs-compat|traces|profiles]" >&2
    exit 2
    ;;
esac
