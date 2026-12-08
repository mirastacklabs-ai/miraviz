# miraviz

miraviz is a Claude Code plugin plus a deterministic CLI.
It turns observability data (metrics, logs, traces, profiles) into interactive HTML, SVG and PNG.
Claude drives the workflow but never reads raw data or writes chart code; the CLI profiles, validates and renders.
Output is deterministic: the same spec, data and version give byte-identical files.
See the [documentation](docs/site/README.md) to install and get started, and [docs/plan.md](docs/plan.md) for the spec.

## Install

```
npm install -g @mirastacklabs/miraviz               # the `miraviz` CLI (Node.js >= 22.12) + the Claude Code skills
/plugin marketplace add mirastacklabs-ai/miraviz    # or, inside Claude Code, the plugin
/plugin install miraviz@miraviz
```

Either route is enough for Claude Code. The npm install copies the skills to `~/.claude/skills/miraviz-visualize` and
`miraviz-export` (`/miraviz-visualize`, `/miraviz-export`); check with `miraviz skills status`, add them with
`miraviz skills install` after `--ignore-scripts`, and run `miraviz skills uninstall` before `npm uninstall -g`. The plugin
provides `/miraviz:visualize` and `/miraviz:export`. Or build from a clone (see [Install](docs/site/install.md)). Release steps: [docs/release.md](docs/release.md).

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
