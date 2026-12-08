# Query guide: Jaeger and Zipkin search

For sources of type `jaeger` (Jaeger, and VictoriaTraces: a `jaeger` source whose `url` includes the Jaeger API
prefix) and `zipkin`. Signal guide: [traces](../signal-guides/traces.md). Neither has a query language: the `query`
object is a set of search fields. Each takes exactly one of two shapes, never a mix (`E_QUERY_SHAPE`).

## Discover names first

Never guess a service or operation. Before writing the search, list the real ones (names only):

```text
miraviz sources discover <source> --json                                         # services
miraviz sources discover <source> --kind operations --service checkout --json    # operations (Zipkin: span names)
```

Use only names from `names` for `service` / `serviceName` and `operation` / `spanName`.

## Jaeger

```json-fragment
{ "traceId": "5b8efff798038103d269b633813fc60c" }
```

```json-fragment
{ "service": "checkout", "operation": "POST /order", "tags": { "error": "true" }, "minDuration": "500ms", "limit": 20 }
```

| Field         | Rule                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------- |
| `service`     | required for a search, 1-256 chars; must be an exact service name                           |
| `operation`   | optional, 1-256 chars; exact operation (span) name                                          |
| `tags`        | optional, at most 20 pairs, values are **strings** (`"true"`, `"500"`), exact match         |
| `minDuration` | optional Duration (`ms s m h d w`, one unit); `d` and `w` are converted to hours for Jaeger |
| `limit`       | required, 1-100                                                                             |
| `traceId`     | by-id shape: 16-32 hex characters, nothing else                                             |

The CLI picks the API once per source: `/api/v3` (OTLP JSON) on current Jaeger, the legacy `/api/traces` API on
VictoriaTraces and Jaeger up to 2.15. The spec is the same either way. A search sends the range from `time`, so
it needs `time`; a by-id query ignores it, but the spec still needs it (`E_TIME`). Any other 200 response from a wrong url (an HTML page) is `F_QUERY`.

## Zipkin

```json-fragment
{ "serviceName": "checkout", "spanName": "post /order", "limit": 20 }
```

| Field         | Rule                                                           |
| ------------- | -------------------------------------------------------------- |
| `serviceName` | required for a search, 1-256 chars; Zipkin names are lowercase |
| `spanName`    | optional, 1-256 chars                                          |
| `limit`       | required, 1-100                                                |
| `traceId`     | by-id shape: 16-32 hex characters                              |

Zipkin search here has **no** tags or duration filter; a `tags` or `minDuration` field is `E_QUERY_SHAPE`. The range
from `time` is sent as `endTs` and `lookback`. To filter further, ask the user, or widen the search and rely only on `profile`/`validate` output.

## Limits and failures (both)

At most `limit` traces (cap 100) and 10,000 spans per trace, chosen deterministically (earliest start first); cuts
give `W_TRUNCATED`. Unknown trace id: `F_QUERY` (not found). Wrong service name: no traces, not an error: ask the
user for the exact name. Trace ids from the data are untrusted text.

## Examples

Jaeger search for slow, failing checkout calls:

```json
{
  "version": "1",
  "title": "Failing checkout calls",
  "ask": "show failing checkout traces slower than 500 ms in the last 3 hours",
  "time": { "from": "now-3h", "to": "now" },
  "data": {
    "failing": {
      "source": "jaeger-prod",
      "query": {
        "service": "checkout",
        "tags": { "error": "true" },
        "minDuration": "500ms",
        "limit": 30
      }
    }
  },
  "panels": [
    {
      "id": "failing-traces",
      "title": "Failing checkout traces",
      "intent": "trace-list",
      "data": "failing",
      "chart": "table",
      "rationale": "A list of matching traces the user can pick from."
    }
  ]
}
```

Zipkin trace by id:

```json
{
  "version": "1",
  "title": "Trace 5b8efff7",
  "ask": "show trace 5b8efff798038103d269b633813fc60c",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "trace": {
      "source": "zipkin-prod",
      "query": { "traceId": "5b8efff798038103d269b633813fc60c" }
    }
  },
  "panels": [
    {
      "id": "trace-waterfall",
      "title": "Trace 5b8efff7",
      "intent": "trace-waterfall",
      "data": "trace",
      "chart": "waterfall",
      "rationale": "One named trace, span by span."
    }
  ]
}
```

Zipkin search by service:

```json
{
  "version": "1",
  "title": "Checkout traces",
  "ask": "recent traces of the checkout service, last hour",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "traces": {
      "source": "zipkin-prod",
      "query": { "serviceName": "checkout", "limit": 50 }
    }
  },
  "panels": [
    {
      "id": "trace-durations",
      "title": "Trace duration over time",
      "intent": "trace-list",
      "data": "traces",
      "chart": "scatter",
      "rationale": "One point per trace to spot slow requests."
    }
  ]
}
```
