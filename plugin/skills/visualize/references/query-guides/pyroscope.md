# Query guide: Pyroscope (and pprof-http)

For sources of type `pyroscope` (Grafana Pyroscope) and `pprof-http` (a Go service's `/debug/pprof`). Signal
guide: [profiles](../signal-guides/profiles.md).

## Discover names first

Never guess a profile type or label. Before writing `query`, list the real ones (names only):

```text
miraviz sources discover <source> --json                                        # profile types (Pyroscope ids; pprof-http: the fixed list)
miraviz sources discover <source> --kind labels --json                          # Pyroscope label names
miraviz sources discover <source> --kind label-values --label service_name --json
```

Write the profile type exactly as listed (for example `process_cpu:cpu:nanoseconds:cpu:nanoseconds`).

## Pyroscope

```json-fragment
{ "query": "process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name=\"checkout\"}" }
```

- `query`: `<profile type>{<label selector>}`, 1-4096 characters; nothing else (`E_QUERY_SHAPE`). The CLI splits it at the
  first `{`, so always write the braces, and use `{}` for no filter.
- The range from `time` (milliseconds) is injected; Pyroscope **merges all samples of the range into one profile**.
  The result is a single flame graph, not a time series. `time` is required (`E_TIME`).
- Profile type is `<name>:<sample type>:<sample unit>:<period type>:<period unit>`. Common ones (the exact set depends
  on what the app sends; ask the user or use a known one):

| Profile               | Type string                                   | Unit  |
| --------------------- | --------------------------------------------- | ----- |
| CPU                   | `process_cpu:cpu:nanoseconds:cpu:nanoseconds` | time  |
| Heap, bytes allocated | `memory:alloc_space:bytes:space:bytes`        | bytes |
| Heap in use           | `memory:inuse_space:bytes:space:bytes`        | bytes |
| Allocations, count    | `memory:alloc_objects:count:space:bytes`      | count |
| Goroutines            | `goroutine:goroutine:count:goroutine:count`   | count |

- Selector: Prometheus-style matchers on profile labels: `{service_name="checkout"}`, `{service_name="checkout",
version="v2", region=~"eu-.*"}`; operators `=`, `!=`, `=~`, `!~`. `service_name` is the usual application label.
- The response is a protobuf `Profile` (pprof) parsed by the CLI. Failures: `F_QUERY` (bad type or selector), `F_AUTH`,
  `F_UNREACHABLE`. A profile with no samples renders empty: check type, labels and range with the user.
- A before/after comparison is two entries over the same `time` with different selectors (for example `version`),
  and `diff` on the panel.

## pprof-http

```json-fragment
{ "profile": "cpu", "seconds": 15 }
```

- `profile`: `cpu`, `heap`, `allocs`, `goroutine`, `mutex` or `block`; `seconds`: integer 1-60, **only for `cpu`**
  (default 10). The CLI calls `GET /debug/pprof/<profile>` on the source, which captures on the spot: the fetch takes
  `seconds` plus the timeout margin, and it needs no `time` (`pprof-http` is the one type without a time range).
- The source `url` is the service base, without `/debug/pprof`. Each fetch is a new capture: profile the same
  entry again only after another `fetch`.

## Examples

A CPU flame graph from Pyroscope:

```json
{
  "version": "1",
  "title": "Checkout CPU",
  "ask": "where does checkout spend CPU in the last hour?",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "cpu": {
      "source": "pyroscope-prod",
      "query": { "query": "process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name=\"checkout\"}" }
    }
  },
  "panels": [
    {
      "id": "cpu-flame",
      "title": "Checkout CPU flame graph",
      "intent": "flame",
      "data": "cpu",
      "chart": "flamegraph",
      "rationale": "All CPU samples of the last hour merged into one flame graph; width is time spent."
    }
  ]
}
```

Two versions of a service compared:

```json
{
  "version": "1",
  "title": "Checkout CPU v1 vs v2",
  "ask": "did checkout v2 get slower than v1 on CPU?",
  "time": { "from": "now-1h", "to": "now" },
  "data": {
    "before": {
      "source": "pyroscope-prod",
      "query": {
        "query": "process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name=\"checkout\",version=\"v1\"}"
      }
    },
    "after": {
      "source": "pyroscope-prod",
      "query": {
        "query": "process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name=\"checkout\",version=\"v2\"}"
      }
    }
  },
  "panels": [
    {
      "id": "cpu-diff",
      "title": "CPU diff, v2 against v1",
      "intent": "flame-diff",
      "data": "after",
      "transform": [{ "op": "diff", "baseline": "before" }],
      "chart": "flamegraph",
      "rationale": "Same service and range, two versions; frames whose share grew or shrank are coloured."
    }
  ]
}
```

A capture from a Go service (no `time`):

```json
{
  "version": "1",
  "title": "Live CPU capture",
  "ask": "capture 15 seconds of CPU from the service now",
  "data": {
    "cpu": { "source": "app-pprof", "query": { "profile": "cpu", "seconds": 15 } }
  },
  "panels": [
    {
      "id": "cpu-flame",
      "title": "CPU, 15 s capture",
      "intent": "flame",
      "data": "cpu",
      "chart": "flamegraph",
      "rationale": "A fresh 15 second CPU profile from the running service."
    }
  ]
}
```
