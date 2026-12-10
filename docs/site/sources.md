# Sources

A source is a backend that `fetch` and `serve --live` can query. Sources live in `miraviz.sources.json` in the working
directory (no upward search, at most 256 KiB). The file is safe to commit: it holds **no secrets**, only the names of
environment variables. The schema is `schema/sources-v1.json`; a problem in the file is `E_SOURCES_CONFIG`.

`fetch`, `serve --live` and `sources list|test` need the file. `validate` and `render` work without it, so you can share
snapshots and render them elsewhere.

```json sources
{
  "sources": {
    "prom-prod": {
      "type": "prometheus",
      "url": "https://prom.example.com",
      "auth": { "type": "bearer", "tokenEnv": "PROM_PROD_TOKEN" }
    },
    "vm-staging": { "type": "prometheus", "flavor": "victoriametrics", "url": "http://vm:8428" },
    "mimir": {
      "type": "prometheus",
      "url": "https://mimir.example.com/prometheus",
      "headers": { "X-Scope-OrgID": "team-a" }
    },
    "logs": {
      "type": "elasticsearch",
      "flavor": "opensearch",
      "url": "https://os:9200",
      "auth": { "type": "basic", "userEnv": "OS_USER", "passwordEnv": "OS_PASSWORD" }
    }
  }
}
```

## Common fields

| Field | Meaning |
| --- | --- |
| `type` | Connector type, from the table below. Required. |
| `url` | `http:` or `https:` base URL, at most 2048 characters, no user info, query or fragment. A path prefix is allowed. |
| `flavor` | Only on `prometheus` and `elasticsearch`. |
| `auth` | One of the auth types below. Default `none`. |
| `headers` | Static, non-secret headers such as `X-Scope-OrgID` (at most 20, printable ASCII values). `Authorization`, `Cookie`, `Host`, `Accept`, `Accept-Encoding` and other transport or credential headers are refused. |
| `headersEnv` | Secret headers: header name to env-var name, e.g. `{ "X-Grafana-Token": "MIRAVIZ_GRAFANA_TOKEN" }` (at most 20). Same name rules as `headers`; a header may not be in both. |
| `limits` | Per-source overrides of the fetch limits, default (maximum): `maxSeries` 500 (10000), `maxPointsPerSeries` 11000 (200000), `maxLogLines` 100000 (1000000), `maxSpansPerTrace` 10000 (100000), `maxTracesPerSearch` 100 (1000), `timeoutMs` 30000 (600000; time queued for a free slot counts), `maxResponseBytes` 104857600 (1 GiB; 100 MiB per HTTP response by default, the sum of all pages for Loki and Elasticsearch), `maxConcurrency` 4 in-flight requests (64). Loki and Elasticsearch stop paging after 4 x `timeoutMs` in total and flag the result as truncated. |

Source names are kebab-case ids. `maxResponseBytes` bounds what a connector accepts from a backend; the live server separately caps each response it sends to the page at 32 MiB (see the [security model](security.md)). Hitting a limit truncates the data and flags it (`W_TRUNCATED`); it is never silent.

## Auth

| `auth.type` | Fields | Sends |
| --- | --- | --- |
| `none` | none | nothing |
| `basic` | `userEnv`, `passwordEnv` | `Authorization: Basic base64(user:password)` |
| `bearer` | `tokenEnv` | `Authorization: Bearer <token>` |
| `apikey` | `keyEnv` (Elasticsearch only) | `Authorization: ApiKey <key>` |

Any `auth` other than `none`, and any `headersEnv`, needs an `https:` URL; plain `http:` is allowed only for `127.0.0.1`,
`::1` and `localhost`.

mTLS and cloud IAM are not supported in v1.

## Secrets

Each `...Env` field (and each `headersEnv` value) holds the **name** of an environment variable (`^[A-Z_][A-Z0-9_]*$`).
Values come only from:

- any name defined in `.env.local` in the working directory (`KEY=VALUE` lines, `#` comments, optional quotes, no
  expansion; read only if it resolves inside the working directory and is a regular file), or
- process environment variables whose names start with `MIRAVIZ_` (these win over `.env.local`).

No other environment variable is ever read, so a `miraviz.sources.json` from a cloned repository cannot send, say,
`GITHUB_TOKEN` to its URL. Keep `.env.local` out of git.

`MIRAVIZ_*` variables are not protected that way: any `MIRAVIZ_*` variable exported in your shell can be named by any
`miraviz.sources.json`, including one in a repository you clone, and is sent to the host that file names. Prefer a
per-project `.env.local`; export `MIRAVIZ_*` only for CI or a single command, not globally in a shell profile.

Only the sources a command actually uses are resolved, so a missing variable for an unused source never fails. For a used
source, a name that is neither in `.env.local` nor `MIRAVIZ_`-prefixed is `E_SOURCES_CONFIG` (`env var <NAME> is not
allowed`, with the rule); a missing `MIRAVIZ_` variable or an empty value is `F_AUTH` (`env var <NAME> is not set`; the
name only). Values never appear in specs, snapshots, logs, pages or output.

## Connectors

| `type` | Backends | Data | Query object |
| --- | --- | --- | --- |
| `prometheus` | Prometheus, VictoriaMetrics (`flavor: victoriametrics`), Thanos, Mimir, Cortex | metrics | `{ "expr": "<PromQL or MetricsQL>" }` |
| `loki` | Loki | logs (metrics for LogQL metric queries) | `{ "expr": "<LogQL>", "limit"?: 1-100000 }` |
| `victorialogs` | VictoriaLogs | logs (metrics for `stats` queries) | `{ "expr": "<LogsQL>", "limit"?: 1-100000 }` |
| `elasticsearch` | Elasticsearch 8-9, OpenSearch 2-3 (`flavor: opensearch`) | logs | `{ "index", "query" (DSL), "timeField", "fields": { "message", "level"?, "labels"? } }` |
| `jaeger` | Jaeger, VictoriaTraces | traces | `{ "traceId" }` or `{ "service", "operation"?, "tags"?, "minDuration"?, "limit" }` |
| `tempo` | Grafana Tempo | traces | `{ "traceId" }` or `{ "traceql", "limit" }` |
| `zipkin` | Zipkin | traces | `{ "traceId" }` or `{ "serviceName", "spanName"?, "limit" }` |
| `pyroscope` | Grafana Pyroscope | profiles | `{ "query": "<profile type>{<label selector>}" }` |
| `pprof-http` | Go `net/http/pprof` endpoints | profiles | `{ "profile": "cpu\|heap\|allocs\|goroutine\|mutex\|block", "seconds"?: 1-60 }` |

Notes:

- VictoriaTraces is a `jaeger` source whose `url` includes its Jaeger API prefix.
- Queries never contain absolute times. The time range comes from the spec's `time` (`now-6h` to `now`, or ISO-8601); every connector except `pprof-http` needs it. `pprof-http` captures a profile at fetch time and has no time range.
- A query of the wrong shape is `E_QUERY_SHAPE`; a source of another type than the query was written for is `E_SOURCE_TYPE`.
- Query language help for each backend is in the skill's query guides: [PromQL and MetricsQL](../../plugin/skills/visualize/references/query-guides/promql-metricsql.md), [LogQL](../../plugin/skills/visualize/references/query-guides/logql.md), [LogsQL](../../plugin/skills/visualize/references/query-guides/logsql.md), [Elasticsearch DSL](../../plugin/skills/visualize/references/query-guides/elasticsearch-dsl.md), [TraceQL](../../plugin/skills/visualize/references/query-guides/traceql.md), [Jaeger and Zipkin](../../plugin/skills/visualize/references/query-guides/jaeger-zipkin.md), [Pyroscope](../../plugin/skills/visualize/references/query-guides/pyroscope.md).

## Check a source

```bash
miraviz sources list
miraviz sources test <name>
```

`list` prints name, type, flavor, URL, auth type and the names of `headers` and `headersEnv` (never values or env-var
names). `test` sends one probe request and exits 0 on success or 4 on an `F_*` failure (2 on a config error such as a
disallowed env var).

## Discover names

Before writing a query, list the names the source really has:

```bash
miraviz sources discover prom-prod                                   # metric names (last hour)
miraviz sources discover prom-prod --kind labels --match 'http_requests_total'
miraviz sources discover prom-prod --kind label-values --label service
miraviz sources discover traces --kind operations --service checkout
```

`discover` returns names only, never samples, log lines or spans, and writes no file. What each source type lists
(`--kind`, the first is the default):

| Type | Kinds | `--match` |
| --- | --- | --- |
| `prometheus` | `metrics`, `labels`, `label-values` | series selector, e.g. `{job="api"}` |
| `loki` | `labels`, `label-values` | stream selector, e.g. `{service="api"}` |
| `victorialogs` | `labels` (field names), `label-values` (field values; not `_msg`, `_time`, `_stream`, `_stream_id`), `logs` (streams) | LogsQL filter (default `*`) |
| `elasticsearch` | `labels` (field names from the mapping), `logs` (indices, aliases, data streams) | index pattern (default `*`) |
| `jaeger` | `services`, `operations` (needs `--service`) | not supported |
| `tempo` | `services`, `operations` (`--service` optional), `labels` (tag names such as `span.http.method`), `label-values` | TraceQL |
| `zipkin` | `services`, `operations` (span names, needs `--service`) | not supported |
| `pyroscope` | `profile-types`, `labels`, `label-values` | label selector, e.g. `{service_name="api"}` |
| `pprof-http` | `profile-types` (the fixed list `allocs`, `block`, `cpu`, `goroutine`, `heap`, `mutex`; no request) | not supported |

`--label` names the label (field, attribute) for `label-values`. `--from`/`--to` (default `now-1h` to `now`) set the
time range for backends that take one. Bounds: at most `--limit` names (default 500, max 1000), each name at most 256
bytes (cut names end with `…`), at most 8 MiB read per request (or the source's `maxResponseBytes` when smaller),
`timeoutMs` per request and twice that for the whole command; output stays under 16 KiB. `"truncated": true` says more
names exist: narrow with `--match` or a shorter range. Names are printed exactly as the backend returns them (no trimming
or whitespace collapsing), and any secret value of the source is replaced by `***`. In text output a name with whitespace, a
control, format or invisible character (escape sequences, bidi marks, soft hyphens, fillers, line breaks), blank-looking character or a leading `"` is printed as a quoted JSON string
with those characters written as `\uXXXX`, so a name such as `truncated: true` is always quoted; `--json` writes the same
escapes. The 16 KiB cap counts the escaped output. Exit codes are those of `sources test`, plus 2
for a kind or flag the source type does not support (`E_USAGE`).
