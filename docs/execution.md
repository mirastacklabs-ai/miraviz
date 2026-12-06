# EXECUTION.md — miraviz delivery tracker

Living tracker for building [plan.md](plan.md). Update the **Status** and **PR** columns as work moves;
re-baseline ETAs only when the critical path slips.

## How we execute

- **Who builds:** Claude agents only. The main session orchestrates. Opus writes contracts and specs and does
  security-critical review; Sonnet implements; Haiku handles lookups and small docs; `qa-reviewer` reviews every
  task (read-only, P0–P3).
- **Parallelism:** up to **4 implementer lanes** at once, each in its own git worktree. Task A2 freezes the interfaces
  (data model, spec schema, adapter/connector/renderer/transform APIs, error registry) first. After that, the
  metrics, profiles, traces and logs work runs in parallel.
- **Task loop:** implement → tests green → qa-reviewer → fix → merge. A task is ✅ only when its PR is merged with green CI.
- **Docker:** integration tasks (P11, MT7, PR5, TR5, LG5, C1) run **one at a time**, never concurrently.
  Colima has 4 CPU / 6 GB, so P11 splits the compose stack into per-signal profiles
  (`metrics`, `logs`, `traces`, `profiles`) and only one profile runs at a time.
  At most one background waiter per long run, and it must exit on success, failure or job death.
- **Never:** point tests at real or shared endpoints, put secrets in committed files, or publish (npm / marketplace)
  without the user's explicit approval.
- **Blockers:** an agent that hits a blocker reports it to the main session at once and stops.

## Baseline

- Start **Mon 07 Dec 2026**, about 8 active hours a day on working days.
  T+Nh = elapsed active hours from start.
- Hours are agent wall-clock estimates, including the review/fix loop and a 1.5× buffer.
- About 197 agent-hours of work in about 64 elapsed hours. Target finish **Wed 16 Dec 2026**.
- **Critical path:** A1 → A2 → A5 → P7 → P8 → P9 → P10 → integration (one at a time) → C1 → C2/C3 → C5 → C6.
  A slip on these tasks moves the finish date; other tasks have slack.

Status legend: ⬜ todo · 🟡 in progress · 🔍 in review · ✅ done · ⛔ blocked

## Tracker

| ID | Milestone | Task | Model | Hours | Depends on | Start → Done | ETA | Status | PR |
|---|---|---|---|---|---|---|---|---|---|
| A1 | M0 | **User:** decide §14 #2–4 (spec format, default output, licences/fonts) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| A3 | M0 | Monorepo scaffold, tooling, CI, plugin manifests, launcher, CLI skeleton | sonnet | 3 | — | T+0 → 3h | Mon 07 Dec | ✅ | [#1](https://github.com/mirastacklabs-ai/miraviz/pull/1) |
| A6 | M0 | Acceptance: plugin install + `miraviz --version` | sonnet | 0.75 | A3 | T+3 → 3.75h | Mon 07 Dec | ✅ | verified locally |
| A2 | M0 | Interface contracts: data model, full spec schema, adapter/connector/renderer/transform APIs, error registry | opus | 4.5 | A1 | T+0.5 → 5h | Mon 07 Dec | ✅ | [#2](https://github.com/mirastacklabs-ai/miraviz/pull/2) |
| A4 | M0 | schema/v1.json + type generation + spec parse | sonnet | 3 | A2, A3 | T+5 → 8h | Mon 07 Dec | ✅ | [#5](https://github.com/mirastacklabs-ai/miraviz/pull/5) |
| A5 | M0 | Core packages: model types, SvgNode serializer, themes, golden-test harness, shared helpers (contracts Q26), pipeline skeleton | sonnet | 6 | A2, A3 | T+5 → 8h | **Mon 07 Dec** | ✅ | [#3](https://github.com/mirastacklabs-ai/miraviz/pull/3) |
| A5b | M0 | Core test hardening (A5 test-review follow-up, 21 items) | sonnet | 2 | A5 | T+8 → 10h | Tue 08 Dec | ✅ | [#7](https://github.com/mirastacklabs-ai/miraviz/pull/7) |
| MT4 | M1 | render-echarts: line, area, bar, stat | sonnet | 4.5 | A4, A5 | T+8 → 12.5h | Tue 08 Dec | ✅ | [#14](https://github.com/mirastacklabs-ai/miraviz/pull/14) |
| P1 | M1 | HTML shell: template, inliner, CSP, ECharts custom build, synced zoom | sonnet | 6 | A4, A5 | T+8 → 14h | Tue 08 Dec | ✅ | [#13](https://github.com/mirastacklabs-ai/miraviz/pull/13) |
| MT1 | M1 | Metric adapters: Prom matrix, VM export, CSV, OTLP + type inference | sonnet | 4.5 | A5 | T+14 → 18.5h | Wed 09 Dec | ✅ | [#10](https://github.com/mirastacklabs-ai/miraviz/pull/10) |
| MT2 | M1 | Transforms: rate, agg by, histogram_quantile, topk, filter, resample, LTTB | sonnet | 4.5 | A4, A5 | T+29 → 33.5h | Sun 06 Dec | ✅ | [#15](https://github.com/mirastacklabs-ai/miraviz/pull/15) |
| MT3 | M1 | Metric profile summary + `profile` command (≤ 4 KB) | sonnet | 3 | MT1 | T+30.5 → 33.5h | Fri 11 Dec | ✅ | [#16](https://github.com/mirastacklabs-ai/miraviz/pull/16) |
| SK1 | M1 | visualize SKILL.md + spec reference + representation rules | sonnet | 3 | A4 | T+39.5 → 42.5h | Sun 06 Dec | ✅ | [#26](https://github.com/mirastacklabs-ai/miraviz/pull/26) |
| P3 | M2 | `render` command + SVG SSR + multi-panel composition | sonnet | 4.5 | P1, MT4 | T+24.5 → 29h | Sun 06 Dec | ✅ | [#21](https://github.com/mirastacklabs-ai/miraviz/pull/21) |
| P4 | M2 | PNG via resvg-wasm + bundled fonts | sonnet | 3 | P3 | T+36.5 → 39.5h | Sun 06 Dec | ✅ | [#29](https://github.com/mirastacklabs-ai/miraviz/pull/29) |
| P5 | M2 | Determinism hardening + golden tests | sonnet | 3 | P3 | T+38 → 41h | Sun 06 Dec | ⬜ | |
| P2 | M2 | Validator framework + generic rules + did-you-mean | sonnet | 4.5 | A4 | T+39.5 → 44h | Sun 06 Dec | ✅ | [#19](https://github.com/mirastacklabs-ai/miraviz/pull/19) |
| SK3 | M2 | export SKILL.md | haiku | 0.75 | SK1 | T+42.5 → 43.25h | Sun 06 Dec | ⬜ | |
| X1 | M2 | CLI `init`, `examples`, `serve <file.html>` + example bundling (contracts Q26) | sonnet | 4.5 | MT3, P3 | T+44 → 48.5h | Sun 06 Dec | ⬜ | |
| MT5 | M2 | Metric semantic rules (counter, histogram, series, units, warnings) + fixtures | sonnet | 3 | P2, MT3 | T+44 → 47h | Sun 06 Dec | ✅ | [#25](https://github.com/mirastacklabs-ai/miraviz/pull/25) |
| P11 | M3 | Docker compose: all backends, seeded synthetic data | sonnet | 4.5 | A3 | T+3 → 7.5h | Mon 07 Dec | ✅ | [#4](https://github.com/mirastacklabs-ai/miraviz/pull/4) |
| P6 | M3 | Sources config + schema, env/.env.local, `sources list/test` | sonnet | 3 | A4 | T+8 → 11h | Tue 08 Dec | ✅ | [#12](https://github.com/mirastacklabs-ai/miraviz/pull/12) |
| P7 | M3 | Connector framework: HTTP, auth, limits, timeouts, F_* + recorded fixtures | sonnet | 4.5 | A5 | T+8 → 12.5h | Tue 08 Dec | ✅ | [#6](https://github.com/mirastacklabs-ai/miraviz/pull/6) |
| P8 | M3 | Snapshot format + `fetch` + gitignore warning | sonnet | 3 | P6, P7 | T+12.5 → 15.5h | Tue 08 Dec | ✅ | [#17](https://github.com/mirastacklabs-ai/miraviz/pull/17) |
| P9 | M3 | Live server: loopback, token, Host check, panel API, caps + security tests | opus | 7.5 | P8, P1 | T+15.5 → 23h | Sun 06 Dec | ✅ | [#22](https://github.com/mirastacklabs-ai/miraviz/pull/22) |
| P10 | M3 | Live page: time picker, zoom-to-query, refresh, source dropdown, save snapshot | sonnet | 7.5 | P9 | T+23 → 30.5h | Sun 06 Dec | 🔍 | [#32](https://github.com/mirastacklabs-ai/miraviz/pull/32) |
| MT6 | M3 | `prometheus` connector (VM/Thanos/Mimir, step, time injection) | sonnet | 3 | P7 | T+33.5 → 36.5h | Fri 11 Dec | ✅ | [#18](https://github.com/mirastacklabs-ai/miraviz/pull/18) |
| MT7 | M3 | Metrics integration (Prometheus, VM) + E2E file→HTML and live | sonnet | 3 | MT6, P11, P3, P10, MT2, MT3 | T+44 → 47h | **Sun 06 Dec** | ⬜ | |
| PR1 | M4 | Profile adapters: pprof, collapsed, speedscope, .cpuprofile | sonnet | 6 | A5 | T+11 → 17h | Wed 09 Dec | ✅ | [#9](https://github.com/mirastacklabs-ai/miraviz/pull/9) |
| PR3 | M4 | render-flame: SVG + interactive HTML + diff | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Sun 06 Dec | ✅ | [#24](https://github.com/mirastacklabs-ai/miraviz/pull/24) |
| PR4 | M4 | `pyroscope` + `pprof-http` connectors | sonnet | 4.5 | P7 | T+29 → 33.5h | Sun 06 Dec | 🔍 | [#34](https://github.com/mirastacklabs-ai/miraviz/pull/34) |
| PR2 | M4 | Profile summary + self/total/diff transforms | sonnet | 3 | PR1 | T+33.5 → 36.5h | Sun 06 Dec | ✅ | [#30](https://github.com/mirastacklabs-ai/miraviz/pull/30) |
| PR5 | M4 | Profiles integration + E2E | sonnet | 3 | PR2–4, P11, P10 | T+41 → 44h | **Sun 06 Dec** | ⬜ | |
| D7 | M5 | **User:** decide §14 #7 (VictoriaTraces API) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| TR1 | M5 | Trace adapters: OTLP, Jaeger, Zipkin | sonnet | 4.5 | A5 | T+18.5 → 23h | Wed 09 Dec | ✅ | [#11](https://github.com/mirastacklabs-ai/miraviz/pull/11) |
| TR3 | M5 | render-trace: waterfall + trace list | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Sun 06 Dec | ✅ | [#23](https://github.com/mirastacklabs-ai/miraviz/pull/23) |
| TR4 | M5 | Connectors: jaeger (legacy + api_v3, D-16; +VictoriaTraces), tempo, zipkin | sonnet | 7.5 | P7, D7 | T+29 → 33.5h | Sun 06 Dec | ✅ | [#28](https://github.com/mirastacklabs-ai/miraviz/pull/28) |
| TR2 | M5 | Trace profile summary | sonnet | 1.5 | TR1 | T+36.5 → 38h | Sun 06 Dec | ✅ | [#33](https://github.com/mirastacklabs-ai/miraviz/pull/33) |
| TR5 | M5 | Traces integration + perf (1k spans < 1 s) | sonnet | 3 | TR2–4, P11, P10 | T+47 → 50h | **Sun 06 Dec** | ⬜ | |
| D8 | M6 | **User:** decide §14 #8 (ES/OpenSearch versions) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| LG1 | M6 | Log adapters: Loki, ES/OS, NDJSON/VictoriaLogs, OTLP | sonnet | 4.5 | A5 | T+12.5 → 17h | Wed 09 Dec | ✅ | [#8](https://github.com/mirastacklabs-ai/miraviz/pull/8) |
| LG3 | M6 | Volume-by-level chart + virtualized log table | sonnet | 6 | P1, MT4 | T+23 → 29h | Sun 06 Dec | ✅ | [#27](https://github.com/mirastacklabs-ai/miraviz/pull/27) |
| LG4 | M6 | Connectors: loki, elasticsearch, victorialogs | sonnet | 4.5 | P7, D8 | T+24.5 → 29h | Sun 06 Dec | ✅ | [#20](https://github.com/mirastacklabs-ai/miraviz/pull/20) |
| LG2 | M6 | Log summary + count_over_time, group_by_level | sonnet | 3 | LG1 | T+33.5 → 36.5h | Sun 06 Dec | 🔍 | [#31](https://github.com/mirastacklabs-ai/miraviz/pull/31) |
| LG5 | M6 | Logs integration + perf (100k lines < 3 MB) | sonnet | 3 | LG2–4, P11, P10 | T+38 → 41h | **Sun 06 Dec** | ⬜ | |
| M7a | M7 | Heatmap, histogram, boxplot, dual axis, scatter + bucketize | sonnet | 4.5 | MT4 | T+33.5 → 38h | Sun 06 Dec | ⬜ | |
| M7b | M7 | Multi-panel layouts + dark theme | sonnet | 3 | P3 | T+36.5 → 39.5h | Sun 06 Dec | 🟡 | |
| SK2 | M7 | Signal + query guides (4 signals, 7 query languages) | sonnet | 4.5 | SK1 | T+42.5 → 47h | Sun 06 Dec | 🟡 | |
| C1 | M7 | Gallery (≥ 10 examples) + Playwright browser tests | sonnet | 4.5 | MT7, PR5, TR5, LG5, P4, P5, M7a, M7b | T+50 → 54.5h | **Sun 06 Dec** | ⬜ | |
| C4 | M8 | Docs site | sonnet | 4.5 | SK2, MT7 | T+47 → 51.5h | Sun 06 Dec | ⬜ | |
| C3 | M8 | Whole-repo security + logic review (qa-reviewer) and fixes | opus | 4.5 | C1 | T+54.5 → 59h | Mon 07 Dec | ⬜ | |
| C2 | M8 | Skill eval: 20 prompts, first/second-try validity | sonnet | 4.5 | C1, SK2, SK3, MT5 | T+54.5 → 59h | Mon 07 Dec | ⬜ | |
| C5 | M8 | Release: npm provenance, notices, marketplace, plugin/CLI version sync + CI check (**user approves publish**) | sonnet | 3 | C2, C3, C4 | T+59 → 62h | Mon 07 Dec | ⬜ | |
| C6 | M8 | Fresh-machine install test (< 2 min / < 5 min) | sonnet | 1.5 | C5 | T+62 → 63.5h | **Mon 07 Dec** | ⬜ | |

Bold ETA = milestone complete. Milestone acceptance criteria are in [plan.md §13](plan.md#13-milestones-each--prs-with-green-ci-acceptance-criteria-in-bold).

## Milestone summary

| Milestone | Scope | Done by | Status |
|---|---|---|---|
| M0 | Scaffold, contracts, schema | Mon 07 Dec | ⬜ |
| M1 | Metrics from files → HTML | Mon 14 Dec | ⬜ |
| M2 | Validator, SVG, PNG | Mon 14 Dec | ⬜ |
| M3 | Live foundation (Prometheus) | Mon 14 Dec | ⬜ |
| M4 | Profiles | Mon 14 Dec | ⬜ |
| M5 | Traces | Tue 15 Dec | ⬜ |
| M6 | Logs | Mon 14 Dec | ⬜ |
| M7 | Charts, layouts, gallery | Tue 15 Dec | ⬜ |
| M8 | Docs, eval, release | Wed 16 Dec | ⬜ |

## Session handoff (2026-12-06, orchestrator session 2 → 3)

**Merged this session:** A4 (#5), P7 (#6), A5b (#7), MT1 (#10), P6 (#12), LG1 (#8), PR1 (#9), TR1 (#11; all 15 non-snapshot adapters now registered). Earlier: A1–A3, A5, A6,
D7, D8, P11. Decisions D-01..D-30 in `DECISIONS.md` (D-23..D-30 are orchestrator decisions for later user review).

**Rule change (user, 2026-12-06, this project only):** the orchestrator decides contract gaps itself and logs each in
DECISIONS.md as "(orchestrator)". Ask the user only about scope, weaker security, plan §14, publishing, force-push.
**No force-push and no rebase of pushed branches**; agents update with `git merge origin/main` and push normally.

**State at handoff: nothing is running.** All session-2 agents finished. Each PR below has green CI on its own head.

| Task | PR | State | Next step |
|---|---|---|---|
| **P8** (critical path) | #17 | done: @miraviz/snapshot (§7), `miraviz-snapshot` adapter at slot 1 + parseFile branch, pipeline `fetch` + CLI `fetch`, gitignore warning; 111 tests | 1. `gh pr update-branch 17` and confirm CI: it was built before TR1 merged; the merge is textually clean, but the `framework.test.ts` registry-order assertion may need the 3 trace adapters. 2. qa-reviewer (opus, security: secrets in snapshots, write-target realpath, its 9 PR-body choices, incl. the interim `core/src/pipeline/fetch-reference.ts` that P2 must replace with `runRules`, core serialising spans itself, and the snapshot head-detection fallback). 3. Fix, then merge. Unblocks P9 (with P1). |
| **MT2** | #15 | done: all 19 §3.7 ops + applyTransforms/shapeOf/LTTB, 76 tests | qa-reviewer (check its choices: rate Δt≤0 skipped, histogram_quantile Prometheus semantics, count_over_time zero-fill, bucketize bounds, diff ordering, downsample null segments) → fix → merge |
| **MT3** | #16 | done: metric summarize (shared ≤ 4 KB reduction ladder in `packages/profile/src/caps.ts` for LG2/TR2/PR2), pipeline.profile, CLI `profile`; ~55 tests | qa-reviewer (≤ 4096-byte guarantee, sanitizeText, its 8 choices incl. the 4095-byte budget and a new core `profileFile` export) → fix → merge. After P8 merges, replace the placeholder CLI snapshot test. |

Several of these PRs hand-edited `pnpm-lock.yaml` importers and touch shared files (cli helpers, pipeline stubs,
`pipeline.test.ts`). Merge them one at a time, running `gh pr update-branch` and re-checking CI before each.

**Open PRs waiting for a fix lane (reviews done, no P0/P1):**
- **P1 (#13, HTML shell)** — fix before merge. Most important (P2):
  - Q01: CI never verifies the committed generated files. `pnpm test` rebuilds them first, so add
    `git diff --exit-code -- packages/render-echarts/src/bundle/echarts-bundle.generated.ts packages/html/src/generated/`
    in ci.yml after the tests (or stop regenerating in test).
  - Q02: the build-time `</script`/`<!--` check and the DOM-safety test must loop over every widget script
    (table/flame/waterfall), `ECHARTS_BUNDLE_JS` and both bootstraps.

  P3s:
  - Validate `config.columns` ∈ 1..4 before writing it into `style`.
  - Throw E_INTERNAL when `input.mode` ≠ `config.mode`, or when a live page carries non-empty data.
  - live.ts: validate the payload's id/shape; add a per-panel request counter so stale responses are dropped.
  - Clear stale notices in `showState`; wrap all of `renderPanel` in try; show an error when a JSON block fails to parse.
  - Amend contracts §5.8 for D-28 and D-29.
- **MT4 (#14, render-echarts)** — merge after P1 (lockfile `packages/render-echarts` entry conflicts). Fix first:
  - P2s:
    - Isolated points (null on both sides) are invisible: show symbols for them.
    - x-axis label precision should come from the data span (s < 5 min, min < 2 d, else day).
    - Stat tiles need fit logic for many series and long names, with a many-series golden.
    - Add an SVG test for an all-null stat.
    - D-30: a missing non-level colour label is named `(none)`.
  - P3s:
    - Reuse core's naming-label logic (D-17 consistent colours).
    - Handle `<style>` explicitly in the class rewrite, with a test.
    - Use `echarts/core` with explicit `use([...])` in ssr.ts.
    - Same-unit fixtures; real name assertions.
    - Hostile unit and hostile bar-chart cases.
    - Align stacked bars by timestamp.

**Next tasks to launch (≤ 4 lanes, critical path first):**
1. P1 fix → merge, then MT4 fix → merge.
2. P8 review → fix → merge → **P9** (opus; live server; needs P8 + P1) → P10.
3. Unblocked now: P2 (validator; reuse A4 helpers), SK1, MT6 (prometheus connector), LG4, TR4, PR4, LG2, PR2, TR2 (after TR1), P3 (after P1 + MT4).
4. Re-baseline ETAs: tasks run 10–30 agent-min vs hour estimates; M0 code is done, verify M0 acceptance (plan §13) and mark the milestone.

**Orchestration lessons (session 2):**
- Merge order for PRs touching one registry/list file: merge one, then `git merge origin/main` on the next (the
  `framework.test.ts` order list and "unregistered format" test need updating each time; use `miraviz-snapshot`
  until P8 lands, then a fake id).
- `gh pr update-branch <n>` merges main into a PR branch without force (use when a green PR is just behind main).
- Verify CI on the PR head SHA (`gh run list --branch <b> --limit 1 --json headSha,conclusion`) before merging.
- qa-reviewer briefs: keep them scoped (the A4 reviewer ran out of budget; a second narrow review finished the job).
- Tracker edits: the scratchpad helper is gone with the session; edit status cells by splitting rows on " | " (cells 9–10).
- Containers named `golang:*` and random-named `node:22-bookworm` ones often belong to other projects or lanes; never stop them.

## Handoff notes (cross-task)

Things a task must pick up from earlier work. Repeat the relevant lines in each brief.

- **P2:** reuse A4's did-you-mean and pointer-sort helpers in `packages/core/src/spec/` (move them to shared code if
  needed); don't write a second copy.
- **P2, MT5:** `parseSpec` (A4) already covers the 256 KiB spec cap (`E_FILE_TOO_LARGE`) and the filter-regex checks
  (`E_SCHEMA`), so don't duplicate them in rules.
- **P8:** owns the `miraviz-snapshot` adapter (§5.1.1 row 1) in `packages/adapters/src/formats/`; MT1 leaves that slot out.
- **TR1:** adapters go in `packages/adapters/src/formats/<format-id>.ts`, registered in MT1's `src/registry.ts` in §5.1.1 order.
- **TR1 (user-decided, implemented in #11):** D-21: otlp-traces adapter + §5.1.1 row 7 accept `{"result":{resourceSpans}}` (Jaeger /api/v3, also NDJSON of such objects) and Tempo v2 `{"trace":{…}}`. D-22: Jaeger/Zipkin hex ids ≤ 32/16 chars kept lowercase, unpadded; OTLP keeps the literal base64 rule. Add both to DECISIONS.md + contracts §5.1.1/§5.1.2.
- **Git:** agents never force-push or rebase a pushed branch (needs user approval each time); update with `git merge origin/main`.
- **For user review (orchestrator decisions):** D-23..D-30 in DECISIONS.md. The user may overturn any of them.
- **CLI follow-up (X1/P3):** `--help` / unknown-command output with `--json` is not the §9 failure envelope (cli.ts); fix when touching the CLI shell.
- **PR3, TR3, LG3 (D-28):** widgets get the full PanelData (payload in `data.widget`) and must NOT render notices (the shell does). Each chart/widget task adds its hostile-label golden fixture (§5.8). Widget scripts must pass the `</script`/`<!--` build check.
- **P8, docs:** snapshot path is `.miraviz/snapshots/<spec path minus .miraviz.json>/<dataId>.json` (contracts §7).
- **LG3, LG5:** snapshot log table caps at 10k rows and 500-char messages; LG5 asserts the 100k-line fixture gives HTML < 3 MB.
- **TR4 (D-16):** the `jaeger` connector supports `/api/v3` (current Jaeger, OTLP JSON → OTLP adapter) and the legacy API
  (VictoriaTraces, Jaeger ≤ 2.15). Amend contracts §5.2.3 in the TR4 PR. P11 pins Jaeger 2.15.1; TR4 adds a current Jaeger
  (2.23) service to the `traces` profile. D-07 confirmed by P11 smoke: VictoriaTraces search + trace-by-id OK.
- **MT7, PR5, TR5, LG5, C1:** use `scripts/it.sh up|seed|endpoints|down <profile>`; evaluate queries at the seed anchor
  (`evalTime()` in `tests/integration/seed/common.mjs`), not "now"; run tests in a container (`--network host`).

## Change log

| Date | Change |
|---|---|
| 2026-12-06 | Baseline: parallel agent execution, 4 lanes, target finish Wed 16 Dec 2026. |
| 2026-12-06 | A1, D7, D8 done: all plan §14 decisions resolved (see DECISIONS.md). Orchestrator merges task PRs. |
| 2026-12-06 | Session 1 ends: P11 merged (#4); A4 (#5), P7 (#6), A5b (#7) open with green CI, awaiting review + merge. |
| 2026-12-06 | Re-baseline (session 3): tasks run ~45–60 min end-to-end per lane (build, review, fix, merge) vs hour estimates. Open-task ETAs moved to Sun 06 – Mon 07 Dec; projected finish Mon 07 Dec (C5 still needs user publish approval). Docker integration tasks stay one at a time. |
| 2026-12-06 | Contracts review: D-11..D-15 decided; A5 +3h (shared helpers, pipeline skeleton); new task X1; A4 added as a dependency of MT2, MT4, P1, PR3, TR3. Finish date unchanged: tasks so far run well under estimate. |
| 2026-12-06 | A5b merged (#7). Session 2: MT1, PR1, LG1, TR1 adapters in review; A4 (#5), P7 (#6) merged. |
| 2026-12-06 | User relaxed the project's deviation rule: the orchestrator decides contract gaps, logs them in DECISIONS.md as "(orchestrator)" and lists them in the handoff; the user is asked only about scope, security posture, plan §14, publishing and force-push. |
| 2026-12-06 | Session 2 ends: A4, P7, A5b, MT1, P6, LG1, PR1 merged; P1 (#13), MT4 (#14) reviewed awaiting fixes; TR1 (#11) merged; P8 (#17), MT2 (#15), MT3 (#16) done, awaiting review. |
