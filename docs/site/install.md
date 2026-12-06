# Install

## Requirements

- Node.js 22.12 or newer on the machine where `miraviz` runs. The launcher checks the version and says so if it is too old.
- Claude Code, for the plugin flow. The CLI also works on its own.

## Claude Code plugin

The plugin ships the `visualize` skill and the CLI bundle. From inside Claude Code:

```text
/plugin marketplace add mirastacklabs-ai/miraviz
/plugin install miraviz@miraviz
```

Check that it works by asking Claude to run `miraviz --version`, or run the same command in a terminal where the plugin
`bin/` directory is on `PATH`. If `miraviz` is not found, the skill falls back to
`node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>`, which does the same thing.

Installing from git needs a release commit that includes the built `plugin/bin/miraviz.mjs`; until the first release, build from source (below).

Then ask Claude, for example: `/miraviz:visualize "p95 latency per service over the last day" ./latency.json`.

## Standalone CLI

Build the bundle from a clone of the repository. The build runs in a container, so nothing is installed on your machine
except Docker:

```bash
scripts/dev.sh install
scripts/dev.sh build
```

This writes `plugin/bin/miraviz.mjs`. Run it with Node 22.12 or newer:

```bash
node plugin/bin/miraviz.mjs --version
```

or put the POSIX launcher `plugin/bin/miraviz` on your `PATH`.

### From npm (after release)

An npm package is planned and is not published yet. After the first release the CLI will install with `npm install -g miraviz`. Until then this command does not work; use one of the options above.

## Next

- [Quickstart: file](quickstart-file.md)
- [Quickstart: live](quickstart-live.md)
