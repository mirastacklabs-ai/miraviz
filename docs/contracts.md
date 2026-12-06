# CONTRACTS.md: miraviz frozen interface contracts (task A2)

Status: **frozen**. Every later task implements against this file. A change follows the deviation rule in
`CLAUDE.md`: stop, ask the user, then record the decision in `DECISIONS.md`.

Sources: [plan.md](plan.md) (the spec), [DECISIONS.md](../DECISIONS.md) (D-01..D-10). Where the plan is silent, the
choice made here is listed in [Choices not specified by the plan](#choices-not-specified-by-the-plan). Open
contradictions are in [Questions for the user](#questions-for-the-user).

## 0. How to read this file

- TypeScript blocks are **types only**. Exported names and shapes are binding. Implementations may add private helpers,
  but no exported fields.
- "MUST" is binding. "Default" means the value used when the field or flag is absent.
- `schema/v1.json` (A4) encodes §3 exactly (JSON Schema draft 2020-12). The TS types generated from it MUST be
  structurally identical to the §3 types. `schema/sources-v1.json` encodes §4.
- Lengths are counted in UTF-16 code units (JS `string.length`), except byte caps, which count UTF-8 bytes.
- Times: `tsMs` is integer epoch milliseconds (UTC). ISO strings follow §11.

| Section | Consumed by |
|---|---|
| §1 Packages | all tasks |
| §2 Data model | A5, MT1, LG1, TR1, PR1, MT2, PR2, LG2, P7, P8 |
| §3 Spec v1 | A4, P2, MT5, SK1, SK2, MT2, MT4, M7a, PR3, TR3, LG3 |
| §4 Sources config | P6, P7, P8, P9 |
| §5 Interfaces | A5, MT1–MT6, PR1–PR4, TR1–TR4, LG1–LG4, P1–P4, P7 |
| §6 Panel payload | P1, P3, P9, P10, MT4, PR3, TR3, LG3 |
| §7 Snapshot format | P8, P9, P10, MT3 |
| §8 Error registry | P2, MT5, P7, P9, every CLI task |
| §9 CLI | A3, P3, P6, P8, MT3, SK1, SK3 |
| §10 Live server API | P9, P10 |
| §11 Determinism | A5, P5, every renderer |

---

## 1. Package boundaries

All packages are `@miraviz/<dir>` under `packages/<dir>`. TypeScript ESM, built with tsup. The CLI is bundled into
`plugin/bin/miraviz.mjs`.

### 1.1 Responsibilities and public exports

| Package | Responsibility | Public exports (signatures in §5) |
|---|---|---|
| `@miraviz/themes` | Light/dark theme tokens (JSON) and the CSS variables built from them | `ThemeName`, `ThemeTokens`, `themes`, `getTheme`, `themeCss` |
| `@miraviz/core` | Spec types (generated) and parse; normalized model types; sources-config types and parse; query shapes; time and duration parsing; error registry and `Diagnostic`; validator framework and every rule; did-you-mean; `SvgNode` and its serializer; determinism helpers; value formatting; panel payload types; the render pipeline, whose stages are injected (§5.10) | see §2, §3, §4, §5.6, §5.8, §5.9, §5.10, §6, §8, §11 |
| `@miraviz/snapshot` | Snapshot file read/write/serialize, snapshot path naming | `SnapshotFile`, `snapshotPath`, `readSnapshot`, `writeSnapshot`, `serializeDataset`, `deserializeDataset` |
| `@miraviz/adapters` | Format detection and streaming parsers → normalized model, metric type and unit inference. Re-exports the model types from core, so the plan §5.1 import location holds | `ADAPTERS`, `detectFormat`, `parseFile`, `parseStream`, `inferMetricType`, model types |
| `@miraviz/transform` | The closed set of transform ops (plan §8), LTTB downsampling | `TRANSFORMS`, `applyTransforms`, `downsample`, `lttb` |
| `@miraviz/profile` | Shape summaries (≤ 4 KB) for all four kinds; message templates | `summarize`, `messageTemplate` |
| `@miraviz/connectors` | Shared HTTP client (auth, timeouts, byte caps, `F_*` mapping), `.env.local` loading, secret resolution, one connector per protocol (plan §5.3), source probes | `CONNECTORS`, `createConnectorRuntime`, `loadEnv`, `resolveSource`, `FetchError` |
| `@miraviz/render-echarts` | Panel + data → ECharts option (JSON only); ECharts SSR → SVG string | `ECHARTS_CHARTS`, `buildOption`, `renderOptionSvg`, `echartsModulesFor` |
| `@miraviz/render-flame` | Flame graph and diff flame graph: tree build, `SvgNode` render, HTML widget data and widget script | `buildFlameTree`, `flameWidgetData`, `renderFlameSvg`, `FLAME_WIDGET_JS` |
| `@miraviz/render-trace` | Trace waterfall (critical path is visual only) and trace list: widget data, `SvgNode` render, widget script, trace-list table and scatter option | `buildWaterfall`, `renderWaterfallSvg`, `WATERFALL_WIDGET_JS`, `traceList`, `traceListTable`, `traceListScatterOption` |
| `@miraviz/html` | Self-contained HTML template, inliner, CSP, ECharts custom bundle, bootstraps (snapshot + live), generic virtualized table widget and its `SvgNode` render, log-table data | `renderPage`, `cspFor`, `echartsBundle`, `TABLE_WIDGET_JS`, `renderTableSvg`, `logTableData` |
| `@miraviz/raster` | SVG → PNG via `@resvg/resvg-wasm` with bundled Inter + JetBrains Mono (D-04) | `rasterize` |
| `@miraviz/server` | Live mode: loopback HTTP server, session token, Host/Origin checks, panel API, size caps | `startLiveServer` |
| `@miraviz/cli` | Commands, argument parsing, output and caps, exit codes; wires the concrete pipeline | `main(argv): Promise<number>` |

### 1.2 Allowed import graph (DAG, no cycles)

An edge means "may import" (runtime or `import type`; both count). Anything not listed is forbidden.

```
themes          → (none)
core            → themes
snapshot        → core
adapters        → core, snapshot
transform       → core
profile         → core
connectors      → core, adapters
render-echarts  → core, themes
render-flame    → core, themes
render-trace    → core, themes
html            → core, themes, render-flame, render-trace      (widget scripts only)
raster          → (none)
server          → core
cli             → every package above
```

Rules:
- `core` never imports a stage package. The pipeline (§5.10) receives its stages as a `PipelineDeps` object, which
  `cli` builds. `server` receives a ready `LiveSession` from `cli` (§5.11).
- **Browser-safe modules:** `core/format` (`formatValue`, `formatTime`), `core/hydrate` (`hydrateOption`) and every
  `*_WIDGET_JS` source MUST NOT use Node APIs. `html` bundles them into the page at build time.
- Third-party runtime deps: `echarts` (render-echarts, html), `@resvg/resvg-wasm` (raster). Any other dependency needs
  an Apache-2.0-compatible licence and a `THIRD_PARTY_NOTICES.md` entry.

---

## 2. Normalized data model (`@miraviz/core`, re-exported by `@miraviz/adapters`)

```ts
export type Kind = 'metric' | 'log' | 'trace' | 'profile';
/** Kind after transforms: `diff` (§3.6) produces 'profile-diff'. */
export type PanelKind = Kind | 'profile-diff';

/** Label maps: keys are sorted (UTF-16 code-unit order) when created; values are strings. */
export type Labels = Record<string, string>;

// ---------- metric ----------
export type MetricType = 'counter' | 'gauge' | 'histogram' | 'summary' | 'unknown';
/** value is null for NaN, ±Inf or a missing sample. */
export type MetricPoint = [tsMs: number, value: number | null];
export interface MetricSeries { labels: Labels; points: MetricPoint[] }      // points sorted by tsMs ascending, unique ts
export interface MetricMeta {
  type: MetricType;
  unit?: string;        // free text ≤ 32 chars; inference rules in §5.1.4
  step?: number;        // milliseconds; connector step, or the median delta of the first series for files
}
export interface MetricData { kind: 'metric'; series: MetricSeries[]; meta: MetricMeta; truncation: Truncation }

// ---------- log ----------
export interface LogEntry {
  ts: number;           // epoch ms (integer)
  level?: string;       // raw level text from the source; normalized only by transforms/renderers (§3.6)
  labels: Labels;
  message: string;
}
export interface LogData { kind: 'log'; entries: LogEntry[]; truncation: Truncation }   // sorted by ts descending, ties in input order

// ---------- trace ----------
export type SpanStatus = 'ok' | 'error' | 'unset';
export type AttrValue = string | number | boolean;   // arrays/maps are stored as canonical JSON strings (§11)
export interface Span {
  traceId: string;      // lowercase hex, no leading-zero stripping
  spanId: string;       // lowercase hex
  parentId?: string;    // absent for roots
  name: string;
  service: string;      // '' if unknown
  startNs: bigint;      // epoch nanoseconds (serialized as decimal string, §7)
  endNs: bigint;
  status: SpanStatus;
  attrs: Record<string, AttrValue>;   // keys sorted
}
export interface TraceData { kind: 'trace'; spans: Span[]; truncation: Truncation }   // one trace or a search result

// ---------- profile ----------
export type ProfileUnit = 'cpu-ns' | 'bytes' | 'count';
export interface ProfileSample { stack: string[]; value: number }   // stack[0] = root frame; value > 0
export interface ProfileData { kind: 'profile'; samples: ProfileSample[]; unit: ProfileUnit; truncation: Truncation }

/** Output of the `diff` transform only (never from an adapter). */
export interface ProfileDiffSample { stack: string[]; value: number; baseline: number }
export interface ProfileDiffData {
  kind: 'profile-diff'; unit: ProfileUnit; samples: ProfileDiffSample[];
  totals: { value: number; baseline: number };
  truncation: Truncation;      // union of both inputs' hits
}

export type Dataset = MetricData | LogData | TraceData | ProfileData;
export type PanelDataset = Dataset | ProfileDiffData;

// ---------- limits and truncation ----------
export type LimitName =
  | 'maxSeries' | 'maxPointsPerSeries' | 'maxLogLines' | 'maxSpansPerTrace' | 'maxTracesPerSearch';
export interface Truncation {
  truncated: boolean;                                   // true iff hits.length > 0
  hits: Array<{ limit: LimitName; max: number }>;       // unique by limit, sorted by limit name
}
export interface FetchLimits {
  maxSeries: number;            // default 500
  maxPointsPerSeries: number;   // default 11000
  maxLogLines: number;          // default 100000
  maxSpansPerTrace: number;     // default 10000
  maxTracesPerSearch: number;   // default 100
  timeoutMs: number;            // default 30000
  maxResponseBytes: number;     // default 104857600 (100 MiB) per HTTP response
  maxConcurrency: number;       // default 4 in-flight requests per source
}
export declare const DEFAULT_LIMITS: Readonly<FetchLimits>;
export declare const MAX_FILE_BYTES: 524288000;   // 500 MiB (plan §5.1)

// ---------- provenance ----------
export type FormatId =
  | 'prometheus-matrix' | 'vm-export' | 'csv' | 'otlp-metrics'
  | 'loki-streams' | 'es-search' | 'ndjson-logs' | 'otlp-logs'
  | 'otlp-traces' | 'jaeger' | 'zipkin-v2'
  | 'pprof' | 'collapsed' | 'speedscope' | 'cpuprofile'
  | 'miraviz-snapshot';

export interface FileProvenance {
  type: 'file';
  file: string;          // path relative to cwd, POSIX separators
  format: FormatId;      // never 'miraviz-snapshot': a snapshot carries SourceProvenance
}
export interface SourceProvenance {
  type: 'source';
  source: string;                // source name actually used (after any --source / dropdown override)
  connector: ConnectorType;
  flavor?: string;
  query: QueryObject;            // exactly as sent (spec query, before time injection)
  range: ResolvedRangeJson | null;   // null only for pprof-http (timeless)
  fetchedAt: string;             // ISO-8601 UTC (§11)
  format: FormatId;              // wire format the adapter parsed
}
export interface ResolvedRangeJson {
  from: string; to: string;      // the spec/request TimeExpr (§3.3) as written, e.g. "now-6h"
  fromMs: number; toMs: number;  // resolved
  stepMs: number;                // step used (metrics/stats queries; for others the auto step, unused)
}
export type Provenance = FileProvenance | SourceProvenance;

export interface LoadedData { dataset: Dataset; provenance: Provenance }
```

Truncation semantics (adapters and connectors apply the same `FetchLimits`; files use `DEFAULT_LIMITS`):

| Limit | What is kept |
|---|---|
| `maxSeries` | The first N series in input order, then sorted canonically (§11) |
| `maxPointsPerSeries` | The latest N points of each series |
| `maxLogLines` | The newest N entries |
| `maxSpansPerTrace` | The first N spans of each trace in input order |
| `maxTracesPerSearch` | The first N traces in input order |

Hitting a limit never fails: it records a `hits` entry, which surfaces as `W_TRUNCATED`. Inputs over the byte caps fail
(`E_FILE_TOO_LARGE` for files, `F_LIMIT` for responses).

---

## 3. Spec v1 (`schema/v1.json`)

### 3.1 Common string types

| Name | Rule |
|---|---|
| `Id` (data ids, panel ids) | `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–48 chars (kebab-case) |
| `SourceName` | same pattern as `Id`, 1–48 chars |
| `LabelName` | `^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$` |
| `PlainText` | no control chars: `^[^\u0000-\u001F\u007F]*$` |
| `Duration` | `^[1-9][0-9]{0,8}(ms\|s\|m\|h\|d\|w)$` (single unit; `d` = 24 h, `w` = 7 d) |
| `IsoTime` | `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z\|[+-]\d{2}:\d{2})$` (timezone required) |
| `TimeExpr` | `now`, `now-<Duration>`, or `IsoTime` |
| `Unit` | `PlainText`, 1–32 chars. Known units get scaled formatting (§5.9). Others are shown as a suffix |

### 3.2 Top level

Every object in the schema has `additionalProperties: false` (unknown field → `E_UNKNOWN_FIELD`). Spec file ≤ 256 KiB.

| Field | Type | Req | Constraints / default |
|---|---|---|---|
| `$schema` | string | no | ≤ 256 chars, any value |
| `version` | `"1"` | **yes** | const |
| `title` | PlainText | **yes** | 1–120 |
| `ask` | PlainText | **yes** | 1–500 (the user's ask, shown in the header) |
| `time` | `TimeRange` | conditional | **D-12:** required when at least one source-backed entry uses a time-ranged connector (every type except `pprof-http`), else `E_TIME`. Ignored by file entries and `pprof-http` entries |
| `data` | `Record<Id, DataEntry>` | **yes** | 1–16 entries; keys match `Id` |
| `layout` | `Layout` | no | default `{ "columns": 1 }` |
| `theme` | `"light" \| "dark"` | no | default `"light"`; CLI `--theme` overrides |
| `panels` | `Panel[]` | **yes** | 1–12; ids unique (`E_DUPLICATE_ID`) |

```ts
export interface Spec {
  $schema?: string;
  version: '1';
  title: string;
  ask: string;
  time?: TimeRange;
  data: Record<string, DataEntry>;
  layout?: Layout;
  theme?: 'light' | 'dark';
  panels: Panel[];
}
```

### 3.3 `time`

```ts
export interface TimeRange {
  from: string;     // TimeExpr
  to: string;       // TimeExpr
  step?: string;    // Duration; pins the query step for metric / stats queries (plan §5.3)
}
```
- **D-12 placement:** the spec does not state a source's connector type (that lives in `miraviz.sources.json`), so
  JSON Schema cannot express the rule. `v1.json` leaves `time` optional. The `E_TIME` validator rule (reference phase)
  enforces it once the sources config is resolved. A spec whose only source-backed entries are `pprof-http` may omit `time`.
- `now` is resolved once per command (`fetch`) or per request (live server). `render` and `validate` never resolve
  `now` against the clock: they use the ranges recorded in snapshots.
- After resolution `fromMs < toMs` is required, else `E_TIME`.
- Auto step (when `step` is absent) = `autoStep(toMs - fromMs, 1000)`. `autoStep(rangeMs, target)` takes `rangeMs / target`
  and rounds it **up** to the first value in `1s 2s 5s 10s 15s 30s 1m 2m 5m 10m 15m 30m 1h 2h 3h 6h 12h 1d 2d 7d`
  (or `7d` if larger).

### 3.4 `data` entries

```ts
export type DataEntry = FileEntry | SourceEntry;
export interface FileEntry {
  file: string;                 // 1–1024 chars, relative to the spec file's directory; must resolve under cwd (E_PATH)
  metricType?: MetricType;      // explicit type override (plan §5.1); metric data only
}
export interface SourceEntry {
  source: string;               // SourceName in miraviz.sources.json (E_SOURCE_UNKNOWN)
  query: QueryObject;           // shape depends on the source's connector type (§3.5, E_QUERY_SHAPE)
  metricType?: MetricType;
}
```
Schema: exactly one of `file` / `source` (`oneOf`; an entry with both or neither → `E_SCHEMA`). `query` is required
with `source` and forbidden with `file`. At schema level `query` is only `{ "type": "object", "maxProperties": 8 }`; its
shape is checked by the `E_QUERY_SHAPE` rule against `$defs/query/<type>`. These `$defs` are in `v1.json` but no
root property references them.

### 3.5 Query object shapes (per connector type)

All are `additionalProperties: false`. A missing required field, an extra field, or a wrong type → `E_QUERY_SHAPE`,
with the pointer at the offending field.

```ts
export type ConnectorType =
  | 'prometheus' | 'loki' | 'victorialogs' | 'elasticsearch'
  | 'jaeger' | 'tempo' | 'zipkin' | 'pyroscope' | 'pprof-http';

export interface PrometheusQuery   { expr: string }                         // 1–4096; PromQL / MetricsQL
export interface LokiQuery         { expr: string; limit?: number }         // expr 1–4096; limit 1–100000
export interface VictoriaLogsQuery { expr: string; limit?: number }         // LogsQL, same limits
export interface ElasticsearchQuery {
  index: string;                    // 1–256, PlainText (patterns like "logs-*" allowed)
  query: Record<string, unknown>;   // query DSL object; canonical JSON ≤ 16384 bytes, depth ≤ 32
  timeField: string;                // 1–128
  fields: {
    message: string;                // 1–128, required
    level?: string;                 // 1–128
    labels?: string[];              // ≤ 20 items, each 1–128, unique
  };
}
export type JaegerQuery =
  | { traceId: string }                                                     // ^[0-9a-fA-F]{16,32}$
  | { service: string; operation?: string; tags?: Record<string, string>;  // service/operation 1–256; tags ≤ 20, values ≤ 256
      minDuration?: string; limit: number };                               // minDuration: Duration; limit 1–100
export type TempoQuery =
  | { traceId: string }
  | { traceql: string; limit: number };                                     // traceql 1–4096; limit 1–100
export type ZipkinQuery =
  | { traceId: string }
  | { serviceName: string; spanName?: string; limit: number };             // names 1–256; limit 1–100
export interface PyroscopeQuery    { query: string }                        // 1–4096: "<profile type>{<label selector>}"
export interface PprofHttpQuery {
  profile: 'cpu' | 'heap' | 'allocs' | 'goroutine' | 'mutex' | 'block';
  seconds?: number;                 // integer 1–60; only for 'cpu' (default 10)
}
export type QueryObject =
  | PrometheusQuery | LokiQuery | VictoriaLogsQuery | ElasticsearchQuery
  | JaegerQuery | TempoQuery | ZipkinQuery | PyroscopeQuery | PprofHttpQuery;

/** In core. Pure; used by the E_QUERY_SHAPE rule and by connectors. */
export interface QueryShapeIssue { pointer: string /* relative to the query object */; message: string }
export declare function checkQueryShape(type: ConnectorType, query: unknown): QueryShapeIssue[];
```
Effective limits: `min(query.limit, source limit)` for `limit` fields. Queries never contain absolute times. The
connector injects the range (§5.2.3).

### 3.6 Panels

| Field | Type | Req | Constraints |
|---|---|---|---|
| `id` | Id | **yes** | unique among panels (separate namespace from data ids) |
| `title` | PlainText | **yes** | 1–80 |
| `intent` | `Intent` | **yes** | enum below |
| `data` | `Id \| Id[]` | **yes** | array: 1–4 unique items; each must be a key of `data` (`E_UNKNOWN_DATA_REF`) |
| `transform` | `Transform[]` | no | ≤ 8 ops; applied to each data entry of the panel independently, in order |
| `chart` | `Chart` | **yes** | enum below; must be allowed for the intent (`E_INTENT_CHART_MISMATCH`) |
| `encoding` | `Encoding` | no | see below |
| `rationale` | PlainText | **yes** | 1–200 (shown as panel subtitle/tooltip) |

Schema `if/then` constraints on panels (violations → `E_SCHEMA`):
- `chart` = `line-dual-axis` or (`chart` = `scatter` and `intent` = `correlation`) → `data` is an array of exactly 2.
- `intent` ∈ {`flame`, `flame-diff`, `trace-waterfall`, `trace-list`, `log-table`, `single-value`} → `data` is a string or an array of length 1.
- A `diff` op is allowed only when the panel has exactly one data entry.
- `encoding.y2` only with `line-dual-axis`. `encoding.x` only with `scatter`.

```ts
export type Intent =
  | 'trend' | 'distribution' | 'ranking' | 'comparison' | 'composition' | 'correlation'
  | 'single-value' | 'log-volume' | 'log-table' | 'trace-waterfall' | 'trace-list' | 'flame' | 'flame-diff';

export type Chart =
  | 'line' | 'area' | 'area-stacked' | 'bar' | 'bar-horizontal' | 'bar-grouped' | 'bar-stacked'
  | 'line-dual-axis' | 'scatter' | 'histogram' | 'heatmap' | 'boxplot' | 'stat' | 'gauge'
  | 'table' | 'waterfall' | 'flamegraph';

export interface Panel {
  id: string;
  title: string;
  intent: Intent;
  data: string | string[];
  transform?: Transform[];
  chart: Chart;
  encoding?: Encoding;
  rationale: string;
}

export interface AxisEncoding {
  unit?: string;                // Unit; overrides the dataset unit for display and E_UNIT_MIX
  scale?: 'linear' | 'log';     // default 'linear'
}
export interface Encoding {
  x?: AxisEncoding;             // scatter only (correlation: data[0] values)
  y?: AxisEncoding;             // primary value axis (data[0] for line-dual-axis)
  y2?: AxisEncoding;            // line-dual-axis only (data[1])
  color?: string;               // LabelName: names and colours the series (E_UNKNOWN_LABEL)
}
```

**Intent → allowed charts** (plan §9, `E_INTENT_CHART_MISMATCH`):

| Intent | Charts |
|---|---|
| trend | `line`, `area` |
| distribution | `histogram`, `heatmap`, `boxplot` |
| ranking | `bar-horizontal` |
| comparison | `line` (overlay of 1–4 entries), `bar-grouped` |
| composition | `area-stacked`, `bar-stacked` |
| correlation | `line-dual-axis`, `scatter` |
| single-value | `stat`, `gauge` |
| log-volume | `bar` (time axis, stacked by level) |
| log-table | `table` |
| trace-waterfall | `waterfall` |
| trace-list | `scatter` (duration over time), `table` |
| flame, flame-diff | `flamegraph` |

**Post-transform kind → allowed charts** (`E_SIGNAL_CHART_MISMATCH`; every entry of a panel MUST end with the same kind):

| Kind after transforms | Charts |
|---|---|
| `metric` | `line`, `area`, `area-stacked`, `bar`, `bar-horizontal`, `bar-grouped`, `bar-stacked`, `line-dual-axis`, `scatter`, `boxplot`, `stat`, `gauge`; `histogram` and `heatmap` only when `meta.type` = `histogram` (suggest `bucketize`) |
| `log` | `table` |
| `trace` | `waterfall`, `scatter` (intent `trace-list`), `table` |
| `profile` | `flamegraph` with intent `flame` |
| `profile-diff` | `flamegraph` with intent `flame-diff` (a plain `profile` with `flame-diff` → suggest `diff`) |

`log-volume` therefore needs metric data: a LogQL/LogsQL metric query, or log data plus `group_by_level` /
`count_over_time`.

**Chart rendering semantics** (binding for render-echarts / render-trace / html):

| Chart | Data → marks |
|---|---|
| `line`, `area`, `area-stacked`, `bar`, `bar-stacked` | x = time; one series per metric series (all entries' series, in entry order) |
| `bar-horizontal` | categories = series names, sorted by value descending (ties by name); value = last non-null point |
| `bar-grouped` | categories = series names (union across entries); one bar series per data entry; value = last non-null point |
| `line-dual-axis` | data[0] series on the left axis (`encoding.y`), data[1] series on the right axis (`encoding.y2`) |
| `scatter` (metric) | x = data[0] value, y = data[1] value; points joined on equal `tsMs` and equal labels; one scatter series per `color` value |
| `scatter` (trace) | one point per trace: x = root start time, y = trace duration (ms); colour by root service |
| `histogram` | x = bucket upper bound (`le`); y = de-cumulated bucket values, averaged over time and summed over series |
| `heatmap` | x = time, y = bucket (`le`), value = de-cumulated bucket value summed over series |
| `boxplot` | one box per series (min, q1, median, q3, max of non-null points; linear interpolation) |
| `stat` | one tile per series: last non-null value with the unit |
| `gauge` | one gauge per series: last non-null value. Range [0,100] for `percent`, [0,1] for `ratio`, else [0, `niceCeil(max)`] |
| `table` (log) | `logTableData` (§5.8): columns time, level, message, labels; newest first. **D-11:** snapshot HTML/SVG embeds at most `SNAPSHOT_LOG_TABLE_MAX_ROWS` (10 000) newest rows, with a visible notice "showing 10,000 of N lines". A `log-volume` panel is always computed from all lines |
| `table` (trace) | `traceListTable` (§5.7): one row per trace |
| `waterfall` | the longest trace in the data (ties: smallest `traceId`); header notes "1 of N" when N > 1 |
| `flamegraph` | `buildFlameTree` (§5.7) |

Series naming: with `encoding.color` the name is that label's value. Otherwise it is the single label whose value
differs across series. Otherwise it is `{k="v", ...}` over all labels except `__name__`, in key order, or the metric
name when no labels remain.

### 3.7 Transforms (closed set, plan §8)

`Transform` is a `oneOf` discriminated by `op` (schema `discriminator: { propertyName: "op" }`). Each op object is
`additionalProperties: false`. An op applied to the wrong kind → `E_TRANSFORM_KIND`. An unknown label in `by`/`label`
→ `E_UNKNOWN_LABEL`, checked against the labels present at that step.

```ts
export type Transform =
  | { op: 'rate' }
  | { op: 'increase' }
  | { op: 'sum' | 'avg' | 'min' | 'max'; by: string[] }                  // by: 0–16 LabelName, unique; [] = all into one
  | { op: 'histogram_quantile'; q: number; by?: string[] }               // 0 ≤ q ≤ 1
  | { op: 'percentile'; q: number; by?: string[]; step?: string }        // 0 ≤ q ≤ 1; step: Duration
  | { op: 'topk' | 'bottomk'; k: number; by: 'max' | 'avg' | 'last' }   // k integer 1–100
  | { op: 'filter'; label: string; operator: '=' | '!=' | '=~' | '!~'; value: string }  // value ≤ 256
  | { op: 'window'; start: string; end: string }                         // IsoTime, start < end
  | { op: 'resample'; step: string }                                     // Duration
  | { op: 'count_over_time'; step?: string; by?: string[] }              // Duration; by 0–16
  | { op: 'group_by_level'; step?: string }                              // Duration
  | { op: 'bucketize'; buckets?: number; scale?: 'linear' | 'log' }      // integer 2–100, default 20; default 'linear'
  | { op: 'self_time' }
  | { op: 'total_time' }
  | { op: 'diff'; baseline: string };                                    // Id of another data entry (E_UNKNOWN_DATA_REF)
```

| Op | In → out | Semantics (deterministic) |
|---|---|---|
| `rate` | metric → metric | Per series, for consecutive points: `(v_i − v_{i−1}) / Δt_s`. On a reset (`v_i < v_{i−1}`) use `v_i / Δt_s`. Null on either side → null. The first point is dropped. `type` → `gauge`; `unit` u → `u/s` (absent stays absent) |
| `increase` | metric → metric | As `rate` without dividing by Δt. `type` → `gauge`; unit kept |
| `sum`/`avg`/`min`/`max` | metric → metric | Groups by the `by` labels. Aggregates values at equal `tsMs` over the union of timestamps; nulls skipped; all-null → null. Output labels = `by` labels only. `type` kept, except `histogram` without `le` in `by` → `unknown` |
| `histogram_quantile` | metric(histogram) → metric | Groups by `by` (default: all labels except `le`, `__name__`). Per timestamp: sorts buckets by numeric `le` (`+Inf` last) and interpolates linearly inside the bucket (Prometheus semantics: quantile in the `+Inf` bucket → upper bound of the highest finite bucket; no buckets → null). `type` → `gauge`; unit kept |
| `percentile` | metric → metric | Groups series by `by` (default `[]`). With `step`: one point per epoch-aligned bucket (ts = bucket start) = q-quantile of all non-null raw values in it. Without `step`: one point at the last ts. Quantile = linear interpolation between closest ranks (type 7). `type` → `gauge` |
| `topk`/`bottomk` | metric → metric | Score per series = max / avg / last non-null. Keeps k highest (lowest). Ties broken by the canonical label string |
| `filter` | metric → metric, log → log | Metric: series labels. Log: entry labels plus pseudo-label `level` (normalized). `=~`/`!~` are fully anchored JS regexes (≤ 256 chars, compile error → `E_SCHEMA`). A missing label is treated as `""` |
| `window` | metric, log, trace → same | Keeps points / entries / spans with `start ≤ t < end` (spans by `startNs`) |
| `resample` | metric → metric | Epoch-aligned buckets of `step`; ts = bucket start; value = average of non-null values; empty bucket → no point |
| `count_over_time` | log → metric | Counts entries per epoch-aligned bucket (`step` default `autoStep(range, 100)`); one series per distinct `by` values (default one series `{}`); `level` in `by` uses the normalized level. `type` `gauge`, `unit` `count` |
| `group_by_level` | log → metric | Same as `count_over_time` with `by: ["level"]` |
| `bucketize` | metric → metric(histogram) | Bounds from the global min/max of non-null values (log scale needs min > 0, else linear). Per timestamp, counts values ≤ each upper bound (cumulative, Prometheus convention). One series per bucket `{ le: "<bound>" }` plus `{ le: "+Inf" }`. Bounds formatted with §11 rules. `type` `histogram`, `unit` `count` |
| `self_time` / `total_time` | profile → metric | One series per frame name `{ frame: "<name>" }` with one point `[0, value]`: self = sum of sample values where the frame is the leaf; total = sum of sample values whose stack contains the frame (counted once per stack). `type` `gauge`; unit `nanoseconds` / `bytes` / `count` from `cpu-ns` / `bytes` / `count` |
| `diff` | profile → profile-diff | Merges identical stacks of this entry (`value`) and of `baseline` (`baseline`); a missing side is 0. `totals` = sums. Renderers colour by `value/totals.value − baseline/totals.baseline` (normalized share) |

Level normalization (case-insensitive) is used by `filter`, `count_over_time`, `group_by_level`, summaries and
tables. OTLP `severityNumber` is mapped by the adapter first: 1–4 trace, 5–8 debug, 9–12 info, 13–16 warn, 17–20 error,
21–24 fatal.

| Normalized | Raw values |
|---|---|
| `trace` | trace |
| `debug` | debug, dbug, dbg |
| `info` | info, information, informational, notice |
| `warn` | warn, warning |
| `error` | error, err, eror |
| `fatal` | fatal, crit, critical, panic, alert, emerg, emergency |
| `unknown` | anything else, or absent |

LTTB downsampling (not in the spec) runs in the pipeline after transforms, for every metric series with more than 2000
points on a time-axis chart (`line`, `area`, `area-stacked`, `bar`, `bar-stacked`, `line-dual-axis`). It keeps the first
and last points; null points split the series into segments, each downsampled with its share of the budget.

### 3.8 `layout`

```ts
export interface Layout { columns?: 1 | 2 | 3 | 4 }   // default 1; panels fill the grid row by row in spec order
```

### 3.9 Full example (valid)

```json
{
  "version": "1",
  "title": "Service health",
  "ask": "p95 latency and 5xx rate per service over the last 6h",
  "time": { "from": "now-6h", "to": "now" },
  "data": {
    "latency": { "source": "prom-prod",
                 "query": { "expr": "sum by (service, le) (rate(http_request_duration_seconds_bucket[5m]))" } },
    "archive": { "file": "latency.json" }
  },
  "layout": { "columns": 2 },
  "theme": "light",
  "panels": [
    { "id": "p95-by-service", "title": "p95 latency", "intent": "trend", "data": "latency",
      "transform": [ { "op": "histogram_quantile", "q": 0.95, "by": ["service"] },
                     { "op": "topk", "k": 10, "by": "max" } ],
      "chart": "line", "encoding": { "y": { "unit": "seconds", "scale": "linear" }, "color": "service" },
      "rationale": "Histogram metric; per-service trend → p95 line, top 10 services." }
  ]
}
```

---

## 4. Sources config (`miraviz.sources.json`, `schema/sources-v1.json`)

Read from `<cwd>/miraviz.sources.json` only (no upward search). The file is committable and holds **no secrets**: only
env-var names. File ≤ 256 KiB. Every object has `additionalProperties: false`. A missing file, invalid JSON or a schema
violation → `E_SOURCES_CONFIG`. The pointer is into the sources file and the diagnostic's `file` names it.

```ts
export interface SourcesConfig {
  $schema?: string;                          // ≤ 256 chars
  sources: Record<string, SourceDef>;        // 1–64 entries; keys are SourceName (§3.1)
}

export type SourceDef =
  | PrometheusSource
  | ElasticsearchSource
  | (SourceCommon & { type: 'loki' | 'victorialogs' | 'jaeger' | 'tempo' | 'zipkin' | 'pyroscope' | 'pprof-http' });

export interface SourceCommon {
  url: string;                               // http: or https: only; ≤ 2048; no userinfo, query or fragment; path prefix allowed
  auth?: Auth;                               // default { type: 'none' }
  headers?: Record<string, string>;          // static, non-secret (e.g. X-Scope-OrgID); ≤ 20; name ^[A-Za-z0-9-]{1,64}$; value PlainText ≤ 256
  limits?: Partial<FetchLimits>;             // positive integers; overlay DEFAULT_LIMITS for this source
}
export interface PrometheusSource extends SourceCommon {
  type: 'prometheus';
  flavor?: 'prometheus' | 'victoriametrics' | 'thanos' | 'mimir' | 'cortex';   // default 'prometheus'
}
export interface ElasticsearchSource extends SourceCommon {
  type: 'elasticsearch';
  flavor?: 'elasticsearch' | 'opensearch';   // default 'elasticsearch' (D-08: ES 8.x–9.x, OpenSearch 2.x–3.x)
}

/** D-05: the v1 auth set only. Env-var names match ^[A-Z_][A-Z0-9_]{0,127}$. */
export type Auth =
  | { type: 'none' }
  | { type: 'basic'; userEnv: string; passwordEnv: string }   // Authorization: Basic base64(user:password)
  | { type: 'bearer'; tokenEnv: string }                      // Authorization: Bearer <token>
  | { type: 'apikey'; keyEnv: string };                       // Authorization: ApiKey <key>; only with type 'elasticsearch'

export declare function parseSourcesConfig(text: string, file: string): { config?: SourcesConfig; diagnostics: Diagnostic[] };
```

Rules:
- `flavor` is allowed only on `prometheus` and `elasticsearch`. VictoriaTraces is `type: "jaeger"` whose `url` includes
  its Jaeger API prefix (D-07).
- `headers` MUST NOT name `Authorization`, `Proxy-Authorization`, `Cookie` or `X-Api-Key` (case-insensitive) →
  `E_SOURCES_CONFIG`. Credentials go through `auth`.
- **Secret values** come from `loadEnv(cwd)`, which reads `<cwd>/.env.local` and `process.env`. `process.env` wins when
  both define a name. `.env.local` format: `KEY=VALUE` lines, `#` comment lines, blank lines, optional matching `'`/`"`
  quotes around VALUE, no expansion. A referenced env var that is missing or empty → `F_AUTH` with message
  `env var <NAME> is not set` (name only).
- Secret values never appear in specs, snapshots, stdout/stderr, logs, HTTP responses or pages. `sources list` prints
  only `name`, `type`, `flavor`, `url`, `auth.type` and the header **names**.

---

## 5. Interfaces

### 5.1 Adapters (`@miraviz/adapters`)

```ts
export interface DetectInput {
  name?: string;              // file basename (hint only)
  head: Uint8Array;           // first ≤ 65536 bytes of the raw input
}
export interface LogFieldMap { time: string; message: string; level?: string; labels?: string[] }
export interface ParseOptions {
  limits: FetchLimits;                  // truncation caps (§2)
  maxBytes: number;                     // MAX_FILE_BYTES for files; limits.maxResponseBytes for HTTP bodies
  metricTypeOverride?: MetricType;      // spec metricType
  fieldMap?: LogFieldMap;               // es-search / ndjson-logs only; set by the elasticsearch connector
}
export interface ParsedDataset { dataset: Dataset; format: FormatId }

export interface Adapter {
  readonly format: FormatId;
  readonly kind: Kind | 'any';          // 'any' only for miraviz-snapshot
  detect(input: DetectInput): boolean;  // pure, synchronous, never throws
  /** Streams the input and never holds more than one record plus the output model.
   *  Throws MiravizError: E_FILE_TOO_LARGE once cumulative bytes > maxBytes; E_PARSE on malformed input. */
  parse(input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset>;
}

export declare const ADAPTERS: readonly Adapter[];      // in detection order (5.1.1)
export declare function detectFormat(input: DetectInput): FormatId | null;   // null → E_FORMAT_UNKNOWN
export declare function parseStream(format: FormatId, input: AsyncIterable<Uint8Array>, opts: ParseOptions): Promise<ParsedDataset>;
/** Path rules (E_PATH, E_FILE_NOT_FOUND), size check by stat (E_FILE_TOO_LARGE), detect, parse.
 *  A snapshot file returns its dataset and its SourceProvenance. */
export declare function parseFile(path: string, opts: ParseOptions & { cwd: string }): Promise<LoadedData>;
export declare function inferMetricType(series: MetricSeries[], hints: { override?: MetricType; otlpType?: MetricType }): MetricType;
```

#### 5.1.1 Detection order (first match wins)

| # | Format | Test on `head` |
|---|---|---|
| 1 | `miraviz-snapshot` | JSON object with top-level key `miravizSnapshot` |
| 2 | `pprof` | gzip magic `1f 8b` and the gunzipped prefix decodes as a pprof `Profile` (raw ungzipped protobuf files are not detected) |
| 3 | `prometheus-matrix` | JSON object, `data.resultType` = `"matrix"` |
| 4 | `loki-streams` | JSON object, `data.resultType` = `"streams"` |
| 5 | `otlp-metrics` | top-level key `resourceMetrics` |
| 6 | `otlp-logs` | top-level key `resourceLogs` |
| 7 | `otlp-traces` | top-level key `resourceSpans`, or `batches` (Tempo trace-by-id) |
| 8 | `es-search` | `hits.hits` |
| 9 | `jaeger` | `data` is an array whose first element has `spans` |
| 10 | `speedscope` | `$schema` contains `speedscope` |
| 11 | `cpuprofile` | keys `nodes`, `samples`, `timeDeltas` |
| 12 | `zipkin-v2` | JSON array; first element (or first element of the first inner array) has `traceId` and `localEndpoint` |
| 13 | `vm-export` | first non-empty line is a JSON object with `metric`, `values`, `timestamps` |
| 14 | `ndjson-logs` | first non-empty line is a JSON object |
| 15 | `csv` | first line is comma-separated and has a column `timestamp` or `time` (case-insensitive) |
| 16 | `collapsed` | first non-empty line matches `^\S.* \d+$` |

Key sniffing on the ≤ 64 KiB head may use a tolerant prefix scan. A wrong guess surfaces later as `E_PARSE`.

#### 5.1.2 Mapping rules

- **Epoch magnitude** (CSV, NDJSON, numeric fields): `< 1e11` s, `< 1e14` ms, `< 1e17` µs, else ns. ISO strings parse
  as `IsoTime`, and a missing zone means UTC.
- **prometheus-matrix:** `[tsSec, "v"]` → `[round(tsSec*1000), Number(v)]`; `NaN`/`±Inf` → `null`; labels = `metric`.
  The same adapter parses Loki and VictoriaLogs stats matrices.
- **vm-export:** `metric` → labels; `timestamps` (ms) zipped with `values`.
- **csv:** a column named `value` means long format (`timestamp,<label cols…>,value`, one series per distinct label
  tuple). Otherwise wide format: each non-time column is a series with labels `{ series: "<header>" }`.
- **otlp-metrics:** Gauge → gauge; Sum monotonic → counter; Sum non-monotonic → gauge; Histogram → histogram (expanded
  to cumulative `le` series); Summary → summary. Labels = resource + scope + point attributes (stringified) plus `__name__`.
- **loki-streams:** each `[tsNs, line]` → entry with `ts = floor(tsNs/1e6)`, labels = stream, level = the `level` or
  `detected_level` label if present.
- **es-search / ndjson-logs:** fields per `fieldMap`. File defaults: time `@timestamp|_time|timestamp|time|ts`, message
  `message|_msg|msg|log`, level `level|log.level|severity|lvl`. Labels = VictoriaLogs `_stream` (`{k="v",…}`) if
  present. Otherwise the remaining scalar fields (nested objects flattened with dots), ≤ 32 keys, stringified.
- **otlp-logs:** `timeUnixNano` (else `observedTimeUnixNano`) → ts; `severityText`, else mapped `severityNumber`
  (§3.7) → level; `body` → message; resource + log attributes → labels.
- **otlp-traces / jaeger / zipkin-v2:** service from the `service.name` resource attribute / `process.serviceName` /
  `localEndpoint.serviceName`. Status: OTLP code 2, Jaeger tag `error=true` or a Zipkin `error` tag → `error`; OTLP
  code 1 → `ok`; else `unset`. µs × 1000 → ns. Zipkin accepts `Span[]` and `Span[][]`. Remaining tags → `attrs`.
- **pprof:** sample type = `default_sample_type` if set, else the last sample type. Units: `nanoseconds` → `cpu-ns`;
  `microseconds`/`milliseconds`/`seconds` → scaled to `cpu-ns`; `bytes` → `bytes`; else `count`. Frame = function name,
  or `0x<address>` if none. Inlined functions expand root → leaf.
- **collapsed:** `a;b;c 123` → stack `["a","b","c"]`, value 123, unit `count`. Duplicate stacks are summed.
- **speedscope:** first profile only. Unit `nanoseconds|microseconds|milliseconds|seconds` → `cpu-ns`, `bytes` →
  `bytes`, else `count`.
- **cpuprofile:** sample value = its `timeDeltas` entry (µs) × 1000 → `cpu-ns`. Stack from the node parent chain.
  Frame = `functionName` or `(anonymous)`.

#### 5.1.3 Metric type inference (plan §5.1)

The first rule that decides wins:
1. Spec `metricType` override.
2. Source metadata (OTLP type).
3. Name (uniform `__name__`): `_bucket` with an `le` label → `histogram`; a `quantile` label → `summary`; suffix
   `_total`, `_count` or `_sum` → `counter`.
4. Monotonic check: every series has ≥ 3 non-null points, is non-decreasing except at most one reset, and increases at
   least once → `counter`. Any series that decreases more than once → `gauge`.
5. Otherwise `unknown`.

#### 5.1.4 Unit inference

From the uniform `__name__`, after stripping `_total`/`_bucket`/`_sum`/`_count`: `_seconds` → `seconds`,
`_milliseconds` → `milliseconds`, `_bytes` → `bytes`, `_ratio` → `ratio`, `_percent` → `percent`. A name ending in
`_count` → `count`. OTLP `unit`: `s` → `seconds`, `ms` → `milliseconds`, `us` → `microseconds`, `ns` → `nanoseconds`,
`By` → `bytes`, `%` → `percent`, `1` → none. Otherwise no unit.

### 5.2 Connectors (`@miraviz/connectors`)

```ts
export interface ResolvedSource {
  readonly name: string;
  readonly type: ConnectorType;
  readonly flavor?: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;   // static headers + auth header: SECRET
  readonly limits: Readonly<FetchLimits>;               // DEFAULT_LIMITS overlaid with the source's limits
  toJSON(): { name: string; type: ConnectorType };      // redaction: headers are never serialized
}
export interface ResolvedRange { fromMs: number; toMs: number; stepMs: number }

export interface HttpRequest {
  method: 'GET' | 'POST';
  path: string;                          // appended to source.url's path
  params?: Record<string, string>;       // query string, keys in sorted order
  body?: string | Uint8Array;            // JSON bodies are canonical JSON (§11)
  headers?: Record<string, string>;      // request-specific (Accept, Content-Type)
}
export interface HttpResponse { status: number; headers: Record<string, string>; body: Uint8Array }
/** Shared client: adds the source headers, enforces timeoutMs (F_TIMEOUT) and maxResponseBytes (F_LIMIT), queues past
 *  maxConcurrency, maps transport errors and statuses (5.2.2). Never logs headers or bodies. */
export interface HttpClient { request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse> }

export interface ConnectorRequest<Q extends QueryObject = QueryObject> {
  source: ResolvedSource;
  query: Q;
  range: ResolvedRange | null;           // null only for pprof-http
  limits: FetchLimits;                   // source limits with query.limit applied as min()
  metricTypeOverride?: MetricType;
  http: HttpClient;
  signal: AbortSignal;
}
export interface ConnectorResult {
  dataset: Dataset;                      // parsed by the adapter for `format`, limits applied
  format: FormatId;
  truncation: Truncation;                // === dataset.truncation
}
export type FetchErrorCode = 'F_AUTH' | 'F_TIMEOUT' | 'F_QUERY' | 'F_UNREACHABLE' | 'F_LIMIT';
export interface ProbeResult {
  name: string; type: ConnectorType; ok: boolean; latencyMs: number;
  error?: { code: FetchErrorCode; message: string };
}

export interface Connector<Q extends QueryObject = QueryObject> {
  readonly type: ConnectorType;
  readonly timeless: boolean;            // true only for pprof-http
  fetch(req: ConnectorRequest<Q>): Promise<ConnectorResult>;                                 // throws FetchError
  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult>;  // never throws
}

export declare class FetchError extends Error {
  readonly code: FetchErrorCode;
  readonly status?: number;              // HTTP status, if any
  // message: sanitized plain text ≤ 300 chars; backend text passed through, cut with "…"
}

export declare const CONNECTORS: Readonly<Record<ConnectorType, Connector>>;
export declare function loadEnv(cwd: string): Record<string, string>;
export declare function resolveSource(name: string, def: SourceDef, env: Record<string, string>): ResolvedSource;  // throws FetchError F_AUTH

/** deps.connectors for the pipeline (§5.10). */
export interface ConnectorRuntime {
  readonly sources: SourcesConfig;
  fetch(sourceName: string, query: QueryObject, range: ResolvedRange | null,
        opts: { metricTypeOverride?: MetricType; signal: AbortSignal }): Promise<ConnectorResult>;
  probe(sourceName: string, signal: AbortSignal): Promise<ProbeResult>;
}
export declare function createConnectorRuntime(opts: { config: SourcesConfig; env: Record<string, string> }): ConnectorRuntime;
```

#### 5.2.1 Range, step and pagination

- `range.stepMs` = `time.step` if pinned, else `autoStep(range, 1000)` (§3.3). Prometheus: if
  `(toMs − fromMs)/stepMs + 1 > maxPointsPerSeries`, fail with `F_LIMIT` before sending.
- Connectors paginate until exhaustion or a limit. A limit that stops pagination is recorded in `truncation`.
- Tempo search: run the search for trace ids, then fetch each trace by id (≤ `maxTracesPerSearch`, within
  `maxConcurrency`), parse each as `otlp-traces` and concatenate. Search results therefore always carry full spans.

#### 5.2.2 Error mapping → `F_*`

| Condition | Code |
|---|---|
| HTTP 401, 403; referenced env var missing | `F_AUTH` |
| `timeoutMs` exceeded; HTTP 504 | `F_TIMEOUT` |
| HTTP 400, 404, 405, 422, 500 and other 4xx; backend error body (Prometheus `status:"error"`, ES `error`, Loki/Tempo text) | `F_QUERY` (backend message passed through, cut to 300) |
| DNS failure, connection refused/reset, TLS error; HTTP 502, 503 | `F_UNREACHABLE` |
| Body > `maxResponseBytes`; backend size refusal (Prometheus "exceeded maximum resolution", ES `max_result_window`, Loki max entries); pinned step over `maxPointsPerSeries` | `F_LIMIT` |

#### 5.2.3 Per-connector requests

| Type | Data request | Range injected | Format parsed | Probe |
|---|---|---|---|---|
| `prometheus` | `POST /api/v1/query_range` (form: `query`) | `start`,`end` (s, ≤ 3 decimals), `step` (s) | `prometheus-matrix` | `GET /api/v1/status/buildinfo` |
| `loki` | `GET /loki/api/v1/query_range` (`query`, `limit`, `direction=backward`) | `start`,`end` (ns), `step` (s) | `loki-streams`, or `prometheus-matrix` for metric queries (by `resultType`) | `GET /loki/api/v1/labels` |
| `victorialogs` | expr matching `\|\s*stats\b` → `GET /select/logsql/stats_query_range` (`query`, `step`); else `GET /select/logsql/query` (`query`, `limit`) | `start`,`end` (RFC 3339) | `prometheus-matrix` / `ndjson-logs` | `GET /health` |
| `elasticsearch` | `POST /<index>/_search`, body `{query:{bool:{filter:[<query>,{range:{<timeField>:{gte,lte,format:"epoch_millis"}}}]}}, sort:[{<timeField>:"desc"},{"_doc":"asc"}], size:≤10000, search_after}` | range filter on `timeField` | `es-search` with `fieldMap` from `timeField` + `fields` | `GET /` |
| `jaeger` | `GET /api/traces/<traceId>`, or `GET /api/traces` (`service`, `operation`, `tags` as JSON, `minDuration`, `limit`) | `start`,`end` (µs), search only | `jaeger` | `GET /api/services` |
| `tempo` | `GET /api/traces/<traceId>` (`Accept: application/json`), or `GET /api/search` (`q`, `limit`) + per-id fetch | `start`,`end` (s), search only | `otlp-traces` | `GET /api/echo` |
| `zipkin` | `GET /api/v2/trace/<traceId>`, or `GET /api/v2/traces` (`serviceName`, `spanName`, `limit`) | `endTs`, `lookback` (ms), search only | `zipkin-v2` | `GET /api/v2/services` |
| `pyroscope` | `POST /querier.v1.QuerierService/SelectMergeProfile` JSON `{profileTypeID, labelSelector, start, end}` (query split at its first `{`) | `start`,`end` (ms) | `pprof` (raw protobuf; format given, not detected) | `POST /querier.v1.QuerierService/ProfileTypes` `{}` |
| `pprof-http` | `GET /debug/pprof/<profile>` (+ `seconds` for cpu); `url` is the base without `/debug/pprof` | none; timeout = `timeoutMs + seconds×1000` | `pprof` | `GET /debug/pprof/` |

### 5.3 Transforms (`@miraviz/transform`)

```ts
export type TransformOp = Transform['op'];
export interface TransformContext {
  entries: Readonly<Record<string, Dataset>>;      // every loaded entry of the spec (for diff.baseline)
  range?: { fromMs: number; toMs: number };        // for auto steps; default = the data's extent
}
export interface TransformDef<T extends Transform = Transform> {
  readonly op: T['op'];
  readonly accepts: readonly PanelKind[];          // mismatch → E_TRANSFORM_KIND
  produces(input: PanelKind): PanelKind;
  apply(input: PanelDataset, params: T, ctx: TransformContext): PanelDataset;   // pure; never mutates input
}
export declare const TRANSFORMS: Readonly<Record<TransformOp, TransformDef>>;

/** Shape of a dataset at one step; validator rules read these (§5.6). */
export interface DatasetShape {
  kind: PanelKind;
  labels: string[];             // sorted label names (log: entry label keys plus 'level'; trace/profile: [])
  metricType?: MetricType;
  unit?: string;
  seriesCount: number;          // metric series / log entries / traces / distinct stacks
  spanOrders?: number;          // metric only (§5.4 definition)
  gapsPct?: number;             // metric only (§5.4 definition)
  truncation: Truncation;
}
export type TransformOutcome =
  | { ok: true; output: PanelDataset; steps: DatasetShape[] }       // steps[0] = input; steps[i+1] = after op i
  | { ok: false; error: Diagnostic; steps: DatasetShape[] };        // E_TRANSFORM_KIND / E_UNKNOWN_LABEL; pointer "/<opIndex>/…" relative to the transform array
export declare function applyTransforms(input: Dataset, ops: Transform[], ctx: TransformContext): TransformOutcome;
export declare function shapeOf(d: PanelDataset): DatasetShape;
export declare function lttb(points: MetricPoint[], threshold: number): MetricPoint[];
export declare function downsample(d: PanelDataset, chart: Chart, maxPoints?: number /* default 2000 */): PanelDataset;
```

### 5.4 Profile summaries (`@miraviz/profile`)

```ts
export type SummarySource =
  | { file: string; format: FormatId }
  | { file: string; format: 'miraviz-snapshot'; source: string; connector: ConnectorType;
      query: string;                                   // canonical JSON of the query, cut to ≤ 500 chars with "…"
      time: { from: string; to: string } | null };     // ISO (§11); null for pprof-http

export type NormalizedLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'unknown';
export interface LabelSummary {
  name: string;
  cardinality: number;
  sample?: string[];             // ≤ 3 smallest values (sort order), each ≤ 40 chars; omitted for role and high-cardinality labels
  role?: 'bucket' | 'quantile';  // le / quantile
  highCardinality?: true;        // cardinality > 50
}
interface SummaryBase { source: SummarySource; truncated: boolean; hints: string[] }   // ≤ 5 hints, each ≤ 120 chars

export interface MetricSummary extends SummaryBase {
  kind: 'metric';
  metric: {
    name?: string;                                     // uniform __name__, if any
    inferredType: MetricType;
    unit?: string;
    seriesCount: number;
    labels: LabelSummary[];                            // excludes __name__; sorted by name; ≤ 20
    labelsOmitted?: number;
    time: { start: string; end: string; stepSec?: number; points: number /* max per series */; gapsPct: number };
    value: { min: number | null; max: number | null; spanOrders: number };
  };
}
export interface LogSummary extends SummaryBase {
  kind: 'log';
  log: {
    count: number;
    levels: Array<{ level: NormalizedLevel; count: number }>;        // count desc, then level
    labels: LabelSummary[]; labelsOmitted?: number;
    time: { start: string; end: string };
    templates: Array<{ template: string; count: number }>;          // ≤ 10; count desc, then template
  };
}
export interface TraceSummary extends SummaryBase {
  kind: 'trace';
  trace: {
    traceCount: number; spanCount: number;
    services: Array<{ name: string; spans: number }>;              // ≤ 20; spans desc, then name
    servicesOmitted?: number;
    maxDepth: number;                                              // root = 1
    durationMs: { min: number; max: number };                      // per-trace duration
    time: { start: string; end: string };
  };
}
export interface ProfileKindSummary extends SummaryBase {
  kind: 'profile';
  profile: {
    sampleCount: number; unit: ProfileUnit; total: number; maxDepth: number;
    topSelf: Array<{ frame: string; self: number; selfPct: number }>;   // ≤ 10; frame ≤ 120 chars
  };
}
export type ShapeSummary = MetricSummary | LogSummary | TraceSummary | ProfileKindSummary;

export declare const SUMMARY_MAX_BYTES: 4096;
export declare function summarize(d: Dataset, source: SummarySource): ShapeSummary;   // canonical JSON ≤ 4096 bytes, always
export declare function messageTemplate(message: string): string;
```

Definitions:
- `spanOrders` = `log10(maxAbs / minAbsNonZero)` over non-null values, rounded to 1 decimal; 0 if no non-zero value.
- `gapsPct` = 100 × Σmissing / Σexpected. Per series, expected = `floor((globalEnd − globalStart)/step) + 1` and
  missing = expected − non-null points. Rounded to 1 decimal; 0 when there is no step.
- `selfPct`: 1 decimal. `highCardinality` threshold: cardinality > 50.
- Build-time string caps (cut with "…"): `source.file` ≤ 200, `source.source` ≤ 48, `metric.name` ≤ 200, label and
  service names ≤ 64, level text n/a (enum).
- `messageTemplate`: replace UUIDs, hex runs ≥ 8, IPv4 addresses, numbers and `"…"` quoted strings with `<*>`; collapse
  whitespace; cut to 120 chars.
- Hints, in this order, deduplicated, at most 5. Exact text: `counter: use rate`;
  `histogram: use percentile or heatmap`; `<label> is high-cardinality: group or top-k` (per label, cardinality desc);
  `<n> series: use topk or sum by` (n > 20); `values span <x> orders of magnitude: consider log scale` (x > 3);
  `<p>% gaps` (p > 5); `truncated at <limit>=<max>`.
- **4 KB enforcement:** build with the caps above. While the canonical JSON is over 4096 bytes, apply the next step:
  (1) each `sample` → 1 item; (2) drop every `sample`; (3) templates cut to 60 chars; (4) labels → 10 (rest counted in
  `labelsOmitted`); (5) services → 10 (`servicesOmitted`); (6) hints → 2; (7) `source.query` → 120 chars;
  (8) templates → 5 and topSelf → 5. Nothing further is needed: these caps bound the size.
