# Install

## Requirements

- **To build from source:** Docker (the build runs in a `node:22-bookworm` container, so no Node toolchain is installed) and git.
- **To run the CLI:** Node.js 22.12 or newer on your machine. The launcher checks the version and says so if it is too old.
- **For the Claude Code plugin:** Claude Code.

## Build from source (works today)

The 0.1.0 release has not been published, so the bundle is not in git. Build it from a clone:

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

## From npm (after the 0.1.0 release)

The npm package `@mirastacklabs/miraviz` is not published yet. After the 0.1.0 release the CLI installs with (the command
is `miraviz`):

```bash
npm install -g @mirastacklabs/miraviz
miraviz --version
```

It needs Node.js 22.12 or newer. The package contains the CLI bundle, the launcher, the PNG assets (wasm and fonts) and the
examples (`miraviz examples list`). Until the release this command does not work; use a source build. Each release is published with
npm provenance, so `npm audit signatures` can verify where it was built.

## Claude Code plugin (after the 0.1.0 release)

Not usable yet: a plugin installed from git has no CLI until the release commit includes the built `plugin/bin/miraviz.mjs`.
After the 0.1.0 release, install it from inside Claude Code:

```text
/plugin marketplace add mirastacklabs-ai/miraviz
/plugin install miraviz@miraviz
```

The plugin ships the `visualize` skill and the CLI bundle. If `miraviz` is not found on `PATH`, the skill falls back to
`node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>`. Then ask Claude, for example:
`/miraviz:visualize "p95 latency per service over the last day" ./latency.json`.

## Next

- [Quickstart: file](quickstart-file.md)
- [Quickstart: live](quickstart-live.md)
