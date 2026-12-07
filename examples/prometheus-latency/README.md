# prometheus-latency

A snapshot from a live Prometheus (the integration stack, synthetic data): a p95 line per service and a latency heatmap over time. `data/*.snapshot.json` were written by `miraviz fetch` and are read like any data file; the query, source name and range are inside them (`miraviz profile data/p95.snapshot.json`).

To query a live Prometheus instead, replace each `file` entry by `{ "source": "<name>", "query": { "expr": "..." } }` (a `miraviz.sources.json` names the source) and add a `time` range. The queries used were:

- `histogram_quantile(0.95, sum by (service, le) (rate(http_request_duration_seconds_bucket{service=~"svc-0[0-3]"}[5m])))`
- `label_replace(sum by (le) (rate(http_request_duration_seconds_bucket{service=~"svc-0[0-3]"}[5m])), "__name__", "http_request_duration_seconds_bucket", "le", ".*")`

Try it:

    miraviz examples copy prometheus-latency
    miraviz validate prometheus-latency/spec.miraviz.json
    miraviz render prometheus-latency/spec.miraviz.json --html
