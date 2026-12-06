# Signal guide: metrics

Time series: a metric name, labels, and (timestamp, value) points. Files (Prometheus matrix JSON, VictoriaMetrics
export, OTLP JSON, CSV) and `prometheus` sources (Prometheus, VictoriaMetrics, Thanos, Mimir, Cortex) both end as
`metric` data. Chart rules are in [representation rules](../representation-rules.md); the query language is in the
[PromQL/MetricsQL guide](../query-guides/promql-metricsql.md). Fence convention: `json` blocks are complete specs
checked by the real validator; `json invalid=CODE` fails with exactly that code.

## Question -> intent -> chart

| The user asks                                  | Intent         | Chart                                            | Typical transforms                                                |
| ---------------------------------------------- | -------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| "how did X change over time?"                  | `trend`        | `line` (`area` for a filled single series)       | counter: `rate`; many series: `topk` or `sum by`                  |
| "p95 / p99 latency over time"                  | `trend`        | `line`                                           | histogram: `histogram_quantile` with `by: ["service"]`            |
| "how is latency spread?"                       | `distribution` | `heatmap` (over time) or `histogram` (one shape) | histogram data as is; raw gauge values: `bucketize`              |
| "which services are highest?"                  | `ranking`      | `bar-horizontal`                                 | `rate`, `sum by`, then `topk` (last value is ranked)              |
| "this week vs last week", "prod vs staging"    | `comparison`   | `line` (1-4 entries overlaid) or `bar-grouped`   | same transform for every entry (a panel's ops run on each entry)  |
| "what share of traffic is each status/service" | `composition`  | `area-stacked` or `bar-stacked`                  | stack rates or counts only: `rate` then `sum by`                  |
| "does A follow B?" (two signals)               | `correlation`  | `line-dual-axis` (or `scatter`), exactly 2 ids   | both entries already comparable (gauges); separate `unit`s        |
| "what is it right now?"                        | `single-value` | `stat` (`gauge` for percent or ratio)            | `sum` with `by: []` for one number                                |

## Typical transforms

- **Counters** (`*_total`, profile says `counter: use rate`): `rate` in the query (`rate(x[5m])`) for a source, or
  `{ "op": "rate" }` as the first transform for a file. Without it: `E_COUNTER_NO_RATE`. If the profile guessed
  wrong, set `"metricType": "gauge"` on the data entry.
- **Histograms** (`*_bucket` series with an `le` label): `histogram_quantile` (`q` is 0-1, `by` lists the labels to
  keep, default all but `le` and `__name__`) for a percentile trend, or intent `distribution` with `heatmap`. For a
  source, query `sum by (le, service) (rate(x_bucket[5m]))` so fewer series are fetched. Plotting buckets as lines:
  `E_HIST_RAW_BUCKETS`.
- **Raw samples** (gauge values, a CSV of latencies): `bucketize` (2-100 `buckets`, `scale` `linear` or `log`) makes
  a histogram for `distribution`; `percentile` (`q`, optional `by` and `step`) gives a quantile per bucket.
- **Too many series** (`E_TOO_MANY_SERIES`, over 20 on a line/area axis): `sum by` a label you care about, or
  `topk` (`k` 1-100, `by` `max`, `avg` or `last`). Prefer doing it in the query.
- **Gaps and noise**: `resample` (`step`, average per bucket) smooths and fills coarse charts; `window`
  (`start`, `end` ISO times) zooms in after the fetch.
- Label names in `by`, `filter.label` and `encoding.color` must come from the `profile` output
  (`E_UNKNOWN_LABEL`); after `sum by [service]` only `service` remains.

## Pitfalls and fixes

| Symptom                                   | Code                       | Fix                                                                                          |
| ----------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------- |
| flat staircase line of a counter          | `E_COUNTER_NO_RATE`        | add `rate` (query or first transform)                                                        |
| `le` buckets drawn as lines               | `E_HIST_RAW_BUCKETS`       | `histogram_quantile`, or `distribution` + `heatmap`                                          |
| spaghetti chart                           | `E_TOO_MANY_SERIES`        | `topk` / `sum by`; aggregate in the query                                                    |
| seconds and requests on one axis          | `E_UNIT_MIX`               | `line-dual-axis` with intent `correlation`, or two panels                                    |
| values from 1 to 1e9                      | `W_LOG_SCALE`              | `"encoding": { "y": { "scale": "log" } }`                                                    |
| holes in lines                            | `W_GAPS`                   | tell the user; coarser step or `resample`                                                    |
| stacked gauges                            | `W_STACKED_GAUGE`          | stack only rates and counts; otherwise `line`                                                |
| fetch stopped early                       | `W_TRUNCATED`, `F_LIMIT`   | `sum by`, narrower `time`, or pin a larger `time.step` (more than 11,000 points per series) |

## Example 1: counter to a stacked rate

A counter file must be rated before it is shown. Stacking per-service rates is valid because rates add up.

```json
{
  "version": "1",
  "title": "5xx by service",
  "ask": "how are 5xx errors split between services?",
  "data": { "errors": { "file": "errors.json" } },
  "panels": [
    {
      "id": "errors-by-service",
      "title": "5xx per second, by service",
      "intent": "composition",
      "data": "errors",
      "transform": [{ "op": "rate" }, { "op": "sum", "by": ["service"] }],
      "chart": "area-stacked",
      "rationale": "Counter turned into a rate, then summed per service; rates add up, so stacking shows the split."
    }
  ]
}
```

The same file plotted raw is rejected:

```json invalid=E_COUNTER_NO_RATE
{
  "version": "1",
  "title": "5xx by service",
  "ask": "how are 5xx errors split between services?",
  "data": { "errors": { "file": "errors.json" } },
  "panels": [
    {
      "id": "errors-raw",
      "title": "5xx",
      "intent": "trend",
      "data": "errors",
      "chart": "line",
      "rationale": "Raw counter by mistake."
    }
  ]
}
```

## Example 2: histogram to a percentile and a heatmap

One histogram entry feeds two panels: a p95 line per service, and the full distribution over time. Keep `by` to
the labels you want as series (here `service`).

```json
{
  "version": "1",
  "title": "Request latency",
  "ask": "p95 latency per service, and how latency is spread",
  "data": { "latency": { "file": "latency.json" } },
  "layout": { "columns": 2 },
  "panels": [
    {
      "id": "p95-by-service",
      "title": "p95 latency",
      "intent": "trend",
      "data": "latency",
      "transform": [{ "op": "histogram_quantile", "q": 0.95, "by": ["service"] }],
      "chart": "line",
      "encoding": { "y": { "unit": "seconds" }, "color": "service" },
      "rationale": "Histogram buckets turned into a p95 per service; a line shows how it moves."
    },
    {
      "id": "latency-heatmap",
      "title": "Latency distribution",
      "intent": "distribution",
      "data": "latency",
      "chart": "heatmap",
      "rationale": "The bucket series give the whole distribution over time, which a single percentile hides."
    }
  ]
}
```

Plotting the buckets as lines is the classic mistake:

```json invalid=E_HIST_RAW_BUCKETS
{
  "version": "1",
  "title": "Request latency",
  "ask": "latency per service",
  "data": { "latency": { "file": "latency.json" } },
  "panels": [
    {
      "id": "latency-raw",
      "title": "Latency",
      "intent": "trend",
      "data": "latency",
      "chart": "line",
      "rationale": "Buckets plotted directly by mistake."
    }
  ]
}
```

## Example 3: raw values to a histogram, and two signals on two axes

`bucketize` turns raw values (a gauge) into histogram buckets; here the request-rate samples become a distribution.

```json
{
  "version": "1",
  "title": "Request rate spread",
  "ask": "what request rates are typical?",
  "data": { "traffic": { "file": "request-rate.json" } },
  "panels": [
    {
      "id": "rate-histogram",
      "title": "Request rate distribution",
      "intent": "distribution",
      "data": "traffic",
      "transform": [{ "op": "bucketize", "buckets": 10 }],
      "chart": "histogram",
      "rationale": "Raw rate samples bucketed into 10 bins to show which rates are common."
    }
  ]
}
```

Two signals with different units go on a dual axis (exactly 2 data ids, intent `correlation`); see the example
in the [spec reference](../spec-reference.md#encoding) (p99 latency against request rate).
