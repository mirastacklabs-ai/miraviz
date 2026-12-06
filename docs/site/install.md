# Install

## Requirements

- **To build from source:** Docker (the build runs in a `node:22-bookworm` container, so no Node toolchain is installed) and git.
- **To run the CLI:** Node.js 22.12 or newer on your machine. The launcher checks the version and says so if it is too old.
- **For the Claude Code plugin:** Claude Code.

## Build from source (works today)

The first release has not been published, so the bundle is not in git. Build it from a clone:

```bash
git clone https://github.com/mirastacklabs-ai/miraviz.git
cd miraviz
scripts/dev.sh install
scripts/dev.sh build
```

This writes `plugin/bin/miraviz.mjs`. Put the launcher on your `PATH` (use the absolute path of your clone):

```bash
export PATH="/path/to/miraviz/plugin/bin:$PATH"
miraviz --version
```

Without the `PATH` change, call the bundle directly: `node /path/to/miraviz/plugin/bin/miraviz.mjs <args>`. Every `miraviz ...` command in these pages
works either way.

## Claude Code plugin (available from the first release)

Not usable yet: a plugin installed from git has no CLI until a release commit includes the built `plugin/bin/miraviz.mjs`.
After the first release, install it from inside Claude Code:

```text
/plugin marketplace add mirastacklabs-ai/miraviz
/plugin install miraviz@miraviz
```

The plugin ships the `visualize` skill and the CLI bundle. If `miraviz` is not found on `PATH`, the skill falls back to
`node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>`. Then ask Claude, for example:
`/miraviz:visualize "p95 latency per service over the last day" ./latency.json`.

## From npm (after release)

An npm package is planned and is not published yet. After the first release the CLI will install with `npm install -g miraviz`. Until then this command does not work; use a source build.

## Next

- [Quickstart: file](quickstart-file.md)
- [Quickstart: live](quickstart-live.md)
