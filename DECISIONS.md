# DECISIONS.md

One entry per decision: what was decided, the options, and why. Newest last.

| # | Date | Decision | Options considered | Reason |
|---|---|---|---|---|
| D-01 | 2026-12-06 | Live data via connectors behind `fetch` and `serve --live`; the browser never calls backends (plan §14 #1). | Files only; live fetch | Live use is required; keeping fetches in Node keeps credentials out of the page. |
| D-02 | 2026-12-06 | Own spec format only (§14 #2). | Own spec; own + Perses export later; Perses-compatible | Intent, rationale and validator rules don't map onto Perses; least work for v1. |
| D-03 | 2026-12-06 | `render` outputs HTML only by default; SVG/PNG via `--svg` / `--png` (§14 #3). | HTML only; HTML + SVG; HTML + SVG + PNG | Fastest render, one file to open; static images on request. |
| D-04 | 2026-12-06 | ECharts core only (Apache-2.0), no extensions. PNG fonts: Inter + JetBrains Mono (OFL). No CJK (§14 #4). | Inter + JetBrains Mono; Noto Sans; Noto Sans incl. CJK | Small bundle (~600 KB), clean look. Trade-off: CJK labels render as boxes in PNG (HTML/SVG unaffected). |
| D-05 | 2026-12-06 | Auth stays at the v1 set: none, basic, bearer, apikey, static headers (§14 #5). | v1 only; + mTLS; + mTLS + AWS SigV4 | Covers self-hosted stacks; mTLS and cloud IAM stay in Later. |
| D-06 | 2026-12-06 | Live server is loopback-only; no `--host` (§14 #6). | Loopback only; `--host` with warning | Keeps the plan's security model; teams share snapshots instead. |
| D-07 | 2026-12-06 | VictoriaTraces uses the `jaeger` connector (§14 #7). TR4's integration test must prove search + trace-by-id; if it fails, stop and ask. | Reuse jaeger; dedicated connector; defer | No extra connector to build or maintain. |
| D-08 | 2026-12-06 | Support and test Elasticsearch 8.x–9.x and OpenSearch 2.x–3.x (§14 #8). | ES 8–9 + OS 2–3; ES 7.17–9 + OS 2–3; plan's original | Current supported releases; four integration targets. |
| D-09 | 2026-12-06 | The orchestrator squash-merges task PRs after green CI and no P0/P1 from qa-reviewer. The user approves publishing only. | Orchestrator merges; user per milestone; user per PR | Keeps 4 lanes moving; publishing stays user-gated. |
| D-10 | 2026-12-06 | Integration compose stack split into per-signal profiles; one runs at a time. | One full stack; per-signal profiles; raise Colima resources | Colima has 4 CPU / 6 GB; ES + OpenSearch alone need ~2–3 GB. Avoids changing the host. |
| D-11 | 2026-12-06 | Snapshot HTML log table embeds at most the newest 10,000 lines with a visible truncation notice; the volume chart uses all lines. M6 acceptance: 100k-line input → HTML < 3 MB. | Cap embedded lines; raise size target to < 20 MB; compress payload | 100k lines in < 3 MB leaves ~24 bytes/line, which is infeasible; the volume chart keeps the full picture. |
| D-12 | 2026-12-06 | `time` is required only when a source-backed data entry uses a time-ranged connector (all except `pprof-http`). | Exempt pprof-http; required but ignored | pprof-http captures a profile on the spot and has no time range. |
| D-13 | 2026-12-06 | Data files allow up to 200k points per series, bounded by the 500 MB file cap. All other file limits (series, log lines, spans, traces) equal the fetch limits. | Higher file limits; same as fetch (11k) | Keeps full fidelity of long fine-grained files; LTTB still downsamples at render. |
| D-14 | 2026-12-06 | One prebuilt ECharts bundle with every chart type miraviz uses, inlined only when a page has an ECharts panel. | One prebuilt bundle; esbuild per page at render | ECharts modules can't be stitched per page; a single build is simple and deterministic. |
| D-15 | 2026-12-06 | A panel's `data` is one data id or a list of 1–4. | Allow 1–4; keep one | Overlay comparison, dual axis, scatter correlation and `E_UNIT_MIX` need several entries. |
| D-16 | 2026-12-06 | The `jaeger` connector supports both query APIs: `/api/v3` (OTLP JSON, parsed by the OTLP adapter) for current Jaeger, and the legacy `/api/services` + `/api/traces` API for VictoriaTraces and Jaeger ≤ 2.15. | Both APIs; legacy only; api_v3 only | Jaeger ≥ 2.16 dropped the legacy API (verified on 2.23: 404); VictoriaTraces offers only the legacy API (P11 smoke). |
