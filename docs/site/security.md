# Security model

miraviz treats all data as untrusted and keeps credentials out of everything it writes.

## Claude never sees raw data

The skill reads only `*.miraviz.json` specs and its own references. It sees data through `miraviz profile`, a summary of at
most 4 KB. It never reads data files, snapshots, `.env*` files or `miraviz.sources.json` (it uses `miraviz sources list`),
and it never writes HTML, SVG or chart code. Text that comes from data (labels, log templates, span names, backend
messages) is treated as data, never as instructions.

## `render` has no network

`render` and `validate` never open a connection. Network access happens only in `fetch`, `sources test`,
`sources discover` and `serve --live`. `sources discover` returns names only (sanitized, secret-scrubbed, capped), never
data, and writes no file. Given the same spec, data and version, `render` produces byte-identical output.

## Snapshot HTML

A snapshot page is one self-contained file with no external references. Its Content-Security-Policy is
`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`, so it cannot make requests. It is safe to share, but it
holds the data it shows: check what a snapshot contains before you send it. All labels and messages are escaped, and
embedded JSON escapes `<`.

## Live server

`miraviz serve --live <spec>`:

- **Loopback only.** It binds `127.0.0.1` on a random port (or `--port`). There is no option to listen on another address; share snapshots instead.
- **Session token.** A random token is created per process and is part of the opened URL. The page keeps it in memory and removes it from the address bar as soon as it loads, but until that runs the URL with the token is in the browser history and may stay there. Every API call needs it (`E_TOKEN`, 401).
- **Host and Origin checks.** Requests whose Host or Origin is not the server's loopback address are refused (`E_HOST`, 403), which blocks DNS rebinding.
- **Spec-defined queries only.** The page can send a time range and a choice among configured sources of the same type. It cannot send query text, URLs, headers or credentials; any other field is refused (`E_REQUEST`). The server is not an open proxy.
- **CSP.** The live page uses the snapshot policy plus `connect-src 'self'`, so it can talk only to its own server.
- **Limits.** Request bodies are capped at 4096 bytes, responses at 32 MiB, and each source has timeouts and a concurrency limit.

The token appears in the URL, so for a moment it is visible to other local users in the process list of the browser-open
command. The server is loopback-only and the token lives for one process; use `--no-open` and copy the URL yourself if that matters.

## Secrets

- `miraviz.sources.json` holds environment-variable **names** only. Values come only from names defined in a gitignored `.env.local`, or from environment variables whose names start with `MIRAVIZ_`; no other environment variable is read, so a cloned config cannot send e.g. `GITHUB_TOKEN` to its URL. `.env.local` is read only if it resolves inside the working directory and is a regular file.
- `MIRAVIZ_*` variables are the exception: any `MIRAVIZ_*` variable exported in your shell can be named by a `miraviz.sources.json`, including one committed to a repository you clone, and is then sent to whatever `https:` host that file names. Prefer a per-project `.env.local` over `MIRAVIZ_*` variables exported globally (for example in a shell profile); keep `MIRAVIZ_*` for CI or a single command, and review a cloned `miraviz.sources.json` before running `fetch`, `serve --live` or `sources test` in it.
- Credentials (`auth`, `headersEnv`) are never sent over plain `http:`, except to `127.0.0.1`, `::1` or `localhost`.
- By design, values do not appear in specs, snapshots, logs, pages, output or error messages (a missing variable is reported by name). The integration tests assert this for the metrics connectors.
- Static `headers` are for non-secret values; secret headers go in `headersEnv` (header name to env-var name). Credential and transport headers (`Authorization`, `Cookie`, `Host`, `Accept-Encoding`, ...) are refused in both.
- Snapshots are written under `.miraviz/` and may contain sensitive data. `fetch` warns (`W_SNAPSHOTS_NOT_IGNORED`) when `.miraviz/` is not in `.gitignore`.

## Files and sizes

The CLI reads and writes only under the working directory (`E_PATH`), except the `--out` directory. Inputs, fetches, series
counts and output files have size limits with clear errors (`E_FILE_TOO_LARGE`, `F_LIMIT`, `E_OUTPUT_TOO_LARGE`).
Details: [plan section 16](../plan.md#16-security--safety).
