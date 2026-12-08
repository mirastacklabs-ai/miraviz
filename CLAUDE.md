# miraviz — project rules

Claude Code plugin + deterministic CLI that turns observability data (metrics, logs, traces, profiles) into
interactive HTML / SVG / PNG. Built entirely by Claude agents, orchestrated from the main session.

## Source of truth (follow religiously)
- `docs/plan.md` is the spec. Build exactly what it says: no extra features, no skipped requirements,
  and no reinterpretation.
- `docs/execution.md` is the tracker. Work only on tasks listed there, in dependency order. Never start a task
  whose dependencies are not ✅.
- Read the relevant plan sections (and the task row) before planning or coding any task. Repeat them in every
  subagent brief: briefs are the agent's only context.
- **Gaps: the orchestrator decides.** When the plan/contracts are silent or ambiguous on a detail (edge cases,
  error mapping, naming, parsing quirks), the orchestrator picks the safest contract-consistent default, records it in
  `DECISIONS.md` marked "(orchestrator)" (decision, options, reason), amends `contracts.md` in the same PR, and lists
  it in the `execution.md` handoff for later user review. Never silently: always recorded.
- **Ask the user only** for changes to plan scope or goals, weakening security posture, plan §14 items, and
  publishing / force-push. Batch such questions; never block lanes on them.
- `docs/contracts.md` holds the frozen interfaces (task A2). Implement exactly those names and shapes; changing them
  follows the gap rule above (recorded in DECISIONS.md). `DECISIONS.md` decisions are binding too.
- Open decisions in plan §14 are the user's. Never assume an answer.

## Non-negotiables from the plan
- Claude (incl. the skill at runtime) never reads raw data or snapshots and never writes chart code,
  SVG, HTML or numbers. The CLI profiles, validates and renders.
- `render` never touches the network. Network access only in `fetch`, `sources test`, `sources discover` (D-168), `serve --live`.
- Determinism: same spec + data + version gives byte-identical output. No `Date.now()`, no randomness,
  stable ordering. Enforced by golden tests.
- Snapshot HTML: no network, strict CSP. Live page: `connect-src 'self'` only. Live server: 127.0.0.1,
  session token, Host check, runs only spec-defined queries.
- Secrets: env-var names only in `miraviz.sources.json`. Values go in gitignored `.env.local` and never appear
  in specs, snapshots, logs, pages or commits.
- Escape all untrusted labels/messages. Respect all size caps (profile ≤ 4 KB, fetch limits, file limits).
- Every error code in plan §9 has a failing-fixture test.

## Tracker discipline (`docs/execution.md`)
- On start: set the task to 🟡. In review: 🔍. Merged with green CI: ✅ and add the PR link. Blocked: ⛔ plus a reason.
- Milestone row turns ✅ only when its plan §13 acceptance criteria are verified (command output, not belief).
- If a critical-path task slips, re-baseline the ETAs and add a Change log row. Never edit history silently.

## Task workflow
1. Opus plans the task (or uses the A2 contracts). A Sonnet subagent implements it in its own git worktree,
   on branch `task/<ID>-<slug>`.
2. Tests first (TDD). All tests green in the container before review.
3. `qa-reviewer` reviews read-only (P0–P3). Fix every P0/P1 before merge.
4. Open a PR titled `<ID>: <task>`, CI green, squash-merge, delete the branch and worktree.
5. At most 4 implementer lanes at once. Docker integration tasks (P11, MT7, PR5, TR5, LG5, C1) run one at a time.
- Interfaces frozen by A2 change only via the gap rule above.
- Publishing (npm, marketplace, docs site) and any force-push need explicit user approval each time.

## Build & test: containers only
Nothing gets installed on the host. Node/pnpm run in a `node:22-bookworm` container (Node ≥ 22.12) via
`scripts/dev.sh <pnpm args>` (bind-mounts the repo, named volume `miraviz-pnpm-store`, runs `corepack enable`):
```
scripts/dev.sh install | lint | typecheck | test | build | format
```
- `test` builds first (the e2e test runs `plugin/bin/miraviz`); `build` writes the gitignored `plugin/bin/miraviz.mjs`.
- Use these for every install/build/test; never run node/pnpm on the host.
- Gallery and browser tests (C1): `scripts/dev.sh gallery` renders every example to gitignored `gallery/<name>.html`;
  `scripts/browser.sh [playwright args]` builds, renders the gallery and runs Playwright (Chromium) in the pinned
  `mcr.microsoft.com/playwright` container (`tests/browser/*.spec.ts`; never run Playwright on the host).
- Integration backends: the docker compose stack from P11 only, via `scripts/it.sh up|seed|smoke|test|down|status <profile>`
  (profiles metrics, logs, logs-compat, traces, profiles; one at a time; see `tests/integration/README.md`).
  Never point tests at real or shared endpoints.
- Long runs: one background waiter, tailing the log, that exits on success, on failure
  (`FAIL|ERROR|Traceback|exit [1-9]`) or on job death. Stop compose stacks when done.

## Conventions
- pnpm workspaces, TypeScript, tsup, vitest, eslint, prettier, changesets. Layout per plan §4.
- `schema/v1.json` is the source of truth; TS types are generated from it, never hand-edited.
- Conventional commits (`feat(adapters): ...`, `docs(plan): ...`). Stage files by name.
- Third-party licences go in `THIRD_PARTY_NOTICES.md`; decisions in `DECISIONS.md`.
- Keep this file under ~100 lines. Long explanations go in `docs/`.
