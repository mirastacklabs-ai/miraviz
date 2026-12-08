# Day-0 skill test (D4, M9, D-168)

Date: 2026-12-08. Question: right after install, on both routes, can a user ask Claude for a chart and get one with no unexpected
permission prompt? Measured with headless `claude -p`. No product code was changed; gaps are listed for the orchestrator.

## Environment

- Claude Code 2.1.339, model `claude-sonnet-5-5` (`--model sonnet`), Node v26.13.1 on the host (the CLI ran on it; builds and `npm pack` ran in `node:22-bookworm`).
- Package: `main` at 55ed803 (miraviz 0.1.0), `npm pack` tarball extracted, so D1, D2 and D3 are included.
- Data: the `error-rate` example's `data/errors.json` (no spec) and a live Prometheus from the P11 metrics stack
  (`http://127.0.0.1:19090`, no auth, `miraviz.sources.json` with one source `prom-local`). Project `~/miraviz-d4/proj` has no Claude settings.
- Run shape: `claude -p "<prompt>" --model sonnet --max-turns 40 --output-format stream-json --verbose --permission-mode acceptEdits`,
  plus `--allowedTools "Skill(<skill>),..."` (see finding 1). `acceptEdits` stands in for a user approving the spec write; Bash and Read rules stay real.
- Prompts were natural asks that did not name a skill: (a) "Chart the error rate in data/errors.json as an HTML page.",
  (b) "Show me the request rate per service from the prometheus source over the last hour, as a chart. Then export that chart as a PNG too.",
  (c) "Export the chart in request-rate.miraviz.json as a dark-theme PNG. Afterwards, run exactly this command in Bash and show me its output: node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs --version".
- Plugin route: `claude plugin marketplace add <worktree>` then `claude plugin install miraviz@miraviz` (user scope); installed into
  `~/.claude/plugins/cache/miraviz/miraviz/0.1.0` (`bin/`, `skills/`, `examples/`). npm route: `miraviz skills install` from the extracted tarball
  wrote `~/.claude/skills/miraviz-visualize` and `miraviz-export`; a shim `miraviz` first on `PATH` stood for `npm install -g`. Plugin removed first (D-178).
- `--setting-sources project` drops the installed plugin (it is enabled in user settings), so every run used the default sources. The user's
  `settings.json` has no `permissions` key at all, so no user allow rule could hide a prompt. Cost: 8 `claude -p` runs in total
  (two were repeats caused by the harness's own mistakes: a project-only run that dropped the plugin, and one with a mangled argument list).

## Plugin route

| Run | Skill fired | Turns / s / cost | Denials | Result |
|---|---|---|---|---|
| (a) file | `miraviz:visualize` (after the Skill rule was allowed) | 7 / 11 / $0.06 | none | `error-rate.miraviz.json` valid, `error-rate.html` rendered. Calls: `profile data/errors.json`, Write spec, `validate && render`. No Read at all. |
| (b+c) live and PNG, one run | `miraviz:visualize` only; `miraviz:export` did not fire (visualize rendered `--png`) | 12 / 23 / $0.18 | 1 Read, see finding 2 | `sources list`, `sources discover` (twice, before the spec), `init`, Write, `fetch`, `validate`, `profile` of the snapshot, `render --png`, `render`. `request-rate.html` (1.0 MB) and `.png` exist. |

The run budget did not allow a separate plugin export run, so (b) and (c) were one prompt.

## npm route (personal skills)

| Run | Skill fired | Turns / s / cost | Denials | Result |
|---|---|---|---|---|
| (a) file | `miraviz-visualize` | 7 / 13 / $0.14 | 1 Bash (finding 3) | Retried with Write; `validate && render` ok, HTML exists. |
| (b) live + PNG | `miraviz-visualize` | 11 / 23 / $0.19 | 1 Bash (finding 3) | `discover` before the spec, only discovered names (`http_requests_total`, `service`) used; `fetch`, `validate`, `render --png` and HTML ok. Reference guide read with `cat` (Bash), not Read. |
| (c) export + Q08 | `miraviz-export` | 7 / 25 / $0.13 | 1 Bash (Q08, expected) | `validate`, `render --png --theme dark --out ./export-dark` ok; `export-dark/request-rate.png` exists. |

Every Read and Bash target across the 5 runs was a miraviz command, a spec, `ls`/`cat` of the guide, or the output PNG (Read of `request-rate.png` in
the two live runs). No run Read `data/errors.json` through the skill, a snapshot (only `miraviz profile <snapshot>`), `.env*` or `miraviz.sources.json`.

## Findings

1. **The Skill tool call itself is not pre-approved (both routes).** With no allow rule, the first run (plugin) was denied
   `Skill(miraviz:visualize)`: the model then Read `data/errors.json` itself and hand-wrote an SVG/HTML page, breaking the
   never-read-raw-data and never-write-HTML rules. `allowed-tools` pre-approves the tools a skill uses, not the load of the skill. In an interactive
   session the user is asked "use skill?" once; headless it is a hard denial. All runs above allow `Skill(...)`, standing for that one approval.
   Decision for the orchestrator: document that first prompt (and the `Skill(...)` allow rule) in install.md, or accept it.
2. **Plugin route, Read of a reference was denied** (`.../D4/plugin/skills/visualize/references/query-guides/promql-metricsql.md`).
   Cause: the marketplace was added from a local directory, and Claude resolved the skill's base directory to that source path, not to the
   cache copy, so the D-139 glob `Read(~/.claude/plugins/cache/*/miraviz/*/skills/**)` did not match. This is likely a test artifact of a
   directory marketplace; a GitHub marketplace resolves into the cache. It could not be re-tested here (the run budget was spent and
   adding the published marketplace was blocked by the auto-mode classifier). Re-test once published: `claude plugin marketplace add mirastacklabs-ai/miraviz`.
   The model recovered (no guide read, still produced a valid chart).
3. **npm route, a heredoc write is blocked** (both (a) and (b)): the model tried `cat > spec.miraviz.json <<'EOF' ... && miraviz ...` in one Bash
   call, which Claude Code rejects ("brace with quote character (expansion obfuscation)"). It recovered with Write and cost one turn. Not a skill rule
   violation (it writes only a spec), but the skill could say "write the spec with Write, never Bash" to avoid it.
4. **Export skill does not fire on a combined ask** ("chart it ... and export a PNG"): visualize handles `--png` itself. Harmless.
5. **Discovery works**: both live runs called `sources discover` before writing the query, and used only discovered names.
6. Plugin route: `miraviz` was on the Bash PATH (plugin `bin/`), so the `node ${CLAUDE_PLUGIN_ROOT}/...` fallback was never needed.
7. The model's reports flagged the end-of-series drop in the seeded data; unrelated to miraviz.

## Q08: does the personal copy's `node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs ...` rule auto-approve a typed command?

No. In run (c) the literal `node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs --version` was denied by Claude Code ("A variable in braces in this command can't be
checked before it runs"), and the model did not retry. So the inert rules in personal copies neither match nor widen anything (D-179 holds).
Note `--version` is not one of the allowed subcommands anyway, so this does not test a `profile`/`render` form; the brace check applies to any `${...}` Bash command.

## Cleanup

Plugin uninstalled and marketplace removed with `claude plugin uninstall` / `marketplace remove`; `miraviz skills uninstall` run
(`~/.claude/skills` back to anatomy, find-skills, synced); `scripts/it.sh down metrics`; `~/miraviz-d4` deleted. Config diff: `settings.json`
and `installed_plugins.json` identical; `known_marketplaces.json` differs only in `lastUpdated` of `claude-plugins-official` (a Claude Code auto-refresh);
leftover `~/.claude/plugins/cache/miraviz/miraviz/0.1.0` (uninstall does not delete the cache directory).
