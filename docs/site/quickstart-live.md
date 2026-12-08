# Quickstart: a live chart

Goal: a first chart from a running backend, in about 5 minutes after [installing miraviz](install.md), including source setup.
You need the URL of a backend (this example uses Prometheus). The steps assume `miraviz` is on your `PATH`
(`npm install -g @mirastacklabs/miraviz` does that; for a source build, add `plugin/bin` to `PATH` or call `node /path/to/miraviz/plugin/bin/miraviz.mjs`).

## 1. Describe the source

Create `miraviz.sources.json` in your working directory. It holds URLs and the names of environment variables, never secrets:

```json sources
{
  "sources": {
    "prom-prod": {
      "type": "prometheus",
      "url": "https://prom.example.com",
      "auth": { "type": "bearer", "tokenEnv": "PROM_PROD_TOKEN" }
    }
  }
}
```

A backend without authentication needs only `type` and `url` (and then you can skip step 2, apart from the `.gitignore` lines). All connectors and auth options are on the [sources page](sources.md).

## 2. Put the secret in `.env.local`

First make git ignore the secret file and the snapshot directory. Do this even without authentication: `fetch` warns with
`W_SNAPSHOTS_NOT_IGNORED` when `.miraviz/` is not ignored. In a directory that is not yet a git repository, run `git init` first
(`git check-ignore` fails with exit 128 outside a repository):

```bash
printf '.env.local\n.miraviz/\n' >> .gitignore
git check-ignore .env.local
```

`git check-ignore` prints `.env.local` when the file is ignored. Then create the file:

```text
PROM_PROD_TOKEN=paste-your-token-here
```

Save this as `.env.local` in the same directory. Only names defined in `.env.local`, or environment variables whose names
start with `MIRAVIZ_` (for example `MIRAVIZ_PROM_PROD_TOKEN` in CI), are ever used as secrets; any other variable named in
`miraviz.sources.json` is refused with `E_SOURCES_CONFIG`. A `MIRAVIZ_` environment variable wins over the file.

## 3. Test the source

```bash
miraviz sources list
miraviz sources test prom-prod
```

`sources list` prints names, types and URLs, never secrets. `sources test` makes one request and prints `ok` with the latency, or an `F_*` code that says what to fix (see [troubleshooting](troubleshooting.md)).

## 4. Write a spec and fetch

With Claude (the plugin): `/miraviz:visualize "5xx rate per service, last 6h" --source prom-prod`. Claude writes the spec, runs `fetch`, profiles the snapshot, validates and renders.

By hand, a spec names the source and the query. Time is injected by the CLI from `time`:

```json
{
  "version": "1",
  "title": "5xx rate",
  "ask": "5xx rate per service, last 6 hours",
  "time": { "from": "now-6h", "to": "now" },
  "data": {
    "errors": {
      "source": "prom-prod",
      "query": { "expr": "sum by (service) (rate(http_requests_total{code=~\"5..\"}[5m]))" }
    }
  },
  "panels": [
    {
      "id": "errors",
      "title": "5xx rate",
      "intent": "trend",
      "data": "errors",
      "chart": "line",
      "rationale": "The query already returns a per-service rate, so a line per service shows the trend."
    }
  ]
}
```

Save it as `errors.miraviz.json`, then:

```bash
miraviz fetch errors.miraviz.json
miraviz validate errors.miraviz.json
miraviz render errors.miraviz.json
```

`fetch` writes snapshots under `.miraviz/snapshots/`. `render` never touches the network; it reads those snapshots.

## 5. Go live

```bash
miraviz serve --live errors.miraviz.json
```

This starts a server on `127.0.0.1`, prints the URL (it contains a one-time session token) and opens your browser. The page has
a time-range picker, refresh and auto-refresh, and a source switcher for sources of the same type, and it can save a snapshot.
The page only talks to the local server; the server runs only the queries in your spec. Stop it with Ctrl+C. Use
`--port <n>` to pick a port and `--no-open` to skip opening the browser.

Details: [security model](security.md).
