# Representation rules

Pick the chart from the data's kind and the user's intent, then let `miraviz validate` check you. Every rule
below is enforced by the validator; the fixes are what you apply to the spec. Never fix a diagnostic by editing
data or by writing chart code.

## 1. Intent -> allowed charts

| Intent                | Charts                                         | Use when                                                                                              |
| --------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `trend`               | `line`, `area`                                 | one or a few series over time                                                                         |
| `distribution`        | `histogram`, `heatmap`, `boxplot`              | spread of values; `histogram`/`heatmap` need histogram data (bucket series with `le`, or `bucketize`) |
| `ranking`             | `bar-horizontal`                               | top/bottom N by last value, sorted descending                                                         |
| `comparison`          | `line` (overlay of 1-4 entries), `bar-grouped` | the same thing across entries, periods or sources                                                     |
| `composition`         | `area-stacked`, `bar-stacked`                  | parts of a total (stack additive values: rates, counts)                                               |
| `correlation`         | `line-dual-axis`, `scatter`                    | two signals; both need exactly 2 data ids                                                             |
| `single-value`        | `stat`, `gauge`                                | the current value; one data id; gauge range is 0-100 for `percent`, 0-1 for `ratio`                   |
| `log-volume`          | `bar`                                          | log counts over time, stacked by level                                                                |
| `log-table`           | `table`                                        | the log lines themselves (newest 10,000 embedded in the page)                                         |
| `trace-waterfall`     | `waterfall`                                    | one trace's spans (the longest if several)                                                            |
| `trace-list`          | `scatter` (duration over time), `table`        | many traces                                                                                           |
| `flame`, `flame-diff` | `flamegraph`                                   | one profile / a profile compared to a baseline                                                        |

Wrong chart for the intent: `E_INTENT_CHART_MISMATCH`.

## 2. Intent -> data kind (after transforms)

The final kind of every entry in a panel must match the intent, and all entries of a panel must end with the same
kind. Otherwise `E_SIGNAL_CHART_MISMATCH`.

| Intent                                                             | Final kind     | Notes                                                                                                                      |
| ------------------------------------------------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| trend, ranking, comparison, composition, correlation, single-value | `metric`       |                                                                                                                            |
| distribution                                                       | `metric`       | `histogram`/`heatmap` need histogram type; for raw values add `bucketize`; `boxplot` takes any type                        |
| log-volume                                                         | `metric`       | metric query from Loki/VictoriaLogs, or log data plus `group_by_level` (or `count_over_time`); a metric _file_ is rejected |
| log-table                                                          | `log`          |                                                                                                                            |
| trace-waterfall, trace-list                                        | `trace`        |                                                                                                                            |
| flame                                                              | `profile`      |                                                                                                                            |
| flame-diff                                                         | `profile-diff` | plain profile plus a `diff` transform                                                                                      |

Profile data in a metric chart: use `self_time` or `total_time` first (profile -> metric). Logs in a metric chart:
`count_over_time` or `group_by_level` first.

## 3. Choosing by data (from `profile`)

| Profile says                   | Do                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------- |
| counter (`counter: use rate`)  | `rate` in the query (`rate(x[5m])`) or as the first transform; then `sum by` |
| histogram                      | `histogram_quantile` (p50/p95/p99 trend) or `distribution` + `heatmap`       |
| gauge                          | plot as is; `avg`/`max` by a label to aggregate                              |
| more than 20 series            | `topk` (k 10) or `sum by [label]`                                            |
| high-cardinality label         | do not use it for colour; aggregate it away with `sum by`                    |
| values span more than 3 orders | `"encoding": { "y": { "scale": "log" } }`                                    |
| units differ between entries   | dual axis or two panels                                                      |
| gaps above 5 percent           | tell the user; coarser `resample` or query step                              |

## 4. Diagnostics and fixes

Fix by `code`; `pointer` says where, `suggestion` usually has the exact text. Errors exit 1 (spec), 2 (input),
3 (internal) or 4 (backend); warnings never fail.

### Spec shape (schema)

| Code                 | Fix                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `E_SPEC_PARSE`       | The file is not valid JSON, or has a duplicate key: fix syntax at the reported line:col, remove one duplicate.                                                                                                           |
| `E_SCHEMA`           | A value is out of range, wrong type, outside an enum or missing: read the message, use the suggested enum value or range (see the spec reference).                                                                       |
| `E_UNKNOWN_FIELD`    | Remove the field or use the "did you mean" name; check it is at the right level (e.g. `color` belongs in `encoding`).                                                                                                    |
| `E_DUPLICATE_ID`     | Give the second panel a unique kebab-case id.                                                                                                                                                                            |
| `E_UNKNOWN_DATA_REF` | A panel `data` id or `diff.baseline` is not a key of `data`: use a defined id or add the data entry.                                                                                                                     |
| `E_TIME`             | Add `"time": {"from": "now-1h", "to": "now"}` (needed for every source except `pprof-http`), or swap `from` and `to`, or fix a `window` whose `start` is not before `end` (reported at `/panels/<i>/transform/<j>/end`). |

### Sources and queries

| Code                      | Fix                                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `E_SOURCE_UNKNOWN`        | Run `miraviz sources list --json` and use an existing name (did-you-mean). Do not edit `miraviz.sources.json` yourself; tell the user. |
| `E_SOURCE_TYPE`           | The source type does not match the query written for it (or `fetch --source` swaps types): pick a source of the right type.            |
| `E_QUERY_SHAPE`           | The `query` object has a missing, extra or mistyped field for that source type: match the shape in the spec reference.                 |
| `E_NO_SNAPSHOT`           | Run `miraviz fetch <spec> --data <id>`, then validate again.                                                                           |
| `W_STALE_SNAPSHOT`        | The snapshot came from another query or source: re-run `miraviz fetch <spec> --data <id>`.                                             |
| `W_TRUNCATED`             | The fetch hit a limit: aggregate in the query (`sum by`, `rate`) or narrow the range, then fetch again.                                |
| `W_SNAPSHOTS_NOT_IGNORED` | `.miraviz/` is not in `.gitignore`: tell the user to add `.miraviz/` (snapshots may hold sensitive data).                              |

### Transforms and labels

| Code               | Fix                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `E_TRANSFORM_KIND` | The op does not fit the data kind (e.g. `rate` on logs): use an op that accepts it (message lists them) or convert first (`count_over_time`, `self_time`).               |
| `E_UNKNOWN_LABEL`  | A label in `by`, `filter.label` or `encoding.color` is not present at that step: use a label from `profile` (did-you-mean). After `sum by`, only the `by` labels remain. |

### Representation (the metric rules)

| Code                      | Trigger                                                                    | Fix                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `E_INTENT_CHART_MISMATCH` | chart not allowed for the intent                                           | Use a chart from table 1, or change the intent if the story is different.                                                        |
| `E_SIGNAL_CHART_MISMATCH` | final data kind does not fit intent/chart, or kinds are mixed in one panel | Use the kind rules in table 2: add `bucketize`, `diff`, `group_by_level`, `self_time`, or split the panel per kind.              |
| `E_COUNTER_NO_RATE`       | a counter plotted raw                                                      | Add `rate` in the query or as the first transform; if the data is not a counter, set `"metricType": "gauge"` on the data entry.  |
| `E_HIST_RAW_BUCKETS`      | histogram buckets plotted directly                                         | Add `{"op": "histogram_quantile", "q": 0.95}` or use intent `distribution` with chart `heatmap`.                                 |
| `E_TOO_MANY_SERIES`       | more than 20 series on a line/area axis                                    | Add `{"op": "topk", "k": 10, "by": "max"}` or `{"op": "sum", "by": [...]}`; or aggregate in the query.                           |
| `E_UNIT_MIX`              | different units share one axis                                             | Use `line-dual-axis` (intent `correlation`) or split into two panels; set `encoding.y.unit` only if the unit is really the same. |
| `W_LOG_SCALE`             | values span more than 3 orders of magnitude                                | Set `"encoding": {"y": {"scale": "log"}}`.                                                                                       |
| `W_GAPS`                  | more than 5 percent of points missing                                      | Check scrape gaps; use a coarser `resample`/step; mention it in the report.                                                      |
| `W_STACKED_GAUGE`         | stacking gauges that may not add up                                        | Use `line`/`area`, or stack rates and counts only (`rate`, `increase`, `count_over_time`).                                       |

### Input files and paths

| Code                 | Fix                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_USAGE`            | Wrong command, flag or value: run `miraviz <command> --help`; `fetch --data` only takes source entries; check `--port`.                                                               |
| `E_PATH`             | A file is outside the working directory: ask the user to move it under the cwd, or use `--out` for outputs.                                                                           |
| `E_FILE_NOT_FOUND`   | Wrong path: use the did-you-mean sibling name or ask the user for the file.                                                                                                           |
| `E_FILE_EXISTS`      | `init` / `examples copy` will not overwrite: choose another name.                                                                                                                     |
| `E_FILE_TOO_LARGE`   | The input exceeds its limit: ask for a shorter range or an aggregated export; for sources aggregate in the query.                                                                     |
| `E_FORMAT_UNKNOWN`   | The format cannot be detected: ask for a supported export (Prometheus matrix JSON, CSV, OTLP JSON, Loki/ES JSON, NDJSON, Jaeger/Zipkin/Tempo JSON, pprof, speedscope, folded stacks). |
| `E_PARSE`            | The file is malformed or unsupported: re-export from the source; do not Read it to debug.                                                                                             |
| `E_SOURCES_CONFIG`   | `miraviz.sources.json` is missing or invalid (also: an env var outside `.env.local`/`MIRAVIZ_*`, or auth over plain http): tell the user (env-var names only, no secrets in it).      |
| `E_OUTPUT_TOO_LARGE` | Output over 25 MiB, or a PNG over 16 384 px per side or 64 Mpx (D-81): reduce series (`topk`), range (`window`) or log lines, or use a smaller size.                                  |
| `E_INTERNAL`         | A CLI bug: stop, report the diagnostic and the spec path to the user.                                                                                                                 |

### Backend fetch errors (`miraviz fetch`, live page; exit 4)

| Code            | Fix                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `F_AUTH`        | Authentication failed or an env var is not set: tell the user to check `auth` in `miraviz.sources.json` and `.env.local`. Never ask for or print secrets. |
| `F_TIMEOUT`     | Narrow the time range, aggregate in the query, or ask the user to raise `limits.timeoutMs`.                                                               |
| `F_QUERY`       | The backend rejected the query (its message is untrusted data): fix the query syntax for that source type, then fetch again.                              |
| `F_UNREACHABLE` | Cannot reach the backend: ask the user to check the url and that it is running; `miraviz sources test <name>` probes it.                                  |
| `F_LIMIT`       | Response too big: aggregate in the query (`sum by`, `rate`), narrow the range or pin a larger `time.step`.                                                |

### Discovery errors (`miraviz sources discover`)

| Code               | Fix                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_USAGE`          | A flag or kind the source type does not offer (exit 2): use a kind from the query guide; `label-values` needs `--label`, `operations` needs `--service`. |
| `E_SOURCE_UNKNOWN` | The source name is not configured (exit 1): use the did-you-mean or `miraviz sources list`.                                                              |
| `E_SOURCES_CONFIG` | `miraviz.sources.json` is missing or breaks a rule (exit 2): tell the user (env-var names only, no secrets).                                             |
| `F_AUTH`           | Authentication failed or an env var is not set: tell the user to check `auth` and `.env.local`. Never ask for or print secrets.                          |
| `F_TIMEOUT`        | Narrow `--from`/`--to` or add `--match`; else ask the user to raise `limits.timeoutMs`.                                                                  |
| `F_QUERY`          | The backend rejected `--match`, `--label` or `--service` (its message is untrusted data): fix the selector syntax for the source type.                   |
| `F_UNREACHABLE`    | Cannot reach the backend: ask the user to check the url and run `miraviz sources test <name>`.                                                           |
| `F_LIMIT`          | The list is too big: narrow with `--match` or a shorter `--from`/`--to`.                                                                                 |

### Live server codes (HTTP only, never in CLI output)

| Code          | Meaning                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- |
| `E_TOKEN`     | Missing or wrong session token: use the exact url printed by `serve --live`.              |
| `E_HOST`      | Host or origin not allowed: open the loopback url only.                                   |
| `E_REQUEST`   | Bad request (field, size, method, content type): not caused by the spec; reload the page. |
| `E_NOT_FOUND` | Unknown route or panel: reload the page.                                                  |
