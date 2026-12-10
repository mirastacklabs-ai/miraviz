// contracts §8: error code registry. Where the table lists alternative templates (`/`), the first is stored
// (a prose alternative such as "did-you-mean" leaves `suggestion` unset); emitters that need another supply
// their own text. Templates use {placeholders} filled by the emitter.
import type { CodeInfo, Diagnostic, DiagnosticCode } from "./contracts/diagnostics.js";

type Exit = CodeInfo["exit"];

function err(
  code: DiagnosticCode,
  exit: Exit,
  http: number | null,
  message: string,
  suggestion?: string,
): CodeInfo {
  return suggestion === undefined
    ? { code, severity: "error", exit, http, message }
    : { code, severity: "error", exit, http, message, suggestion };
}
function warn(code: DiagnosticCode, message: string, suggestion: string): CodeInfo {
  return { code, severity: "warning", exit: 0, http: null, message, suggestion };
}

const ENTRIES: CodeInfo[] = [
  err(
    "E_SPEC_PARSE",
    1,
    422,
    "spec is not valid JSON: {detail} at {line}:{col}",
    "fix the JSON syntax",
  ),
  err("E_SCHEMA", 1, 422, "{pointer}: {detail}"),
  err("E_UNKNOWN_FIELD", 1, 422, 'unknown field "{name}"', 'did you mean "{x}"?'),
  err(
    "E_DUPLICATE_ID",
    1,
    422,
    'panel id "{id}" is used more than once',
    "use a unique kebab-case id",
  ),
  err("E_UNKNOWN_DATA_REF", 1, 422, 'data entry "{id}" does not exist', 'did you mean "{x}"?'),
  err(
    "E_TIME",
    1,
    422,
    'time is required: data entry "{id}" uses a time-ranged source',
    'add "time": {"from": "now-1h", "to": "now"}',
  ),
  err("E_TRANSFORM_KIND", 1, 422, "{op} does not apply to {kind} data", "{op} accepts {kinds}"),
  err(
    "E_SOURCE_TYPE",
    1,
    400,
    'source "{name}" is {type}, but data entry "{id}" was written for {specType}',
    "pick a source of type {specType}: {names}",
  ),
  err(
    "E_COUNTER_NO_RATE",
    1,
    422,
    '"{id}" is a counter plotted raw',
    'add rate in the query (rate(x[5m])) or {"op": "rate"} as the first transform; if it is not a counter, set "metricType": "gauge" on the data entry',
  ),
  err(
    "E_HIST_RAW_BUCKETS",
    1,
    422,
    "histogram buckets plotted directly on {chart}",
    'add {"op": "histogram_quantile", "q": 0.95} or use intent distribution with chart heatmap',
  ),
  err(
    "E_TOO_MANY_SERIES",
    1,
    422,
    "{n} series on {chart} (max 20)",
    'add {"op": "topk", "k": 10, "by": "max"} or {"op": "sum", "by": [...]}',
  ),
  err(
    "E_INTENT_CHART_MISMATCH",
    1,
    422,
    'chart "{chart}" is not allowed for intent "{intent}"',
    "use one of: {charts}",
  ),
  err(
    "E_SIGNAL_CHART_MISMATCH",
    1,
    422,
    'chart "{chart}" cannot show {kind} data',
    "for {kind} use: {charts}",
  ),
  err(
    "E_UNKNOWN_LABEL",
    1,
    422,
    'label "{label}" is not in the data at this step',
    'did you mean "{x}"?',
  ),
  err(
    "E_UNIT_MIX",
    1,
    422,
    "units {u1} and {u2} share one axis",
    "use chart line-dual-axis or split into two panels",
  ),
  err(
    "E_SOURCE_UNKNOWN",
    1,
    400,
    'source "{name}" is not in miraviz.sources.json',
    'did you mean "{x}"?',
  ),
  err("E_QUERY_SHAPE", 1, 422, "query for {type}: {issue}", "expected {shape}"),
  err(
    "E_NO_SNAPSHOT",
    1,
    422,
    'data entry "{id}" has not been fetched',
    "run miraviz fetch {spec} --data {id}",
  ),
  err("E_USAGE", 2, 422, "{detail}", "run miraviz {command} --help"),
  err(
    "E_PATH",
    2,
    422,
    'path "{path}" is outside the working directory',
    "move the file under {cwd} or use --out for outputs",
  ),
  err("E_FILE_NOT_FOUND", 2, 422, 'file "{path}" not found'),
  err("E_FILE_EXISTS", 2, 422, '"{path}" already exists', "choose another name or delete it first"),
  err(
    "E_FILE_TOO_LARGE",
    2,
    422,
    '"{path}" is {size}; the limit is {max}',
    "export a shorter range or aggregate before exporting",
  ),
  err("E_FORMAT_UNKNOWN", 2, 422, 'cannot detect the format of "{path}"', "supported: {formats}"),
  err(
    "E_PARSE",
    2,
    422,
    '"{path}" is not valid {format}: {detail}',
    "check the export; re-export from the source",
  ),
  err("E_SOURCES_CONFIG", 2, 422, "miraviz.sources.json: {detail}"),
  err(
    "E_OUTPUT_TOO_LARGE",
    2,
    422,
    "{format} output would be {size}; the limit is 25 MiB",
    "reduce series (topk), range (window) or log lines",
  ),
  err("E_INTERNAL", 3, 500, "internal error: {detail}", "please report this with the spec"),
  err(
    "F_AUTH",
    4,
    502,
    "{source}: authentication failed ({status})",
    "check auth in miraviz.sources.json and the env var in .env.local",
  ),
  err(
    "F_TIMEOUT",
    4,
    504,
    "{source}: no response within {ms} ms",
    "narrow the time range or raise limits.timeoutMs",
  ),
  err(
    "F_QUERY",
    4,
    502,
    "{source}: query failed: {backend message}",
    "fix the query (see the query guide for {type})",
  ),
  err(
    "F_UNREACHABLE",
    4,
    502,
    "{source}: cannot reach {host}: {reason}",
    "check the url and that the backend is running; miraviz sources test {source}",
  ),
  err(
    "F_LIMIT",
    4,
    502,
    "{source}: response exceeds {limit}",
    "aggregate in the query (sum by, rate), narrow the range, or pin a larger step",
  ),
  warn("W_LOG_SCALE", "values span {x} orders of magnitude", 'set encoding.<axis>.scale to "log"'),
  warn("W_GAPS", "{p}% of points are missing", "check scrape gaps, or resample to a coarser step"),
  warn(
    "W_STACKED_GAUGE",
    "stacking gauge values that may not add up",
    "use line/area, or stack rates and counts only",
  ),
  warn(
    "W_TRUNCATED",
    "data was truncated at {limit}={max}",
    "aggregate in the query or narrow the range",
  ),
  warn(
    "W_STALE_SNAPSHOT",
    'snapshot for "{id}" was fetched with a different {query|source}',
    "run miraviz fetch {spec} --data {id}",
  ),
  warn(
    "W_SNAPSHOTS_NOT_IGNORED",
    ".miraviz/ is not in .gitignore; snapshots may contain sensitive data",
    'add ".miraviz/" to .gitignore',
  ),
  err("E_TOKEN", null, 401, "missing or invalid session token"),
  err("E_HOST", null, 403, "host or origin not allowed"),
  err("E_REQUEST", null, 400, "{detail}"),
  err("E_NOT_FOUND", null, 404, "not found"),
];

export const ERROR_CODES: Readonly<Record<DiagnosticCode, CodeInfo>> = Object.freeze(
  Object.fromEntries(ENTRIES.map((e) => [e.code, Object.freeze(e)])) as Record<
    DiagnosticCode,
    CodeInfo
  >,
);

/** Exit code precedence (plan §11): 3 > 2 > 4 > 1 > 0. Warnings never count. */
export function exitCodeFor(diagnostics: Diagnostic[]): 0 | 1 | 2 | 3 | 4 {
  let internal = false;
  let input = false;
  let backend = false;
  let validation = false;
  for (const d of diagnostics) {
    if (d.severity !== "error") continue;
    const exit = ERROR_CODES[d.code]?.exit;
    if (exit === 2) input = true;
    else if (exit === 4) backend = true;
    else if (exit === 1) validation = true;
    else internal = true; // 3, or an HTTP-only code that should never reach the CLI
  }
  if (internal) return 3;
  if (input) return 2;
  if (backend) return 4;
  if (validation) return 1;
  return 0;
}
