# Install

## Requirements

- **To build from source:** Docker (the build runs in a `node:22-bookworm` container, so no Node toolchain is installed) and git.
- **To run the CLI:** Node.js 22.12 or newer on your machine. The launcher checks the version and says so if it is too old.
- **For the Claude Code plugin:** Claude Code.

## Build from source (alternative)

To work on miraviz itself, or to run an unreleased commit, build the bundle from a clone:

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

## From npm

The CLI installs from the npm package `@mirastacklabs/miraviz` (the command is `miraviz`):

```bash
npm install -g @mirastacklabs/miraviz
miraviz --version
```

It needs Node.js 22.12 or newer. The package contains the CLI bundle, the launcher, the PNG assets (wasm and fonts), the
examples (`miraviz examples list`) and the Claude Code skills. Each release is published with
npm provenance, so `npm audit signatures` can verify where it was built.

### Claude Code skills from npm

A global install also installs the skills: its `postinstall` copies them into Claude Code's personal skills directory as
`~/.claude/skills/miraviz-visualize` and `~/.claude/skills/miraviz-export` (under `$CLAUDE_CONFIG_DIR/skills` when that
is set). In Claude Code they are `/miraviz-visualize` and `/miraviz-export`, in every project:

```text
/miraviz-visualize "p95 latency per service over the last day" ./latency.json
```

npm hides install-script output, so check the result with `miraviz skills status`. The `postinstall` never fails the
install. It does nothing for a local (non-global) install, when `CI` is set, when `MIRAVIZ_SKIP_SKILLS=1`, or when the
miraviz plugin is already installed. It refuses to replace a `miraviz-*` directory it did not create and never writes
through a symlink. In all of those cases, and after `npm install -g --ignore-scripts`, run:

```bash
miraviz skills install
```

Re-running it updates the copies; `npm install -g` of a newer version does the same. npm does not run scripts on
uninstall, so remove the skills **before** removing the package:

```bash
miraviz skills uninstall
npm uninstall -g @mirastacklabs/miraviz
```

`miraviz skills uninstall` removes only the directories miraviz installed (they hold a `.miraviz-managed.json` marker).

### Plugin and npm together

The plugin's skills are `/miraviz:visualize` and `/miraviz:export`; the npm copies are `/miraviz-visualize` and
`/miraviz-export`. To avoid two copies of the same skill, the npm `postinstall` skips the copy when the plugin is installed.
If you install the plugin after the npm package, run `miraviz skills uninstall` to keep only the plugin's skills. Both
routes run the same CLI: `miraviz` on `PATH` first (the plugin adds its own `bin/` to Claude's `PATH`), then, in the
plugin, its bundled `miraviz.mjs`.

## Claude Code plugin

Install it from inside Claude Code:

```text
/plugin marketplace add mirastacklabs-ai/miraviz
/plugin install miraviz@miraviz
```

From a shell, the same two steps are `claude plugin marketplace add mirastacklabs-ai/miraviz` and
`claude plugin install miraviz@miraviz`. Neither needs a login; signing in is needed only to chat with Claude. The plugin ships the `visualize` and `export` skills and the CLI bundle; while it is enabled, its `bin/` (with `miraviz`) is on
the `PATH` of Claude's Bash tool. If `miraviz` is still not found, the skill falls back to
`node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs <args>`. Then ask Claude, for example:
`/miraviz:visualize "p95 latency per service over the last day" ./latency.json`.

## First use in Claude Code

The first time Claude uses a miraviz skill, Claude Code asks you to allow it (`Skill(miraviz:visualize)` for the plugin,
`Skill(miraviz-visualize)` for the npm skills; the same for `export`). Choose **Yes, and don't ask again**. After that the
skill's own commands and reference files are pre-approved; Claude still asks before it writes the spec file.

Headless runs (`claude -p`) cannot answer that prompt, so allow the skills up front, for example
`claude -p "..." --allowedTools "Skill(miraviz:visualize)" "Skill(miraviz:export)"` (npm skills:
`"Skill(miraviz-visualize)" "Skill(miraviz-export)"`). Without it the skill is not loaded, and Claude works without
miraviz's rules.

## Next

- [Quickstart: file](quickstart-file.md)
- [Quickstart: live](quickstart-live.md)
