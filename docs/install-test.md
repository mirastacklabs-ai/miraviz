# Fresh-machine install test (C6, M8)

Date: 2026-12-08. Package under test: `@mirastacklabs/miraviz@0.1.0` and the marketplace `mirastacklabs-ai/miraviz`.

## Environment

- "Fresh machine": a new `node:22-bookworm` container per run (`node@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844`),
  Node v22.23.5, npm 10.9.9. The repo was not mounted; scripts were piped in on stdin.
- The image was already pulled on the host, so image pull time is not counted. Each run started a container from it.
- Times are `date +%s` inside the container (1 s resolution). Run 2 used `--network host` against the P11 metrics stack
  (`scripts/it.sh up metrics && scripts/it.sh seed metrics`, Prometheus at `http://127.0.0.1:19090`), torn down with `scripts/it.sh down metrics`.

## Run 1: file route (npm)

Commands: `npm install -g @mirastacklabs/miraviz`, `miraviz --version`, `miraviz examples list`, `miraviz examples copy error-rate`,
`miraviz validate error-rate/spec.miraviz.json`, `miraviz render error-rate/spec.miraviz.json`.

| Step | Elapsed |
|---|---|
| container start | 0 s |
| `npm install -g` (1 package) | 2 s |
| `--version` (0.1.0), `examples list`, `examples copy` | 2 s |
| `validate` | 2 s |
| `render` (spec.html, 714250 bytes) | 2 s |

Total container start to HTML: about 2 s (host `docker run` wall clock 2 s). Repeats: install 0.8 to 3 s. The own-file steps
(`profile`, `init`, `validate`, `render` of the quickstart spec) each took under 1 s. **Pass (< 2 min).**
Not measured: image pull and a human typing the commands.

## Run 2: live route (Prometheus on 127.0.0.1:19090, no auth)

Steps follow quickstart-live.md with `url` set to the local Prometheus and no `auth`, then the quickstart spec with the source renamed.

| Step | Elapsed |
|---|---|
| container start | 0 s |
| `npm install -g` | 4 s |
| write `miraviz.sources.json` | 4 s |
| `sources list` / `sources test prom-local` (`ok prom-local (prometheus) 8ms`) | 4 s |
| write `errors.miraviz.json` | 4 s |
| `fetch` (12 series) | 4 s |
| `validate` / `render` (errors.html, 1022785 bytes) | 4 s |
| `serve --live --no-open` printed the tokenised URL | before an 8 s timeout |

Total: about 4 s of machine time. **Pass (< 5 min).** Typing the files is human time, which the scripted run does not measure.
`fetch` printed `W_SNAPSHOTS_NOT_IGNORED` because the quickstart's `.gitignore` step sits in the secrets step, which a no-auth user skips (fixed).

## Run 3: plugin route

No login was needed. In a throwaway container: `npm install -g @anthropic-ai/claude-code` (2.1.337, 42 s), then

- `claude plugin marketplace add mirastacklabs-ai/miraviz`: ok (4 s, clone over HTTPS)
- `claude plugin install miraviz@miraviz`: ok (1 s), installed 0.1.0 with `bin/`, `skills/visualize`, `skills/export`, `examples/`
- `<plugin>/bin/miraviz --version` prints `0.1.0`; `node <plugin>/bin/miraviz.mjs --version` too; `examples copy` and `render` work from the plugin copy.
- `miraviz` is not on `PATH` in a plain shell (the skill falls back to `node ${CLAUDE_PLUGIN_ROOT}/bin/miraviz.mjs`, as install.md says).

Not tested here: the `/miraviz:visualize` skill, which needs a signed-in Claude session. It was tested later headless: see [day0-skill-test.md](day0-skill-test.md). **Install: pass.**

## Run 4: offline render

Installed with network and example copied, then a new container from that image with `--network none` ran
`miraviz render error-rate/spec.miraviz.json --svg --png`: exit 0, wrote `spec.svg` (7709 bytes) and `spec.png` (66262 bytes).
Rendering needs no network. **Pass.**

## Doc defects found and fixed

1. quickstart-file.md and quickstart-live.md: the `PATH` setup only described a source build; with npm `miraviz` is already on `PATH`. Reworded.
2. quickstart-file.md: "add `--svg` or `--png`" is wrong; those flags replace the HTML output (`--html --svg` keeps both). Fixed.
3. quickstart-file.md: the "your own file" steps used `./errors.json`, which the reader does not have. Now points at the file the example copies.
4. quickstart-live.md: the `.gitignore` step was framed as for secrets only, but `fetch` warns `W_SNAPSHOTS_NOT_IGNORED` for any source. Clarified, and noted that
   `git check-ignore` exits 128 outside a git repository (run `git init` first).
5. install.md: only the in-Claude `/plugin` commands were given; added the shell equivalents `claude plugin marketplace add` and `claude plugin install`, which need no login.

No contract gaps, so no DECISIONS rows.
