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
| `headers` | Static, non-secret headers such as `X-Scope-OrgID` (at most 20). `Authorization`, `Cookie`, `Host` and other transport or credential headers are refused. |
| `limits` | Per-source overrides of the fetch limits: `maxSeries` (500), `maxPointsPerSeries` (11000), `maxLogLines` (100000), `maxSpansPerTrace` (10000), `maxTracesPerSearch` (100), `timeoutMs` (30000), `maxResponseBytes` (104857600, 100 MiB per HTTP response), `maxConcurrency` (4 in-flight requests). |

Source names are kebab-case ids. `maxResponseBytes` bounds what a connector accepts from a backend; the live server separately caps each response it sends to the page at 32 MiB (see the [security model](security.md)). Hitting a limit truncates the data and flags it (`W_TRUNCATED`); it is never silent.

## Auth

| `auth.type` | Fields | Sends |
| --- | --- | --- |
| `none` | none | nothing |
| `basic` | `userEnv`, `passwordEnv` | `Authorization: Basic base64(user:password)` |
| `bearer` | `tokenEnv` | `Authorization: Bearer <token>` |
| `apikey` | `keyEnv` (Elasticsearch only) | `Authorization: ApiKey <key>` |

mTLS and cloud IAM are not supported in v1.

## Secrets

Each `...Env` field holds the **name** of an environment variable (`^[A-Z_][A-Z0-9_]*$`). The values come from the process
environment or from a `.env.local` file in the working directory (`KEY=VALUE` lines, `#` comments, optional quotes, no
expansion). The environment wins when both define a name. Keep `.env.local` out of git.

Only the sources a command actually uses are resolved, so a missing variable for an unused source never fails. A missing or
empty variable for a used source is `F_AUTH` (`env var <NAME> is not set`; the name only). Values never appear in specs,
snapshots, logs, pages or output.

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

`list` prints name, type, flavor, URL, auth type and header names (never values). `test` sends one probe request and
exits 0 on success or 4 on an `F_*` failure.
