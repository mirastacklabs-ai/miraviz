# miraviz

miraviz is a Claude Code plugin plus a deterministic CLI.
It turns observability data (metrics, logs, traces, profiles) into interactive HTML, SVG and PNG.
Claude drives the workflow but never reads raw data or writes chart code; the CLI profiles, validates and renders.
Output is deterministic: the same spec, data and version give byte-identical files.
See the [documentation](docs/site/README.md) to install and get started, and [docs/plan.md](docs/plan.md) for the spec.

Installing the plugin from git is not usable until the first release commit, which includes the built `plugin/bin/miraviz.mjs`.

## Development

Nothing is installed on the host; everything runs in a `node:22-bookworm` container via `scripts/dev.sh`.

```
scripts/dev.sh install      # pnpm install
scripts/dev.sh lint
scripts/dev.sh typecheck
scripts/dev.sh test         # builds, then runs vitest
scripts/dev.sh build        # writes plugin/bin/miraviz.mjs
scripts/dev.sh format
```
