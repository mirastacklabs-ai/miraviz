# Release checklist

Release plumbing is prepared in the repo (task C5, D-157, D-159 to D-164). **Nothing publishes by itself:** the release workflow
is manual (`workflow_dispatch`), gated by the `release` environment, and each publish (npm, marketplace, wiki) needs a fresh
user approval. The release version is **0.1.0**.

## What a release is

| Piece | Where | How |
| --- | --- | --- |
| npm package `miraviz` | npm | `release.yml` job `publish`: `npm publish --provenance --access public` (trusted publishing, no token) |
| Docs | GitHub Wiki | `release.yml` job `wiki`: `scripts/wiki-sync.sh --build` then push with `GITHUB_TOKEN` |
| Marketplace plugin | this repo, `.claude-plugin/marketplace.json` | users run `/plugin marketplace add mirastacklabs-ai/miraviz`; needs the release commit (below) |

The published package is the repo root (`miraviz`): the launcher `plugin/bin/miraviz`, the bundle `plugin/bin/miraviz.mjs`,
`plugin/bin/assets/` (resvg wasm, fonts, OFL texts), `plugin/examples/`, `README.md`, `LICENSE`, `NOTICE`,
`THIRD_PARTY_NOTICES.md`. The `@miraviz/*` workspace packages stay private. One version string lives in four files
(root `package.json`, `packages/cli/package.json`, `plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`);
`node scripts/version-sync.mjs` checks them (CI runs it) and `--write` repairs them.

## One-time setup (the user, in the GitHub and npm UIs)

1. **GitHub environment.** Repo Settings, Environments, New environment `release`. Add yourself as a required reviewer.
   Optionally restrict deployment branches to `main`. Both release jobs use it.
2. **First wiki page.** Repo Settings, Features: Wiki is enabled. Open the Wiki tab and create the first page (any text). The
   wiki's git repository (`mirastacklabs-ai/miraviz.wiki.git`) does not exist until then, and the `wiki` job clones it.
3. **npm trusted publisher** for the package `miraviz` (npmjs.com, package Settings, Trusted Publisher, GitHub Actions):
   organisation or user `mirastacklabs-ai`, repository `miraviz`, workflow filename `release.yml`, environment `release`.
   See the first-publish caveat below: npm may require the package to exist first.
4. After the first successful publish: on the npm package settings choose "Require two-factor authentication and disallow
   tokens", so only trusted publishing can publish.

### First-publish caveat (decision needed before step 3)

npm configures a trusted publisher on an existing package's settings page. The name `miraviz` is unclaimed (registry 404 on
2026-12-08), so the package may have to exist before the publisher can be added. If the npm UI will not let you add the
publisher to a package that does not exist yet, the minimal safe path is:

1. Log in locally (`npm login`, with 2FA) and publish **one placeholder** from an empty directory containing only a
   `package.json` (`name: miraviz`, `version: 0.0.0`, `license: Apache-2.0`, one-line description) and a README, with
   `npm publish --access public --tag bootstrap`. The `bootstrap` tag keeps `latest` unset, and 0.1.0 later becomes `latest`.
2. Add the trusted publisher (step 3 above), then run the release workflow for 0.1.0 (steps below).
3. Deprecate the placeholder: `npm deprecate miraviz@0.0.0 "placeholder, use >=0.1.0"`.

Do not do this without the user's approval: it is a publish. (Alternative: publish 0.1.0 itself from a laptop. It would
have no provenance, so it is not recommended.)

## Publish steps (each needs the user's approval at the moment of running)

1. Main is green (ci and browser). `git status` is clean on the release commit.
2. Version. For 0.1.0 the versions are already set. For later releases: add a changeset (`pnpm changeset`) in each PR, then
   in a release PR run `scripts/dev.sh version` (= `changeset version` plus `version-sync --write`) and merge it.
3. Check locally, in containers only: `scripts/dev.sh test` (builds, runs the notices, version and package tests) and
   `scripts/dev.sh exec prettier --check .`.
4. **Release commit for the marketplace route.** Marketplace installs come straight from git, so the built bundle must be in
   git: `scripts/dev.sh build`, then `git add -f plugin/bin/miraviz.mjs plugin/bin/assets plugin/examples` and commit
   `chore(release): bundle 0.1.0`. (The three paths are gitignored; `-f` tracks them. The same pinned build gives the
   same bytes.) Do this on a PR, merge it, and keep the bundle in sync on later releases.
5. Run the workflow: Actions, `release`, Run workflow on `main`. Approve the `release` environment when it asks. The
   `publish` job re-runs the CI steps, checks versions, runs the tests, then publishes with provenance. The `wiki` job then
   pushes the pages.
6. Verify: `npm view miraviz version dist.tarball`, the provenance badge on the npm page, then in a clean container
   `npm install -g miraviz && miraviz --version` (expect 0.1.0) and render an example (`miraviz examples copy error-rate`, then `miraviz render`).
7. Marketplace: `/plugin marketplace add mirastacklabs-ai/miraviz` and `/plugin install miraviz@miraviz` in Claude Code on a
   clean profile; run `claude plugin validate .` from a clone.
8. Tag and GitHub release (`v0.1.0`) when the user asks; the workflow does not create either.

## Checks and rehearsals that publish nothing

- `scripts/wiki-sync.sh --check` builds the wiki page set into a temporary directory and verifies it.
- `npm pack --dry-run` (in a container) lists the tarball; `tests/npm-package.test.ts` pins the package shape and
  `tests/third-party-notices.test.ts` checks that the notices cover every inlined dependency.
- Never run `npm publish`, even with `--dry-run`, from a laptop: it contacts the registry.
