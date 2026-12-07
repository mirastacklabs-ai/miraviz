#!/bin/sh
# Integration backends (P11).
# Usage: scripts/it.sh <up|seed|smoke|test|down|status|anchor|endpoints|check-data> [profile]
# Profiles: metrics | logs | logs-compat | traces | profiles. One profile at a time (D-10).
# Seeders and smoke tests run in node containers on the compose network. Nothing is installed on the host.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
it="$root/tests/integration"
project=miraviz-it
net=${project}_default
node_image=node:22.23.5-bookworm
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
running_services() { docker ps --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.service"}}'; }
need_running() { [ -n "$(running)" ] || die "no $project containers running: run 'scripts/it.sh up <profile>' first"; }
# node_run <anchor> <script> [args]
node_run() {
  a=$1
  shift
  docker run --rm --network "$net" -e IT_ANCHOR="$a" -v "$it":/it:ro -w /it "$node_image" node "$@"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  up)
    need_profile "${1:-}"
    # Idempotent for the same profile; refuse when anything outside this profile is running.
    wanted=$(dc --profile "$1" config --services)
    for s in $(running_services); do
      echo "$wanted" | grep -qx "$s" || {
        echo "it.sh: '$s' is running and is not part of profile '$1' (one profile at a time, D-10); run 'scripts/it.sh down' first:" >&2
        docker ps --filter "label=com.docker.compose.project=$project" --format '  {{.Names}} {{.Status}}' >&2
        exit 1
      }
    done
    dc --profile "$1" up -d --build --wait --wait-timeout 300
    ;;
  seed)
    need_profile "${1:-}"
    [ ! -f "$anchor_file" ] || die "already seeded (anchor $(cat "$anchor_file")): seeding twice would double the data. Run 'down', 'up $1', then 'seed $1'"
    need_running
    case "$1" in
      metrics) s=seed/metrics.mjs ;;
      logs | logs-compat) s=seed/logs.mjs ;;
      traces) s=seed/traces.mjs ;;
      profiles) s=seed/profiles.mjs ;;
    esac
    tmp="$it/.anchor.tmp.$$"
    date +%s >"$tmp"
    if node_run "$(cat "$tmp")" "$s" "$1"; then
      mv "$tmp" "$anchor_file"
    else
      rm -f "$tmp"
      die "seed failed; backends may hold partial data. Run 'down', 'up $1', then 'seed $1' to retry"
    fi
    ;;
  smoke)
    need_profile "${1:-}"
    need_running
    [ -f "$anchor_file" ] || die "not seeded: run 'scripts/it.sh seed $1' first"
    node_run "$(cat "$anchor_file")" smoke.mjs "$1"
    ;;
  test)
    # Runs the TypeScript integration tests of a profile (MT7: metrics) in dev.sh's node container with --network host,
    # so the `endpoints` URLs on 127.0.0.1 apply. Env: MIRAVIZ_IT=1, IT_ANCHOR, IT_ENDPOINTS.
    need_profile "${1:-}"
    need_running
    [ -f "$anchor_file" ] || die "not seeded: run 'scripts/it.sh seed $1' first"
    case "$1" in
      metrics) script=test:it:metrics ;;
      traces) script=test:it:traces ;;
      profiles) script=test:it:profiles ;;
      logs | logs-compat) script=test:it:logs ;; # the tests read the backends from IT_ENDPOINTS
      *) die "no integration tests for profile '$1' yet" ;;
    esac
    MIRAVIZ_IT=1 IT_ANCHOR=$(cat "$anchor_file") IT_ENDPOINTS=$("$0" endpoints "$1")
    export MIRAVIZ_IT IT_ANCHOR IT_ENDPOINTS
    DEV_IT=1 exec "$root/scripts/dev.sh" "$script"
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
  endpoints)
    need_profile "${1:-}"
    case "$1" in
      metrics) echo '{"prometheus":"http://127.0.0.1:19090","victoriametrics":"http://127.0.0.1:18428"}' ;;
      logs) echo '{"loki":"http://127.0.0.1:13100","victorialogs":"http://127.0.0.1:19428","elasticsearch":"http://127.0.0.1:19200","opensearch":"http://127.0.0.1:19201"}' ;;
      logs-compat) echo '{"elasticsearch8":"http://127.0.0.1:19202","opensearch2":"http://127.0.0.1:19203"}' ;;
      traces) echo '{"jaeger":"http://127.0.0.1:36686","jaeger-otlp":"http://127.0.0.1:34318","jaeger-current":"http://127.0.0.1:36687","jaeger-current-otlp":"http://127.0.0.1:34320","victoriatraces":"http://127.0.0.1:30428","tempo":"http://127.0.0.1:33200","tempo-otlp":"http://127.0.0.1:34319","zipkin":"http://127.0.0.1:39411"}' ;;
      profiles) echo '{"pyroscope":"http://127.0.0.1:14040","pprof-app":"http://127.0.0.1:16060"}' ;;
    esac
    ;;
  check-data)
    # Golden hash of the generated datasets for a fixed anchor (no backends needed).
    docker run --rm -e IT_ANCHOR=1796520000 -v "$it":/it:ro -w /it "$node_image" node check-data.mjs
    ;;
  *)
    echo "usage: scripts/it.sh <up|seed|smoke|test|down|status|anchor|endpoints|check-data> [metrics|logs|logs-compat|traces|profiles]" >&2
    exit 2
    ;;
esac
