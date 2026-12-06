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
| PR5 | M4 | Profiles integration + E2E | sonnet | 3 | PR2–4, P11, P10 | T+41 → 44h | **Sun 06 Dec** | 🟡 | branch only (wip; Docker after LG5, serial) |
| D7 | M5 | **User:** decide §14 #7 (VictoriaTraces API) | user | 0.5 | — | T+0 → 0.5h | Mon 07 Dec | ✅ | — |
| TR1 | M5 | Trace adapters: OTLP, Jaeger, Zipkin | sonnet | 4.5 | A5 | T+18.5 → 23h | Wed 09 Dec | ✅ | [#11](https://github.com/mirastacklabs-ai/miraviz/pull/11) |
| TR3 | M5 | render-trace: waterfall + trace list | sonnet | 7.5 | A4, A5, P1 | T+17 → 24.5h | Sun 06 Dec | ✅ | [#23](https://github.com/mirastacklabs-ai/miraviz/pull/23) |
| TR4 | M5 | Connectors: jaeger (legacy + api_v3, D-16; +VictoriaTraces), tempo, zipkin | sonnet | 7.5 | P7, D7 | T+29 → 33.5h | Sun 06 Dec | ✅ | [#28](https://github.com/mirastacklabs-ai/miraviz/pull/28) |
| TR2 | M5 | Trace profile summary | sonnet | 1.5 | TR1 | T+36.5 → 38h | Sun 06 Dec | ✅ | [#33](https://github.com/mirastacklabs-ai/miraviz/pull/33) |
| TR5 | M5 | Traces integration + perf (1k spans < 1 s) | sonnet | 3 | TR2–4, P11, P10 | T+47 → 50h | **Sun 06 Dec** | 🟡 | [#45](https://github.com/mirastacklabs-ai/miraviz/pull/45) (fixing: Jaeger/VT identical render) |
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
| M5 | Traces | Tue 15 Dec | ⬜ |
| M6 | Logs | Mon 14 Dec | 🟡 (06 Dec: 100k lines → 1.30 MiB HTML, table newest 10k + notice, live truncation verified by LG5 #44; "scrolls smoothly" pending C1) |
| M7 | Charts, layouts, gallery | Tue 15 Dec | ⬜ |
| M8 | Docs, eval, release | Wed 16 Dec | ⬜ |

## Session handoff (2026-12-06 ~11:00 IST, orchestrator session 3 → 4)

**Resume:** start a new session with "Resume the miraviz build from docs/execution.md → Session handoff". The scratchpad queue
from session 3 is gone; everything needed is in this section. State re-verified at ~11:00: main `1d99846` clean, open PRs
#31/#32/#35, nothing running, no worktrees, no containers.

**Merged this session (21):** P2, MT2, MT3, MT6, P8, MT4, P1, LG4, MT5, TR3 (#23), P3 (#21), SK1 (#26), PR3 (#24), LG3 (#27),
P9 (#22), PR2 (#30), P4 (#29), TR4 (#28), TR2 (#33), PR4 (#34) and earlier ones. DECISIONS.md on main: D-01..D-82, D-85, D-87.
Reserved in open PRs: **D-83, D-86 (LG2 #31), D-84 (P10 #32)**. Next free id: **D-88**.

**State at handoff: nothing is running.** All agents stopped, all branches pushed, worktrees removed, no waiters/containers.

| Task | PR / branch | State | Next step |
|---|---|---|---|
| **P10** (critical path) | #32 | Review fixes done (incl. the flaky-token test fix), D-84 on branch; CI green on ebb569f, but main moved (PR4 merged) | `gh pr update-branch 32`, confirm CI on the new head, merge. Then start **MT7** (first Docker integration task). |
| **LG2** | #31, head dcd42ab | Review fixes + D-83 + D-86 (snapshot: loki/victorialogs may hold log OR metric data) pushed; full tests passed before the last commit; **CI failed on dcd42ab** (lint: 1 error after the last merge, likely prettier/unused import) | `scripts/dev.sh lint` → fix → full gate → CI → `gh pr comment 31` fix list → merge. |
| **M7b** | #35, head e63590f | Done, CI green, **not reviewed yet**. Layouts were already implemented (`layout: {columns: 1..4}` only); added tick-label fix `timeAxisLabelLayout` (render-echarts `option/common.ts`), dark-token contrast fixes, responsive grid (900/560 px), goldens incl. dark PNG | qa-reviewer → fix → record D-88 (M7b choices 1–6 in the PR body) → merge. |
| **SK2** | branch `task/SK2-guides`, head 9a3d764, **no PR yet** | 4 signal guides + 7 query guides with `json` examples (source examples validated via fixture snapshots + fixture sources config); log examples skipped by a `PENDING_STAGE` tolerance until LG2 lands | After LG2 merges: `git merge origin/main`, remove the `PENDING_STAGE` skip, promote the loki/victorialogs metric-volume `json-fragment` examples in logql.md/logsql.md to `json`, full gate, open PR `SK2: Signal + query guides` (Choices section), review, merge. |

**Next tasks (≤ 4 lanes; Docker integration tasks one at a time):**
1. Merge P10 → **MT7** (metrics integration, Prometheus + VM, file→HTML and live E2E).
2. Then LG5 (after LG2), TR5, PR5 — one at a time, via `scripts/it.sh`.
3. Unstarted, unblocked: **M7a** (must use `timeAxisLabelLayout` for new time-axis charts), **P5**, **X1**, **SK3**, then C4 (after SK2+MT7), C1 (after all integration + P5 + M7a/M7b), C2, C3, C5 (**user publish approval**), C6.
4. Verify M0 and M1 acceptance (plan §13) by command output and mark the milestone rows; M2+ as their tasks land.

**Brief additions for the integration tasks (from reviews; repeat in the briefs):**
- **TR5:** profile/src/trace.ts `ceilMs` for negative ns + test; nested Map (or JSON key) instead of the `traceId\0spanId` key; a 20k-span chain test (maxDepth 20000) and a tail-into-cycle test. Verify the Jaeger v3 `query.attributes` JSON format against a real Jaeger (D-77).
- **PR5:** verify Pyroscope `SelectMergeProfile` field numbers (1 type, 2 selector, 3 start, 4 end) against a real Pyroscope and add a hex golden request; empty-match result → clear message or empty dataset (decide, log); stacks deeper than the adapter cap / sample caps → cut and flag truncation instead of an F_QUERY throw (plan §5.3; D-87 pending part); Connect 408 → F_TIMEOUT, 429 → F_LIMIT, prefix the Connect `code`; `isObj(query)` guards; clamp `extraTimeoutMs` ≤ 60 000 in the client; `src.destroy()` in a `finally` in the pprof adapter.
- **LG5:** assert the 100k-line fixture page < 3 MB, and a LogQL metric query snapshot round-trips (D-86).
- **MT7:** the live page E2E against real Prometheus/VM (range change re-queries; token/Host/query-text rejection).

**For user review (orchestrator decisions, all logged in DECISIONS.md):** D-23..D-30, D-31..D-87 marked "(orchestrator)".
Notable: D-75 (snapshot log table also capped at 2.5 MB of page-escaped JSON), D-80 (invisible Unicode stripped from all
untrusted text), D-81 (PNG ≤ 16 384 px/side, ≤ 64 Mpx), D-86 (loki/victorialogs snapshots may hold metric data),
D-87 pending part (profiles deeper than the adapter cap are cut and flagged in PR5, per plan §5.3). No open user question
except C5 publish approval.

**Orchestration lessons (session 3):**
- CI does not run on a PR that conflicts with main (usually DECISIONS.md). Resolve by keeping rows in numeric id order; reserve D-ids per open PR in this handoff.
- After every merge, the next PR needs `git merge origin/main` (or `gh pr update-branch`) and a fresh CI run before merging if main moved in code.
- pnpm's merge can drop the lockfile `settings:` block; regenerate with a one-off `docker run node:22-bookworm … pnpm install --no-frozen-lockfile` (same env as dev.sh).
- Reviewers with a 20-turn cap: ask for "src first" and SendMessage "deliver now" if they stop without a report.
- Agents finishing implementation keep their context: resume them (SendMessage) for review fixes instead of spawning a new lane.
- The flaky `server.test.ts` "no token → 401" was a 1-in-16 test bug (base64url last char); fixed in #32. Other PR branches that still show it will be fine after merging main.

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
| 2026-12-06 | Session 4: M0 verified ✅. M2 verification found no enforced per-code failing-fixture test; added task M2a. M1 acceptance's "prompt →" step is verified by C2. |
| 2026-12-06 | Session 3 paused (Mac offline) at ~10:50 IST: 21 merges this session; projected M8 ~6 h of work after resume (integration tasks serial). |
