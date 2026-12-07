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
| PR5 | M4 | Profiles integration + E2E | sonnet | 3 | PR2–4, P11, P10 | T+41 → 44h | **Sun 06 Dec** | 🔍 | [#46](https://github.com/mirastacklabs-ai/miraviz/pull/46) |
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
| SK2 | M7 | Signal + query guides (4 signals, 7 query languages) | sonnet | 4.5 | SK1 | T+42.5 → 47h | Sun 06 Dec | ✅ | [#38](https://github.com/mirastacklabs-ai/miraviz/pull/38) |
| C1 | M7 | Gallery (≥ 10 examples) + Playwright browser tests | sonnet | 4.5 | MT7, PR5, TR5, LG5, P4, P5, M7a, M7b | T+50 → 54.5h | **Sun 06 Dec** | ⬜ | |
| C4 | M8 | Docs site | sonnet | 4.5 | SK2, MT7 | T+47 → 51.5h | Sun 06 Dec | ✅ | [#42](https://github.com/mirastacklabs-ai/miraviz/pull/42) |
| C3 | M8 | Whole-repo security + logic review (qa-reviewer) and fixes | opus | 4.5 | C1 | T+54.5 → 59h | Mon 07 Dec | ⬜ | |
| C2 | M8 | Skill eval: 20 prompts, first/second-try validity | sonnet | 4.5 | C1, SK2, SK3, MT5 | T+54.5 → 59h | Mon 07 Dec | ⬜ | |
| C5 | M8 | Release: npm provenance, notices, marketplace, plugin/CLI version sync + CI check (**user approves publish**) | sonnet | 3 | C2, C3, C4 | T+59 → 62h | Mon 07 Dec | ⬜ | |
| C6 | M8 | Fresh-machine install test (< 2 min / < 5 min) | sonnet | 1.5 | C5 | T+62 → 63.5h | **Mon 07 Dec** | ⬜ | |

Bold ETA = milestone complete. Milestone acceptance criteria are in [plan.md §13](plan.md#13-milestones-each--prs-with-green-ci-acceptance-criteria-in-bold).

## Milestone summary

| Milestone | Scope | Done by | Status |
|---|---|---|---|
| M0 | Scaffold, contracts, schema | Mon 07 Dec | ✅ (verified 06 Dec: `miraviz --version` from plugin bin, `claude plugin validate` passes) |
| M1 | Metrics from files → HTML | Mon 14 Dec | 🟡 (06 Dec: spec → valid → offline HTML with synced zoom + goldens verified; "prompt →" step pending C2) |
| M2 | Validator, SVG, PNG | Mon 14 Dec | ✅ (verified 06 Dec: 43/43 codes with a failing-fixture test, tests/error-codes.test.ts; SVG byte-identical, tests/determinism.test.ts) |
| M3 | Live foundation (Prometheus) | Mon 14 Dec | ✅ (verified 06 Dec by MT7 #40 integration run, 20/20: fetch→render vs Prometheus+VM, range re-query, 401/403/400) |
| M4 | Profiles | Mon 14 Dec | ⬜ |
| M5 | Traces | Tue 15 Dec | ✅ (verified 07 Dec by TR5 #45: 1k spans → HTML in ~0.2 s, 172,928 B; Jaeger 2.15.1 / 2.23 / VictoriaTraces byte-identical HTML+SVG on the real stack, 62/62) |
| M6 | Logs | Mon 14 Dec | 🟡 (06 Dec: 100k lines → 1.30 MiB HTML, table newest 10k + notice, live truncation verified by LG5 #44; "scrolls smoothly" pending C1) |
| M7 | Charts, layouts, gallery | Tue 15 Dec | ⬜ |
| M8 | Docs, eval, release | Wed 16 Dec | ⬜ |

## Session handoff (2026-12-06, orchestrator session 4 → 5, paused by the user)

**Resume:** start a new session with "Resume the miraviz build from docs/execution.md → Session handoff".
State at pause: main clean, nothing running, no worktrees, no containers, no compose stack. Open PR #45 (TR5);
pushed branch `task/PR5-profiles-integration` (no PR yet).

**Merged this session (14):** P10 #32, LG2 #31, M7b #35, X1 #37, SK2 #38, P5 #36, MT7 #40, SK3 #39, M7a #41,
C4 #42, M2a #43 (new task), LG5 #44. DECISIONS on main: up to D-111 (D-100..D-102, D-108, D-109 unused).
Reserved on open branches: **D-112..D-114 (TR5)**, **D-115..D-117 (PR5)**. Next free id: **D-118**.

| Task | Branch / PR | State | Next step |
|---|---|---|---|
| **TR5** | #45, head 44bf98e | Integration 61/61 on the real stack (before the fix). Then the Jaeger-legacy adapter was normalised so Jaeger and VictoriaTraces give identical models (D-114 rewritten: OTLP writes `span.kind`/`otel.scope.*` attrs; legacy reads `otel.status_code`; waterfall shows `ok` as `unset`). Unit equivalence test green; `same-trace.it.ts` asserting byte-identical HTML/SVG **not yet run on the stack**. CI not re-run after 44bf98e. Review was started and stopped (no findings yet). | Re-run `scripts/it.sh up/seed/test/down traces` → fix → push → CI. qa-reviewer (focus: legacy fallback on 400 must not mask 401/403; v3 404 → empty only for "No traces found"; attr precedence) → fix P0/P1 → merge. |
| **PR5** | `task/PR5-profiles-integration`, head 77f6ebb, no PR | Integration 13/13 on the real stack (pprof-http heap + cpu from Go, Pyroscope fetch/render, empty match, live range change, capture-again, no secrets). SelectMergeProfile fields 1–4 verified on Pyroscope 2.5.1. Deep stacks keep the root-most 100 000 frames and flag `maxStackDepth` (pprof and .cpuprofile). Empty Pyroscope match (6-byte profile) → empty dataset. Connect 408→F_TIMEOUT, 429→F_LIMIT. | Write D-115..D-117 + contracts §5.2.3 and the limits list (new `maxStackDepth` limit name), full gate, open PR `PR5: Profiles integration + E2E`, CI, qa-reviewer, fix, merge. |

**Then:** C1 (gallery ≥ 10 examples + Playwright; also covers M6 "table scrolls smoothly"), then C2 (also covers M1
"prompt →"), C3, C5 (**user publish approval**), C6.

**Milestones:** M0 ✅, M2 ✅, M3 ✅ (verified with command output). M1, M6 🟡 (remaining parts named in the summary).
M4 / M5 close with PR5 / TR5 (M5: the byte-identical Jaeger/VT run is the open item).

**For user review (orchestrator decisions, logged in DECISIONS.md):** D-88..D-99, D-103..D-107, D-110..D-111 this
session. Notable: D-94 (determinism lint rule; `html/src/browser/**` exempt), D-103 (TOCTOU on serve/init/examples
accepted: local attacker only), D-107 (docs site = plain Markdown in `docs/site/`; hosting deferred to C5 with your
approval), D-112..D-114 (TR5, pending merge). No open user question except C5 publish approval.

**Orchestration lessons (session 4):**
- Agents' `gh pr checks --watch` often says "no checks" right after a push; wait for the run to register and re-watch.
  CI also does not run while a PR conflicts with main (almost always DECISIONS.md row order).
- After every merge, check `git log origin/main --not origin/<branch>`; if main moved in code that overlaps
  (e.g. lint rules vs render code, harness vs integration tests), merge main and re-run CI before merging.
- Pinned determinism hashes (P5) catch real renderer changes: M7a found the SVG renderer never registered
  ScatterChart (trace-list scatter drew no points in SVG/PNG) — fixed in #41.
- Docker integration tasks: let the next one do its non-Docker work in parallel and gate the stack by SendMessage
  ("ready for Docker" → "go").
- Review the acceptance wording yourself: an agent may redefine a criterion in a DECISIONS row (TR5's first D-114).

## Handoff notes (cross-task)

Things a task must pick up from earlier work. Repeat the relevant lines in each brief.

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
| 2026-12-06 | Baseline: parallel agent execution, 4 lanes, target finish Wed 16 Dec 2026. |
| 2026-12-06 | A1, D7, D8 done: all plan §14 decisions resolved (see DECISIONS.md). Orchestrator merges task PRs. |
| 2026-12-06 | Session 1 ends: P11 merged (#4); A4 (#5), P7 (#6), A5b (#7) open with green CI, awaiting review + merge. |
| 2026-12-06 | Re-baseline (session 3): tasks run ~45–60 min end-to-end per lane (build, review, fix, merge) vs hour estimates. Open-task ETAs moved to Sun 06 – Mon 07 Dec; projected finish Mon 07 Dec (C5 still needs user publish approval). Docker integration tasks stay one at a time. |
| 2026-12-06 | Contracts review: D-11..D-15 decided; A5 +3h (shared helpers, pipeline skeleton); new task X1; A4 added as a dependency of MT2, MT4, P1, PR3, TR3. Finish date unchanged: tasks so far run well under estimate. |
| 2026-12-06 | A5b merged (#7). Session 2: MT1, PR1, LG1, TR1 adapters in review; A4 (#5), P7 (#6) merged. |
| 2026-12-06 | User relaxed the project's deviation rule: the orchestrator decides contract gaps, logs them in DECISIONS.md as "(orchestrator)" and lists them in the handoff; the user is asked only about scope, security posture, plan §14, publishing and force-push. |
| 2026-12-06 | Session 2 ends: A4, P7, A5b, MT1, P6, LG1, PR1 merged; P1 (#13), MT4 (#14) reviewed awaiting fixes; TR1 (#11) merged; P8 (#17), MT2 (#15), MT3 (#16) done, awaiting review. |
| 2026-12-06 | Session 4 paused by the user: 12 task merges + M2a; TR5 and PR5 in flight; remaining C1, C2, C3, C5, C6. |
| 2026-12-06 | Session 4: M0 verified ✅. M2 verification found no enforced per-code failing-fixture test; added task M2a. M1 acceptance's "prompt →" step is verified by C2. |
| 2026-12-06 | Session 3 paused (Mac offline) at ~10:50 IST: 21 merges this session; projected M8 ~6 h of work after resume (integration tasks serial). |
