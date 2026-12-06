# Spec reference (v1)

Source of truth: `schema/v1.json`. Every object rejects unknown fields (`E_UNKNOWN_FIELD`). File name:
`<name>.miraviz.json`, at most 256 KiB, valid JSON with no duplicate keys (`E_SPEC_PARSE`).

Fence convention in this file: a `json` block is a complete spec that the real validator accepts (checked by a test);
`json invalid=CODE` is a complete spec that fails with exactly that code; `json-fragment` is a piece shown out of
context (not checked, for example anything that needs a configured source).

## Common types

| Name      | Rule                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------ |
| Id        | `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, 1-48 chars. Used for data ids, panel ids and source names             |
| LabelName | `^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$`                                                                    |
| PlainText | no control characters; shown as text, never markup                                                     |
| Duration  | one unit: `^[1-9][0-9]{0,8}(ms\|s\|m\|h\|d\|w)$`, at most 3650 d (`30s`, `5m`, `1h`, `7d`)             |
| IsoTime   | `2026-12-06T10:00:00Z` (timezone required: `Z` or `+01:00`); must be a real date, 1970 to 2100         |
| TimeExpr  | `now`, `now-<Duration>` (`now-6h`), or IsoTime                                                         |
| Unit      | PlainText, 1-32 chars. Known units (`seconds`, `bytes`, `percent`, `ratio`, ...) get scaled formatting |

## Top level

| Field     | Type                   | Required    | Notes                                                                                                  |
| --------- | ---------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `$schema` | string                 | no          | at most 256 chars, any value                                                                           |
| `version` | `"1"`                  | yes         |                                                                                                        |
| `title`   | PlainText              | yes         | 1-120 chars                                                                                            |
| `ask`     | PlainText              | yes         | 1-500 chars; the user's ask, shown in the page header                                                  |
| `time`    | TimeRange              | conditional | required when a source entry uses a time-ranged source (every type except `pprof-http`), else `E_TIME` |
| `data`    | object Id -> DataEntry | yes         | 1-16 entries                                                                                           |
| `layout`  | `{ "columns": 1-4 }`   | no          | default 1; panels fill row by row in spec order                                                        |
| `theme`   | `"light"` or `"dark"`  | no          | default `light`; `render --theme` overrides                                                            |
| `panels`  | Panel[]                | yes         | 1-12; ids unique (`E_DUPLICATE_ID`)                                                                    |

## `time`

```json-fragment
{ "from": "now-6h", "to": "now", "step": "1m" }
```

`from` and `to` are TimeExpr; `from` must be before `to` (`E_TIME`). `step` (optional Duration) pins the query step
of metric queries; without it the CLI picks about 1000 points per range. Files ignore `time`.

## `data` entries

Exactly one of two shapes. Both accept `metricType` (`counter | gauge | histogram | summary | unknown`) to override
the inferred metric type (metric data only).

| Shape  | Fields                                                                                                                                    |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| file   | `file`: 1-1024 chars, relative to the spec's directory, must stay under the working directory (`E_PATH`)                                  |
| source | `source`: a name in `miraviz.sources.json` (`E_SOURCE_UNKNOWN`); `query`: object whose shape depends on the source type (`E_QUERY_SHAPE`) |

Queries never contain absolute times; the CLI adds the range from `time`. `limit` is capped by the source's own limit.

| Source type                                        | `query` shape                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prometheus` (also VictoriaMetrics, Thanos, Mimir) | `{ "expr": "<PromQL/MetricsQL>" }`, 1-4096 chars                                                                                                                                                                                                                                               |
| `loki`                                             | `{ "expr": "<LogQL>", "limit"?: 1-100000 }`                                                                                                                                                                                                                                                    |
| `victorialogs`                                     | `{ "expr": "<LogsQL>", "limit"?: 1-100000 }`                                                                                                                                                                                                                                                   |
| `elasticsearch` (also OpenSearch)                  | `{ "index": "logs-*", "query": { <query DSL> }, "timeField": "@timestamp", "fields": { "message": "message", "level"?: "log.level", "labels"?: ["service.name"] } }`. `index`: letters, digits, `. * , : + -`, no leading `_` (or exactly `_all`); `query` at most 16 KiB; `labels` at most 20 |
| `jaeger` (also VictoriaTraces)                     | by id: `{ "traceId": "<16-32 hex>" }`, or search: `{ "service": "api", "operation"?: "GET /x", "tags"?: { "k": "v" }, "minDuration"?: "500ms", "limit": 1-100 }`                                                                                                                               |
| `tempo`                                            | `{ "traceId": "<16-32 hex>" }` or `{ "traceql": "{ resource.service.name = \"api\" }", "limit": 1-100 }`                                                                                                                                                                                       |
| `zipkin`                                           | `{ "traceId": "<16-32 hex>" }` or `{ "serviceName": "api", "spanName"?: "get", "limit": 1-100 }`                                                                                                                                                                                               |
| `pyroscope`                                        | `{ "query": "process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name=\"api\"}" }` (`<profile type>{<selector>}`)                                                                                                                                                                              |
| `pprof-http`                                       | `{ "profile": "cpu\|heap\|allocs\|goroutine\|mutex\|block", "seconds"?: 1-60 }` (`seconds` only for `cpu`, default 10)                                                                                                                                                                         |

A trace query is either the by-id shape or the search shape, never a mix. A source of another type than the query
was written for gives `E_SOURCE_TYPE`.

```json-fragment
{
  "version": "1",
  "title": "Checkout errors",
  "ask": "5xx rate per service in checkout, last 6 hours",
  "time": { "from": "now-6h", "to": "now" },
  "data": {
    "errors": {
      "source": "prom-prod",
      "query": { "expr": "sum by (service) (rate(http_requests_total{code=~\"5..\"}[5m]))" }
    },
    "slow-logs": {
      "source": "loki-prod",
      "query": { "expr": "{app=\"checkout\"} |= \"timeout\"", "limit": 5000 }
    }
  },
  "layout": { "columns": 2 },
  "theme": "dark",
  "panels": [
    {
      "id": "errors-per-service",
      "title": "5xx rate",
      "intent": "trend",
      "data": "errors",
      "chart": "line",
      "encoding": { "y": { "unit": "ratio" }, "color": "service" },
      "rationale": "Already a per-service rate from the query, so a trend line per service."
    },
    {
      "id": "timeout-volume",
      "title": "Timeout log volume",
      "intent": "log-volume",
      "data": "slow-logs",
      "transform": [{ "op": "group_by_level", "step": "5m" }],
      "chart": "bar",
      "rationale": "Count timeout lines over time, stacked by level."
    }
  ]
}
```

A log file works the same way: `group_by_level` turns the lines into a stacked volume chart, and a `log-table` panel
shows the lines.

```json
{
  "version": "1",
  "title": "Log volume",
  "ask": "how many log lines per level over time?",
  "data": { "app": { "file": "app-logs.ndjson" } },
  "panels": [
    {
      "id": "volume",
      "title": "Log volume by level",
      "intent": "log-volume",
      "data": "app",
      "transform": [{ "op": "group_by_level", "step": "1m" }],
      "chart": "bar",
      "rationale": "Count lines per minute, stacked by level."
    },
    {
      "id": "lines",
      "title": "Log lines",
      "intent": "log-table",
      "data": "app",
      "chart": "table",
      "rationale": "The newest lines for context."
    }
  ]
}
```

## Panels

| Field       | Type        | Required | Notes                                                                                                                                                                                                                 |
| ----------- | ----------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | Id          | yes      | unique among panels                                                                                                                                                                                                   |
| `title`     | PlainText   | yes      | 1-80 chars                                                                                                                                                                                                            |
| `intent`    | enum        | yes      | `trend distribution ranking comparison composition correlation single-value log-volume log-table trace-waterfall trace-list flame flame-diff`                                                                         |
| `data`      | Id or Id[]  | yes      | a data id, or 1-4 unique ids; each must exist (`E_UNKNOWN_DATA_REF`)                                                                                                                                                  |
| `transform` | Transform[] | no       | at most 8, applied to each data entry independently, in order                                                                                                                                                         |
| `chart`     | enum        | yes      | `line area area-stacked bar bar-horizontal bar-grouped bar-stacked line-dual-axis scatter histogram heatmap boxplot stat gauge table waterfall flamegraph`; must be allowed for the intent (see representation rules) |
| `encoding`  | object      | no       | see below                                                                                                                                                                                                             |
| `rationale` | PlainText   | yes      | 1-200 chars; shown as the panel subtitle                                                                                                                                                                              |

Schema constraints (violations are `E_SCHEMA`):

- `chart: "line-dual-axis"`, or `chart: "scatter"` with `intent: "correlation"`: `data` is an array of exactly 2.
- Intents `flame`, `flame-diff`, `trace-waterfall`, `trace-list`, `log-table`, `single-value`: `data` is one id
  (a string or an array of length 1).
- A `diff` transform needs a panel with exactly one data entry.
- `encoding.y2` only with `line-dual-axis`; `encoding.x` only with `scatter`.

### `encoding`

| Field   | Type                | Notes                                                                               |
| ------- | ------------------- | ----------------------------------------------------------------------------------- |
| `x`     | `{ unit?, scale? }` | scatter only: values of `data[0]`                                                   |
| `y`     | `{ unit?, scale? }` | primary value axis (`data[0]` for dual axis)                                        |
| `y2`    | `{ unit?, scale? }` | `line-dual-axis` only (`data[1]`)                                                   |
| `color` | LabelName           | label that names and colours the series; must exist in the data (`E_UNKNOWN_LABEL`) |

`unit` is a Unit and overrides the dataset unit; `scale` is `linear` (default) or `log`.

```json
{
  "version": "1",
  "title": "Latency vs traffic",
  "ask": "does p99 latency follow request rate?",
  "data": {
    "latency": { "file": "p99-latency.json" },
    "traffic": { "file": "request-rate.json" }
  },
  "panels": [
    {
      "id": "latency-vs-rps",
      "title": "p99 latency and request rate",
      "intent": "correlation",
      "data": ["latency", "traffic"],
      "transform": [{ "op": "sum", "by": [] }],
      "chart": "line-dual-axis",
      "encoding": { "y": { "unit": "seconds" }, "y2": { "unit": "requests/s", "scale": "log" } },
      "rationale": "Two signals on one timeline, each with its own axis, to see whether they move together."
    }
  ]
}
```

A panel's `transform` runs on every input, so both inputs here are already gauges (p99 and a request rate, for
example from a recording rule). A raw counter input would need a `rate` that is also valid for the other input
(`E_COUNTER_NO_RATE`); otherwise use two panels.

## Transforms

Closed set; each op object accepts only the fields below. An op on the wrong kind gives `E_TRANSFORM_KIND`.
Labels in `by` / `label` must exist at that step (`E_UNKNOWN_LABEL`). Ops run in Node, in order.

| Op                       | Fields                                                                                                                                             | Applies to              | Result                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `rate`                   | none                                                                                                                                               | metric                  | per-second rate; counters                                                                                                       |
| `increase`               | none                                                                                                                                               | metric                  | increase per interval                                                                                                           |
| `sum` `avg` `min` `max`  | `by`: LabelName[] (0-16, unique; `[]` = one series)                                                                                                | metric                  | aggregate over series                                                                                                           |
| `histogram_quantile`     | `q`: 0-1; `by?`: LabelName[]                                                                                                                       | metric (histogram)      | quantile series                                                                                                                 |
| `percentile`             | `q`: 0-1; `by?`; `step?`: Duration                                                                                                                 | metric (raw samples)    | quantile per bucket, or one point                                                                                               |
| `topk` `bottomk`         | `k`: integer 1-100; `by`: `max`, `avg` or `last`                                                                                                   | metric                  | keep k series                                                                                                                   |
| `filter`                 | `label`; `operator`: `=` `!=` `=~` `!~`; `value` (at most 256 chars)                                                                               | metric, log             | keep matching series/entries; log pseudo-label `level`; regex is anchored, no backreferences, lookarounds or nested quantifiers |
| `window`                 | `start`, `end`: IsoTime; `start` must be before `end`: otherwise `E_TIME` at `/panels/<i>/transform/<j>/end` (the schema does not check the order) | metric, log, trace      | keep data in `[start, end)`                                                                                                     |
| `resample`               | `step`: Duration                                                                                                                                   | metric                  | average per bucket                                                                                                              |
| `count_over_time`        | `step?`: Duration; `by?`: LabelName[]                                                                                                              | log -> metric           | entries per bucket                                                                                                              |
| `group_by_level`         | `step?`: Duration                                                                                                                                  | log -> metric           | entries per bucket per level                                                                                                    |
| `bucketize`              | `buckets?`: integer 2-100 (default 20); `scale?`: `linear` or `log`                                                                                | metric -> histogram     | turns raw values into buckets for histogram or heatmap                                                                          |
| `self_time` `total_time` | none                                                                                                                                               | profile -> metric       | per-frame self or total time                                                                                                    |
| `diff`                   | `baseline`: data id of another profile entry (`E_UNKNOWN_DATA_REF`)                                                                                | profile -> profile-diff | flame diff vs baseline; same unit required                                                                                      |

```json-fragment
{
  "version": "1",
  "title": "CPU regression",
  "ask": "what got slower between the two CPU profiles?",
  "data": {
    "before": { "file": "cpu-before.pprof" },
    "after": { "file": "cpu-after.pprof" }
  },
  "panels": [
    {
      "id": "cpu-diff",
      "title": "CPU profile diff",
      "intent": "flame-diff",
      "data": "after",
      "transform": [{ "op": "diff", "baseline": "before" }],
      "chart": "flamegraph",
      "rationale": "Two profiles of the same program; a flame diff shows where time moved."
    }
  ]
}
```

## Invalid examples

An extra field is rejected:

```json invalid=E_UNKNOWN_FIELD
{
  "version": "1",
  "title": "Bad",
  "ask": "show something",
  "data": { "m": { "file": "m.json" } },
  "panels": [
    {
      "id": "p1",
      "title": "Panel",
      "intent": "trend",
      "data": "m",
      "chart": "line",
      "color": "service",
      "rationale": "color belongs inside encoding"
    }
  ]
}
```

A value outside its enum or range is rejected (here `q` above 1):

```json invalid=E_SCHEMA
{
  "version": "1",
  "title": "Bad",
  "ask": "show something",
  "data": { "m": { "file": "m.json" } },
  "panels": [
    {
      "id": "p1",
      "title": "Panel",
      "intent": "trend",
      "data": "m",
      "transform": [{ "op": "histogram_quantile", "q": 95 }],
      "chart": "line",
      "rationale": "q is a fraction between 0 and 1"
    }
  ]
}
```

## Limits to remember

At most 16 data entries, 12 panels, 4 data ids per panel, 8 transforms per panel, 20 series per line/area axis,
256 KiB per spec. Profile output is capped at 4 KB, `validate` at 50 diagnostics, output files at 25 MiB.
