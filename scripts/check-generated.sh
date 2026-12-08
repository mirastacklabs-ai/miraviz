#!/bin/sh
# C5 review Q07 (D-162): run after `pnpm build`, from anywhere in the repo. Generated files must be committed and match the
# fresh build: the inlined browser bundles always, and the marketplace release outputs (`plugin/bin/miraviz.mjs`,
# `plugin/bin/assets`, `plugin/examples`) whenever a release commit tracks them; then no built file may be left untracked.
set -eu
cd "$(git rev-parse --show-toplevel)"
generated="packages/render-echarts/src/bundle/echarts-bundle.generated.ts packages/html/src/generated/"
release="plugin/bin/miraviz.mjs plugin/bin/assets plugin/examples"
# shellcheck disable=SC2086
if ! git diff --exit-code --stat -- $generated $release; then
  echo "FAIL generated files differ from the fresh build (commit the rebuilt files)" >&2
  exit 1
fi
# shellcheck disable=SC2086
if [ -n "$(git ls-files -- $release)" ]; then
  extra=$(git ls-files --others -- $release)
  if [ -n "$extra" ]; then
    echo "FAIL the release commit tracks the bundle, but these built files are not committed:" >&2
    echo "$extra" >&2
    exit 1
  fi
  echo "check-generated OK: generated bundles and the tracked release outputs match the fresh build"
else
  echo "check-generated OK: generated bundles match the fresh build (release outputs not tracked)"
fi
