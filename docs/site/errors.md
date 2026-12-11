# Error codes

Every diagnostic has a `code`, a JSON `pointer`, a message and usually a suggestion. The CLI exit code comes from the
highest-priority error (3, then 2, then 4, then 1). Warnings never change the exit code. The registry is
`ERROR_CODES` in `@miraviz/core`; a test keeps this page in step with it.

## Spec and data (exit 1)

| Code | Exit | Meaning and fix |
| --- | --- | --- |
| `E_SPEC_PARSE` | 1 | The spec is not valid JSON, or has a duplicate key. Fix the syntax. |
| `E_SCHEMA` | 1 | A value has the wrong type, range or enum. The suggestion lists the allowed values. |
| `E_UNKNOWN_FIELD` | 1 | An unknown field. Remove it or use the suggested name. |
| `E_DUPLICATE_ID` | 1 | Two panels share an id. Use unique kebab-case ids. |
| `E_UNKNOWN_DATA_REF` | 1 | A panel refers to a data id that does not exist. |
| `E_TIME` | 1 | `time` is missing for a time-ranged source, or `from` is not before `to`. |
| `E_TRANSFORM_KIND` | 1 | A transform does not apply to this kind of data. |
| `E_SOURCE_TYPE` | 1 | The source is of a different connector type than the query was written for. |
| `E_COUNTER_NO_RATE` | 1 | A counter is plotted raw. Add `rate` in the query or as the first transform. |
| `E_HIST_RAW_BUCKETS` | 1 | Histogram buckets are plotted directly. Use `histogram_quantile` or a heatmap. |
| `E_TOO_MANY_SERIES` | 1 | More than 20 series on a line or area. Add `topk` or `sum by`. |
| `E_INTENT_CHART_MISMATCH` | 1 | The chart is not allowed for the intent. The suggestion lists the allowed charts. |
| `E_SIGNAL_CHART_MISMATCH` | 1 | The chart cannot show this kind of data (for example a flame graph of metrics). |
| `E_UNKNOWN_LABEL` | 1 | A label is not in the data at this step. Check `profile`; the suggestion offers near names. |
| `E_UNIT_MIX` | 1 | Series with different units share one axis. Use `line-dual-axis` or split the panel. |
| `E_SOURCE_UNKNOWN` | 1 | The source is not in `miraviz.sources.json`. Run `miraviz sources list`. |
| `E_QUERY_SHAPE` | 1 | The query object has missing or extra fields for the connector type. |
| `E_NO_SNAPSHOT` | 1 | A source entry has not been fetched. Run `miraviz fetch`. |

## Input and environment (exit 2 and 3)

| Code | Exit | Meaning and fix |
| --- | --- | --- |
| `E_USAGE` | 2 | Unknown command or flag, missing argument, bad value, or port in use. |
| `E_PATH` | 2 | A path is outside the working directory. Move the file or use `--out`. |
| `E_FILE_NOT_FOUND` | 2 | The file does not exist. |
| `E_FILE_EXISTS` | 2 | `init` or `examples copy` would overwrite something. Pick another name. |
| `E_FILE_TOO_LARGE` | 2 | The file is over the size limit (500 MiB for data). Export a shorter range. |
| `E_FORMAT_UNKNOWN` | 2 | The format of a data file cannot be detected. The suggestion lists supported formats. |
| `E_PARSE` | 2 | The file is not valid for its detected format. Re-export it. A snapshot from a newer miraviz gives "unsupported snapshot format version": upgrade or re-fetch (see [troubleshooting](troubleshooting.md#e_parse-unsupported-snapshot-format-version)). |
| `E_SOURCES_CONFIG` | 2 | `miraviz.sources.json` is missing (when needed), malformed or invalid; a secret env var outside the allowlist (`.env.local` names and `MIRAVIZ_*`), or credentials over plain `http:` to a non-loopback host. |
| `E_OUTPUT_TOO_LARGE` | 2 | An output would exceed its cap (25 MiB per file). Reduce series, range or log lines. |
| `E_INTERNAL` | 3 | A bug in miraviz. Please report it with the spec. |

## Backend fetch errors (exit 4)

| Code | Exit | Meaning and fix |
| --- | --- | --- |
| `F_AUTH` | 4 | The backend rejected the credentials, or an env var named in the config is not set. |
| `F_TIMEOUT` | 4 | No response in time. Narrow the range or raise `limits.timeoutMs`. |
| `F_QUERY` | 4 | The backend rejected the query. Its message is passed through (shortened). |
| `F_UNREACHABLE` | 4 | The backend cannot be reached. Check the URL, then run `miraviz sources test <name>`. |
| `F_LIMIT` | 4 | A response was too large. Aggregate in the query, narrow the range or pin a larger step. |

## Warnings (exit 0)

| Code | Exit | Meaning and fix |
| --- | --- | --- |
| `W_LOG_SCALE` | 0 | Values span many orders of magnitude. Set `encoding.y.scale` to `log` (not raised when the axis has values ≤ 0). |
| `W_GAPS` | 0 | More than 5 percent of points are missing. Check scrape gaps or use a coarser step. |
| `W_STACKED_GAUGE` | 0 | Stacking gauges that may not add up. Stack rates and counts only. |
| `W_TRUNCATED` | 0 | A limit cut the data, or Zipkin spans without a timestamp were skipped. Aggregate in the query or narrow the range. |
| `W_STALE_SNAPSHOT` | 0 | The snapshot was fetched with a different query or source. Run `miraviz fetch` again. |
| `W_SNAPSHOTS_NOT_IGNORED` | 0 | `.miraviz/` is not in `.gitignore`; snapshots may contain sensitive data. |

## Live server (HTTP only)

These are returned by the live server's API with an HTTP status, never as CLI exit codes. See the [security model](security.md).

| Code | HTTP | Meaning |
| --- | --- | --- |
| `E_TOKEN` | 401 | Missing or invalid session token. |
| `E_HOST` | 403 | The Host or Origin header is not the loopback address of the server. |
| `E_REQUEST` | 400 | A malformed request: unknown field, bad value, wrong method, size or content type (405, 413 and 415 where they apply). |
| `E_NOT_FOUND` | 404 | No such route. |

The live API also answers with the codes above (for example `F_AUTH` as 502, `F_TIMEOUT` as 504 and other errors as 422).
