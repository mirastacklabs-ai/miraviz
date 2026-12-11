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
| P5 | M2 | Determinism hardening + golden tests | sonnet | 3 | P3 | T+38 → 41h | Sun 06 Dec | ✅ | [#36](https://github.com/mirastacklabs-ai/miraviz/pull/36) |
| P2 | M2 | Validator framework + generic rules + did-you-mean | sonnet | 4.5 | A4 | T+39.5 → 44h | Sun 06 Dec | ✅ | [#19](https://github.com/mirastacklabs-ai/miraviz/pull/19) |
| SK3 | M2 | export SKILL.md | haiku | 0.75 | SK1 | T+42.5 → 43.25h | Sun 06 Dec | ✅ | [#39](https://github.com/mirastacklabs-ai/miraviz/pull/39) |
| X1 | M2 | CLI `init`, `examples`, `serve <file.html>` + example bundling (contracts Q26) | sonnet | 4.5 | MT3, P3 | T+44 → 48.5h | Sun 06 Dec | ✅ | [#37](https://github.com/mirastacklabs-ai/miraviz/pull/37) |
| MT5 | M2 | Metric semantic rules (counter, histogram, series, units, warnings) + fixtures | sonnet | 3 | P2, MT3 | T+44 → 47h | Sun 06 Dec | ✅ | [#25](https://github.com/mirastacklabs-ai/miraviz/pull/25) |
| M2a | M2 | Enforce a failing-fixture test per error code (M2 acceptance gap found in verification) | sonnet | 1.5 | P2, P5 | — | Sun 06 Dec | ✅ | [#43](https://github.com/mirastacklabs-ai/miraviz/pull/43) |
| P11 | M3 | Docker compose: all backends, seeded synthetic data | sonnet | 4.5 | A3 | T+3 → 7.5h | Mon 07 Dec | ✅ | [#4](https://github.com/mirastacklabs-ai/miraviz/pull/4) |
| P6 | M3 | Sources config + schema, env/.env.local, `sources list/test` | sonnet | 3 | A4 | T+8 → 11h | Tue 08 Dec | ✅ | [#12](https://github.com/mirastacklabs-ai/miraviz/pull/12) |
| P7 | M3 | Connector framework: HTTP, auth, limits, timeouts, F_* + recorded fixtures | sonnet | 4.5 | A5 | T+8 → 12.5h | Tue 08 Dec | ✅ | [#6](https://github.com/mirastacklabs-ai/miraviz/pull/6) |
| P8 | M3 | Snapshot format + `fetch` + gitignore warning | sonnet | 3 | P6, P7 | T+12.5 → 15.5h | Tue 08 Dec | ✅ | [#17](https://github.com/mirastacklabs-ai/miraviz/pull/17) |
| P9 | M3 | Live server: loopback, token, Host check, panel API, caps + security tests | opus | 7.5 | P8, P1 | T+15.5 → 23h | Sun 06 Dec | ✅ | [#22](https://github.com/mirastacklabs-ai/miraviz/pull/22) |
| P10 | M3 | Live page: time picker, zoom-to-query, refresh, source dropdown, save snapshot | sonnet | 7.5 | P9 | T+23 → 30.5h | Sun 06 Dec | ✅ | [#32](https://github.com/mirastacklabs-ai/miraviz/pull/32) |
| MT6 | M3 | `prometheus` connector (VM/Thanos/Mimir, step, time injection) | sonnet | 3 | P7 | T+33.5 → 36.5h | Fri 11 Dec | ✅ | [#18](https://github.com/mirastacklabs-ai/miraviz/pull/18) |
| MT7 | M3 | Metrics integration (Prometheus, VM) + E2E file→HTML and live | sonnet | 3 | MT6, P11, P3, P10, MT2, MT3 | T+44 → 47h | **Sun 06 Dec** | ✅ | [#40](https://github.com/mirastacklabs-ai/miraviz/pull/40) |
| PR1 | M4 | Profile adapters: pprof, collapsed, speedscope, .cpuprofile | sonnet | 6 | A5 | T+11 → 17h | Wed 09 Dec | ✅ | [#9](https://github.com/mirastacklabs-ai/miraviz/pull/9) |
| PR3 | M4 | render-flame: SVG + interactive HTML + diff | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Sun 06 Dec | ✅ | [#24](https://github.com/mirastacklabs-ai/miraviz/pull/24) |
| PR4 | M4 | `pyroscope` + `pprof-http` connectors | sonnet | 4.5 | P7 | T+29 → 33.5h | Sun 06 Dec | ✅ | [#34](https://github.com/mirastacklabs-ai/miraviz/pull/34) |
| PR2 | M4 | Profile summary + self/total/diff transforms | sonnet | 3 | PR1 | T+33.5 → 36.5h | Sun 06 Dec | ✅ | [#30](https://github.com/mirastacklabs-ai/miraviz/pull/30) |
| PR5 | M4 | Profiles integration + E2E | sonnet | 3 | PR2–4, P11, P10 | T+41 → 44h | **Mon 07 Dec** | ✅ | [#46](https://github.com/mirastacklabs-ai/miraviz/pull/46) |
| D7 | M5 | **User:** decide §14 #7 (VictoriaTraces API) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| TR1 | M5 | Trace adapters: OTLP, Jaeger, Zipkin | sonnet | 4.5 | A5 | T+18.5 → 23h | Wed 09 Dec | ✅ | [#11](https://github.com/mirastacklabs-ai/miraviz/pull/11) |
| TR3 | M5 | render-trace: waterfall + trace list | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Sun 06 Dec | ✅ | [#23](https://github.com/mirastacklabs-ai/miraviz/pull/23) |
| TR4 | M5 | Connectors: jaeger (legacy + api_v3, D-16; +VictoriaTraces), tempo, zipkin | sonnet | 7.5 | P7, D7 | T+29 → 33.5h | Sun 06 Dec | ✅ | [#28](https://github.com/mirastacklabs-ai/miraviz/pull/28) |
| TR2 | M5 | Trace profile summary | sonnet | 1.5 | TR1 | T+36.5 → 38h | Sun 06 Dec | ✅ | [#33](https://github.com/mirastacklabs-ai/miraviz/pull/33) |
| TR5 | M5 | Traces integration + perf (1k spans < 1 s) | sonnet | 3 | TR2–4, P11, P10 | T+47 → 50h | **Sun 06 Dec** | ✅ | [#45](https://github.com/mirastacklabs-ai/miraviz/pull/45) |
| D8 | M6 | **User:** decide §14 #8 (ES/OpenSearch versions) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| LG1 | M6 | Log adapters: Loki, ES/OS, NDJSON/VictoriaLogs, OTLP | sonnet | 4.5 | A5 | T+12.5 → 17h | Wed 09 Dec | ✅ | [#8](https://github.com/mirastacklabs-ai/miraviz/pull/8) |
| LG3 | M6 | Volume-by-level chart + virtualized log table | sonnet | 6 | P1, MT4 | T+23 → 29h | Sun 06 Dec | ✅ | [#27](https://github.com/mirastacklabs-ai/miraviz/pull/27) |
| LG4 | M6 | Connectors: loki, elasticsearch, victorialogs | sonnet | 4.5 | P7, D8 | T+24.5 → 29h | Sun 06 Dec | ✅ | [#20](https://github.com/mirastacklabs-ai/miraviz/pull/20) |
| LG2 | M6 | Log summary + count_over_time, group_by_level | sonnet | 3 | LG1 | T+33.5 → 36.5h | Sun 06 Dec | ✅ | [#31](https://github.com/mirastacklabs-ai/miraviz/pull/31) |
| LG5 | M6 | Logs integration + perf (100k lines < 3 MB) | sonnet | 3 | LG2–4, P11, P10 | T+38 → 41h | **Sun 06 Dec** | ✅ | [#44](https://github.com/mirastacklabs-ai/miraviz/pull/44) |
| M7a | M7 | Heatmap, histogram, boxplot, dual axis, scatter + bucketize | sonnet | 4.5 | MT4 | T+33.5 → 38h | Sun 06 Dec | ✅ | [#41](https://github.com/mirastacklabs-ai/miraviz/pull/41) |
| M7b | M7 | Multi-panel layouts + dark theme | sonnet | 3 | P3 | T+36.5 → 39.5h | Sun 06 Dec | ✅ | [#35](https://github.com/mirastacklabs-ai/miraviz/pull/35) |
| M7c | M7 | render-echarts: area-stacked, bar-horizontal, bar-grouped, bar-stacked, gauge (contract charts no task covered; found by C1) | sonnet | 2 | MT4, M7a | — | Mon 07 Dec | ✅ | [#48](https://github.com/mirastacklabs-ai/miraviz/pull/48) |
| SK2 | M7 | Signal + query guides (4 signals, 7 query languages) | sonnet | 4.5 | SK1 | T+42.5 → 47h | Sun 06 Dec | ✅ | [#38](https://github.com/mirastacklabs-ai/miraviz/pull/38) |
| C1 | M7 | Gallery (≥ 10 examples) + Playwright browser tests | sonnet | 4.5 | MT7, PR5, TR5, LG5, P4, P5, M7a, M7b | T+50 → 54.5h | **Mon 07 Dec** | ✅ | [#47](https://github.com/mirastacklabs-ai/miraviz/pull/47) |
| C4 | M8 | Docs site | sonnet | 4.5 | SK2, MT7 | T+47 → 51.5h | Sun 06 Dec | ✅ | [#42](https://github.com/mirastacklabs-ai/miraviz/pull/42) |
| C3 | M8 | Whole-repo security + logic review (qa-reviewer) and fixes | opus | 4.5 | C1 | T+54.5 → 59h | Tue 08 Dec | ✅ | 7-pass review, all P0/P1 fixed; fix PRs C3d [#49](https://github.com/mirastacklabs-ai/miraviz/pull/49), C3a [#50](https://github.com/mirastacklabs-ai/miraviz/pull/50), C3c [#52](https://github.com/mirastacklabs-ai/miraviz/pull/52), C3b [#53](https://github.com/mirastacklabs-ai/miraviz/pull/53) (integration on 913b0bf: metrics 20, logs 36, logs-compat 18, traces 62, profiles 14, all pass) |
| C3e | M8 | CSP adds `base-uri 'none'; form-action 'none'` (D-158, user) | sonnet | 1 | C3 | — | Tue 08 Dec | ✅ | [#54](https://github.com/mirastacklabs-ai/miraviz/pull/54): goldens differ only by the CSP string |
| C2 | M8 | Skill eval: 20 prompts, first/second-try validity | sonnet | 4.5 | C1, M7c, SK2, SK3, MT5 | T+54.5 → 59h | Tue 08 Dec | ✅ | [#51](https://github.com/mirastacklabs-ai/miraviz/pull/51): 20 cases (13 file, 7 live); valid on try 1 100%, within 2 tries 100%, pass 95% (19/20; l01 queue panel drawn as ranking, expected single value); evals/skill/report.md |
| C5 | M8 | Release: npm provenance, notices, marketplace, plugin/CLI version sync + CI check (**user approves publish**) | sonnet | 3 | C2, C3, C4 | T+59 → 62h | Tue 08 Dec | ✅ | prep [#55](https://github.com/mirastacklabs-ai/miraviz/pull/55), scoped name [#57](https://github.com/mirastacklabs-ai/miraviz/pull/57), release [#56](https://github.com/mirastacklabs-ai/miraviz/pull/56); `@mirastacklabs/miraviz@0.1.0` on npm with provenance (verified attestation), release run 48005813014 (build/publish/wiki green), wiki 11 pages, marketplace bundle on main |
| C6 | M8 | Fresh-machine install test (< 2 min / < 5 min) | sonnet | 1.5 | C5 | T+62 → 63.5h | **Tue 08 Dec** | ✅ | [#58](https://github.com/mirastacklabs-ai/miraviz/pull/58): fresh `node:22-bookworm`, published 0.1.0: file route ~2 s (< 2 min), live route ~4 s scripted (< 5 min), plugin marketplace install without login, offline render; docs/install-test.md |
| D1 | M9 | Heatmap joins the synced-zoom group (D-167) | sonnet | 1 | — | — | Tue 08 Dec | ✅ | [#59](https://github.com/mirastacklabs-ai/miraviz/pull/59) |
| D2 | M9 | `miraviz sources discover <source>`: bounded names only, all connectors; skill uses it (D-168) | opus | 4 | — | — | Wed 09 Dec | ✅ | [#61](https://github.com/mirastacklabs-ai/miraviz/pull/61), [#62](https://github.com/mirastacklabs-ai/miraviz/pull/62) |
| D3 | M9 | npm `postinstall` installs the skills into Claude Code; skills work from plugin and npm routes (D-168) | opus | 2.5 | — | — | Wed 09 Dec | ✅ | [#60](https://github.com/mirastacklabs-ai/miraviz/pull/60) |
| D4 | M9 | Day-0 skill test: headless `claude -p`, file + live case, both install routes (D-168) | sonnet | 1.5 | D1, D2, D3 | — | Wed 09 Dec | ✅ | [#63](https://github.com/mirastacklabs-ai/miraviz/pull/63), [#64](https://github.com/mirastacklabs-ai/miraviz/pull/64) |
| D5 | M9 | Release 0.2.0 (**user approves publish**) | sonnet | 1 | D4 | — | Wed 09 Dec | ✅ | [#65](https://github.com/mirastacklabs-ai/miraviz/pull/65), [#66](https://github.com/mirastacklabs-ai/miraviz/pull/66); npm 0.2.0 |
| E1 | M10 | Tag `v0.1.0` on the 0.1.0 release commit `14574ec` (D-183) | haiku | 0.1 | — | — | Wed 09 Dec | ✅ | tag `v0.1.0` |
| E2 | M10 | Profile snapshots store each distinct stack once; old snapshots still load (D-183) | opus | 3 | — | — | Wed 09 Dec | ✅ | [#68](https://github.com/mirastacklabs-ai/miraviz/pull/68) |
| E3 | M10 | speedscope: stream the sample arrays so inputs past ~16M frame refs are read; all D-115/D-130 bounds kept (D-183) | opus | 3 | — | — | Wed 09 Dec | ✅ | [#67](https://github.com/mirastacklabs-ai/miraviz/pull/67) |
| E4 | M10 | Release 0.3.0 (**user approves publish**) | sonnet | 1 | E2, E3 | — | Thu 10 Dec | ✅ | [#69](https://github.com/mirastacklabs-ai/miraviz/pull/69); npm 0.3.0; tag `v0.3.0` |
| F1 | M11 | Page honesty: heatmap averaging notice (D-90), "…" on cut log/trace text (D-66/D-75), `count_over_time` fill-cap notice (D-39) (D-187) | sonnet | 3 | — | — | Thu 10 Dec | ✅ | [#70](https://github.com/mirastacklabs-ai/miraviz/pull/70) |
| F2 | M11 | Inputs and hints: Zipkin span without timestamp skipped + flagged (D-24), exact `sources discover` names (D-172), no `W_LOG_SCALE` for values ≤ 0 (D-73), upgrade hint for a newer snapshot as a `file` entry (D-187) | sonnet | 2.5 | — | — | Thu 10 Dec | ✅ | [#71](https://github.com/mirastacklabs-ai/miraviz/pull/71) |
| F3 | M11 | DECISIONS.md housekeeping: D-74 marked amended by D-139, D-70 duplicate sentence, D-71/D-72 table columns, D-31/D-38 stale stub notes (no decision changes) | opus | 0.3 | — | — | Thu 10 Dec | ✅ | main (no PR, docs only) |
| F4 | M11 | Release 0.4.0 (**user approves publish**) | sonnet | 1 | F1, F2 | — | Fri 11 Dec | ✅ | [#72](https://github.com/mirastacklabs-ai/miraviz/pull/72); npm 0.4.0; tag `v0.4.0` |

Bold ETA = milestone complete. Milestone acceptance criteria are in [plan.md §13](plan.md#13-milestones-each--prs-with-green-ci-acceptance-criteria-in-bold).

## Milestone summary

| Milestone | Scope | Done by | Status |
|---|---|---|---|
| M0 | Scaffold, contracts, schema | Mon 07 Dec | ✅ (verified 06 Dec: `miraviz --version` from plugin bin, `claude plugin validate` passes) |
| M1 | Metrics from files → HTML | Mon 14 Dec | ✅ (verified 07 Dec: C2 eval prompt → spec → valid 20/20 on try 1 → HTML; eval-produced f08 page (3 time panels) in Playwright: no console errors, no network, strict CSP, wheel zoom synced across panels; goldens 06 Dec) |
| M2 | Validator, SVG, PNG | Mon 14 Dec | ✅ (verified 06 Dec: 43/43 codes with a failing-fixture test, tests/error-codes.test.ts; SVG byte-identical, tests/determinism.test.ts) |
| M3 | Live foundation (Prometheus) | Mon 14 Dec | ✅ (verified 06 Dec by MT7 #40 integration run, 20/20: fetch→render vs Prometheus+VM, range re-query, 401/403/400) |
| M4 | Profiles | Mon 14 Dec | ✅ (verified 07 Dec by PR5 #46 on the real stack: pprof from the Go app + Pyroscope fetch→render 6/6; live Pyroscope range change re-renders the flame graph, live 7/7) |
| M5 | Traces | Tue 15 Dec | ✅ (verified 07 Dec by TR5 #45: 1k spans → HTML in ~0.2 s, 172,928 B; Jaeger 2.15.1 / 2.23 / VictoriaTraces byte-identical HTML+SVG on the real stack, 62/62) |
| M6 | Logs | Mon 14 Dec | ✅ (100k lines → 1.30 MiB HTML, newest 10k + notice, live truncation: LG5 #44; "table scrolls smoothly" verified 07 Dec by C1 #47 in Playwright: 60 steps, ≤ 66 rows in DOM of 10 000, last row reached, no long task > 200 ms) |
| M7 | Charts, layouts, gallery | Tue 15 Dec | ✅ (verified 07 Dec: gallery of 14 examples (10 file, 4 snapshot-from-live) generated by CI + Playwright, C1 #47; all contract chart types render, M7c #48) |
| M8 | Docs, eval, release | Wed 16 Dec | ✅ (verified 08 Dec: `@mirastacklabs/miraviz@0.1.0` on npm with verified provenance, wiki 11 pages, marketplace bundle on main; C6 #58 fresh install: first file chart ~2 s, first live chart ~4 s scripted incl. source setup; skill eval C2 #51) |
| M9 | Day-0 skills (D-167, D-168) | Wed 09 Dec | ✅ (verified 2026-12-09: every skill present and usable right after npm or marketplace install, incl. live discovery; verified headless) |
| M10 | Follow-ups (D-183): 0.1.0 tag, profile snapshot dedup, large speedscope | Thu 10 Dec | ✅ (verified 2026-12-10: npm `latest` 0.3.0 with verified signature + attestation; clean-container install → `--version` 0.3.0, skills installed 0.3.0; `--network none` render of `error-rate` (716,065 B HTML, same as 0.2.0) and of the v1-snapshot `pyroscope-cpu` example; `claude plugin validate .` passes) |
| M11 | Decision-review fixes (D-187) | Fri 11 Dec | ✅ (verified 2026-12-11: npm `latest` 0.4.0 with verified signature + attestation; clean-container install → `--version` 0.4.0, skills installed 0.4.0; `--network none` render of `error-rate` and `pyroscope-cpu`; `claude plugin validate .` passes; wiki updated) |

## Session handoff (2026-12-11, orchestrator session 7: M11 complete)

**State:** every task and every milestone M0–M11 is ✅. 0.4.0 is released and verified: `@mirastacklabs/miraviz@0.4.0` is npm
`latest` with provenance, the wiki is updated, the marketplace bundle is on main, tags `v0.1.0`..`v0.4.0` exist and
`v0.2.0`..`v0.4.0` have GitHub releases. All orchestrator decisions through D-189 were reviewed by the user (D-167, D-187, D-191).
Workspace clean: no worktrees, no open PRs, no containers.

**Release setup:** `release` environment (main only, user is required reviewer for both the `publish` and `wiki` jobs);
npm trusted publisher (stage-only, 2FA, tokens disallowed; missing one gives `ENEEDAUTH`, D-182); publish job on Node 24 +
npm 12.2.2 (D-181). Steps: docs/release.md.

**Open for the user (no blocker):**
- No decisions await review: the user reviewed every orchestrator decision through D-189 (D-167, D-187, D-191).
- Accepted by the user (D-191), not to be scheduled: E3 costs (D-185 review Q03, Q04, Q06); visible confusables in
  `sources discover` names. Still noted: C2 l01 "current queue depth" ranking (case kept strict); Q08
  cpuprofile id hashing (D-180 keeps it); PRs that change bundled code must rebuild and re-commit `plugin/bin` +
  `plugin/examples` (D-162, CI `check-generated`).

## Handoff notes (cross-task)

Things a task must pick up from earlier work. Repeat the relevant lines in each brief.

- **C3 (from M7c visual check):** time-axis `bar` charts (and `bar-stacked`) label only the first x tick (pre-existing in `bar` goldens).
- **C3 (from C1 #47):** (a) `log-volume` over a LogQL metric snapshot read as a `file` entry fails `E_SIGNAL_CHART_MISMATCH` (D-50 checks only source entries' connector); (b) `metricType` on a snapshot `file` entry is ignored, the snapshot's recorded type wins; (c) the `browser` CI job runs Node 26 (Playwright image), `ci` stays Node 22.
- **C3 (from PR5 final review):** Q08: cpuprofile `Map`s keyed by attacker-chosen node ids (V8 number hashing is unseeded); benchmark, and if slow renumber ids by first-seen order. Q07 (flame `omitted` sums two units, documented upper bound) needs no change.
- **C3 (from PR5):** fetched profile snapshots write every stack in full (shared stacks not deduplicated on disk); size is bounded by the frame budget but could shrink.
- **C3 (from PR5 review):** core `streamJsonArray` reads each array element with no size limit; one huge `.cpuprofile` node
  (e.g. a giant `children` list) can still hit V8 string/array limits in the core parser. Bound it (per-element byte cap → E_PARSE).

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
| 2026-12-11 | Docs-only update (user asked: no release): troubleshooting + error reference explain snapshot format compatibility between versions (#73). Wiki synced by hand from main 35eb865 with `scripts/wiki-sync.sh --build` + the release job's mirror step (wiki commit b465ca4); no npm publish. |
| 2026-12-11 | User reviewed D-188 and D-189 (D-191): all kept; E3 accepted costs and discover confusables stay accepted. No decisions await review. |
| 2026-12-11 | F4 ✅, M11 ✅. User approved the deployments and the staged 0.4.0; npm `latest` 0.4.0. Post-release checks passed (see M11 row); skills unchanged since 0.3.0, so the marketplace skill test still holds. Tag `v0.4.0` on 6b970fb + GitHub release (latest). |
| 2026-12-11 | M11: F1 (#70), F2 (#71), F3 merged; F4 version PR #72 merged. User approved the 0.4.0 publish (D-190). Main CI green on 6b970fb; release run 48696107625: build ✅, publish waiting for the `release` environment approval. **Resume:** user approves publish + wiki deployments and the staged npm version (2FA); then post-release checks, `v0.4.0` tag + GitHub release, F4 and M11 ✅. |
| 2026-12-10 | User reviewed every outstanding orchestrator decision (D-187): all kept except 7 fixes, now milestone M11 (F1 page honesty, F2 inputs and hints, F3 DECISIONS.md housekeeping, F4 release 0.4.0). ETA Fri 11 Dec (publish needs user approval). |
| 2026-12-10 | E4 ✅, M10 ✅. User approved the staged 0.3.0 and the wiki deployment; npm `latest` 0.3.0. Post-release checks passed (see M10 row). Skills unchanged since 0.2.0 (only version strings), so the 0.2.0 marketplace skill test (no permission denial) still holds; not re-run. Tag `v0.3.0` on d1072cf + GitHub release (latest). |
| 2026-12-10 | 0.3.0 **staged** on npm (run 48320660347: build ✅, publish ✅; npm status *Validating*); wiki job waits for the `release` environment approval. **Resume:** user approves the staged version (2FA) and the wiki deployment; then docs/release.md step 8–9 checks, `v0.3.0` tag + GitHub release, E4 and M10 ✅. |
| 2026-12-09 | User approved the 0.3.0 publish (D-186). Main CI green on d1072cf; release run 48320660347: build ✅, publish waiting for the `release` environment approval. |
| 2026-12-09 | E3 merged (#67, D-185) after merging E2 into it (173 files, 3769 tests; CI green). Review fixes: pass 2 checks the member key, typed cap-error marker, `parseFile` read-ahead (measured: pprof 0.74→0.82 s, CSV 2.22→2.29 s, NDJSON 1.44→1.39 s, noise ±15%). E4 (release 0.3.0) started; publishing waits for user approval. |
| 2026-12-09 | E2 merged (#68, D-184): profile snapshots are format v2 (names + stacks tables, hard read bounds, duplicates rejected); v1 snapshots load byte-identically (gallery 14/14 identical); profiles integration 18/18. Review: no P0/P1; Q01–Q04 fixed. Open P3: the `parseFile` path (parse.ts) still gives the old suggestion for a snapshot version error (E2 Q03 fixed only `readSnapshot`). E3 (#67) review: no P0/P1; Q01, Q02, Q05, Q07, Q08 fixed (Q03, Q04, Q06 accepted); now merging main. |
| 2026-12-09 | User approved the follow-ups (D-183): new milestone M10. E1 `v0.1.0` tag pushed (on `14574ec`, no GitHub release). E2 and E3 started (Opus plans, Sonnet implements); E4 release 0.3.0 after them, ETA Thu 10 Dec. |
| 2026-12-06 | Baseline: parallel agent execution, 4 lanes, target finish Wed 16 Dec 2026. |
| 2026-12-06 | A1, D7, D8 done: all plan §14 decisions resolved (see DECISIONS.md). Orchestrator merges task PRs. |
| 2026-12-06 | Session 1 ends: P11 merged (#4); A4 (#5), P7 (#6), A5b (#7) open with green CI, awaiting review + merge. |
| 2026-12-06 | Re-baseline (session 3): tasks run ~45–60 min end-to-end per lane (build, review, fix, merge) vs hour estimates. Open-task ETAs moved to Sun 06 – Mon 07 Dec; projected finish Mon 07 Dec (C5 still needs user publish approval). Docker integration tasks stay one at a time. |
| 2026-12-06 | Contracts review: D-11..D-15 decided; A5 +3h (shared helpers, pipeline skeleton); new task X1; A4 added as a dependency of MT2, MT4, P1, PR3, TR3. Finish date unchanged: tasks so far run well under estimate. |
| 2026-12-06 | A5b merged (#7). Session 2: MT1, PR1, LG1, TR1 adapters in review; A4 (#5), P7 (#6) merged. |
| 2026-12-06 | User relaxed the project's deviation rule: the orchestrator decides contract gaps, logs them in DECISIONS.md as "(orchestrator)" and lists them in the handoff; the user is asked only about scope, security posture, plan §14, publishing and force-push. |
| 2026-12-06 | Session 2 ends: A4, P7, A5b, MT1, P6, LG1, PR1 merged; P1 (#13), MT4 (#14) reviewed awaiting fixes; TR1 (#11) merged; P8 (#17), MT2 (#15), MT3 (#16) done, awaiting review. |
| 2026-12-07 | Session 6: M7c merged (#48), M7 ✅. C3 review done in 7 Opus passes (P1s only in parsers: fixed in C3a #50). C3 fixes split in 4 lanes (C3a parsers, C3b connectors/sources, C3c render, C3d CLI/validator). User decisions (C3): visualize skill Read scoped (plan §12); `headersEnv` for secret headers; secrets only from `.env.local` or `MIRAVIZ_*` env, no auth over plain http except loopback (plan §5.4). C2 started (dataset + harness; fresh evaluator agents write the specs). |
| 2026-12-07 | Session 6: C1 merged (#47), M6 ✅. C3 started (4 parallel Opus area reviews). M7c in fix round (2 P1). |
| 2026-12-09 | Tracker audit: 62/62 tasks and M0–M9 ✅; every C3 carry-over closed (D-129, D-134..D-136, D-148; Q08 kept, D-180). Gap found: D-23..D-114 orchestrator decisions left the handoff in sessions 4/6 with no user review recorded; restored to the open list. |
| 2026-12-09 | User asked for the `v0.2.0` tag and GitHub release: annotated tag on `60d5975` (the commit release run 48053912104 published to npm), release "miraviz 0.2.0" marked latest (no tag or release existed for 0.1.0). |
| 2026-12-09 | M9 ✅. 0.2.0 post-release checks: clean `node:22-bookworm` `npm install -g @mirastacklabs/miraviz@0.2.0` → `--version` 0.2.0, postinstall put `miraviz-visualize`/`miraviz-export` (with references) in `~/.claude/skills`, `skills status` installed; `npm audit signatures`: verified signature + attestation; `--network none` render of `error-rate` → HTML 716 KB + PNG 66 KB. D-139 re-test (D-180 (4)) on the published marketplace: `claude -p` with `Skill(miraviz:visualize)` read `~/.claude/plugins/cache/miraviz/miraviz/0.2.0/skills/visualize/references/query-guides/promql-metricsql.md` with **no permission denial**. Test plugin, marketplace and cache removed; user config restored. |
| 2026-12-08 | User approved the staged 0.2.0: npm `latest` = 0.2.0 with provenance attestations. **Resume:** docs/release.md step 8–9 checks (clean-container `npm install -g` incl. `~/.claude/skills/miraviz-*`, offline render, marketplace D-139 re-test per D-180), then D5 and M9 ✅. |
| 2026-12-08 | Session 6 paused (user travelling). 0.2.0 **staged** on npm (stage id `9416e9b1-d27f-4b0c-9791-ec4633343e65`, run 48053912104 attempt 2: build, publish, wiki ✅; wiki updated). Root cause of the earlier ENEEDAUTH: trusted publisher not configured, now added by the user (D-182). npm status at pause: *Validating*; `latest` is still 0.1.0. **Resume:** user approves the staged version with 2FA at npmjs.com/settings/mirastacklabs/staged-packages; then docs/release.md step 8–9 checks (npm view, provenance, clean-container `npm install -g` incl. `~/.claude/skills/miraviz-*`, offline render, marketplace D-139 re-test per D-180), mark D5 and M9 ✅. User review pending: D-169, D-171..D-182. |
| 2026-12-08 | 0.2.0 release: publish job failed twice with `ENEEDAUTH` on the token-free OIDC stage (runs 48053912104, 48055893362); nothing published. **Dead end:** npm 11.19.1 → 12.2.2 on Node 24 (D-181, #66, matches mirafleet) did not fix it. Next suspect: the npm trusted-publisher settings for `@mirastacklabs/miraviz` (user-only). |
| 2026-12-08 | Session 6 paused (Mac battery): D1–D4 ✅ (#59–#64). D5 release PR #65 (0.2.0) merged; **user approved the 0.2.0 publish**; release workflow NOT yet triggered. Resume: confirm main CI green on 21bd824, `gh workflow run release.yml --ref main`, user approves the `release` environment and the staged npm version (2FA), then docs/release.md step 8–9 checks incl. the D-139 marketplace re-test (D-180). User review pending: D-169, D-171..D-180. |
| 2026-12-08 | Session 6: wiki refreshed with the C6 doc fixes (approved). User reviewed D-115..D-164 (D-167) and asked for day-0 skills (D-168): new milestone M9, tasks D1–D5, ETA Wed 09 Dec. |
| 2026-12-08 | Session 6: C6 merged (#58), M8 ✅. All tasks and milestones done; release setup hardened by the user (trusted publisher stage-only, tokens disallowed, first-publish token removed). |
| 2026-12-08 | Session 6: 0.1.0 released (D-165/D-166: `@mirastacklabs/miraviz`, staged publish approved by the user with 2FA; wiki published; marketplace bundle on main). C5 ✅, C6 started. |
| 2026-12-08 | Session 6: C3e #54 and C5 prep #55 merged (nothing published). Remaining: C5 publish (user approval + setup), C6. |
| 2026-12-08 | Session 6: user decisions D-157 (release: prepare then ask; npm trusted publishing; docs on GitHub Wiki) and D-158 (CSP base-uri/form-action, new task C3e). C5 prep and C3e started. |
| 2026-12-07 | Session 6: C3b #53 merged after an Opus security review round and full integration (150/150); C3 ✅. Next: C5 (user publish approval), C6. |
| 2026-12-07 | Session 6: C3d #49, C3a #50, C3c #52 and C2 #51 merged; M1 ✅ (eval + browser zoom sync on an eval page). C3b #53 in its review fix round. Finish date unchanged (Tue 08 Dec; C5 needs user publish approval). |
| 2026-12-07 | Session 6: C1 in review (#47, 14 examples, 20 browser tests). Added task M7c: 5 contract charts (area-stacked, bar-horizontal/grouped/stacked, gauge) validate but render `E_INTERNAL`; no task covered them. C2 now also depends on M7c. Finish date unchanged (Tue 08 Dec). |
| 2026-12-07 | Session 6: PR5 merged (#46) after a final Opus bounds review (P1 fixed: merge-hash probe cap; StackIndex overflow trie); M4 ✅. Re-baseline: C1 Mon 07 Dec; C2, C3, C5, C6 Tue 08 Dec (projected finish Tue 08 Dec, C5 still needs user publish approval). |
| 2026-12-07 | Session 5 ends (context limit): TR5 merged (M5 ✅); PR5 fixes landed (38bdb78, CI green, integration 14/14); final bounds re-review pending. Remaining: PR5, C1, C2, C3, C5, C6. |
| 2026-12-06 | Session 4 paused by the user: 12 task merges + M2a; TR5 and PR5 in flight; remaining C1, C2, C3, C5, C6. |
| 2026-12-06 | Session 4: M0 verified ✅. M2 verification found no enforced per-code failing-fixture test; added task M2a. M1 acceptance's "prompt →" step is verified by C2. |
| 2026-12-06 | Session 3 paused (Mac offline) at ~10:50 IST: 21 merges this session; projected M8 ~6 h of work after resume (integration tasks serial). |
