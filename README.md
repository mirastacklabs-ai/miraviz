# miraviz

miraviz is a Claude Code plugin plus a deterministic CLI.
It turns observability data (metrics, logs, traces, profiles) into interactive HTML, SVG and PNG.
Claude drives the workflow but never reads raw data or writes chart code; the CLI profiles, validates and renders.
Output is deterministic: the same spec, data and version give byte-identical files.
See the [documentation](docs/site/README.md) to install and get started, and [docs/plan.md](docs/plan.md) for the spec.

## Install

The first release (0.1.0) is pending. After it:

```
npm install -g @mirastacklabs/miraviz               # the `miraviz` CLI (Node.js >= 22.12)
/plugin marketplace add mirastacklabs-ai/miraviz    # inside Claude Code
/plugin install miraviz@miraviz
```

Until then, build from a clone (see [Install](docs/site/install.md)). Installing the plugin from git is not usable until the
release commit, which includes the built `plugin/bin/miraviz.mjs`. Release steps: [docs/release.md](docs/release.md).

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
