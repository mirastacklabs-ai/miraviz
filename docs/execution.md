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
| MT4 | M1 | render-echarts: line, area, bar, stat | sonnet | 4.5 | A4, A5 | T+8 → 12.5h | Tue 08 Dec | 🔍 | [#14](https://github.com/mirastacklabs-ai/miraviz/pull/14) |
| P1 | M1 | HTML shell: template, inliner, CSP, ECharts custom build, synced zoom | sonnet | 6 | A4, A5 | T+8 → 14h | Tue 08 Dec | 🔍 | [#13](https://github.com/mirastacklabs-ai/miraviz/pull/13) |
| MT1 | M1 | Metric adapters: Prom matrix, VM export, CSV, OTLP + type inference | sonnet | 4.5 | A5 | T+14 → 18.5h | Wed 09 Dec | ✅ | [#10](https://github.com/mirastacklabs-ai/miraviz/pull/10) |
| MT2 | M1 | Transforms: rate, agg by, histogram_quantile, topk, filter, resample, LTTB | sonnet | 4.5 | A4, A5 | T+29 → 33.5h | Fri 11 Dec | 🟡 | |
| MT3 | M1 | Metric profile summary + `profile` command (≤ 4 KB) | sonnet | 3 | MT1 | T+30.5 → 33.5h | Fri 11 Dec | 🟡 | |
| SK1 | M1 | visualize SKILL.md + spec reference + representation rules | sonnet | 3 | A4 | T+39.5 → 42.5h | **Mon 14 Dec** | ⬜ | |
| P3 | M2 | `render` command + SVG SSR + multi-panel composition | sonnet | 4.5 | P1, MT4 | T+24.5 → 29h | Thu 10 Dec | ⬜ | |
| P4 | M2 | PNG via resvg-wasm + bundled fonts | sonnet | 3 | P3 | T+36.5 → 39.5h | Fri 11 Dec | ⬜ | |
| P5 | M2 | Determinism hardening + golden tests | sonnet | 3 | P3 | T+38 → 41h | Mon 14 Dec | ⬜ | |
| P2 | M2 | Validator framework + generic rules + did-you-mean | sonnet | 4.5 | A4 | T+39.5 → 44h | Mon 14 Dec | ⬜ | |
| SK3 | M2 | export SKILL.md | haiku | 0.75 | SK1 | T+42.5 → 43.25h | Mon 14 Dec | ⬜ | |
| X1 | M2 | CLI `init`, `examples`, `serve <file.html>` + example bundling (contracts Q26) | sonnet | 4.5 | MT3, P3 | T+44 → 48.5h | Mon 14 Dec | ⬜ | |
| MT5 | M2 | Metric semantic rules (counter, histogram, series, units, warnings) + fixtures | sonnet | 3 | P2, MT3 | T+44 → 47h | **Mon 14 Dec** | ⬜ | |
| P11 | M3 | Docker compose: all backends, seeded synthetic data | sonnet | 4.5 | A3 | T+3 → 7.5h | Mon 07 Dec | ✅ | [#4](https://github.com/mirastacklabs-ai/miraviz/pull/4) |
| P6 | M3 | Sources config + schema, env/.env.local, `sources list/test` | sonnet | 3 | A4 | T+8 → 11h | Tue 08 Dec | ✅ | [#12](https://github.com/mirastacklabs-ai/miraviz/pull/12) |
| P7 | M3 | Connector framework: HTTP, auth, limits, timeouts, F_* + recorded fixtures | sonnet | 4.5 | A5 | T+8 → 12.5h | Tue 08 Dec | ✅ | [#6](https://github.com/mirastacklabs-ai/miraviz/pull/6) |
| P8 | M3 | Snapshot format + `fetch` + gitignore warning | sonnet | 3 | P6, P7 | T+12.5 → 15.5h | Tue 08 Dec | 🟡 | |
| P9 | M3 | Live server: loopback, token, Host check, panel API, caps + security tests | opus | 7.5 | P8, P1 | T+15.5 → 23h | Wed 09 Dec | ⬜ | |
| P10 | M3 | Live page: time picker, zoom-to-query, refresh, source dropdown, save snapshot | sonnet | 7.5 | P9 | T+23 → 30.5h | Thu 10 Dec | ⬜ | |
| MT6 | M3 | `prometheus` connector (VM/Thanos/Mimir, step, time injection) | sonnet | 3 | P7 | T+33.5 → 36.5h | Fri 11 Dec | ⬜ | |
| MT7 | M3 | Metrics integration (Prometheus, VM) + E2E file→HTML and live | sonnet | 3 | MT6, P11, P3, P10, MT2, MT3 | T+44 → 47h | **Mon 14 Dec** | ⬜ | |
| PR1 | M4 | Profile adapters: pprof, collapsed, speedscope, .cpuprofile | sonnet | 6 | A5 | T+11 → 17h | Wed 09 Dec | ✅ | [#9](https://github.com/mirastacklabs-ai/miraviz/pull/9) |
| PR3 | M4 | render-flame: SVG + interactive HTML + diff | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Thu 10 Dec | ⬜ | |
| PR4 | M4 | `pyroscope` + `pprof-http` connectors | sonnet | 4.5 | P7 | T+29 → 33.5h | Fri 11 Dec | ⬜ | |
| PR2 | M4 | Profile summary + self/total/diff transforms | sonnet | 3 | PR1 | T+33.5 → 36.5h | Fri 11 Dec | ⬜ | |
| PR5 | M4 | Profiles integration + E2E | sonnet | 3 | PR2–4, P11, P10 | T+41 → 44h | **Mon 14 Dec** | ⬜ | |
| D7 | M5 | **User:** decide §14 #7 (VictoriaTraces API) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| TR1 | M5 | Trace adapters: OTLP, Jaeger, Zipkin | sonnet | 4.5 | A5 | T+18.5 → 23h | Wed 09 Dec | 🔍 | [#11](https://github.com/mirastacklabs-ai/miraviz/pull/11) |
| TR3 | M5 | render-trace: waterfall + trace list | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Thu 10 Dec | ⬜ | |
| TR4 | M5 | Connectors: jaeger (legacy + api_v3, D-16; +VictoriaTraces), tempo, zipkin | sonnet | 7.5 | P7, D7 | T+29 → 33.5h | Fri 11 Dec | ⬜ | |
| TR2 | M5 | Trace profile summary | sonnet | 1.5 | TR1 | T+36.5 → 38h | Fri 11 Dec | ⬜ | |
| TR5 | M5 | Traces integration + perf (1k spans < 1 s) | sonnet | 3 | TR2–4, P11, P10 | T+47 → 50h | **Tue 15 Dec** | ⬜ | |
| D8 | M6 | **User:** decide §14 #8 (ES/OpenSearch versions) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| LG1 | M6 | Log adapters: Loki, ES/OS, NDJSON/VictoriaLogs, OTLP | sonnet | 4.5 | A5 | T+12.5 → 17h | Wed 09 Dec | ✅ | [#8](https://github.com/mirastacklabs-ai/miraviz/pull/8) |
| LG3 | M6 | Volume-by-level chart + virtualized log table | sonnet | 6 | P1, MT4 | T+23 → 29h | Thu 10 Dec | ⬜ | |
| LG4 | M6 | Connectors: loki, elasticsearch, victorialogs | sonnet | 4.5 | P7, D8 | T+24.5 → 29h | Thu 10 Dec | ⬜ | |
| LG2 | M6 | Log summary + count_over_time, group_by_level | sonnet | 3 | LG1 | T+33.5 → 36.5h | Fri 11 Dec | ⬜ | |
| LG5 | M6 | Logs integration + perf (100k lines < 3 MB) | sonnet | 3 | LG2–4, P11, P10 | T+38 → 41h | **Mon 14 Dec** | ⬜ | |
| M7a | M7 | Heatmap, histogram, boxplot, dual axis, scatter + bucketize | sonnet | 4.5 | MT4 | T+33.5 → 38h | Fri 11 Dec | ⬜ | |
| M7b | M7 | Multi-panel layouts + dark theme | sonnet | 3 | P3 | T+36.5 → 39.5h | Fri 11 Dec | ⬜ | |
| SK2 | M7 | Signal + query guides (4 signals, 7 query languages) | sonnet | 4.5 | SK1 | T+42.5 → 47h | Mon 14 Dec | ⬜ | |
| C1 | M7 | Gallery (≥ 10 examples) + Playwright browser tests | sonnet | 4.5 | MT7, PR5, TR5, LG5, P4, P5, M7a, M7b | T+50 → 54.5h | **Tue 15 Dec** | ⬜ | |
| C4 | M8 | Docs site | sonnet | 4.5 | SK2, MT7 | T+47 → 51.5h | Tue 15 Dec | ⬜ | |
| C3 | M8 | Whole-repo security + logic review (qa-reviewer) and fixes | opus | 4.5 | C1 | T+54.5 → 59h | Wed 16 Dec | ⬜ | |
| C2 | M8 | Skill eval: 20 prompts, first/second-try validity | sonnet | 4.5 | C1, SK2, SK3, MT5 | T+54.5 → 59h | Wed 16 Dec | ⬜ | |
| C5 | M8 | Release: npm provenance, notices, marketplace, plugin/CLI version sync + CI check (**user approves publish**) | sonnet | 3 | C2, C3, C4 | T+59 → 62h | Wed 16 Dec | ⬜ | |
| C6 | M8 | Fresh-machine install test (< 2 min / < 5 min) | sonnet | 1.5 | C5 | T+62 → 63.5h | **Wed 16 Dec** | ⬜ | |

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

## Session handoff (2026-12-06, orchestrator session 1 → 2)

**Done:** A1, A2 (#2, contracts frozen), A3 (#1), A5 (#3), A6, D7, D8, P11 (#4: all 5 profiles incl. logs-compat pass;
`it.sh endpoints`, `evalTime()`, Tempo search window 24h). Decisions D-01..D-16 in `DECISIONS.md`.

**Open PRs at handoff.** All agents finished and pushed; nothing is running. Each PR has green CI and awaits review + merge.

| Task | Branch | State at handoff | Next step for the orchestrator |
|---|---|---|---|
| **A4** | `task/A4-schema` (PR #5, CI green) | Done by the agent: 556 tests; generated types match A5's hand-written ones exactly; 256 KiB cap + filter-regex checks added. It added a one-line import-graph exception so core can import `schema/v1.json` (accepted; alternatively copy the schema into core at build time) | qa-reviewer → fix P0/P1 → merge. A4 unblocks P1, MT4, MT2, P2, P6, SK1. |
| **P7** | `task/P7-connectors` (PR #6, CI green) | Done by the agent: 85 new tests; API = `createConnectorRuntime`, `createSharedHttp().client(source)`, fixture harness in `packages/connectors/test/harness/`; register connectors in `src/registry.ts`. Its 8 interpretation choices are in the PR report, incl. (7) pprof-http needs a per-request timeout the contract lacks (PR4 must resolve) and (2) a size-refusal regex MT6/LG4 must confirm | qa-reviewer (security: scrubbing, redirects, gzip bomb, path injection) → fix P0/P1 → merge. Unblocks P8 (with P6), MT6, PR4, TR4, LG4. |
| **A5b** | `task/A5b-core-tests` (PR #7, CI green) | Done by the agent: 437 tests; fixed 4 source bugs the tests exposed (`formatValue` carries at 59.96 s and 1024 B, `seriesNames` partial-label rule, `protoWrite` ≥ 2^64 now throws); golden update refused only on hosted CI (dev.sh sets `CI=true`). Open contract mismatch: §5.9 says `style` containing `url(` throws, code allows local `url(#id)` | Check the 4 source fixes against contracts → merge **after A4**, then rebase: A5b moved the import-graph rules to `tests/support/graph.ts`, so re-add A4's `schema/v1.json` exception there. Decide the §5.9 `style url(` mismatch (contract wins unless amended). |

**Merge order:** A4 (#5) → P7 (#6) → A5b (#7, rebase after A4). All three have green CI; each still needs its review step.

**On resume:**
1. Check `gh pr list`, `git worktree list`, `docker ps` (only the `miraviz-it` project is ours) and `pgrep -fl "docker pull|it.sh"` for stray waiters.
2. A branch without a PR means its agent died: dispatch a fresh agent to finish from that branch.
3. Then launch the next tasks, at most 4 lanes, critical path first:
   - P6 → P8 → P9 → P10 (needs A4 and P7);
   - after A4: P1, MT4, P2, SK1;
   - needing only A5: MT1, PR1, TR1, LG1;
   - after P7: MT6, PR4, TR4, LG4.
4. Re-baseline ETAs after M1 merges: tasks so far took 10–30 agent-minutes against hour-level estimates.

**Orchestration lessons:**
- Tracker status edits: split the row on `" | "` and set cells 9–10. Never edit by character offset (it merged rows once).
- Colima shares only `$HOME`, so worktrees and bind mounts must sit under the repo (`.claude/worktrees/`), never the scratchpad.
- Other projects' containers share the Docker host. Never stop or prune them.
- Agents have reported CI "pass" from stale runs. Confirm the latest run with `gh pr checks <n> --watch --fail-fast`.
- qa-reviewer has a turn limit. Keep review briefs scoped; if it stops, ask it to deliver the report.
- Session scratchpad files (review notes, helpers) don't survive the session. Put review findings into the agent message itself.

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
| 2026-12-06 | Contracts review: D-11..D-15 decided; A5 +3h (shared helpers, pipeline skeleton); new task X1; A4 added as a dependency of MT2, MT4, P1, PR3, TR3. Finish date unchanged: tasks so far run well under estimate. |
| 2026-12-06 | A5b merged (#7). Session 2: MT1, PR1, LG1, TR1 adapters in review; A4 (#5), P7 (#6) merged. |
| 2026-12-06 | User relaxed the project's deviation rule: the orchestrator decides contract gaps, logs them in DECISIONS.md as "(orchestrator)" and lists them in the handoff; the user is asked only about scope, security posture, plan §14, publishing and force-push. |
