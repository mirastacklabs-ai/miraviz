# Release checklist

Release plumbing is prepared in the repo (task C5, D-157, D-159 to D-164). **Nothing publishes by itself:** the release workflow
is manual (`workflow_dispatch`), gated by the `release` environment, and each publish (npm, marketplace, wiki) needs a fresh
user approval. The release version is **0.1.0**.

## What a release is

| Piece | Where | How |
| --- | --- | --- |
| npm package `miraviz` | npm | `release.yml`: job `build` packs the tarball (no credentials), job `publish` verifies its sha256 and runs `npm publish ./miraviz-<v>.tgz --provenance --access public` (trusted publishing, no token) |
| Docs | GitHub Wiki | `release.yml` job `wiki`: `scripts/wiki-sync.sh --build` then a push whose step alone holds `GITHUB_TOKEN` |
| Marketplace plugin | this repo, `.claude-plugin/marketplace.json` | users run `/plugin marketplace add mirastacklabs-ai/miraviz`; needs the release commit (below) |

The published package is the repo root (`miraviz`): the launcher `plugin/bin/miraviz`, the bundle `plugin/bin/miraviz.mjs`,
`plugin/bin/assets/` (resvg wasm, fonts, OFL texts), `plugin/examples/`, `README.md`, `LICENSE`, `NOTICE`,
`THIRD_PARTY_NOTICES.md`. The `@miraviz/*` workspace packages stay private. One version string lives in four files
(root `package.json`, `packages/cli/package.json`, `plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`);
`node scripts/version-sync.mjs` checks them (CI runs it; once the bundle is tracked it also checks the bundle's `--version`)
and `--write` repairs them, changing only the version strings.

## One-time setup (the user, in the GitHub and npm UIs)

1. **GitHub environment (mandatory, before anything else).** Repo Settings, Environments, New environment `release`:
   - **Deployment branches and tags: Selected branches, add `main` only.** This is required, not optional: the trusted
     publisher trusts this environment, so only `main` may deploy to it. The workflow's `if: github.ref == 'refs/heads/main'`
     guard stays as a second check.
   - **Required reviewers:** add yourself. With more than one maintainer, also tick **Prevent self-review**, so the person
     who starts the run cannot approve it.
   The `publish` and `wiki` jobs use it; the `build` job has no environment and no credentials.
2. **First wiki page.** Repo Settings, Features: Wiki is enabled. Open the Wiki tab and create the first page (any text). The
   wiki's git repository (`mirastacklabs-ai/miraviz.wiki.git`) does not exist until then, and the `wiki` job clones it.
3. **npm trusted publisher** for the package `miraviz` (npmjs.com, package Settings, Trusted Publisher, GitHub Actions):
   organisation or user `mirastacklabs-ai`, repository `miraviz`, workflow filename `release.yml`, environment `release`.
   See the first-publish caveat below: npm may require the package to exist first.
4. **Immediately after the trusted publisher is added** (same settings page, Publishing access): choose "Require two-factor
   authentication and disallow tokens", so only trusted publishing can publish from then on.

### First-publish caveat (decision needed before step 3)

npm configures a trusted publisher on an existing package's settings page. The name `miraviz` is unclaimed (registry 404 on
2026-12-08), so the package may have to exist before the publisher can be added. If the npm UI will not let you add the
publisher to a package that does not exist yet, the minimal safe path is:

1. Log in locally (`npm login`, with 2FA) and publish **one placeholder** from an empty directory containing only a
   `package.json` (`name: miraviz`, `version: 0.0.0`, `license: Apache-2.0`, one-line description) and a README, with
   `npm publish --access public --tag bootstrap`. On a package's first publish the registry also points `latest` at that
   version, whatever `--tag` says, so `latest` is 0.0.0 until 0.1.0 is published (a plain publish moves `latest` to it).
   Then `npm logout`, so no npm session token stays on the laptop.
2. Add the trusted publisher (step 3 above) and at once disallow tokens (step 4), then run the release workflow for 0.1.0
   (steps below). The package now exists, so the workflow's "not already on npm" guard sees `npm view miraviz@0.1.0`
   succeed with empty output; `scripts/npm-unpublished.sh` treats that as "not published" (only a non-empty answer is a
   conflict, and any error other than E404 fails), so this path works.
3. Check `npm view miraviz dist-tags` shows `latest: 0.1.0`, then deprecate the placeholder:
   `npm deprecate miraviz@0.0.0 "placeholder, use >=0.1.0"` (log in for it, then `npm logout` again).

Do not do this without the user's approval: it is a publish. (Alternative: publish 0.1.0 itself from a laptop. It would
have no provenance, so it is not recommended.)

## Publish steps (each needs the user's approval at the moment of running)

1. Main is green (ci and browser). `git status` is clean on the release commit.
2. Version. For 0.1.0 the versions are already set. For later releases: add a changeset (`pnpm changeset`) in each PR, then
   in a release PR run `scripts/dev.sh release:version` (= `changeset version` plus `version-sync --write`) and merge it.
3. **Release wording, in the same release PR.** The docs say the package is not published yet. Flip that wording so it
   reads as released, before the workflow runs: `docs/site/install.md` ("From npm" and "Claude Code plugin" sections:
   drop "after the 0.1.0 release", "is not published yet", "Until the release ..." and "Not usable yet ..."),
   `docs/site/README.md` (the Install row), `docs/site/quickstart-file.md` (the "available from the first release" line)
   and `README.md` (the Install section's "Until then ..." paragraph). The wiki job publishes these pages after npm.
4. Check locally, in containers only: `scripts/dev.sh test` (builds, runs the notices, version and package tests) and
   `scripts/dev.sh exec prettier --check .`.
5. **Release commit for the marketplace route.** Marketplace installs come straight from git, so the built bundle must be in
   git. Build it from a clean tree, so no local file (`.env.local`, `.miraviz/`, `.DS_Store`, scratch files) can be
   committed:
   - Use a fresh clone under `$HOME` (Colima mounts only `$HOME`): `git clone https://github.com/mirastacklabs-ai/miraviz
     ~/miraviz-release && cd ~/miraviz-release`, on a new branch `release/bundle-<v>`. In an existing checkout instead,
     `git clean -xdn examples/` must print nothing.
   - `scripts/dev.sh build`. The build copies only git-tracked example files and never a dotfile (`plugin/examples`).
   - `git add -f plugin/bin/miraviz.mjs plugin/bin/assets plugin/examples` (the three paths are gitignored; `-f` tracks
     them).
   - Check before committing: `git status` shows nothing else, and `git diff --cached --name-only` lists only
     `plugin/bin/miraviz.mjs`, `plugin/bin/assets/...` and `plugin/examples/...` (no dotfile, no `.miraviz`).
   - Commit `chore(release): bundle <v>`, open a PR, merge it with green CI. CI (`scripts/check-generated.sh`) then fails
     whenever the tracked bundle, assets or examples differ from a fresh build, and `version-sync` checks the bundle's
     `--version`. So once they are tracked, every PR that changes the CLI bundle, its assets or an example must re-run
     `scripts/dev.sh build` and re-commit the three paths (same `git add -f`), and each later release does the same.
6. Run the workflow: Actions, `release`, Run workflow on `main`. The `build` job (no credentials, no environment) re-runs
   the CI steps, checks the tree is clean, packs `miraviz-<v>.tgz` and uploads it with its sha256. Approve the `release`
   environment when it asks. The `publish` job checks the sha256, refuses a version already on npm
   (`scripts/npm-unpublished.sh`), then publishes that tarball with provenance. The `wiki` job then pushes the pages.
7. Verify: `npm view miraviz version dist.tarball`, the provenance badge on the npm page, then in a clean container
   `npm install -g miraviz && miraviz --version` (expect 0.1.0) and render an example (`miraviz examples copy error-rate`, then `miraviz render`).
8. Marketplace: `/plugin marketplace add mirastacklabs-ai/miraviz` and `/plugin install miraviz@miraviz` in Claude Code on a
   clean profile; run `claude plugin validate .` from a clone.
9. Tag and GitHub release (`v0.1.0`) when the user asks; the workflow does not create either.

## Checks and rehearsals that publish nothing

- `scripts/wiki-sync.sh --check` builds the wiki page set into a temporary directory and verifies it. `--build <dir>`
  refuses a directory inside the repo, or a non-empty one it did not create.
- `npm pack --dry-run` (in a container) lists the tarball; `tests/npm-package.test.ts` pins the package shape, the pack
  file list and the workflow shape, and `tests/third-party-notices.test.ts` checks that the notices cover every inlined
  dependency, including the ECharts bundle and page bootstraps the CLI inlines as strings.
- Never run `npm publish`, even with `--dry-run`, from a laptop: it contacts the registry.
