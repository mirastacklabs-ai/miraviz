# Quickstart: a chart from a file

Goal: an interactive HTML chart from a data file, in about 2 minutes after [installing miraviz](install.md). The steps below
assume `miraviz` is on your `PATH` (`export PATH="/path/to/miraviz/plugin/bin:$PATH"`) or that you call
`node /path/to/miraviz/plugin/bin/miraviz.mjs` in its place.

## With Claude (the plugin, from the first release)

This path needs the plugin, which is available from the first release (see [install](install.md)). Until then, use the CLI steps below.

```text
/miraviz:visualize "5xx rate over time" ./errors.json
```

Claude profiles the file, writes `errors.miraviz.json`, validates it, renders `errors.html` next to it and tells you why it
chose that chart. Open the HTML file in a browser: it works offline and shares zoom across time panels.

Supported files: Prometheus `query_range` JSON, VictoriaMetrics export, CSV, OTLP JSON, Loki and Elasticsearch responses,
NDJSON logs, Jaeger and Zipkin JSON, pprof, collapsed stacks, speedscope and `.cpuprofile`. See
[plan section 5.2](../plan.md#52-file-formats-v1) for the full list.

## With the CLI only

Try a bundled example first:

```bash
miraviz examples list
miraviz examples copy error-rate
miraviz validate error-rate/spec.miraviz.json
miraviz render error-rate/spec.miraviz.json
miraviz serve error-rate/spec.html
```

`render` writes `spec.html` next to the spec (add `--svg` or `--png` for static images, `--theme dark` for the dark theme).
`serve <file.html>` opens a page in your default browser. On a headless machine (no browser, for example over SSH) skip `serve` and open the HTML file directly, or copy it to a machine that has one.

For your own file:

```bash
miraviz profile ./errors.json
miraviz init errors.miraviz.json --from ./errors.json
```

`profile` prints a shape summary (at most 4 KB). `init` writes a starter spec that you edit. A minimal spec for a counter
looks like this (paths are relative to the working directory):

```json
{
  "version": "1",
  "title": "5xx errors",
  "ask": "Is the error count growing?",
  "data": { "errors": { "file": "errors.json" } },
  "panels": [
    {
      "id": "errors",
      "title": "Errors per second",
      "intent": "trend",
      "data": "errors",
      "transform": [{ "op": "rate" }],
      "chart": "line",
      "rationale": "A counter only grows, so its per-second rate shows the trend."
    }
  ]
}
```

Then:

```bash
miraviz validate errors.miraviz.json
miraviz render errors.miraviz.json
```

Every error has a code, a JSON pointer and a suggestion; see [error codes](errors.md). The spec format is on the
[spec page](spec.md).

## Next

[Quickstart: live](quickstart-live.md) to chart a running backend.
