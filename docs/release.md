# Release checklist

Release plumbing is prepared in the repo (tasks C5 and C5b, D-157, D-159 to D-164, D-166). **Nothing publishes by itself:**
the release workflow is manual (`workflow_dispatch`), gated by the `release` environment, npm only **stages** the package
until the maintainer approves it on npmjs.com with 2FA, and each publish (npm, marketplace, wiki) needs a fresh user
approval. The current release version is **0.3.0** (0.1.0 and 0.2.0 are published; see `CHANGELOG.md`).

## What a release is

| Piece | Where | How |
| --- | --- | --- |
| npm package `@mirastacklabs/miraviz` (command `miraviz`) | npm | `release.yml`: job `build` packs the tarball (no credentials), job `publish` verifies its sha256 and runs `npm stage publish ./mirastacklabs-miraviz-<v>.tgz --provenance --access public`; the maintainer approves the staged version on npmjs.com with 2FA |
| Docs | GitHub Wiki | `release.yml` job `wiki`: `scripts/wiki-sync.sh --build` then a push whose step alone holds `GITHUB_TOKEN` |
| Marketplace plugin | this repo, `.claude-plugin/marketplace.json` | users run `/plugin marketplace add mirastacklabs-ai/miraviz`; needs the release commit (below) |

The published package is the repo root (`@mirastacklabs/miraviz`, under the `mirastacklabs` npm org; its `bin` is still
`miraviz`): the launcher `plugin/bin/miraviz`, the bundle `plugin/bin/miraviz.mjs`,
`plugin/bin/assets/` (resvg wasm, fonts, OFL texts), `plugin/examples/`, `README.md`, `LICENSE`, `NOTICE`,
`THIRD_PARTY_NOTICES.md`. The `@miraviz/*` workspace packages stay private. One version string lives in four files
(root `package.json`, `packages/cli/package.json`, `plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`);
`node scripts/version-sync.mjs` checks them (CI runs it; once the bundle is tracked it also checks the bundle's `--version`)
and `--write` repairs them, changing only the version strings.

## One-time setup (the user, in the GitHub and npm UIs)

Names only: never put a token value in a file, a commit or a chat.

| What | Where | Used by |
| --- | --- | --- |
| Environment `release`: deployment branches **`main` only**, required reviewer the user (done by the orchestrator) | repo settings | jobs `publish` and `wiki` |
| GitHub Wiki with a first page (done: its git repository exists, default branch `master`) | repo Wiki tab | job `wiki` |
| npm account with 2FA, member of the org `mirastacklabs` | npmjs.com | approving staged versions |
| Secret `NPM_TOKEN` (**first publish only**, the package does not exist yet so no trusted publisher can be set): a granular token with "Read and write (stage only)" for the `@mirastacklabs` scope, no 2FA bypass. Delete it once the trusted publisher exists | `release` environment secret | the stage step of job `publish` only |
| After the first publish: a trusted publisher for `@mirastacklabs/miraviz` (repository `mirastacklabs-ai/miraviz`, workflow `release.yml`, environment `release`, allowed action **`npm stage publish` only**), then package publishing access "Require 2FA and disallow tokens" | npmjs.com, package settings | job `publish` (GitHub OIDC) |

Steps:

1. **Environment `release`** (already exists). The deployment-branch restriction to `main` is mandatory: the trusted
   publisher trusts this environment, so only `main` may deploy to it. The workflow's `if: github.ref ==
   'refs/heads/main'` guard stays as a second check. With more than one maintainer, also tick **Prevent self-review**.
2. **Wiki** (already exists). The `wiki` job reads the wiki's default branch from its `HEAD` (`git ls-remote --symref`)
   and checks out and pushes that branch.
3. **First publish only: `NPM_TOKEN`.** On npmjs.com, Access Tokens, Generate New Token, Granular Access Token: packages
   and scopes "Read and write (stage only)", scope `@mirastacklabs`, a short expiry, no 2FA bypass. Store it yourself, typing
   the value at the prompt (never paste it into a chat or a file):
   `gh secret set NPM_TOKEN --env release --repo mirastacklabs-ai/miraviz`. Only the stage step of the `publish` job sees it
   (through its `env:`); it writes the token with `umask 077` to `$RUNNER_TEMP/npmrc` and points `NPM_CONFIG_USERCONFIG` at
   it. When the secret is empty or absent the step uses OIDC trusted publishing instead.
   The `publish` job runs on Node 24 with `npm@12.2.2` (D-181); the `build` job packs on Node 22 / npm 11.19.1.
4. **Approve the staged version** (each release): the `publish` job only stages the package. Approve it at
   <https://www.npmjs.com/settings/mirastacklabs/staged-packages> with 2FA (or `npm stage approve <id>`). npm versions are
   burned once published (unpublish works only within 72 hours), so check the staged tarball first
   (`npm stage download <id>`). A package that did not exist gets a public placeholder `0.0.0-stage` on its first stage.
5. **After the first publish**, add a trusted publisher to `@mirastacklabs/miraviz` (package settings, GitHub Actions:
   organization `mirastacklabs-ai`, repository `miraviz`, workflow `release.yml`, environment `release`, allowed action
   **`npm stage publish` only**), delete `NPM_TOKEN` (`gh secret delete NPM_TOKEN --env release --repo
   mirastacklabs-ai/miraviz`), and set the package's publishing access to "Require 2FA and disallow tokens". From then on
   only the workflow can stage, through OIDC, and only a maintainer with 2FA can make a staged version live.

## Publish steps (each needs the user's approval at the moment of running)

1. Main is green (ci and browser). `git status` is clean on the release commit.
2. Version. Add a changeset (`pnpm changeset`) in each PR, then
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
   the CI steps, checks the tree is clean, packs the tarball (its name comes from `npm pack --json`:
   `mirastacklabs-miraviz-<v>.tgz`) and uploads it with its sha256. Approve the `release` environment when it asks. The
   `publish` job checks the sha256, refuses a version already on npm (`scripts/npm-unpublished.sh`), then stages that
   tarball with provenance (`npm stage publish`) and prints the approval URL. The `wiki` job then pushes the pages.
7. **Approve the staged version** on npmjs.com with 2FA (one-time setup step 4). Nothing is live until then. If the
   `publish` job is re-run, approve or reject the staged version first: a staged but unapproved version is not
   published yet, so the guard lets it through and a second stage of the same version can fail.
8. Verify: `npm view @mirastacklabs/miraviz version dist.tarball`, the provenance badge on the npm page, then in a clean
   container `npm install -g @mirastacklabs/miraviz && miraviz --version` (expect the release version) and render an example
   (`miraviz examples copy error-rate`, then `miraviz render`). After the first publish, do one-time setup step 5.
9. Marketplace: `/plugin marketplace add mirastacklabs-ai/miraviz` and `/plugin install miraviz@miraviz` in Claude Code on a
   clean profile; run `claude plugin validate .` from a clone.
   Also check (D-180 (4), D-139 re-test): on a real GitHub marketplace install, the `miraviz:visualize` and `miraviz:export`
   skills read their `references/` files without a permission prompt; and in a clean container
   `npm install -g @mirastacklabs/miraviz` installs `~/.claude/skills/miraviz-*` (D-176..D-179, `miraviz skills status`).
10. Tag and GitHub release (`v<version>`) when the user asks; the workflow does not create either.

## Checks and rehearsals that publish nothing

- `scripts/wiki-sync.sh --check` builds the wiki page set into a temporary directory and verifies it. `--build <dir>`
  refuses a directory inside the repo, or a non-empty one it did not create.
- `npm pack --dry-run` (in a container) lists the tarball; `tests/npm-package.test.ts` pins the package shape, the pack
  file list and the workflow shape, and `tests/third-party-notices.test.ts` checks that the notices cover every inlined
  dependency, including the ECharts bundle and page bootstraps the CLI inlines as strings.
- Never run `npm publish` or `npm stage publish`, even with `--dry-run`, from a laptop: they contact the registry.
