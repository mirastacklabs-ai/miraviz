# Query guide: TraceQL (Tempo)

For sources of type `tempo`. Signal guide: [traces](../signal-guides/traces.md).

## Discover names first

Never guess a service, span name or attribute. Before writing `traceql`, list the real ones (names only):

```text
miraviz sources discover <source> --json                                          # services
miraviz sources discover <source> --kind operations --service checkout --json     # span names of a service
miraviz sources discover <source> --kind labels --json                            # attributes: resource.x, span.x, intrinsics
miraviz sources discover <source> --kind label-values --label span.http.route --json
```

Pass the spec's range as `--from`/`--to` when it is not the last hour. Use only names from `names`.

## The `query` object

Exactly one of two shapes, never a mix (`E_QUERY_SHAPE`):

```json-fragment
{ "traceId": "5b8efff798038103d269b633813fc60c" }
```

```json-fragment
{ "traceql": "{ resource.service.name = \"checkout\" && duration > 500ms }", "limit": 20 }
```

- `traceId`: 16-32 hex characters; fetches one trace (`GET /api/traces/<id>`), the range is not sent, but the spec still needs `time` (`E_TIME`).
- `traceql`: 1-4096 characters; `limit`: required, 1-100.
- A search runs `GET /api/search` with `q`, `limit` and the range from `time` (whole seconds, start rounded down, end
  up), then fetches **each found trace by id**, so results always carry full spans. At most `limit` traces (and never
  more than `maxTracesPerSearch`, 100) with at most `maxSpansPerTrace` (10,000) spans each; traces are ordered by
  earliest start. Cuts are flagged `W_TRUNCATED`. An unknown id or a trace with no spans is `F_QUERY` (not found).
- Only search is supported. TraceQL metrics functions (`rate()`, `quantile_over_time()` after a `|`) are a different
  Tempo API and are not run: use a Prometheus source for span metrics.

## Cheatsheet

```text
# a span set: braces with a condition on each span; empty braces = every span
{ resource.service.name = "checkout" }              resource attributes (service.name, k8s.pod.name ...)
{ span.http.status_code >= 500 }                    span attributes
{ status = error }          { name = "POST /order" }          { kind = server }          intrinsics
{ duration > 500ms }        { rootName = "GET /checkout" }    { traceDuration > 2s }
# combine in one span: && || ! ; regex with =~ !~ ; unscoped attribute: .http.method = "GET"
{ resource.service.name = "checkout" && status = error }
# structural: the left and right sets must be related spans of one trace
{ resource.service.name = "frontend" } >> { resource.service.name = "payments" && status = error }
#   >> descendant   > child   ~ sibling
# pipelines and aggregates filter whole traces
{ resource.service.name = "checkout" } | count() > 3
{ status = error } | by(resource.service.name) | count() > 1
{ } | avg(duration) > 200ms
```

Durations are written with units (`500ms`, `2s`). Quote string values with `\"` inside the JSON string. Attribute
names are case-sensitive and depend on the instrumentation; if a search finds nothing, widen the condition first
(`{ resource.service.name = "checkout" }`) and check the service name with the user.

## Pitfalls

| Symptom                                      | Fix                                                                         |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| `E_QUERY_SHAPE` "limit"                      | searches need `limit` (1-100)                                               |
| `E_QUERY_SHAPE` with `traceId` and `traceql` | pick one; by id has no other fields                                         |
| `F_QUERY` parse error                        | braces around every condition; strings in double quotes; units on durations |
| `E_TIME`                                     | add `time` to the spec; it is required for by-id queries too                |
| `W_TRUNCATED` on spans or traces             | tighter conditions, shorter range, smaller `limit`                          |

## Examples

Slow checkout traces, as a scatter of duration over time:

```json
{
  "version": "1",
  "title": "Slow checkout traces",
  "ask": "find checkout requests slower than 500 ms in the last hour",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "slow": {
      "source": "tempo-prod",
      "query": {
        "traceql": "{ resource.service.name = \"checkout\" && duration > 500ms }",
        "limit": 50
      }
    }
  },
  "panels": [
    {
      "id": "slow-traces",
      "title": "Slow checkout traces",
      "intent": "trace-list",
      "data": "slow",
      "chart": "scatter",
      "rationale": "One point per matching trace, so outliers and bursts show in time."
    }
  ]
}
```

One trace by id, as a waterfall (`time` is required but not sent):

```json
{
  "version": "1",
  "title": "Trace 5b8efff7",
  "ask": "show trace 5b8efff798038103d269b633813fc60c",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "trace": {
      "source": "tempo-prod",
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
      "rationale": "A single trace the user named; the waterfall shows where the time goes."
    }
  ]
}
```
