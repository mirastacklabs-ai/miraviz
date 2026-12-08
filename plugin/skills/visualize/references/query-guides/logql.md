# Query guide: LogQL (Loki)

For sources of type `loki`. Signal guide: [logs](../signal-guides/logs.md).

## Discover names first

Never guess a stream label. Before writing `expr`, list the real labels and values (names only):

```text
miraviz sources discover <source> --kind labels --json
miraviz sources discover <source> --kind label-values --label service --json
miraviz sources discover <source> --kind label-values --label level --match '{service="checkout"}' --json
```

Pass the spec's range as `--from`/`--to` when it is not the last hour. Build the stream selector only from `names`.

## The `query` object

```json-fragment
{ "expr": "{app=\"checkout\"} |= \"timeout\"", "limit": 5000 }
```

- `expr`: LogQL, 1-4096 characters; `limit`: 1-100000, optional (lines to fetch; the source's `maxLogLines` caps it).
  No other fields (`E_QUERY_SHAPE`).
- The CLI calls `/loki/api/v1/query_range` with `start`/`end` (from `time`), `step`, and for line queries `limit` and
  `direction=backward`. **A log query returns lines and becomes `log` data; a metric query (`count_over_time`,
  `rate`, `sum by ...`) returns a matrix and becomes `metric` data.** The connector decides by the response type.
- Time is injected: never write absolute times; the `[5m]` in a metric query is the aggregation window, not the range.
- Paging: line queries are fetched 5,000 lines at a time, newest first, until `limit` or `maxLogLines` (100,000), the
  range start, or the response-size cap (`maxResponseBytes` over all pages). Hitting one of them keeps the newest
  lines and reports `W_TRUNCATED` (`maxLogLines`). Loki itself may refuse a big query: `F_LIMIT` (narrow the range,
  tighten the selector) or `F_QUERY` (`max entries limit`).

## Cheatsheet

```text
# a query starts with a stream selector (at least one equality or regex matcher)
{app="checkout", namespace=~"prod|staging"}        = != =~ !~
# line filters, cheapest first
|= "timeout"    != "healthcheck"    |~ "status=(5..)"    !~ "debug"
# parsers and label filters
| json          | logfmt            | pattern "<ip> - <_> \"<method> <path>\""
| level="error" | status >= 500     | duration > 1s       | line_format "{{.msg}}"
# metric queries (these return series, not lines)
count_over_time({app="checkout"} |= "timeout" [5m])
rate({app="checkout"} |= "error" [1m])
sum by (level) (count_over_time({app="checkout"}[5m]))
topk(5, sum by (app) (rate({namespace="prod"}[5m])))
quantile_over_time(0.95, {app="api"} | logfmt | unwrap duration [5m]) by (route)
```

Use a metric query for volume and rates over long ranges, a line query (with `limit`) for tables. Metric queries
keep the fetch tiny. The stream label `level` (or `detected_level`) becomes the entry level; if neither exists, add
`| logfmt` or `| json` and filter on the parsed field instead of relying on `group_by_level`.

## Pitfalls

| Symptom                                                   | Fix                                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `F_QUERY` parse error, or "at least one equality matcher" | start with a selector that has an equality matcher: `{app="x"}`, not `{app=~".*"}` |
| `F_QUERY` on a metric query with no range                 | metric functions need a window: `count_over_time({...}[5m])`                       |
| `E_SIGNAL_CHART_MISMATCH` on `table`                      | the query was a metric query: use a line query for a table                         |
| unreadable per-line labels                                | parse then `by (...)`: only a few low-cardinality labels belong in `sum by`        |

## Examples

Lines to a table (the newest lines first):

```json
{
  "version": "1",
  "title": "Checkout timeouts",
  "ask": "show the timeout errors from checkout in the last hour",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "timeouts": {
      "source": "loki-prod",
      "query": { "expr": "{app=\"checkout\"} |= \"timeout\"", "limit": 2000 }
    }
  },
  "panels": [
    {
      "id": "timeout-lines",
      "title": "Timeout lines",
      "intent": "log-table",
      "data": "timeouts",
      "chart": "table",
      "rationale": "The user wants to read the matching lines, newest first."
    }
  ]
}
```

Volume computed by Loki, stacked by level, nothing to fetch but a matrix:

```json
{
  "version": "1",
  "title": "Checkout log volume",
  "ask": "log volume by level for checkout over the last 6 hours",
  "time": { "from": "now-6h", "to": "now", "step": "5m" },
  "data": {
    "volume": {
      "source": "loki-prod",
      "query": { "expr": "sum by (level) (count_over_time({app=\"checkout\"}[5m]))" }
    }
  },
  "panels": [
    {
      "id": "volume-by-level",
      "title": "Lines per 5 minutes, by level",
      "intent": "log-volume",
      "data": "volume",
      "chart": "bar",
      "rationale": "Loki counts per level; the panel stacks the series by their level label."
    }
  ]
}
```

Discouraged form: lines counted on the spec side. The plan says to push aggregation into live queries, so prefer the metric query above; use this only for small ranges:

```json
{
  "version": "1",
  "title": "Checkout levels",
  "ask": "how many lines per level in the last 30 minutes?",
  "time": { "from": "now-30m", "to": "now" },
  "data": {
    "logs": {
      "source": "loki-prod",
      "query": { "expr": "{app=\"checkout\"}", "limit": 10000 }
    }
  },
  "panels": [
    {
      "id": "levels",
      "title": "Lines per minute, by level",
      "intent": "log-volume",
      "data": "logs",
      "transform": [{ "op": "group_by_level", "step": "1m" }],
      "chart": "bar",
      "rationale": "Short range, so counting the fetched lines per level is cheap."
    }
  ]
}
```
