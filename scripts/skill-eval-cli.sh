#!/bin/sh
# Runs the built miraviz CLI in a container with the working directory set to one eval workspace (C2, D-154).
# Usage: scripts/skill-eval-cli.sh <workspace-dir> <miraviz args...>
# Set LIVE=1 for cases that fetch from the P11 stack (host network, so 127.0.0.1:<port> reaches it); otherwise the
# container has no network. All capabilities are dropped and privilege escalation is off. The plugin is mounted
# read-only; only the workspace is writable. A symlinked workspace is rejected. Needs `scripts/dev.sh build` first.
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd -P)
[ $# -ge 2 ] || { echo "usage: scripts/skill-eval-cli.sh <workspace-dir> <miraviz args...>" >&2; exit 2; }
[ -f "$root/plugin/bin/miraviz.mjs" ] || { echo "skill-eval-cli: run scripts/dev.sh build first" >&2; exit 2; }
[ ! -L "$1" ] || { echo "skill-eval-cli: workspace must not be a symlink" >&2; exit 2; }
ws=$(CDPATH= cd -P -- "$1" && pwd -P)
shift
case "$ws" in "$root"/evals/skill/work/*) ;; *) echo "skill-eval-cli: workspace must be under evals/skill/work/" >&2; exit 2 ;; esac
net="--network none"
if [ "${LIVE:-}" = 1 ]; then net="--network host"; fi
# shellcheck disable=SC2086
exec docker run --rm $net --cap-drop ALL --security-opt no-new-privileges \
  -v "$root/plugin:/plugin:ro" \
  -v "$ws":/w \
  -w /w \
  node:22-bookworm node /plugin/bin/miraviz.mjs "$@"
