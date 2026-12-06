# The spec

A spec is a small JSON file named `<name>.miraviz.json` (at most 256 KiB, no duplicate keys, no unknown fields). It states
**what to show**, not how to draw it: where the data comes from, which transforms to apply, and which chart fits which
intent. The CLI draws it from the actual data. `schema/v1.json` is the source of truth.

```json
{
  "version": "1",
  "title": "Service latency",
  "ask": "p95 latency per service over the last day",
  "data": { "latency": { "file": "latency.json" } },
  "layout": { "columns": 1 },
  "theme": "light",
  "panels": [
    {
      "id": "p95-by-service",
      "title": "p95 latency",
      "intent": "trend",
      "data": "latency",
      "transform": [
        { "op": "histogram_quantile", "q": 0.95, "by": ["service"] },
        { "op": "topk", "k": 10, "by": "max" }
      ],
      "chart": "line",
      "encoding": { "y": { "unit": "seconds", "scale": "linear" }, "color": "service" },
      "rationale": "Histogram metric; per-service trend, so a p95 line for the top 10 services."
    }
  ]
}
```

## Parts

- **`data`**: named entries. Each is either `{ "file": "<path>" }` or `{ "source": "<name>", "query": { ... } }`. A source entry names a source from [`miraviz.sources.json`](sources.md); credentials never appear in a spec.
- **`time`**: `{ "from": "now-6h", "to": "now" }`. Required when any entry uses a time-ranged source.
- **`panels`**: 1 to 12 panels, each with an `id`, `title`, `intent`, `data` (one data id, or 1 to 4), a `chart` and a `rationale` (at most 200 characters, shown in the page).
- **`intent`** says why: `trend`, `distribution`, `ranking`, `comparison`, `composition`, `correlation`, `single-value`, `log-volume`, `log-table`, `trace-waterfall`, `trace-list`, `flame` or `flame-diff`. Each intent allows only some charts; a wrong pair is `E_INTENT_CHART_MISMATCH`.
- **`chart`**: `line`, `area`, `area-stacked`, `bar`, `bar-horizontal`, `bar-grouped`, `bar-stacked`, `line-dual-axis`, `scatter`, `histogram`, `heatmap`, `boxplot`, `stat`, `gauge`, `table`, `waterfall` or `flamegraph`.
- **`transform`**: a closed list of operations that run after the fetch (`rate`, `sum`, `histogram_quantile`, `bucketize`, `topk`, `filter`, `window`, `resample`, `group_by_level`, `diff` and more). No expressions and no code.
- **`layout`**: `{ "columns": 1-4 }`. **`theme`**: `light` or `dark`.

## Full references

These are the references Claude follows. They are maintained with the skill and are the complete description:

- [Spec reference](../../plugin/skills/visualize/references/spec-reference.md): every field, type and limit.
- [Representation rules](../../plugin/skills/visualize/references/representation-rules.md): which chart for which intent and data, and how to fix each validator error.
- Signal guides: [metrics](../../plugin/skills/visualize/references/signal-guides/metrics.md), [logs](../../plugin/skills/visualize/references/signal-guides/logs.md), [traces](../../plugin/skills/visualize/references/signal-guides/traces.md), [profiles](../../plugin/skills/visualize/references/signal-guides/profiles.md).
- [Plan, sections 7 to 9](../plan.md#7-spec-schemav1json): the design behind the spec.

Check a spec with `miraviz validate <spec>`; see [error codes](errors.md) for the diagnostics.
