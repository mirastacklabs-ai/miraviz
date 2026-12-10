# CONTRACTS.md: miraviz frozen interface contracts (task A2)

Status: **frozen**. Every later task implements against this file. A change follows the deviation rule in
`CLAUDE.md`: stop, ask the user, then record the decision in `DECISIONS.md`.

Sources: [plan.md](plan.md) (the spec), [DECISIONS.md](../DECISIONS.md) (D-01..D-15). Where the plan is silent, the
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
| §3 Spec v1 | A4, P2, MT5, SK1, SK2, MT2, MT4, M7a, PR3, TR3, LG3, X1 |
| §4 Sources config | P6, P7, P8, P9 |
| §5 Interfaces | A5, MT1–MT6, PR1–PR4, TR1–TR4, LG1–LG4, P1–P4, P7, X1 |
| §6 Panel payload | P1, P3, P9, P10, MT4, PR3, TR3, LG3 |
| §7 Snapshot format | P8, P9, P10, MT3 |
| §8 Error registry | P2, MT5, P7, P9, X1, every CLI task |
| §9 CLI | A3, P3, P6, P8, MT3, SK1, SK3, X1 |
| §10 Live server API | P9, P10 |
| §11 Determinism | A5, P5, every renderer |

---

## 1. Package boundaries

All packages are `@miraviz/<dir>` under `packages/<dir>`. TypeScript ESM, built with tsup. The CLI is bundled into
`plugin/bin/miraviz.mjs`.

### 1.1 Responsibilities and public exports

| Package | Responsibility | Public exports (signatures in §5) |
|---|---|---|
| `@miraviz/themes` | Light/dark theme tokens (JSON) and the CSS variables built from them | `ThemeName`, `ThemeTokens`, `NormalizedLevel`, `themes`, `getTheme`, `themeCss` |
| `@miraviz/core` | **Every cross-package type and function-type alias (§1.3)**; spec types (generated) and parse; normalized model types; sources-config types and parse; query shapes; time and duration parsing; error registry, `Diagnostic`, `MiravizError`, `FetchError`; validator framework and every rule; did-you-mean; `SvgNode` and its serializer; determinism helpers; shared helpers (§1.4); value formatting; panel payload types; the render pipeline, whose stages are injected (§5.10) | see §1.3, §1.4, §2, §3, §4, §5.6, §5.9, §5.10, §6, §8, §11 |
| `@miraviz/snapshot` | Snapshot file read/write, deserialize, snapshot path naming (`serializeDataset` is in core, re-exported, D-35) | `SnapshotFile`, `snapshotPath`, `readSnapshot`, `writeSnapshot`, `serializeDataset`, `deserializeDataset` |
| `@miraviz/adapters` | Format detection and streaming parsers → normalized model, metric type and unit inference. Re-exports the model types from core, so the plan §5.1 import location holds | `ADAPTERS`, `detectFormat`, `parseFile`, `parseStream`, `inferMetricType`, model types |
| `@miraviz/transform` | The closed set of transform ops (plan §8), LTTB downsampling | `TRANSFORMS`, `applyTransforms`, `shapeOf`, `downsample`, `lttb` |
| `@miraviz/profile` | Shape summaries (≤ 4 KB) for all four kinds; message templates | `summarize`, `messageTemplate` |
| `@miraviz/connectors` | Shared HTTP client (auth, timeouts, byte caps, `F_*` mapping), `.env.local` loading, secret resolution, one connector per protocol (plan §5.3), source probes, name discovery (§5.2.4, D-168) | `CONNECTORS`, `createConnectorRuntime`, `loadEnv`, `resolveSource`, `discoverSource`, `checkDiscoverRequest` |
| `@miraviz/render-echarts` | Panel + data → ECharts option (JSON only); ECharts SSR → SVG string; the build script for the single prebuilt ECharts browser bundle (D-14) | `ECHARTS_CHARTS`, `buildOption`, `renderOptionSvg`, `ECHARTS_BUNDLE_JS` |
| `@miraviz/render-flame` | Flame graph and diff flame graph: tree build, `SvgNode` render, HTML widget data and widget script | `buildFlameTree`, `flameWidgetData`, `renderFlameSvg`, `FLAME_WIDGET_JS` |
| `@miraviz/render-trace` | Trace waterfall (critical path is visual only) and trace list: widget data, `SvgNode` render, widget script, trace-list table and scatter option | `buildWaterfall`, `renderWaterfallSvg`, `WATERFALL_WIDGET_JS`, `traceList`, `traceListTable`, `traceListScatterOption` |
| `@miraviz/html` | Self-contained HTML template, inliner, CSP, bootstraps (snapshot + live), generic virtualized table widget and its `SvgNode` render, log-table data | `renderPage`, `cspFor`, `TABLE_WIDGET_JS`, `renderTableSvg`, `logTableData` |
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
html            → core, themes, render-echarts, render-flame, render-trace   (ECHARTS_BUNDLE_JS and widget scripts only)
raster          → core   (import type only: RasterizeFn)
server          → core
cli             → every package above
```

Rules:
- `core` never imports a stage package. The pipeline (§5.10) receives its stages as a `PipelineDeps` object, which
  `cli` builds. `server` receives a ready `LiveSession` from `cli` (§5.11).
- **Browser-safe modules:** `core/format` (`formatValue`, `formatTime`), `core/hydrate` (`hydrateOption`),
  `core/payload` (`splitOption`, `joinOption`), `core/escape` (`escapeHtml`) and every `*_WIDGET_JS` source MUST NOT
  use Node APIs. `html` bundles them into the page at build time.
- Third-party runtime deps: `echarts` (render-echarts), `@resvg/resvg-wasm` (raster). Any other dependency needs
  an Apache-2.0-compatible licence and a `THIRD_PARTY_NOTICES.md` entry.

### 1.3 Where types live (no package cycles)

- **Every exported type named in §2–§10 is declared in `@miraviz/core`** (module `core/contracts`), whichever section
  describes it and whichever package implements it. That covers model, spec, sources, query shapes, `Diagnostic`,
  `FetchErrorCode`, `ResolvedSource`, `ResolvedRange`, `HttpClient`/`HttpRequest`/`HttpResponse`, `ConnectorRequest`,
  `ConnectorResult`, `ProbeResult`, `Connector`, `ConnectorRuntime`, `Adapter`, `ParseOptions`, `TransformDef`,
  `TransformOutcome`, `DatasetShape`, every summary type, `JsonValue`, `EChartsOptionJson`, `EChartsPanelInput`,
  `FlameNode`/`FlameTree`, `TraceListRow`, the payload types, `SnapshotFile`/`SerializedDataset`, `PageInput`,
  `LiveSession`, `PipelineDeps`. One exception: `ThemeName`, `ThemeTokens` and `NormalizedLevel` are declared in
  `@miraviz/themes` and re-exported by core.
- The classes `MiravizError` and `FetchError` (plus the guards `isMiravizError`, `isFetchError`) live in core.
- Shared constants live in core: `DEFAULT_LIMITS`, `FILE_LIMITS`, `MAX_FILE_BYTES`, `SUMMARY_MAX_BYTES`,
  `SNAPSHOT_LOG_TABLE_MAX_ROWS`, `SNAPSHOT_LOG_MESSAGE_MAX`, `LIVE_LOG_TABLE_MAX_BYTES`, `LTTB_MAX_POINTS`, `CSP_SNAPSHOT`,
  `CSP_LIVE` (§5.8; `server` sends `CSP_LIVE` and may not import `html`).
- **Function-type aliases.** Every stage function in §5 written as `export declare function name(...)` in a stage
  package has a core alias `NameFn` (PascalCase of the name + `Fn`, e.g. `ParseFileFn`, `ApplyTransformsFn`,
  `SummarizeFn`, `BuildOptionFn`, `RenderOptionSvgFn`, `BuildFlameTreeFn`, `RenderPageFn`, `RasterizeFn`). The stage
  implements it as `export const name: NameFn = …`. `PipelineDeps` (§5.10) is typed only with these aliases.
- Stage packages re-export the core types they implement, so `import { Span } from '@miraviz/adapters'` works.

### 1.4 Shared helpers (core) and who builds them

Several lanes need these. **A5 builds them**, together with the pipeline skeleton: `createPipeline` with one file per
`Pipeline`/`LiveSession` method, each a stub that throws `E_INTERNAL "not implemented"` until its owning task fills it
(validate → P2, render → P3, fetch → P8, live → P9, profile → MT3; `init` → X1).

```ts
export declare function normalizeLevel(raw: string | undefined): NormalizedLevel;        // §3.7 table
export declare function labelKey(labels: Labels): string;                                // canonical `{k="v",…}` (§11), keys sorted, values JSON-escaped
export declare function seriesName(labels: Labels, ctx: { color?: string; varying: string[]; metricName?: string }): string;   // §3.6 naming rule
export declare function seriesNames(series: MetricSeries[], color?: string): string[];   // applies seriesName to a set
export declare function namingLabel(series: MetricSeries[], color?: string): string | undefined;   // label that names the series: color, else the single differing label (D-17); renderers colour by it
export declare function niceCeil(n: number): number;                                    // smallest of {1,2,2.5,5}×10^k ≥ n; 0 → 1
export declare function sanitizeText(s: string, max: number): string;                    // §11 "Untrusted text"
export declare function cutText(s: string, max: number): string;                         // ≤ max UTF-16 units including a trailing "…"; surrogate-safe; "" when max ≤ 0 (D-188)
export declare function heatmapColumnsNotice(total: number, columns: number, group: number): string;   // "<total> timestamps averaged into <columns> columns of up to <group>" (D-188)
export declare function countFillNotice(op: 'count_over_time' | 'group_by_level'): string;           // "<op>: too many buckets to zero-fill; empty buckets are not shown as 0" (D-188)
export declare function escapeHtml(s: string): string;                                  // & < > " ' (browser-safe)
export declare function nullProtoRecord<V>(entries: Iterable<[string, V]>): Record<string, V>;   // Object.create(null), keys inserted sorted
export declare function compileFilterRegex(value: string): RegExp;                          // §3.7 filter regex, V8 linear engine (flag `l`, D-18); throws SyntaxError, also for the length/scan checks incl. an unbalanced `)` (D-133). Used by parseSpec and MT2

/** Streaming JSON (MT1, LG1, TR1, PR1): emits each element of the array at `path` (e.g. ['data','result'])
 *  without holding the whole document; other top-level members are collected as small values (≤ 1 MiB each). */
export interface JsonStreamEvent { path: Array<string | number>; value: JsonValue }
export declare function streamJsonArray(input: AsyncIterable<Uint8Array>, arrayPaths: Array<Array<string>>,
  opts: { maxBytes: number; maxElementBytes?: number }): AsyncIterable<JsonStreamEvent>;
//   each streamed element ≤ maxElementBytes UTF-8 bytes (default and ceiling MAX_ELEMENT_BYTES = 128 MiB), checked before
//   it is parsed, else E_PARSE "invalid JSON: value larger than N bytes" (D-129); every value read whole also holds at most
//   MAX_ELEMENT_VALUES value units (`{` = 4, `[` and `,` = 1, outside strings), else E_PARSE "… value units"
export declare const MAX_ELEMENT_BYTES: number;   // 134217728
export declare const MAX_ELEMENT_VALUES: number;  // 16777216
export declare const MAX_MEMBER_BYTES: number;     // 1048576: every member outside the streamed arrays
/** True only for the D-129 value-cap errors above as raised by core's scanner (marked on the instance; an error with the same text built elsewhere is not one). */
export declare function isValueCapError(e: unknown): boolean;
/** Pull reader over one JSON document (E3, D-185): the caller walks objects and arrays itself, same scanner and caps as
 *  streamJsonArray. Consume each value (value() or skip()) before the next nextKey()/nextItem(). Throws like streamJsonArray. */
export declare class JsonReader {
  constructor(input: AsyncIterable<Uint8Array>, opts: { maxBytes: number });
  peek(): Promise<string>;                                    // next non-whitespace char; E_PARSE at end of input
  enter(): Promise<'{' | '['>;                                // consumes the opening bracket; E_PARSE when not a container
  nextKey(maxKeyBytes: number): Promise<string | undefined>;  // key and ':' consumed; undefined once '}' is consumed
  nextItem(): Promise<boolean>;                               // false once ']' is consumed
  value(maxBytes: number): Promise<JsonValue>;                // one whole value, <= min(maxBytes, MAX_ELEMENT_BYTES)
  skip(): Promise<void>;                                      // scans past one value: no JSON.parse, no byte or unit counts
  end(): Promise<void>;                                       // E_PARSE "unexpected data after the JSON document"
  close(): Promise<void>;                                     // releases the iterator
}
export declare function readJsonLines(input: AsyncIterable<Uint8Array>, opts: { maxBytes: number; maxLineBytes: number }): AsyncIterable<JsonValue>;

/** Minimal protobuf wire-format reader/writer (PR1 pprof, PR4 Pyroscope request). */
export interface ProtoField { field: number; wireType: 0 | 1 | 2 | 5; value: bigint | Uint8Array }
export interface ProtoReader { next(): ProtoField | null; pos: number }
export declare function protoReader(buf: Uint8Array): ProtoReader;
export declare function protoWrite(fields: Array<{ field: number; value: string | bigint | Uint8Array }>): Uint8Array;   // varint/len-delimited only

/** Profile bounds (D-115), exported from core (D-184; `@miraviz/adapters/profile-common` re-exports them): */
export declare const MAX_STACK_DEPTH: number;        // 100_000
export declare const MAX_TOTAL_FRAMES: number;       // 2_000_000
export declare const SAMPLE_FRAME_COST: number;      // 8
export declare const MAX_FRAME_NAME: number;         // 1024 code points
```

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
  | 'maxSeries' | 'maxPointsPerSeries' | 'maxLogLines' | 'maxSpansPerTrace' | 'maxTracesPerSearch'
  | 'maxStackDepth'             // fixed profile cap, 100000 frames (D-115); not a FetchLimits field
  | 'maxFrameNameLength'        // fixed profile cap, 1024 code points per frame name (D-115); not a FetchLimits field
  | 'spansWithoutTimestamp';    // count of skipped Zipkin spans (D-189); a count, not a cap; not a FetchLimits field
/** The limits that are configurable fields of FetchLimits. */
export type FetchLimitName = Exclude<LimitName, 'maxStackDepth' | 'maxFrameNameLength' | 'spansWithoutTimestamp'>;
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
export declare const DEFAULT_LIMITS: Readonly<FetchLimits>;   // fetch limits, plan §5.3 (values above)
/** D-13: files raise only maxPointsPerSeries, to 200000 (bounded in practice by MAX_FILE_BYTES).
 *  Every other field equals DEFAULT_LIMITS: maxSeries 500, maxLogLines 100000, maxSpansPerTrace 10000,
 *  maxTracesPerSearch 100, truncated with W_TRUNCATED. timeoutMs, maxResponseBytes and maxConcurrency do not apply to files. */
export declare const FILE_LIMITS: Readonly<FetchLimits>;
export declare const MAX_FILE_BYTES: 524288000;   // 500 MiB (plan §5.1)
export declare const LTTB_MAX_POINTS: 2000;       // render-time downsampling still applies to file data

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

Every `Labels` and `attrs` record, and every other record keyed by untrusted strings, is a null-prototype object
(`nullProtoRecord`, §1.4) whose keys are inserted in sorted order. Code never relies on JS key order for numeric-looking
keys: output always goes through `canonicalJson` or an explicit sort.

Truncation semantics. Connectors apply `DEFAULT_LIMITS` overlaid with the source's limits. Files use `FILE_LIMITS`
(D-13). The same keep rules apply to both:

| Limit | What is kept |
|---|---|
| `maxSeries` | The first N series in input order, then sorted canonically (§11) |
| `maxPointsPerSeries` | The latest N points of each series |
| `maxLogLines` | The newest N entries |
| `maxSpansPerTrace` | The first N spans of each trace in input order |
| `maxTracesPerSearch` | The first N traces in input order |
| `spansWithoutTimestamp` | Not a cap (D-189): the count of Zipkin spans skipped for lacking a `timestamp`; `max` is that count (≥ 1), summed over the response's trace lists. Page notice `skipped <n> span(s) without a timestamp` (singular for 1) |

Hitting a limit never fails: it records a `hits` entry, which surfaces as `W_TRUNCATED`. Inputs over the byte caps fail
(`E_FILE_TOO_LARGE` for files, `F_LIMIT` for responses).

---

## 3. Spec v1 (`schema/v1.json`)

### 3.1 Common string types

| Name | Rule |
|---|---|
| `Id` (data ids, panel ids, example names) | `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, 1–48 chars (kebab-case, starts with a letter) |
| `SourceName` | same pattern as `Id`, 1–48 chars |
| `LabelName` | `^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$` |
| `PlainText` | no control chars: `^[^\u0000-\u001F\u007F]*$` |
| `Duration` | `^[1-9][0-9]{0,8}(ms\|s\|m\|h\|d\|w)$` (single unit; `d` = 24 h, `w` = 7 d) |
| `IsoTime` | `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z\|[+-]\d{2}:\d{2})$` (timezone required) |
| `TimeExpr` | `now`, `now-<Duration>`, or `IsoTime` |
| `Unit` | `PlainText`, 1–32 chars. Known units get scaled formatting (§5.9). Others are shown as a suffix |

Beyond the patterns, `parseTimeExpr`/`parseDuration` (§11) enforce semantic bounds. An `IsoTime` must be a real
calendar date and time (round-trips through `Date.UTC`). A `Duration` is ≤ 3650 d. Resolved times lie in
[0, 4102444800000] (1970 to 2100). A violation → `E_TIME` in a spec, `E_USAGE` on a CLI flag, `E_REQUEST` in a live
request.

**Schema dialect and validator (A4):** draft 2020-12, validated with Ajv 8 (`ajv/dist/2020`) using the options
`{ strict: true, allErrors: true, discriminator: true, unicode: false }`. `discriminator` is Ajv's keyword, enabled by
that option. `unicode: false` makes `minLength`/`maxLength` count UTF-16 code units, as §0 states.

**Unions use `oneOf`** (never `anyOf`), because json-schema-to-typescript turns `oneOf` into a TS union and ignores
`if`/`then`/`else`: `DataEntry` = `oneOf [FileEntry, SourceEntry]`; `Transform` = `oneOf` with the `op` discriminator;
the Jaeger, Tempo and Zipkin queries = `oneOf [by-id shape, search shape]`. Each branch is `additionalProperties: false`
with disjoint required keys, so a valid value matches exactly one branch. `if`/`then`/`else` is used only for
constraints that produce no type (the panel rules in §3.6). Every subschema that holds an `if` also carries
`type: "object"` and `properties` naming the keys the `if` tests, as Ajv strict mode requires.

**Diagnostic mapper (A4; used by `parseSpec` and `checkQueryShape`).** Ajv reports errors from every `oneOf` branch,
which would be noise. The mapper picks the intended branch by key presence, keeps only that branch's errors, and drops
the `oneOf` error itself:
- data entry: has `source` → `SourceEntry`, else `FileEntry`;
- trace query: has `traceId` → the by-id shape, else the search shape;
- transforms: the `op` discriminator already reports only the selected op's errors (an unknown `op` → `E_SCHEMA`
  with did-you-mean over the ops).

It also drops Ajv's own `if` keyword errors ("must match "then" schema") and reports only the errors from inside the
`then`/`else` subschema.

### 3.2 Top level

Every object in the schema has `additionalProperties: false` (unknown field → `E_UNKNOWN_FIELD`). Spec file ≤ 256 KiB.
A JSON object with a duplicate key is rejected by `parseSpec` as `E_SPEC_PARSE` ("duplicate key "x""), and by
`parseSourcesConfig` as `E_SOURCES_CONFIG`. The parser must detect duplicates, not silently keep the last value.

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
  JSON Schema cannot express the rule. `v1.json` leaves `time` optional. The `E_TIME` validator rule enforces it,
  taking each entry's connector type from the sources config, or, when that file is absent, from the entry's snapshot
  `provenance.connector`. In that case the rule runs in the post-data pass, after snapshots are loaded (§5.6). If
  neither gives the type, the check is skipped for that entry. A spec whose only
  source-backed entries are `pprof-http` may omit `time`.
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
  metricType?: MetricType;      // explicit type override (plan §5.1); metric data only. On a snapshot file (D-135) it fills a recorded type of `unknown`; any other recorded type that differs → `E_SCHEMA` at `/data/<id>/metricType`; `"unknown"` cannot reset a recorded type (it is a conflict too); ignored on non-metric snapshots
}
export interface SourceEntry {
  source: string;               // SourceName in miraviz.sources.json (E_SOURCE_UNKNOWN)
  query: Record<string, unknown>;   // generated type; its shape depends on the connector type (§3.5, E_QUERY_SHAPE)
  metricType?: MetricType;
}
```
Schema: `oneOf: [FileEntry, SourceEntry]` (titles `FileEntry`, `SourceEntry`), each `additionalProperties: false`;
the diagnostic mapper (§3.1) picks the branch by the presence of `source`. So `{ "file", "source" }` yields
`E_UNKNOWN_FIELD` on `file`, and `{}` yields `E_SCHEMA` (missing `file`). `query` is
required in `SourceEntry`. At schema level `query` is only `{ "type": "object", "maxProperties": 8 }`. Its shape is
checked by the `E_QUERY_SHAPE` rule against `$defs/query/<type>`. These `$defs` are in `v1.json` but no root property
references them.

Types (A4): generated with json-schema-to-typescript and `unreachableDefinitions: true`. Every `$defs/query/*` schema
and every trace-query branch has a `title` equal to its TS name in §3.5 (`PrometheusQuery`, `JaegerTraceIdQuery`,
`JaegerSearchQuery`, …, `QueryObject`), so the generated names are stable. `Spec` keeps
`query: Record<string, unknown>`. Code narrows it with the core type guard `isQueryOf` (§3.5), built on
`checkQueryShape`.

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
  index: string;                    // ^(?!_)[A-Za-z0-9.*,:+-]{1,256}$ or exactly "_all" (patterns like "logs-*,app-*" allowed; no '/', '?', '#', '_' prefix)
  query: Record<string, unknown>;   // query DSL object; canonical JSON ≤ 16384 bytes, depth ≤ 32
  timeField: string;                // 1–128
  fields: {
    message: string;                // 1–128, required
    level?: string;                 // 1–128
    labels?: string[];              // ≤ 20 items, each 1–128, unique
  };
}
export interface JaegerTraceIdQuery { traceId: string }                   // ^[0-9a-fA-F]{16,32}$
export interface JaegerSearchQuery {
  service: string; operation?: string; tags?: Record<string, string>;      // service/operation 1–256; tags ≤ 20, values ≤ 256
  minDuration?: string; limit: number;                                     // minDuration: Duration; limit 1–100
}
export type JaegerQuery = JaegerTraceIdQuery | JaegerSearchQuery;
export interface TempoTraceIdQuery { traceId: string }                    // ^[0-9a-fA-F]{16,32}$
export interface TempoSearchQuery  { traceql: string; limit: number }     // traceql 1–4096; limit 1–100
export type TempoQuery = TempoTraceIdQuery | TempoSearchQuery;
export interface ZipkinTraceIdQuery { traceId: string }                   // ^[0-9a-fA-F]{16,32}$
export interface ZipkinSearchQuery { serviceName: string; spanName?: string; limit: number }   // names 1–256; limit 1–100
export type ZipkinQuery = ZipkinTraceIdQuery | ZipkinSearchQuery;
export interface PyroscopeQuery    { query: string }                        // 1–4096: "<profile type>{<label selector>}"
export interface PprofHttpQuery {
  profile: 'cpu' | 'heap' | 'allocs' | 'goroutine' | 'mutex' | 'block';
  seconds?: number;                 // integer 1–60; only for 'cpu' (default 10)
}
export type QueryObject =
  | PrometheusQuery | LokiQuery | VictoriaLogsQuery | ElasticsearchQuery
  | JaegerQuery | TempoQuery | ZipkinQuery | PyroscopeQuery | PprofHttpQuery;

/** In core (hand-written, not generated). */
export interface QueryByType {
  prometheus: PrometheusQuery; loki: LokiQuery; victorialogs: VictoriaLogsQuery; elasticsearch: ElasticsearchQuery;
  jaeger: JaegerQuery; tempo: TempoQuery; zipkin: ZipkinQuery; pyroscope: PyroscopeQuery; 'pprof-http': PprofHttpQuery;
}
export type QueryOf<T extends ConnectorType> = QueryByType[T];
export declare function isQueryOf<T extends ConnectorType>(type: T, q: unknown): q is QueryOf<T>;   // checkQueryShape(type, q).length === 0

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

**Intent → required kind after transforms** (`E_SIGNAL_CHART_MISMATCH`). The check is keyed on (kind, intent, chart):
the chart must be allowed for the intent (table above), the final kind must be the intent's kind (table below), and
every entry of a panel MUST end with the same kind.

| Intent | Required final kind | Extra condition |
|---|---|---|
| trend, ranking, comparison, composition, correlation, single-value | `metric` | – |
| distribution | `metric` | `histogram`/`heatmap` need `meta.type` = `histogram` (suggest `bucketize`); `boxplot` any type |
| log-volume | `metric` | from a LogQL/LogsQL metric query (metric data counts only from a loki/victorialogs source, a log entry, or a `file` entry holding a snapshot whose provenance connector is loki/victorialogs; any other file's metric data is rejected, D-50, D-134), or log data plus `group_by_level` / `count_over_time` (suggest `group_by_level`) |
| log-table | `log` | – |
| trace-waterfall, trace-list | `trace` | – |
| flame | `profile` | – |
| flame-diff | `profile-diff` | a plain `profile` → suggest `diff` |

So `log` + `trace-list` + `table`, `trace` + `log-table` + `table` and `metric` + `trace-list` + `scatter` are all
`E_SIGNAL_CHART_MISMATCH`.

**Chart rendering semantics** (binding for render-echarts / render-trace / html):

| Chart | Data → marks |
|---|---|
| `line`, `area`, `area-stacked`, `bar-stacked` | x = time; one series per metric series (all entries' series, in entry order) |
| `bar` (intent `log-volume`) | x = time; one stacked series per value of the `level` label (or of `encoding.color` if set). Levels are ordered `fatal error warn info debug trace unknown` and coloured from `theme.levels`; other colour labels use the palette |
| `bar-horizontal` | categories = series names, sorted by value descending (ties by name); value = last non-null point |
| `bar-grouped` | categories = series names (union across entries); one bar series per data entry; value = last non-null point |
| `line-dual-axis` | data[0] series on the left axis (`encoding.y`), data[1] series on the right axis (`encoding.y2`) |
| `scatter` (metric) | x = data[0] value, y = data[1] value; points joined on equal `tsMs` and equal labels (`__name__` ignored; first series per label set wins on each side, unmatched series dropped, D-89); one scatter series per `color` value (a missing label is its own group named `(none)`, separate from a literal "(none)" value; no `color`: one series `<y> vs <x>`, D-90). Axis units: x = `encoding.x.unit` or data[0], y = `encoding.y.unit` or data[1] (D-91) |
| `scatter` (trace) | one point per trace: x = root start time, y = trace duration (ms); colour by root service |
| `histogram` | x = bucket upper bound (`le`); y = de-cumulated bucket values, averaged over time and summed over series |
| `heatmap` | x = time, y = bucket (`le`), value = de-cumulated bucket value summed over series |
|  | **M7a detail (D-89, D-90, D-91):** `le` series are de-cumulated per instance (labels without `le`, per data entry) over numeric bounds, a negative delta (counter reset) is null, summed over instances; non-numeric `le` ignored; the `+Inf` bin is dropped when always 0/null and, without a `+Inf` series, there is no overflow bin. Heatmap: category axes (UTC time labels × bucket labels), `visualMap` over `theme.sequential`, ≤ 500 columns (consecutive groups of ceil(n/500) merged: cell = mean of the non-null values, label = first timestamp of the group; page notice `<total> timestamps averaged into <columns> columns of up to <group>`, D-188); `encoding.y.scale` is ignored by the heatmap, honoured by the histogram (bin mean ≤ 0 → null); histogram/boxplot are not time-axis charts; the heatmap is not an `xAxis.type = 'time'` chart but still joins the synced-zoom group (D-167, D-169, §6 `timeAxis`). Boxplot: one box per series, whiskers = min and max of the non-null points (no outliers), quartiles type-7; one ECharts series (`s0`, name `box`) holding every box |
| `boxplot` | one box per series (min, q1, median, q3, max of non-null points; linear interpolation) |
| `stat` | one tile per series: last non-null value with the unit |
| `gauge` | one gauge per series: last non-null value. Range [0,100] for `percent`, [0,1] for `ratio`, else [0, `niceCeil(max)`] |
|  | **M7c detail (D-125, D-126, D-127):** `bar-horizontal`: nulls last, ties by name, largest bar on top, one ECharts series `s0` (`value`). `bar-grouped`: series names are computed jointly over all entries, categories in first-appearance order; ECharts series named by data id; a missing name is null; the first series wins on a repeated name. `gauge`: the range max is that series' own max of non-null points (`niceCeil`; 1 if none or <= 0); unit = `encoding.y.unit` else dataset unit; tile grid as `stat`. `area-stacked`/`bar-stacked`: series aligned to the union of timestamps (null gaps), shared `stack`, stacked area opacity 0.6; `bar-stacked` has no level grouping |
| `table` (log) | `logTableData` (§5.8): columns time, level, message, labels; newest first. **D-11:** snapshot HTML/SVG embeds at most `SNAPSHOT_LOG_TABLE_MAX_ROWS` (10 000) newest rows, with messages cut to `SNAPSHOT_LOG_MESSAGE_MAX` (500) chars (ending in `…`, D-188) and a visible notice "showing 10,000 of N lines". Live: §6. A `log-volume` panel is always computed from all lines |
| `table` (trace) | `traceListTable` (§5.7): one row per trace |
| `waterfall` | the longest trace in the data (ties: smallest `traceId`); header notes "1 of N" when N > 1 |
| `flamegraph` | `buildFlameTree` (§5.7) |

Series naming (`seriesName`, §1.4): with `encoding.color` the name is that label's value. Otherwise, if exactly one
label differs across the series, it is that label's value. Otherwise it is `labelKey` over all labels except
`__name__`, or the metric name when no labels remain. A label missing on a series counts as a distinct value: if the
single varying label, or the `encoding.color` label, is missing on any series, every series is named by `labelKey`
(D-17).

### 3.7 Transforms (closed set, plan §8)

`Transform` is a `oneOf` discriminated by `op` (Ajv `discriminator: { propertyName: "op" }`, enabled by the Ajv option
`discriminator: true`, §3.1). Each op object is `additionalProperties: false`. An op applied to the wrong kind →
`E_TRANSFORM_KIND` (from `applyTransforms`). Transforms never fail on labels: a missing label reads as `""`. The
`unknown-label` rule (§5.6) is the only emitter of `E_UNKNOWN_LABEL`. It checks each `by`/`label` against the step's
`DatasetShape.labels`.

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
| `rate` | metric → metric | Per series (pairs with Δt ≤ 0 are skipped, D-43), for consecutive points: `(v_i − v_{i−1}) / Δt_s`. On a reset (`v_i < v_{i−1}`) use `v_i / Δt_s`. Null on either side → null. The first point is dropped. `type` → `gauge`; `unit` u → `u/s` (absent stays absent) |
| `increase` | metric → metric | As `rate` without dividing by Δt. `type` → `gauge`; unit kept |
| `sum`/`avg`/`min`/`max` | metric → metric | Groups by the `by` labels. Aggregates values at equal `tsMs` over the union of timestamps; nulls skipped; all-null → null. Output labels = `by` labels only. `type` kept, except `histogram` without `le` in `by` → `unknown` |
| `histogram_quantile` | metric(histogram) → metric | Groups by `by` (default: all labels except `le`, `__name__`). Per timestamp: sorts buckets by numeric `le` (`+Inf` last) and interpolates linearly inside the bucket (Prometheus semantics, incl. q = 0: quantile in the `+Inf` bucket → upper bound of the highest finite bucket; no buckets → null). `le` `+Inf`/`Inf` is case-insensitive; a series with any other non-numeric `le` is ignored. A null in any usable bucket at a timestamp → null there (D-40) `type` → `gauge`; unit kept |
| `percentile` | metric → metric | Groups series by `by` (default `[]`). With `step`: one point per epoch-aligned bucket (ts = bucket start) = q-quantile of all non-null raw values in it. Without `step`: one point at the last ts. Quantile = linear interpolation between closest ranks (type 7). `type` → `gauge` |
| `topk`/`bottomk` | metric → metric | Score per series = max / avg / last non-null. Series without a non-null point are excluded. Keeps k highest (lowest), ordered by score (desc / asc), ties by the canonical label string (D-41) |
| `filter` | metric → metric, log → log | Metric: series labels. Log: entry labels plus pseudo-label `level` (normalized). `=~`/`!~` are compiled by `compileFilterRegex` (core) as `new RegExp('^(?:' + value + ')$', 'l')`, V8's linear-time engine (D-18), so no pattern can backtrack exponentially (≤ 256 chars). A pattern the linear engine refuses also → `E_SCHEMA`. A compile error, a backreference (`\1`…, `\k<…>`), a lookaround, or a nested quantifier (a quantified group containing a quantifier, e.g. `(a+)+`) → `E_SCHEMA`. Matched text is the label value cut to 1024 chars, which bounds the work on untrusted data. A missing label is treated as `""` |
| `window` | metric, log, trace → same | Keeps points / entries / spans with `start ≤ t < end` (spans by `startNs`) |
| `resample` | metric → metric | Epoch-aligned buckets of `step`; ts = bucket start; value = average of non-null values; empty bucket → no point |
| `count_over_time` | log → metric | Counts entries per epoch-aligned bucket (`step` default `autoStep(range, 100)`); one series per distinct `by` values (default one series `{}`); `level` in `by` uses the normalized level. `type` `gauge`, `unit` `count`. Empty buckets between the first and last entry bucket are zero-filled only when buckets ≤ 11 000 and groups × buckets ≤ 5 500 000; otherwise emits sparse (unfilled) buckets; no truncation flag; when filling is skipped and a bucket is empty, the panel notice `<op>: too many buckets to zero-fill; empty buckets are not shown as 0` (D-188) |
| `group_by_level` | log → metric | Same as `count_over_time` with `by: ["level"]` |
| `bucketize` | metric → metric(histogram) | Bounds from the global min/max of non-null values (log scale needs min > 0, else linear). Per timestamp, counts values ≤ each upper bound (cumulative, Prometheus convention). One series per bucket `{ le: "<bound>" }` plus `{ le: "+Inf" }`. Bounds are printed with 12 significant digits (§11); values are compared with the larger of the raw bound and the printed one, so a value equal to the printed bound is counted and no linear result shrinks (D-89). NaN and ±Infinity values are skipped like nulls; a log scale with min ≤ 0 falls back to linear; bounds whose text is equal are deduplicated keeping the last (min = max → one bound plus `+Inf`). `type` `histogram`, `unit` `count` |
| `self_time` / `total_time` | profile → metric | One series per frame name `{ frame: "<name>" }` with one point `[0, value]`: self = sum of sample values where the frame is the leaf; total = sum of sample values whose stack contains the frame (counted once per stack). `type` `gauge`; unit `nanoseconds` / `bytes` / `count` from `cpu-ns` / `bytes` / `count` |
| `diff` | profile → profile-diff | Merges identical stacks of this entry (`value`) and of `baseline` (`baseline`); a missing side is 0; output order: stacks present in this entry first, then baseline-only; stacks are matched by frame identity and the first-seen `stack` array is shared, never mutated (D-44, amended by D-115). `totals` = sums. Renderers colour by `value/totals.value − baseline/totals.baseline` (normalized share; a share whose total is 0 counts as 0). A baseline that is not `profile` kind, or has a different `unit` → `E_TRANSFORM_KIND`. A baseline that is not loaded → its own entry's load diagnostic (e.g. `E_NO_SNAPSHOT`) and the panel is skipped |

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

`TransformContext.range` (used for auto steps): in `render`/`validate`, the entry's `provenance.range` for source
entries, else the data extent (min..max timestamp). In live mode it is the resolved request range.

LTTB downsampling (not in the spec) runs in the pipeline after transforms, for every metric series with more than
`LTTB_MAX_POINTS` (2000) points on a time-axis chart (`line`, `area`, `area-stacked`, `bar`, `bar-stacked`, `line-dual-axis`). It keeps the first
and last points. Each run of consecutive null points collapses to one null (the gap stays); nulls split the series into segments, each downsampled with its share of the remaining budget. The output never exceeds `LTTB_MAX_POINTS` (hard cap, also with nulls).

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
env-var names. File ≤ 256 KiB. Every object has `additionalProperties: false`. Invalid JSON, a duplicate key or a
schema violation → `E_SOURCES_CONFIG`. The pointer is into the sources file and the diagnostic's `file` names it.

**When the file is required:** only `fetch`, `serve --live` and `sources list|test` need it; for them a missing file
→ `E_SOURCES_CONFIG`. `validate` and `render` work without it (the D-06 share-snapshots flow). In that case
`E_SOURCE_UNKNOWN` is skipped, and the connector type for `E_QUERY_SHAPE` and the D-12 time rule comes from each
entry's snapshot `provenance.connector`, so those two rules run in the post-data pass (§5.6).

**Lazy resolution:** only the sources used by the entries being fetched are resolved (`resolveSource`). A missing env
var for an unused source never fails.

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
  headers?: Record<string, string>;          // static, non-secret (e.g. X-Scope-OrgID); ≤ 20; name ^[A-Za-z0-9-]{1,64}$; value ^[\x20-\x7E\t]*$ ≤ 256 (D-144)
  headersEnv?: Record<string, string>;       // secret headers: header name -> EnvName; ≤ 20; same name rules as headers (D-141)
  limits?: Partial<FetchLimits>;             // integers 1..LIMIT_MAXIMA (D-144); overlay DEFAULT_LIMITS for this source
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
- `headers` and `headersEnv` MUST NOT name `Authorization`, `Proxy-Authorization`, `Cookie`, `X-Api-Key`, `Host`,
  `Content-Length`, `Content-Type`, `Transfer-Encoding`, `Connection`, `TE`, `Upgrade`, `Keep-Alive`, `Expect`,
  `Proxy-Connection`, `Trailer`, `Accept` or `Accept-Encoding` (case-insensitive; D-144) → `E_SOURCES_CONFIG`.
  Credentials go through `auth` or `headersEnv`; the client owns the transport headers. A header name may appear only
  once across both maps (case-insensitive, D-141).
- `limits` fields have maxima (`LIMIT_MAXIMA`, D-144): `maxSeries` 10 000, `maxPointsPerSeries` 200 000, `maxLogLines`
  1 000 000, `maxSpansPerTrace` 100 000, `maxTracesPerSearch` 1 000, `timeoutMs` 600 000, `maxResponseBytes` 1 073 741 824,
  `maxConcurrency` 64.
- **No credentials over plain http (D-140).** A source with an `auth` other than `none` or a non-empty `headersEnv` whose
  `url` is `http:` → `E_SOURCES_CONFIG` at `/sources/<name>/url`, unless the host is `127.0.0.1`, `[::1]` or `localhost`.
- **Secret values** come from `loadEnv(cwd)` (D-140, D-142): every name defined in `<cwd>/.env.local` (with the file's
  value) plus the process env vars whose names start with `MIRAVIZ_` (these win over the file). No other process env var
  is visible. `.env.local` is read only when its realpath is inside cwd, opened `O_NONBLOCK | O_NOFOLLOW` and re-checked
  (realpath and dev/ino) after opening, regular files only, ≤ 256 KiB (D-142, D-143). Any exported `MIRAVIZ_*` variable can
  be named by any sources file (residual, documented; D-140).
  Format: `KEY=VALUE` lines, `#` comment lines, blank lines, optional matching `'`/`"` quotes around VALUE, no expansion.
  A referenced name that is neither in `.env.local` nor `MIRAVIZ_`-prefixed → `E_SOURCES_CONFIG` naming the variable and
  the rule (pointer to the `...Env` field). A `MIRAVIZ_` name that is missing, or any empty value → `F_AUTH` with message
  `env var <NAME> is not set` (name only). A `headersEnv`, bearer `tokenEnv` or apikey `keyEnv` value that is not printable ASCII → `F_AUTH` (name only; D-141, D-144).
- Secret values never appear in specs, snapshots, stdout/stderr, logs, HTTP responses or pages. `sources list` prints
  only `name`, `type`, `flavor`, `url`, `auth.type` and the header **names** of `headers` and `headersEnv` (never values
  or env-var names).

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
  limits: FetchLimits;                  // truncation caps (§2): FILE_LIMITS for files, source limits for connectors
  maxBytes: number;                     // MAX_FILE_BYTES for files; limits.maxResponseBytes for HTTP bodies
  metricTypeOverride?: MetricType;      // spec metricType
  fieldMap?: LogFieldMap;               // es-search / ndjson-logs only; set by the elasticsearch connector
  reread?: () => AsyncIterable<Uint8Array>;   // fresh stream of the same input from byte 0 (D-185); parseFile only
}
export interface ParsedDataset { dataset: Dataset; format: FormatId }

export interface Adapter {
  readonly format: FormatId;
  readonly kind: Kind | 'any';          // 'any' only for miraviz-snapshot
  detect(input: DetectInput): boolean;  // pure, synchronous, never throws
  /** Streams the input and never holds more than one record plus the output model.
   *  Throws MiravizError: E_FILE_TOO_LARGE once cumulative bytes > maxBytes; E_PARSE on malformed input.
   *  An adapter may call `opts.reread()` for more passes (speedscope, D-185). */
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
| 1 | `miraviz-snapshot` | JSON object with top-level key `miravizSnapshot`; or, for a cut-off head (> 64 KiB), a document whose first member is `data` holding a kind marker (D-33). A wrong guess surfaces as `E_PARSE` |
| 2 | `pprof` | gzip magic `1f 8b` and the gunzipped prefix decodes as a pprof `Profile` (raw ungzipped protobuf files are not detected) |
| 3 | `prometheus-matrix` | JSON object, `data.resultType` = `"matrix"` |
| 4 | `loki-streams` | JSON object, `data.resultType` = `"streams"` |
| 5 | `otlp-metrics` | top-level key `resourceMetrics` |
| 6 | `otlp-logs` | top-level key `resourceLogs` |
| 7 | `otlp-traces` | top-level key `resourceSpans`, or `batches` (Tempo trace-by-id), or either key inside a top-level `result` (Jaeger /api/v3) or `trace` (Tempo v2) object (D-21) |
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
  to cumulative `le` series); Summary → summary. Other kinds (e.g. exponentialHistogram) are skipped; a file with none
  of the supported kinds → `E_PARSE` `unsupported metric type <kind>` (D-19). Data-point values `"NaN"`, `"Infinity"`,
  `"-Infinity"` and `""` → null; a non-finite histogram bound → `le="+Inf"`/`"-Inf"`; a non-finite quantile → `E_PARSE`.
  Labels = resource + scope + point attributes (stringified) plus `__name__`, and `otel_scope_name` /
  `otel_scope_version` from the instrumentation scope (D-20). Precedence: point > scope > resource.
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
  **Scope, kind, OTLP status in tags (D-114):** `otlp-traces` also writes the span `kind` as attribute `span.kind` (lowercase
  internal/server/client/producer/consumer) and the scope as `otel.scope.name` / `otel.scope.version`, as Jaeger's legacy JSON
  names them (an explicit attribute of the same name wins). `jaeger` reads the tag `otel.status_code` (`ERROR` → `error`,
  `OK` → `ok`) as the status and drops it and `otel.status_description` from `attrs`.
  **Ids:** a trace id of 32 or span id of 16 hex chars is lowercased as-is. Any other id (OTLP JSON from Tempo uses
  base64) must be canonical base64 of exactly 16 (trace) or 8 (span) bytes and is written as lowercase hex. An id
  that is neither → `E_PARSE`. For `jaeger` and `zipkin-v2` a hex id of up to 32 (trace) / 16 (span) chars is kept
  lowercased and unpadded (D-22).
  **otlp-traces wrappers (D-21):** besides `{resourceSpans}` / `{batches}`, the adapter reads
  `{"result":{resourceSpans|batches}}` (Jaeger /api/v3, as one document or one document per line) and
  `{"trace":{resourceSpans|batches}}` (Tempo v2). A plain-`{resourceSpans}` NDJSON file is not supported. A document
  with no such array, a resource block without `scopeSpans`, a timestamp of more than 20 digits or a non-integer µs
  number → `E_PARSE` (`instrumentationLibrarySpans` is not an alias of `scopeSpans`). An OTLP end before its start is
  clamped to the start.
  **zipkin-v2 without `timestamp` (D-189):** a span whose `timestamp` is absent or `null` is validated like any other
  (ids, `parentId`, `duration`, object shape; a malformed one is still `E_PARSE`), then skipped and counted in the
  `spansWithoutTimestamp` truncation hit (§2; `W_TRUNCATED`). Input with at least one span but none kept is `E_PARSE`
  "no span has a timestamp" (`F_QUERY` through connectors); `[]` is an empty dataset. `timestamp: 0` and invalid values
  are unchanged (kept / `E_PARSE`).
- **pprof:** `parse` accepts both gzip-compressed and raw protobuf input: it gunzips when the input starts with `1f 8b`,
  else decodes directly. Pyroscope returns raw protobuf, and its format is passed explicitly, never detected. Sample
  type = `default_sample_type` if set, else the last sample type. Units: `nanoseconds` → `cpu-ns`;
  `microseconds`/`milliseconds`/`seconds` → scaled to `cpu-ns`; `bytes` → `bytes`; else `count`. Frame = function name,
  or `0x<address>` if none. Inlined functions expand root → leaf.
- **collapsed:** `a;b;c 123` → stack `["a","b","c"]`, value 123, unit `count`. Duplicate stacks are summed.
- **speedscope:** first profile only. Unit `nanoseconds|microseconds|milliseconds|seconds` → `cpu-ns`, `bytes` →
  `bytes`, else `count`. Sampled samples with the same stack (by frame name) are summed (D-130): matched exactly through
  a 32-bit-hash index that grows on a full bucket; a stack stays unmerged only when 8 kept stacks share its full hash
  (as pprof) or the index is at 2^22 buckets with its bucket full. Evented open stacks are matched the same way.
  **Large files (D-185):** a file always parses first as above. Only when that fails on a value cap (`isValueCapError`) and
  `opts.reread` exists (`parseFile`) does it parse again streamed, any key order (`samples` before `weights`, `shared` after
  `profiles`), through `JsonReader`: one pass for the frame table and the position and length of profile 0's arrays, then one
  pass per array used; duplicate keys: the last wins; a second pass that disagrees is `E_PARSE` "the input changed while it was
  read". Evented profiles are also bounded by `MAX_EVENTED_ENTRIES` = 4 194 304 open frames and as many distinct open stacks
  (`E_PARSE`).
- **collapsed and speedscope bounds (D-130):** as pprof / `.cpuprofile` (D-115): root-most 100 000 frames
  (`maxStackDepth`), every new distinct stack charged its length + 8 against the 2 000 000-frame budget (past it, new
  stacks are dropped and flagged and later ones only merge), speedscope `shared.frames` ≤ 4 194 304 (`E_PARSE`).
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
/** Holds secrets. Implemented as a class whose headers sit in a #private field, exposed only to the HttpClient through
 *  a module-internal accessor. toJSON() and [util.inspect.custom]() both return { name, type }, so neither
 *  JSON.stringify, console.log nor util.inspect can reveal a secret. */
export interface ResolvedSource {
  readonly name: string;
  readonly type: ConnectorType;
  readonly flavor?: string;
  readonly url: URL;
  readonly limits: Readonly<FetchLimits>;               // DEFAULT_LIMITS overlaid with the source's limits
  // no public headers/secret members
  toJSON(): { name: string; type: ConnectorType };
}
export interface ResolvedRange { fromMs: number; toMs: number; stepMs: number }

export interface HttpRequest {
  method: 'GET' | 'POST';
  /** Path segments appended to source.url's path. Each is encodeURIComponent-encoded by the client. A segment that is
   *  empty, '.', '..' or contains '/', '?' or '#' before encoding → F_QUERY ("invalid path"), and nothing is sent. */
  path: string[];
  params?: Record<string, string>;       // query string, keys in sorted order, URLSearchParams-encoded
  body?: string | Uint8Array;            // JSON bodies are canonical JSON (§11)
  headers?: Record<string, string>;      // request-specific only: Accept, Content-Type
  maxBytes?: number;                     // per-request body ceiling (F_LIMIT past it); effective cap = min(this, maxResponseBytes) (D-77)
  extraTimeoutMs?: number;               // added to timeoutMs for this request only (pprof-http cpu: seconds × 1000) (PR4)
  trailingSlash?: boolean;               // final "/" on the URL path (GET /debug/pprof/ probe) (PR4)
}
export interface HttpResponse { status: number; headers: Record<string, string>; body: Uint8Array }
/** Shared client (one per process; queues per source):
 *  - adds the source's static and auth headers;
 *  - redirect: 'manual' — any 3xx → F_UNREACHABLE ("redirect to <host> not followed"), so auth never reaches another host;
 *  - enforces timeoutMs (F_TIMEOUT), measured from the call, so time queued for a slot counts (D-143), and
 *    maxResponseBytes, counted on the DECODED (decompressed) body as it streams (F_LIMIT);
 *  - queues past maxConcurrency; maps transport errors and statuses (5.2.2);
 *  - scrubs every resolved secret value (and the basic-auth base64 form) from any text it puts in a FetchError, replacing
 *    it with "***", before the message is cut to 300 chars;
 *  - never logs headers or bodies. */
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
  probe(source: ResolvedSource, http: HttpClient, signal: AbortSignal): Promise<ProbeResult>;  // never throws; reads ≤ 64 KiB + 1 of a 2xx body (D-143)
}

// Declared in @miraviz/core (§1.3) so that server and pipeline can catch it.
export declare class FetchError extends Error {
  readonly code: FetchErrorCode;
  readonly status?: number;              // HTTP status, if any
  // message: sanitizeText(…, 300) of scrubbed text (§11); backend text passed through, cut with "…"
}
export declare function isFetchError(e: unknown): e is FetchError;
// Connector.fetch throws only FetchError. It wraps adapter failures on response bodies: E_PARSE → F_QUERY
// ("unexpected response from <source>: <detail>"), E_FILE_TOO_LARGE → F_LIMIT.

export declare const CONNECTORS: Readonly<Record<ConnectorType, Connector>>;
export declare function loadEnv(cwd: string): Record<string, string>;   // .env.local names + MIRAVIZ_* process vars only (D-140)
/** `env` must come from loadEnv. Throws FetchError F_AUTH (missing/empty value), FetchError F_QUERY (bad url or header),
 *  or MiravizError E_SOURCES_CONFIG for a config rule (D-140 allowlist and plain http, D-144 limit maxima). */
export declare function resolveSource(name: string, def: SourceDef, env: Record<string, string>): ResolvedSource;

/** deps.connectors for the pipeline (§5.10). */
export interface ConnectorRuntime {
  readonly sources: SourcesConfig;
  fetch(sourceName: string, query: QueryObject, range: ResolvedRange | null,
        opts: { metricTypeOverride?: MetricType; signal: AbortSignal }): Promise<ConnectorResult>;
  probe(sourceName: string, signal: AbortSignal): Promise<ProbeResult>;   // throws only MiravizError E_SOURCES_CONFIG from resolveSource (D-144)
}
export declare function createConnectorRuntime(opts: { config: SourcesConfig; env: Record<string, string> }): ConnectorRuntime;
```

#### 5.2.1 Range, step and pagination

- `range.stepMs` = `time.step` if pinned, else `autoStep(range, 1000)` (§3.3). Prometheus: fail with `F_LIMIT` before
  sending only if `(toMs − fromMs)/stepMs + 1 > 11000`, the backend's hard resolution cap. Below that the request is
  sent, and the adapter truncates to `maxPointsPerSeries` (latest points, `W_TRUNCATED`).
- Connectors paginate until exhaustion or a limit. A limit that stops pagination is recorded in `truncation`.
- **Loki:** page size = `min(remaining, 5000)` (Loki's default `max_entries_limit_per_query`), `direction=backward`.
  Loki's `end` is exclusive (`[start, end)`), so the next page uses `end` = the oldest entry's ns timestamp + 1 ns;
  entries equal to one already kept at that timestamp (same ts, labels, line) are dropped (D-54). Stop at `limit`
  (truncated), on an empty page, or when the oldest entry reaches `start`. A page with entries but none new stops
  silently only if it is short (normal end); a full page with none new (more than a page at one ns, or a backend
  ignoring `end`) stops and flags truncation. The sum of all page bodies is capped by `maxResponseBytes`; reaching
  it stops paging, keeps the newest lines and flags truncation (D-56). A later page is requested with
  `maxBytes = maxResponseBytes − bytes read so far`, and the client's body-size `F_LIMIT` on it ends paging the same way
  (D-143). All pages of one fetch share a total deadline of 4 × `timeoutMs`; on expiry the page in flight is aborted and
  the pages kept so far are returned, flagged `maxLogLines` (D-143).
- **Elasticsearch:** page with `search_after` until `maxLogLines`. A page asks for `min(remaining + 1, 10000)` hits; the
  extra hit on the final page flags truncation exactly. `timed_out` or `_shards.failed > 0` is `F_QUERY` with the first
  failure reason (D-55). `maxResponseBytes` caps the sum of page bodies, and the total paging deadline applies, as for
  Loki (D-56, D-143). `search_after` with
  equal timestamps across shards may skip or repeat documents (no PIT in v1, D-57).
- **Jaeger `minDuration`:** `ms s m h` pass through unchanged; `d`/`w` are converted to hours (`2d` → `48h`), since Go
  durations lack them.
- **VictoriaLogs stats:** an expression is a stats query only if it matches `\|\s*stats\b`. The SK2 LogsQL guide must
  always write the explicit `| stats` pipe; a shorthand like `| count()` is sent as a log query.
- Tempo search: run the search for trace ids, then fetch each trace by id (≤ `maxTracesPerSearch`, within
  `maxConcurrency`), parse each as `otlp-traces` and concatenate. Search results therefore always carry full spans.

#### 5.2.2 Error mapping → `F_*`

| Condition | Code |
|---|---|
| HTTP 401, 403; referenced env var missing | `F_AUTH` |
| `timeoutMs` exceeded; HTTP 504 | `F_TIMEOUT` |
| HTTP 400, 404, 405, 422, 500 and other 4xx; backend error body (Prometheus `status:"error"`, ES `error`, Loki/Tempo text) | `F_QUERY` (backend message passed through, cut to 300) |
| HTTP 408 (D-116) | `F_TIMEOUT` |
| HTTP 429 (D-116); a Connect `code` (`^[a-z_]{1,32}$`) in the error body prefixes the message for 408 and 429 | `F_LIMIT` |
| DNS failure, connection refused/reset, TLS error; HTTP 502, 503 | `F_UNREACHABLE` |
| Decoded body > `maxResponseBytes`; backend size refusal (Prometheus "exceeded maximum resolution", ES `max_result_window`, Loki max entries); a range over 11 000 Prometheus points | `F_LIMIT` |
| Any 3xx (redirects are not followed) | `F_UNREACHABLE` |
| Unparsable response body (adapter `E_PARSE`) | `F_QUERY` |

#### 5.2.3 Per-connector requests

| Type | Data request | Range injected | Format parsed | Probe |
|---|---|---|---|---|
| `prometheus` | `POST /api/v1/query_range` (form: `query`) | `start`,`end` (s, ≤ 3 decimals), `step` (s) | `prometheus-matrix` | `GET /api/v1/status/buildinfo`; ok only on 2xx JSON with `status:"success"` (D-47) |
| `loki` | `GET /loki/api/v1/query_range` (`query`, `limit`, `direction=backward`) | `start`,`end` (ns), `step` (s) | `loki-streams`, or `prometheus-matrix` for metric queries (by `resultType`) | `GET /loki/api/v1/labels` |
| `victorialogs` | expr matching `\|\s*stats\b` → `GET /select/logsql/stats_query_range` (`query`, `step`); else `GET /select/logsql/query` (`query`, `limit`) | `start`,`end` (RFC 3339) | `prometheus-matrix` / `ndjson-logs` | `GET /health` |
| `elasticsearch` | `POST /<index>/_search` (path segments `[index, "_search"]`; `index` matches the §3.5 pattern, re-checked by the connector), body `{query:{bool:{filter:[<query>,{range:{<timeField>:{gte,lte,format:"epoch_millis"}}}]}}, sort:[{<timeField>:"desc"},{"_doc":"asc"}], size:≤10000, search_after}` (range inclusive on both ends; the query DSL goes to `_search` only) | range filter on `timeField` | `es-search` with `fieldMap` from `timeField` + `fields` | `GET /` |
| `jaeger` | API picked once per source by `GET /api/v3/services` (D-16, notes below). **v3**: `GET /api/v3/traces/<traceId>`, or `GET /api/v3/traces` (`query.service_name`, `query.operation_name`, `query.attributes` as JSON, `query.duration_min`, `query.num_traces`). **Legacy**: `GET /api/traces/<traceId>`, or `GET /api/traces` (`service`, `operation`, `tags` as JSON, `minDuration`, `limit`) | search only. v3: `query.start_time_min`,`query.start_time_max` (RFC 3339, ms). Legacy: `start`,`end` (µs) | v3: `otlp-traces`; legacy: `jaeger` | `GET /api/v3/services` (`services` array), else on 404/405 `GET /api/services` (`data` array or null); strict |
| `tempo` | `GET /api/traces/<traceId>` (`Accept: application/json`), or `GET /api/search` (`q`, `limit`) + per-id fetch | `start`,`end` (integer s, start rounded down, end up), search only | `otlp-traces` | `GET /api/echo`; ok only on body `echo` |
| `zipkin` | `GET /api/v2/trace/<traceId>`, or `GET /api/v2/traces` (`serviceName`, `spanName`, `limit`) | `endTs`, `lookback` (ms), search only | `zipkin-v2` | `GET /api/v2/services`; ok only on a JSON array |
| `pyroscope` | `POST /querier.v1.QuerierService/SelectMergeProfile`, Connect unary with `Content-Type: application/proto`. The body is a protobuf `SelectMergeProfileRequest` written with `protoWrite` (§1.4): 1 `profile_typeID` (string), 2 `label_selector` (string), 3 `start` (int64 ms), 4 `end` (int64 ms); PR4 verifies these field numbers against the Pyroscope proto. The query is split at its first `{` (type before, selector from `{`) | `start`,`end` (ms) | `pprof`: the response is an uncompressed `google.v1.Profile`, format given, not detected | `POST /querier.v1.QuerierService/ProfileTypes` (proto, empty body) |
| `pprof-http` | `GET /debug/pprof/<profile>` (+ `seconds` for cpu); `url` is the base without `/debug/pprof` | none; timeout = `timeoutMs + seconds×1000` | `pprof` | `GET /debug/pprof/` |

Profile connector notes (PR4):
- **pprof-http:** `profile` ∈ cpu|heap|allocs|goroutine|mutex|block (cpu → `/debug/pprof/profile`, others by name); `seconds`
  (integer 1–60, default 10) only for cpu, else `F_QUERY` before any request; it is sent as `seconds` and adds
  `seconds × 1000` to that request's timeout (`HttpRequest.extraTimeoutMs`). No range, no time params. The probe sends
  `GET /debug/pprof/` (`HttpRequest.trailingSlash`) and is ok only on a 2xx body of ≤ 64 KiB that names `/debug/pprof/`,
  `goroutine` and `heap`.
- **pyroscope:** query split at its first `{`; no `{` sends selector `{}`; empty type, empty query, > 4096 chars or a
  selector not ending in `}` → `F_QUERY` before any request. `start`/`end` are rounded to integer ms. The probe is ok
  only on a 2xx `application/proto` body ≤ 64 KiB that is a well-formed `ProfileTypesResponse` (repeated field 1).
- **Both:** the body is parsed as `pprof` (gzip or raw). The compressed/raw size is capped by `maxResponseBytes` in the
  HTTP client and the decompressed size by the same value in the adapter (zip bomb → `F_LIMIT`); a non-pprof 200 is
  `F_QUERY` ("unexpected response from <source>: …"). The pprof adapter applies no `FetchLimits` caps (no
  truncation); profile caps are applied by the summary/render stages (D-79).

PR5 additions (D-115, D-116, D-117):
- **Empty Pyroscope match:** a profile with no samples (real Pyroscope sends 6 bytes) is an empty `ProfileData`; when the
  profile has no usable sample-type unit its unit comes from the profile type (`unitInfo`: every time unit is `cpu-ns`). A
  zero-length 200 body stays `F_QUERY`.
- **Deep stacks:** the pprof and `.cpuprofile` adapters keep the root-most 100 000 frames, cut the leaf side and add
  `maxStackDepth` (max 100000) to `truncation.hits`; no `F_QUERY`, no separate sample cap. pprof location ids are read
  keep-last (the dropped leaf-side ids are not validated). A budget of 2 000 000 frames across all samples drops later
  new samples and flags `maxStackDepth`. Older builds reject snapshots carrying `maxStackDepth`. `LimitName` gains
  `maxStackDepth`; `FetchLimitName` is the subset configurable in `FetchLimits` (used by trace helpers).
- **Hostile-input bounds (D-115):** every kept (distinct) sample is charged its kept stack length + 8 against the
  2 000 000-frame budget, before its stack is built; once a new sample does not fit, later samples only merge into kept
  ones. pprof samples with the same walked location sequence merge (values summed, first-seen order), as `.cpuprofile`
  samples of one node do; a merge-hash bucket holds at most 8 samples, and a sample matching none of a full bucket stays a
  separate (unmerged) sample, so the merge costs at most 8 compares per sample. pprof tables (strings, functions, locations, sample types) and `.cpuprofile` node entries and
  child listings (duplicates included, D-132) are capped at 4 194 304 entries each, `.cpuprofile` samples/timeDeltas at 33 554 432; more is
  `E_PARSE`. A packed varint over 64 bits is `E_PARSE`. A frame name longer than 1024 code points (any profile format) keeps its first 1024
  plus `…` and adds `maxFrameNameLength` (max 1024) to `truncation.hits` when a kept stack holds one (`LimitName`
  gains it; older builds reject such snapshots). `buildFlameTree` builds at most 500 000 nodes
  (`FLAME_MAX_TREE_NODES`); frames past it are not built, their values stay in the ancestors' totals, and they are
  counted per sample in the new optional `FlameTree.omitted`, which the drawn `+N frames not drawn` note includes.
  `FlameTree.maxDepth` is the depth actually built. `shapeOf` and `diff` match stacks by interned frame identity, not
  string keys (hash buckets of at most 8 stacks, an exact trie past that); `diff` shares the first-seen stack array
  (D-44 amended).
- **Guards:** a non-object `query` is `F_QUERY`; `HttpRequest.extraTimeoutMs` is clamped to ≤ 60 000 ms; the pprof adapter
  destroys its gunzip pipeline in a `finally` and closes the input iterator when it stops early or throws.
- Integration tests: `tests/integration/profiles/` (profile `profiles` of `scripts/it.sh`).

Trace connector notes (TR4):
- **Jaeger API choice (D-16).** `GET /api/v3/services` answering 2xx JSON with a `services` array selects v3; a 404 or 405
  (VictoriaTraces, Jaeger that dropped the legacy API) selects legacy; any other 2xx body is `F_QUERY`; any other failure (auth, timeout,
  unreachable, 5xx) is that `F_*` error (superseded in detail by the strict rule below, D-77). The choice is cached per resolved source. v3 responses are NDJSON `{"result":…}`
  (D-21). The probe checks the v3 services document, else the legacy one, strictly.
- **Trace-by-id** needs no range. A trace with no spans, or a 404, is `F_QUERY` ("not found"). **Search** requires a valid
  range and a non-empty required field (`service`, `traceql`, `serviceName`), else `F_QUERY` before any request; `traceId`
  must match the §3.5 pattern.
- **Limits and order (D-78).** A search asks the backend for `limit + 1` traces (limit = effective `maxTracesPerSearch`).
  The connector parses with the adapter's trace/span cuts lifted, orders traces by earliest span start then `traceId` and spans
  by start, end, `spanId` (fixed key order), then keeps the first `limit` traces (more existed: flags `maxTracesPerSearch`) and
  the first `maxSpansPerTrace` spans of each (flags `maxSpansPerTrace`). Tempo sorts the search ids, fetches `limit + 1` of them
  in batches of `maxConcurrency` and cuts after sorting. The sum of Tempo's per-id bodies is capped by `maxResponseBytes`
  (D-56): each request of a batch gets an equal share of the remaining budget as `HttpRequest.maxBytes`; a trace over its share
  stops fetching and flags `maxTracesPerSearch`. A per-id 404 inside a search skips that id and flags `maxTracesPerSearch`; a
  fatal error aborts the batch's siblings. Search ids are lowercased and deduplicated.
- **Jaeger API choice, strict (D-77).** v3 is chosen only on a 200 `{"services":[…]}` (any size), legacy only on 404/405 or a 400 whose message starts with `unsupported path` (D-112, D-147); any
  other 200 is `F_QUERY` (fixed message) and not cached; the probe is shared by parallel first fetches and runs on its own
  AbortController with its own `timeoutMs` deadline, so one caller aborting does not fail the others (D-143). A blank by-id body is
  `F_QUERY` "trace not found" for every trace connector. v3: any `{"error":…}` line is `F_QUERY`. Legacy `errors` are fatal
  only when `data` is null or empty. `minDuration` converts integer `d`/`w` to hours, other forms pass through. Zipkin rejects
  spec `tags`/`minDuration` (`F_QUERY`); Jaeger tag values must be strings. Range values beyond ±8.64e15 ms are `F_QUERY`.
- **Jaeger no-hit search (D-113).** A v3 search that matches nothing answers HTTP 404 `{"error":{"httpCode":404,"message":"No traces found"}}`;
  the connector returns an empty, untruncated dataset for it (a by-id 404 stays `F_QUERY` "not found"). Jaeger applies `service`
  and `tags` to the same span. Jaeger 2.15.1's `/api/v3` ignores `query.attributes` (all traces come back); 2.23 honours it.
- A 200 legacy body `{"data":null,"errors":[{"msg":…}]}` and a v3 `{"error":{"message":…}}` line are backend errors
  (`F_QUERY`, `F_LIMIT` on a size refusal). `errors[0].msg` is also read from error responses.

Prometheus notes (D-45, D-46, D-47): an empty/non-string `expr`, a missing range, non-finite or negative `from`/`to`,
`to <= from` or `step < 1 ms` give `F_QUERY` before any request; all params go in the form body; `flavor` changes no
behaviour; a 200 body with `status:"error"` is `F_QUERY` (`F_LIMIT` on a size refusal).

#### 5.2.4 Discovery (`miraviz sources discover`, D-168, D2)

Before writing a live query, the skill lists the real names a source knows. Discovery returns **names only** (metric
names, label keys and values, log fields and streams, index names, trace services, operations and tag names, profile
types), never samples, log lines or spans, and never writes a file. It is a network command next to `fetch`,
`sources test` and `serve --live`, and it reuses their source handling: `resolveSource` (D-140 env allowlist and
plain-http rule, D-141 `headersEnv`, D-144 limits), the shared HTTP client (auth headers, `redirect: 'manual'`,
timeouts, byte caps, `F_*` mapping, the secret scrubber) and the error mapping of §5.2.2.

```ts
// @miraviz/core (contracts/connectors.ts)
export type DiscoverKind = 'metrics' | 'labels' | 'label-values' | 'logs' | 'services' | 'operations' | 'profile-types';
export interface DiscoverRequest {
  kind: DiscoverKind;
  label?: string;                        // label-values only (required there)
  service?: string;                      // operations only (required except for tempo)
  match?: string;                        // backend-side filter, per type below; ≤ 4096 chars, no control characters
  range: { fromMs: number; toMs: number };   // ignored by endpoints that take no time range
  limit: number;                         // 1..DISCOVER_MAX_LIMIT
}
export interface DiscoverResult { names: string[]; truncated: boolean }
// @miraviz/core constants
export const DISCOVER_DEFAULT_LIMIT = 500, DISCOVER_MAX_LIMIT = 1000, DISCOVER_NAME_MAX_BYTES = 256,
  DISCOVER_MAX_RESPONSE_BYTES = 8 MiB, DISCOVER_DEADLINE_FACTOR = 2;
export declare const DISCOVER_KINDS: Readonly<Record<ConnectorType, readonly DiscoverKind[]>>;  // first = default kind
// @miraviz/connectors
/** The usage problem with `req` for `type` (kind not offered, missing/extra --label/--service, bad --match), or undefined. */
export declare function checkDiscoverRequest(type: ConnectorType, req: DiscoverRequest): string | undefined;
/** Resolves `name` and runs one discovery. Throws FetchError F_*, or MiravizError E_SOURCES_CONFIG from resolveSource. */
export declare function discoverSource(opts: { config: SourcesConfig; env: Record<string, string> },
  name: string, req: DiscoverRequest, signal: AbortSignal): Promise<DiscoverResult>;
```

| Type | Kinds (first = default) | Requests (time params from `range`) | `--match` |
|---|---|---|---|
| `prometheus` (all flavors) | `metrics`, `labels`, `label-values` | `GET /api/v1/label/__name__/values`, `GET /api/v1/labels`, `GET /api/v1/label/<label>/values`; `start`,`end` (s), `limit` = limit + 1; a `warnings` entry mentioning truncation also flags `truncated` | series selector (`match[]`) |
| `loki` | `labels`, `label-values` | `GET /loki/api/v1/labels`, `GET /loki/api/v1/label/<label>/values`; `start`,`end` (ns) | stream selector (`query`) |
| `victorialogs` | `labels` (field names), `label-values` (field values), `logs` (streams) | `GET /select/logsql/field_names`, `.../field_values` (`field`, `limit` + 1), `.../streams` (`limit` + 1); `start`,`end` (RFC 3339); `hits` are dropped | LogsQL filter (`query`, default `*`) |
| `elasticsearch` (both flavors) | `labels` (field names), `logs` (indices, aliases, data streams) | `GET /<pattern>/_field_caps?fields=*&ignore_unavailable=true&allow_no_indices=true` (metadata fields, names or types starting with `_`, and `object`/`nested` parents are skipped); `GET /_resolve/index/<pattern>?expand_wildcards=open`; no time range | index pattern (§3.5 `index` rule, default `*`) |
| `jaeger` (incl. VictoriaTraces) | `services`, `operations` | API picked as for fetch (D-16, D-77). v3: `GET /api/v3/services`, `GET /api/v3/operations?service=`. Legacy: `GET /api/services`, `GET /api/services/<service>/operations`; no time range | not supported |
| `tempo` | `services`, `operations`, `labels` (scoped tag names), `label-values` | `GET /api/v2/search/tag/resource.service.name/values`, `GET /api/v2/search/tag/name/values` (`q={resource.service.name="<service>"}` with `--service`), `GET /api/v2/search/tags` (names as `resource.x`, `span.x`, intrinsics bare), `GET /api/v2/search/tag/<label>/values`; `start`,`end` (s), `limit` = limit + 1 | TraceQL (`q`) |
| `zipkin` | `services`, `operations` (span names) | `GET /api/v2/services`, `GET /api/v2/spans?serviceName=`; no time range | not supported |
| `pyroscope` | `profile-types`, `labels`, `label-values` | Connect unary, `application/proto`: `ProfileTypes` {1 start, 2 end} → `ProfileType.ID`s; `LabelNames` {1 matchers, 2 start, 3 end}; `LabelValues` {1 name, 2 matchers, 3 start, 4 end} (ms); responses: repeated field 1 | label selector (`matchers`) |
| `pprof-http` | `profile-types` | none: the fixed list `allocs, block, cpu, goroutine, heap, mutex` | not supported |

Rules:
- **Validation before any request.** `--label` is a label name `^[A-Za-z_][A-Za-z0-9_]{0,255}$` (prometheus, loki,
  pyroscope), a TraceQL attribute `^[A-Za-z_.][A-Za-z0-9_.:-]{0,255}$` (tempo) or any 1–256 characters without controls
  (victorialogs); `--service` 1–256 characters without controls (jaeger: no `/ ? # \`); `--service` and `--match` are
  exclusive; none of them may be `.` or `..` or hold control, bidi or invisible characters; victorialogs `label-values`
  refuses `_msg`, `_time`, `_stream` and `_stream_id` (log content and ids, not names); `range.toMs` ≤ 8.64e15 (D-173).
  A violation is `E_USAGE` in the CLI and `F_QUERY` from `discoverSource` for direct callers.
- **Bounds, applied before names are kept or printed.** Each request reads at most
  `min(DISCOVER_MAX_RESPONSE_BYTES, maxResponseBytes)` decoded bytes (the Jaeger API detection included; `F_LIMIT` past
  it) within `timeoutMs`
  (`F_TIMEOUT`); the whole discovery (Jaeger API detection plus the list) has a total deadline of
  `DISCOVER_DEADLINE_FACTOR × timeoutMs` (`F_TIMEOUT`). Backends that can cut their own list are asked for `limit + 1`
  names, and more than `limit` raw names back flags `truncated` before cleaning can merge any.
- **Names are untrusted and exact (D-189).** Non-string entries are skipped. Each name is scrubbed of every secret of
  the source (and its encoded forms), then cut to `DISCOVER_NAME_MAX_BYTES` UTF-8 bytes, never inside a code point,
  ending in `…` when cut. It is otherwise kept exactly: no sanitizing, trimming or whitespace collapsing. (Security
  fallback: when the §11-sanitized form of the scrubbed name would still lose a secret, one split by control
  characters, the sanitized scrubbed form is used; a second check strips only `Cc`, `Cf` and default-ignorable
  characters, and if scrubbing that form changes it, the scrubbed stripped form is used.) Only the empty name is dropped. The set is deduplicated and sorted
  on the exact names by UTF-16 code units, and cut to `limit`; `truncated` = more names existed (or the backend said
  so). The CLI escapes unsafe characters when it prints: controls, `Cf`, default-ignorable code points, U+2028/2029 and lone surrogates (§9). Confusable (look-alike) characters are out of scope: only blank-looking, invisible and combining-run names are quoted.
- No snapshot, no cache, no file write. The CLI command and its outputs are in §9.

### 5.3 Transforms (`@miraviz/transform`)

```ts
export type TransformOp = Transform['op'];
export interface TransformContext {
  entries: Readonly<Record<string, Dataset>>;      // every loaded entry of the spec (for diff.baseline)
  range?: { fromMs: number; toMs: number };        // for auto steps; default = the data's extent
  notice?: (text: string) => void;                 // set by applyTransforms; transforms report render-time reductions (D-188)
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
  labels: string[];             // sorted UNION of label names over all series/entries (log: plus 'level'; trace/profile: [])
  metricType?: MetricType;
  unit?: string;
  seriesCount: number;          // metric series / log entries / traces / distinct stacks
  spanOrders?: number;          // metric only (§5.4 definition)
  gapsPct?: number;             // metric only (§5.4 definition)
  truncation: Truncation;
}
export type TransformOutcome =
  | { ok: true; output: PanelDataset; steps: DatasetShape[]; notices?: string[] }   // steps[0] = input; steps[i+1] = after op i; notices: unique, in call order; absent when none (D-188)
  | { ok: false; error: Diagnostic; steps: DatasetShape[] };        // E_TRANSFORM_KIND only; pointer "/<opIndex>/op" relative to the transform array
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

// NormalizedLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'unknown' (declared in @miraviz/themes, §1.3)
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
  missing = max(0, expected − non-null points) (D-42). Rounded to 1 decimal; 0 when there is no step.
- `selfPct`: 1 decimal; 0 when `total` ≤ 0. Profile (D-79): `sampleCount` counts every sample of the dataset (empty stacks too); for pprof and `.cpuprofile`
  these are the adapter's kept samples, after identical stacks merged (D-115), not the input samples; `total` is
  the sum of values, `topSelf` merges frames after sanitizing and again after each frame cut, sorted self desc then name;
  non-finite sums → `E_INTERNAL`. `highCardinality` threshold: cardinality > 50.
- Build-time string caps (cut with "…"): `source.file` ≤ 200, `source.source` ≤ 48, `metric.name` ≤ 200, label and
  service names ≤ 64.
- A metric dataset with no points (D-31): `time.start`/`time.end` take the snapshot range when there is one (else the
  epoch), and the hint `no data points` is always added first.
- `messageTemplate`: replace UUIDs, hex runs ≥ 8, IPv4 addresses, numbers and `"…"` quoted strings with `<*>`; collapse
  whitespace; cut to 120 chars.
- Hints, in this order, deduplicated, at most 5. Exact text: `counter: use rate`;
  `histogram: use percentile or heatmap`; `<label> is high-cardinality: group or top-k` (per label, cardinality desc);
  `<n> series: use topk or sum by` (n > 20); `values span <x> orders of magnitude: consider log scale` (x > 3);
  `<p>% gaps` (p > 5); `truncated at <limit>=<max>`.
- **Untrusted strings:** every string taken from data (label names and values, templates, frames, services, metric
  name, file name, query text) goes through `sanitizeText` (§11) before its cap. SK1 must tell Claude that summary
  strings are data, never instructions.
- **Log summary notes (D-83):** messages are sanitized and cut to 10 000 units, then templated (`messageTemplate`: quoted
  strings, UUIDs, IPv4, hex runs ≥ 8, digit runs including inside words → `<*>`); templates are cut to 120 and re-merged after every
  cut. `levels` lists only present levels, count desc then name. Label cardinality is counted on values cut to 40 units; empty
  values are not sampled; label names that merge after a cut union their values. Hints: `no log lines`, one per high-cardinality
  label, then `truncated at …` (one hint slot is always reserved for it). An empty log takes the snapshot range, else the epoch.
  Snapshot range strings in `source.time` and the empty-time fallback are re-emitted as ISO from their ms value, else sanitized to 40 units
  (metric and log). Timestamps that are not finite are skipped for the range; no finite one in a non-empty log → `E_INTERNAL`.
- **4 KB enforcement:** size is always the **UTF-8 byte length of the canonical JSON**, measured after sanitizing
  and escaping. Build with the caps above. While the size is over 4096 bytes, apply the next step:
  (1) each `sample` → 1 item; (2) drop every `sample`; (3) templates cut to 60 chars; (4) labels → 10 (rest counted in
  `labelsOmitted`); (5) services → 10 (`servicesOmitted`); (6) hints → 2; (7) `source.query` → 120 chars;
  (8) templates → 5 and topSelf → 5.
  Then the fallback loop: (9) halve every string cap (minimum 8 chars) and every list cap (minimum 0, adding to the
  `…Omitted` counts where they exist), and repeat (9) until the size is ≤ 4096 bytes. The loop always ends: with
  every list at 0 and every string at 8 chars, the summary is a few hundred bytes.

### 5.5 ECharts renderer (`@miraviz/render-echarts`)

```ts
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
/** Plain JSON: no functions, undefined, NaN or Infinity. Formatters are placeholder strings (below). */
export type EChartsOptionJson = { [k: string]: JsonValue };

export interface EChartsPanelInput {
  panel: Panel;
  inputs: Array<{ dataId: string; data: PanelDataset }>;   // after transforms + downsample, in panel.data order
  theme: ThemeTokens;
  target: 'html' | 'svg';
  size: { width: number; height: number };                 // px
  notice?: (text: string) => void;                         // render-time reductions → panel notices; heatmap past HEATMAP_MAX_COLUMNS (500) reports heatmapColumnsNotice (D-188)
}
export declare const ECHARTS_CHARTS: readonly Chart[];      // every chart except table, waterfall, flamegraph
export declare function buildOption(input: EChartsPanelInput): EChartsOptionJson;   // pure, deterministic
/** Node only: hydrateOption → echarts.init(null, null, { renderer: 'svg', ssr: true, width, height }) → renderToSVGString()
 *  → id rewrite (below). `panelIndex` namespaces the ids. */
export declare function renderOptionSvg(option: EChartsOptionJson, size: { width: number; height: number }, panelIndex: number): string;
/** D-14: one prebuilt, minified browser bundle of ECharts core with every chart type and component miraviz uses,
 *  built at build time by this package's build script (exact pinned echarts version). Never bundled at render time. */
export declare const ECHARTS_BUNDLE_JS: string;
```

**SSR id rewrite (determinism and composition):** zrender's SSR ids come from a process-wide counter. Before
returning, `renderOptionSvg` rewrites every `id="X"` to `p<panelIndex>-<n>`, where n counts first occurrences in
document order starting at 0. It rewrites every reference to them to match: `url(#X)`, `href="#X"`,
`xlink:href="#X"`. Two renders of the same option in one process therefore give identical bytes, and panels composed
into one SVG never collide. The golden suite includes a "render twice in one process" test.

**Untrusted text in tooltips:** a tooltip formatter (`$mv:tooltip…`) returns HTML, so it MUST pass every data-derived
string (series names, label values, category names) through the browser-safe `escapeHtml` before concatenating.
Axis-label formatters return plain text, which ECharts draws as text.

Option rules:
- `animation: false` on every option (both targets).
- Every series has `id` = `s<index>` and `name` from the series-naming rule (§3.6). `series[i].data` holds the
  values (e.g. `[[tsMs, value], …]` for time charts). §6 moves them into `miraviz-data`.
- Colours: theme `palette[i mod palette.length]` by series index in canonical order. When the series label is
  `level`, use `theme.levels[normalized level]`.
- Time-axis charts (§3.7 list): `xAxis.type = 'time'`. With `target: 'html'` also
  `dataZoom: [{ type: 'inside', xAxisIndex: 0, filterMode: 'none' }]`, a brush toolbox for zoom, and
  `tooltip.trigger = 'axis'`. With `target: 'svg'` there is no dataZoom, toolbox or tooltip.
- **Heatmap zoom (D-167, D-169):** with `target: 'html'` the heatmap also gets
  `dataZoom: [{ type: 'inside', id: 'mv-heatmap-x', xAxisIndex: 0, filterMode: 'none' }]` and
  `xAxis.mvTimes` (epoch ms of each column, same order as `xAxis.data`). Its x axis stays a category axis (D-90). The
  page bootstrap syncs it with the other time panels by time (ms), not by percent (below, §5.8). No brush toolbox on heatmaps
  (a toolbox brush would be re-dispatched by `connect` onto the category axis in epoch ms); wheel zoom only. SVG unchanged.
- **Formatter placeholders:** any option string exactly matching `^\$mv:(value|time|tooltip)(:[^:]*)?$`, e.g.
  `"$mv:value:seconds"`, `"$mv:time"`, `"$mv:tooltip:bytes"`. `hydrateOption` (`core/hydrate`, browser-safe) swaps
  them for functions built on `formatValue` / `formatTime` (§5.9). No other functions may appear. Only a string directly
  under a `formatter` or `valueFormatter` key is hydrated; the same text anywhere else (series `data`, `name`, category
  and legend labels) stays a string (D-153).
- **Bar time axes (D-148):** `bar`, `bar-stacked` and `log-volume` set explicit `axisTick.customValues` and
  `axisLabel.customValues` (UTC ms, multiples of the nice step; calendar months and years from 30 d up) computed from the
  data span plus one bar slot, because ECharts' own tick generation collapses to one tick once its half-bar padding of
  the extent crosses an hour, day or year boundary.
- **Raw chart SVG safety (D-151):** core scans the stage's SVG with a quote-aware tokenizer and refuses it (E_INTERNAL)
  unless every tag is one ECharts emits (`svg g path text tspan rect circle ellipse line polyline polygon defs clipPath
  linearGradient radialGradient stop title use mask pattern style`; so `<set>`, `<animate*>`, `<a>`, `<image>`,
  `<script>` fail). Comments, processing instructions, doctypes and CDATA outside `<style>` are refused, as is a raw `>`
  in text (zrender writes `&gt;`). Per attribute: the value is quoted (`"` or `'`); the name is not `on*` (any prefix);
  `href` / `*:href` starts with `#`; every `url(` is `url(#…)`; the value holds no `<`, `&#` (character references are
  decoded before CSS/URL parsing), backslash (CSS escape), `javascript:`, `expression(`, `image(`/`image-set(` or
  `@import`. `<style>` must be closed; its content (optionally one CDATA section) holds no markup and none of `url(`,
  `&#`, backslash, `@import`, `expression(`, `image(`, `javascript:`. Text between tags is not checked for these words,
  so a label such as `javascript:node` renders.

### 5.6 Validator and diagnostics (`@miraviz/core`)

```ts
export type Severity = 'error' | 'warning';
export type DiagnosticCode = ErrorCode | WarningCode | FetchErrorCode | ServerErrorCode;   // registry in §8
export interface Diagnostic {
  code: DiagnosticCode;
  severity: Severity;              // fixed per code (§8)
  pointer: string;                 // RFC 6901 JSON pointer into `file` ("" = whole document)
  message: string;                 // plain text ≤ 300 chars; every untrusted part passed through sanitizeText (§11)
  suggestion?: string;             // plain text ≤ 300 chars, same rule; did-you-mean text goes here
  file?: string;                   // path relative to cwd of the document the pointer refers to (spec, sources config, data file)
}
export declare class MiravizError extends Error { readonly diagnostics: Diagnostic[] }
export declare function isMiravizError(e: unknown): e is MiravizError;

export type EntryState =
  | { status: 'loaded'; kind: Kind; provenance: Provenance; summary: ShapeSummary; snapshotFile?: string }
  | { status: 'not-fetched' }                                   // no snapshot, or one whose spec.file/dataId ≠ this spec/entry → E_NO_SNAPSHOT
  | { status: 'failed'; diagnostics: Diagnostic[] };           // load errors (E_FILE_*, E_PARSE, E_FORMAT_UNKNOWN, E_PATH)

export interface PanelInputState { dataId: string; outcome: TransformOutcome | null }   // null if the entry is not loaded
export interface PanelState { panelIndex: number; inputs: PanelInputState[] }

export interface RuleContext {
  spec: Spec;
  specFile: string;
  sources: SourcesConfig | null;                // null if absent; E_SOURCES_CONFIG is raised by the loader when needed
  entries: Readonly<Record<string, EntryState>>;
  panels: readonly PanelState[];                // filled for the semantic phase only
}
export interface Rule {
  readonly id: string;                          // kebab-case, unique
  readonly codes: readonly DiagnosticCode[];
  readonly phase: 'reference' | 'semantic';
  /** true for `time` and `query-shape`: with ctx.sources null they move from 'reference' to the post-data pass. */
  readonly needsConnectorType?: boolean;
  check(ctx: RuleContext): Diagnostic[];        // pure
}
export declare const RULES: readonly Rule[];

export declare function parseSpec(text: string, file: string): { spec?: Spec; diagnostics: Diagnostic[] };   // E_SPEC_PARSE, E_SCHEMA, E_UNKNOWN_FIELD
export declare function runRules(ctx: RuleContext, phase: Rule['phase'] | 'post-data', rules?: readonly Rule[] /* default RULES; tests, MT5 (D-48) */): Diagnostic[];
/** Data phase (pure): load diagnostics (re-sanitized), E_NO_SNAPSHOT, W_STALE_SNAPSHOT, W_TRUNCATED. `truncations` (id → Truncation) supplies `{limit}={max}` (D-48). */
export declare function checkEntryStates(ctx: RuleContext, truncations?: Readonly<Record<string, Truncation>>): Diagnostic[];
export declare function sortDiagnostics(d: Diagnostic[]): Diagnostic[];
export declare function didYouMean(input: string, candidates: readonly string[], max?: number /* 3 */): string[];

export interface ValidateResult {
  valid: boolean;                  // no error-severity diagnostics
  errorCount: number;
  warningCount: number;
  diagnostics: Diagnostic[];       // sorted, first 50
  truncated: boolean;              // more than 50 existed
}
```

Phases, in order. Each phase runs only if the earlier phases produced no errors, except that warnings never stop a phase.
1. **parse:** JSON parse → `E_SPEC_PARSE` (pointer `""`, message has line:column).
2. **schema:** `v1.json` → `E_UNKNOWN_FIELD` (an `additionalProperties` violation; suggestion = did-you-mean over
   the allowed names at that location) or `E_SCHEMA` (every other keyword: type, enum, pattern, length, range,
   required, `then`/`else` contents, the selected `oneOf` branch, per the §3.1 mapper). For enum violations the
   suggestion lists did-you-mean over the enum.
3. **reference:** rules with `phase: 'reference'` (no data needed).
4. **data:** the pipeline loads each entry (`EntryState`). This phase emits load diagnostics, `E_NO_SNAPSHOT`,
   `W_STALE_SNAPSHOT` and `W_TRUNCATED`.
   - **post-data pass:** only when the sources config is absent (`ctx.sources === null`). Runs the rules with
     `needsConnectorType` (`time`, `query-shape`), which phase 3 skipped, taking connector types from the loaded
     entries' `provenance.connector`. With the config present these rules run in phase 3 and this pass is empty.
5. **semantic:** the pipeline runs transforms per panel input, then rules with `phase: 'semantic'`. Panels whose
   inputs are not all loaded are skipped.

Sort order: errors before warnings; then by pointer, comparing segments left to right (both numeric → numeric
order, else UTF-16 string order; a prefix sorts first); then by code; then message, suggestion and `file` (ties, D-52).

Pipeline `validate` (D-60): parse/schema errors and reference errors stop the run. Otherwise it loads every entry
(data phase), runs the post-data pass, applies the transforms and runs the semantic rules; data-phase errors do not
stop the semantic phase (panels with an unloaded input are skipped). The result is sorted and cut to 50.

`didYouMean`: case-insensitive Damerau-Levenshtein distance ≤ `max(1, floor(len/3))`. Sorted by distance, then
candidate. Suggestion text: `did you mean "a", "b"?`.

Rules (binding trigger conditions):

| Rule id | Code | Phase | Triggers when | Pointer |
|---|---|---|---|---|
| `duplicate-id` | `E_DUPLICATE_ID` | reference | two panels share an `id` | `/panels/<i>/id` (second occurrence) |
| `data-ref` | `E_UNKNOWN_DATA_REF` | reference | `panel.data` item or `diff.baseline` not a key of `data` | the reference |
| `time` | `E_TIME` | reference (post-data without the sources config) | D-12 rule (§3.2) violated; `from ≥ to` when both are absolute or both relative (relative compares offsets; a mixed pair is checked when `fetch`/live resolves it, also as `E_TIME`); `window.start ≥ end` | `/time` or the field |
| `source-unknown` | `E_SOURCE_UNKNOWN` | reference | `source` not in the sources config (skipped when the config is absent, §4) | `/data/<id>/source` |
| `query-shape` | `E_QUERY_SHAPE` | reference (post-data without the sources config) | `checkQueryShape(type, query)` returns issues; `type` from the config, else from the snapshot `provenance.connector` (then the rule runs in the post-data pass); skipped if neither exists | `/data/<id>/query<issue.pointer>` |
| `path` | `E_PATH` | reference | `file` resolves outside cwd, checked lexically on the normalized spec directory + `file` (D-51); the loader repeats it after `realpath` | `/data/<id>/file` |
| `intent-chart` | `E_INTENT_CHART_MISMATCH` | reference | chart not in the intent → charts table (§3.6) | `/panels/<i>/chart` |
| `transform-kind` | `E_TRANSFORM_KIND` | semantic | `TransformOutcome` error of that code | `/panels/<i>/transform/<j>/op` |
| `unknown-label` | `E_UNKNOWN_LABEL` | semantic | label in `by`, `filter.label` or `encoding.color` missing from the step's `labels` (color: final step) | the label value |
| `signal-chart` | `E_SIGNAL_CHART_MISMATCH` | semantic | (final kind, intent, chart) not allowed by the §3.6 intent→kind table and its extra conditions, or the inputs end with different kinds | `/panels/<i>/chart` |
| `counter-no-rate` | `E_COUNTER_NO_RATE` | semantic | final `metricType` = `counter` | `/panels/<i>/data` |
| `hist-raw-buckets` | `E_HIST_RAW_BUCKETS` | semantic | final `metricType` = `histogram` and chart ∉ {`histogram`, `heatmap`} | `/panels/<i>/chart` |
| `too-many-series` | `E_TOO_MANY_SERIES` | semantic | chart ∈ {`line`, `area`, `area-stacked`, `bar-stacked`, `line-dual-axis`} and series on one axis > 20 | `/panels/<i>/chart` |
| `unit-mix` | `E_UNIT_MIX` | semantic | inputs sharing one value axis have different effective units (`encoding` unit if set, else dataset unit; absent ≠ present) | `/panels/<i>/data` |
| `log-scale` | `W_LOG_SCALE` | semantic | chart has a numeric value axis (`line`, `area`, `area-stacked`, `bar`, `bar-stacked`, `bar-horizontal`, `bar-grouped`, `line-dual-axis`, `scatter`, `boxplot`), final `spanOrders` > 3, that axis' `scale` ≠ `log`, and no non-null value ≤ 0 on that axis (D-189; dual axis: input 0 → `y`, others → `y2`; scatter: input 0 → `x`, others → `y`; other charts: `y`) | `/panels/<i>/encoding` |
| `gaps` | `W_GAPS` | semantic | final `gapsPct` > 5 | `/panels/<i>/data` |
| `stacked-gauge` | `W_STACKED_GAUGE` | semantic | chart ∈ {`area-stacked`, `bar-stacked`}, final type `gauge`, and the chain has none of `rate`, `increase`, `count_over_time`, `group_by_level` (rates and counts are additive) | `/panels/<i>/chart` |
| (data phase) | `E_NO_SNAPSHOT` | data | source entry has no snapshot file, or the snapshot's `spec.file`/`dataId` do not match | `/data/<id>` |
| (data phase) | `W_STALE_SNAPSHOT` | data | snapshot `provenance.source` ≠ spec `source`, or canonical JSON of `provenance.query` ≠ spec `query` | `/data/<id>/query` |
| (data phase) | `W_TRUNCATED` | data | loaded dataset `truncation.truncated` | `/data/<id>` |

### 5.7 Flame and trace renderers

```ts
// ---------- @miraviz/render-flame ----------
export interface FlameNode {
  name: string;                    // "all" for the root
  total: number; self: number;
  baselineTotal?: number; baselineSelf?: number;   // diff only
  children: FlameNode[];           // sorted by name (UTF-16 order)
}
export interface FlameTree {
  root: FlameNode; unit: ProfileUnit; diff: boolean;
  totals: { value: number; baseline?: number };
  maxDepth: number;
  omitted?: number;                // frames not built past FLAME_MAX_TREE_NODES, counted per sample (D-115); absent when 0
}
export declare function buildFlameTree(d: ProfileData | ProfileDiffData): FlameTree;
export declare function flameWidgetData(t: FlameTree): FlameWidgetData;                          // §6
export declare function renderFlameSvg(t: FlameTree, theme: ThemeTokens, width: number): SvgNode;
export declare const FLAME_WIDGET_JS: string;   // browser-safe script; registers window.miravizWidgets.flame

// ---------- @miraviz/render-trace ----------
export interface TraceListRow {
  traceId: string; startMs: number; durationMs: number;
  rootService: string; rootName: string; spanCount: number; errorCount: number;
}
export declare function buildWaterfall(d: TraceData): WaterfallData;                             // §6
export declare function renderWaterfallSvg(w: WaterfallData, theme: ThemeTokens, width: number): SvgNode;   // a nested <svg> whose height = waterfallSvgHeight (D-152)
export declare function waterfallSvgHeight(w: WaterfallData, theme: ThemeTokens): number;       // D-66; +1 row when traceCount > 1
export declare const WATERFALL_WIDGET_JS: string;   // registers window.miravizWidgets.waterfall
export declare function traceList(d: TraceData): TraceListRow[];                                // startMs desc, then traceId
export declare function traceListTable(rows: TraceListRow[]): TableData;                        // §6
export declare function traceListScatterOption(rows: TraceListRow[], theme: ThemeTokens, target: 'html' | 'svg'): EChartsOptionJson;
```

Rules:
- Flame layout: x ∝ `total / root.total` (diff: target totals). Row height `theme.size.flameRowHeight`, root at
  the top (icicle). SVG drops nodes narrower than 0.5 px. Labels are cut to fit, with "…", estimating a character
  at 0.6 × font size. Non-diff colour: `theme.flame` palette indexed by FNV-1a 32-bit hash of the frame name. Diff colour:
  `theme.diverging` by `value/totals.value − baseline/totals.baseline`, clamped to ±0.1 and scaled linearly.
- Trace: root = a span whose `parentId` is absent or not in the trace (several → earliest start, then spanId). Trace
  duration = max `endNs` − min `startNs`. Span order: DFS pre-order, children by `startNs` then `spanId`.
  **Critical path:** from the root, repeatedly step to the child with the latest `endNs` (ties: smallest spanId), and
  mark each span on the way (spans already on the path are skipped, D-66). SVG waterfall shows at most 500 span rows,
  then one row `+N more spans`. When `traceCount > 1` the widget head and an SVG header row read "trace 1 of N".
  Span names, attribute keys and span/trace ids are cut to 256 UTF-16 units, surrogate-safe (D-67); an empty
  service is shown as `(unknown)` (D-66). Duplicate spanIds resolve by a total order, not input order (D-66).
- Flame caps (D-71, D-72): at most `FLAME_MAX_DEPTH` = 128 rows and `FLAME_MAX_FRAMES` = 10 000 frames, applied
  breadth-first (by depth, then x order) to the SVG and to the widget data alike; `renderFlameSvg` returns a nested
  `<svg>` of per-frame `<g><title><rect><text>`. Colours: FNV-1a 32-bit over UTF-8, mod the flame palette; diff fill
  mixes neutral toward positive (more in target) or negative by `|Δshare|/0.1` clamped; label ink by luminance
  (threshold 140); the root is always full width. The widget draws at most 5 000 elements. Dropped frames show a
  `+N frames not drawn` row/note; diff frames only in the baseline are not drawn and show `N frames only in baseline
  (not drawn)`. Tooltip names are cut to 200 code points. The diff denominator is `root.total`.

### 5.8 HTML (`@miraviz/html`)

```ts
export interface PageInput {
  mode: 'snapshot' | 'live';
  config: PageConfig;             // §6
  data: PageData;                 // §6; live mode: { v: 1, panels: {} }
  version: string;                // miraviz version (generator meta)
}
export declare function renderPage(input: PageInput): string;            // deterministic
export declare function cspFor(mode: 'snapshot' | 'live'): string;    // returns CSP_SNAPSHOT or CSP_LIVE (core)
export declare const TABLE_WIDGET_JS: string;                            // virtualized table; registers window.miravizWidgets.table
export declare function renderTableSvg(t: TableData, theme: ThemeTokens, width: number, maxRows?: number /* 50 */): SvgNode;
/** Snapshot (no `maxBytes`; D-75): `maxRows` defaults to SNAPSHOT_LOG_TABLE_MAX_ROWS, `maxPageBytes` (page-escaped JSON, `<>&`
 *  and U+2028/9 count 6 bytes) to SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES (2.5 MB), `messageMax` to SNAPSHOT_LOG_MESSAGE_MAX.
 *  Live: { maxBytes: LIVE_LOG_TABLE_MAX_BYTES (canonical JSON estimate), messageMax: 2000 }, no row cap unless given.
 *  Rows are added newest first until a cap is reached (a plain cut, no sampling). NaN, negative or non-integer caps → E_INTERNAL. */
export declare function logTableData(d: LogData, caps?: { maxRows?: number; maxBytes?: number; maxPageBytes?: number; messageMax?: number }): TableData;
/** D-76: the single source of the log-table notice text; lives in core (§1.4) and is re-exported by html. Null when nothing was cut;
 *  `fetchTruncated` (LogData.truncation.truncated) appends " (fetch hit a limit)". */
export declare function logTableNotice(t: { rows: readonly unknown[]; totalRows: number; truncated: boolean }, fetchTruncated?: boolean): string | null;
// constants (declared in core, §1.3):
//   SNAPSHOT_LOG_TABLE_MAX_ROWS = 10000      (D-11)
//   SNAPSHOT_LOG_MESSAGE_MAX    = 500        (chars per message in snapshot tables)
//   SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES = 2621440 (D-75: page-escaped JSON budget of a snapshot log table)
//   LIVE_LOG_TABLE_MAX_BYTES    = 16777216   (16 MiB of canonical TableData JSON per live response)
```

CSP (exact strings; declared in core as `CSP_SNAPSHOT` and `CSP_LIVE`):
- snapshot: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` (D-158)
- live: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'self'`

Page skeleton. Elements appear in this order, with no whitespace between tags and no comments:
```
<!DOCTYPE html><html lang="en" data-theme="{light|dark}"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{csp}">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="generator" content="miraviz {version}">
<title>{title}</title><style>{themeCss}{baseCss}</style></head><body>
<header class="mv-header"><h1>{title}</h1><p class="mv-ask">{ask}</p><p class="mv-meta">{sources} · {range}</p>[live controls]</header>
<main class="mv-grid" style="--mv-columns:{n}">
  <section class="mv-panel" id="mv-panel-{id}" data-widget="{widget}"><h2>{panel title}</h2>
  <p class="mv-rationale" title="{rationale}">{rationale}</p><div class="mv-body"></div></section>…
</main>
<script>{ECHARTS_BUNDLE_JS — only if at least one panel has widget 'echarts' (D-14)}</script>
<script type="application/json" id="miraviz-data">{PageData}</script>
<script type="application/json" id="miraviz-config">{PageConfig}</script>
<script>{widget scripts: table, flame, waterfall — only those used}</script>
<script>{bootstrap: snapshot or live}</script></body></html>
```

**Responsive grid and axis layout (D-88):** at <= 900 px the grid uses `min(var(--mv-columns),2)` columns, at <= 560 px one. Time x-axes set `splitNumber` (>= 0.5, rounded to 6 decimals; 5 when width or span is invalid) and grid `left`/`right` margins from the panel width via `timeAxisLabelLayout`, plus `axisLabel.hideOverlap`.
- Every text is HTML-escaped (§11). The JSON blocks are canonical JSON in which five characters are replaced by their
  JSON unicode escapes, each written as a backslash followed by `u` and four hex digits: less-than → `u003c`,
  greater-than → `u003e`, ampersand → `u0026`, LINE SEPARATOR (U+2028) → `u2028`, PARAGRAPH SEPARATOR (U+2029) →
  `u2029`.
- **Page meta line (D-29):** `{sources}` joined with `, `, then ` · ` and `{range}` (`header.rangeText`); the separator
  is dropped when either part is empty. No widget `<script>` element is emitted when no widget is used.
- **Input validation:** `renderPage` throws `E_INTERNAL` when `input.mode` differs from `config.mode`, when a live page
  carries non-empty `data.panels`, or when `config.columns` is not an integer in 1..4.
- **Notices (D-28):** the shell renders each panel's `PanelData.notices` in a `.mv-notices` block between the panel
  heading and `.mv-body`, for every widget including echarts. Widgets must not render notices themselves. The live
  shell drops a response when a newer request for the same panel was made, and rejects a payload whose
  `config.id` differs from the requested panel id or whose `data.notices` is not an array (shown as `E_INTERNAL`).
- **Build-time check:** every inlined script (`ECHARTS_BUNDLE_JS`, widget scripts, bootstraps) must not contain
  `</script` or `<!--` (case-insensitive). The html package's build fails otherwise.
- The bootstrap reads both JSON blocks, rebuilds each option (`joinOption`, §6), calls `hydrateOption`, and calls
  `echarts.init` (canvas renderer) per `echarts` panel. It calls `echarts.connect('mv-time')` for every panel with
  `timeAxis: true` (synced cursor and zoom). ECharts syncs dataZoom by percent, which a heatmap's category axis cannot
  honour when panel spans differ, so the bootstrap also mirrors zoom between each heatmap and the other `timeAxis`
  panels as an exact ms window (`xAxis.mvTimes` maps columns to ms; silent `dataZoom` dispatch; a reset is 0..100;
  D-167, D-169). Widget panels are handed to
  `window.miravizWidgets[widget](el, data, config, tokens)` (D-28), where `el` is the panel's `.mv-body`, `data` is the
  full `PanelData` (the widget payload is `data.widget`), `config` is the `PanelConfig`, and `tokens` =
  `PageConfig.tokens` (§6).
- The snapshot bootstrap makes no network requests. The live bootstrap calls only `/api/*` on its own origin (§10).
- **DOM safety (XSS):** widgets, bootstraps and the live page insert data only through `textContent`,
  `createElement`/`setAttribute` (attribute names fixed in code, never `on*`, `href` or `src`), or ECharts options.
  They never use `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write` with any data-derived string. The
  one exception is the ECharts tooltip formatter, which escapes per §5.5. This covers log messages, frame names, span
  attributes, labels, and backend error text (`F_QUERY` messages shown in live error states).
- **Hostile-label fixture:** the golden suite has one fixture per chart and per widget whose labels, series names,
  messages, frames, attributes and error text contain `<img src=x onerror=alert(1)>`, `</script>`, `&amp;`, U+2028
  and `"'`. It covers HTML, SVG (including `SvgRaw` from ECharts SSR) and the live error display. The tests assert
  that no element or attribute is injected and that the text appears literally.

**Required page and widget behaviours** (plan §10.1, §10.4). Each lists the data it needs.

| Where | Behaviour | Needs |
|---|---|---|
| echarts panels | hover tooltip; legend toggle (ECharts legend); time-axis zoom/brush; synced cursor + zoom across `timeAxis` panels | option, `timeAxis` |
| flame widget | click a frame to zoom (it becomes the full width); click the root to reset; search box highlights matching frames (case-insensitive substring) and shows their total share | `FlameWidgetData` |
| waterfall widget | expand/collapse a span's subtree; click a span to show its attrs; critical-path spans highlighted with `color.criticalPath` | `WaterfallData` |
| table widget | virtualized scrolling (rows at `tableRowHeight`); a filter box: case-insensitive substring over all text columns; a level column renders in `levels` colours (notices are rendered by the shell, D-28) | `TableData` |
| every panel | rationale as subtitle (with a `title` tooltip); notices (truncation, "1 of N", render-time reductions, D-188) | `PanelConfig`, `PanelData` |
| live page | time picker (presets plus absolute from/to); after a zoom brush on a time panel, a "query this range" button that sends the brushed range as ISO; refresh; auto-refresh selector (off, 10/30/60/300 s); per-data-entry source dropdown; per-panel loading, error (code + message, as text) and truncated states; "capture again" (pprof-http panels only; file-only panels get no control) instead of the time picker on timeless panels; the time picker, refresh and auto-refresh act only on time-ranged panels; auto-refresh skips in-flight panels, pauses while the tab is hidden and stops on `E_TOKEN`/`E_HOST` (D-84); the truncated state is a "Truncated" badge; "Save snapshot" button | `LiveConfig`, §10 |

### 5.9 `SvgNode`, themes, formatting

```ts
// ---------- @miraviz/core: svg ----------
export type SvgTag =
  | 'svg' | 'g' | 'defs' | 'clipPath' | 'rect' | 'line' | 'path' | 'circle' | 'polyline'
  | 'text' | 'tspan' | 'title' | 'linearGradient' | 'stop';
export interface SvgElement { tag: SvgTag; attrs?: Record<string, string | number>; children?: SvgNode[] }
export interface SvgText { text: string }        // escaped by the serializer
export interface SvgRaw { raw: string }          // ECharts SSR output ONLY (ids rewritten, §5.5); covered by the hostile-label fixture (§5.8)
export type SvgNode = SvgElement | SvgText | SvgRaw;

export declare function serializeSvg(node: SvgNode): string;    // throws on a rule violation
/** Multi-panel grid composition into one SVG (plan §10.2). */
export declare function composeSvg(input: {
  width: number; columns: 1 | 2 | 3 | 4; theme: ThemeTokens;
  header: { title: string; ask: string; meta: string };
  panels: Array<{ title: string; rationale: string; body: SvgNode; height: number }>;
}): SvgNode;
```
Serializer rules:
- Attributes are emitted sorted by name (UTF-16 order). The root `svg` gets
  `xmlns="http://www.w3.org/2000/svg"`, emitted in that sorted order too. No XML declaration, no whitespace or newlines
  between nodes. Empty elements self-close (`<rect …/>`).
- Number attributes use `formatNumber(n, 2)` (§11). String attributes escape `& < > " '`. Text escapes `& < >`.
- Attribute names must match `^[a-zA-Z][a-zA-Z0-9:-]*$`. Throw on any `on*` attribute, `href`/`xlink:href`, `style`
  containing `url(`, or a tag outside `SvgTag`.
- `SvgRaw` is emitted verbatim. Only the pipeline may create it, wrapping `renderOptionSvg` output in
  `<g transform="translate(x,y)">`.
- Composition: header band 72 px, gap `theme.space.gap`. Panel cell width = `(width − (columns+1)·gap)/columns`.
  Rows are as tall as their tallest panel.
- **Id namespacing in `composeSvg`:** flame, waterfall and table renderers may emit `id`s (e.g. on `clipPath`)
  without a prefix. `composeSvg` walks every panel body's `SvgElement` nodes (`panelIndex` = the index in
  `input.panels`, the same index the pipeline passes to `renderOptionSvg`) and rewrites each `id="X"` to
  `p<panelIndex>-e<n>` (n counts first occurrences in document order from 0), and every reference in an attribute
  value (`url(#X)`) to match. `SvgRaw` nodes are left alone: `renderOptionSvg` already namespaced them as
  `p<panelIndex>-<n>` (§5.5), and the `e` keeps the two sets apart. Renderers therefore need not make ids unique across
  panels, only within their own body.

```ts
// ---------- @miraviz/themes ----------
export type ThemeName = 'light' | 'dark';
export type NormalizedLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'unknown';   // re-exported by core
export interface ThemeTokens {
  name: ThemeName;
  color: {
    background: string; surface: string; text: string; textMuted: string; border: string;
    grid: string; axis: string; tooltipBg: string; tooltipText: string; accent: string;
    error: string; warning: string; ok: string; criticalPath: string;
  };
  palette: string[];                 // categorical, exactly 10
  sequential: string[];              // heatmap ramp, exactly 9
  diverging: { negative: string; neutral: string; positive: string };   // flame diff (negative = improved)
  flame: string[];                   // flame palette, exactly 8
  levels: Record<NormalizedLevel, string>;
  font: { sans: string; mono: string; sizeBase: number; sizeSmall: number; sizeTitle: number };   // sans "Inter, …", mono "JetBrains Mono, …"
  space: { gap: number; panelPadding: number };
  size: {
    pageWidth: number;               // 1200 (SVG/PNG width)
    panelHeight: number;             // 320 (ECharts charts)
    statHeight: number;              // 140
    tableRowHeight: number;          // 22
    flameRowHeight: number;          // 18
    waterfallRowHeight: number;      // 20
  };
  radius: number;
}
export declare const themes: Readonly<Record<ThemeName, ThemeTokens>>;   // from packages/themes/{light,dark}.json
export declare function getTheme(name: ThemeName): ThemeTokens;
/** `:root{--mv-<group>-<key>:<value>;…}` with groups/keys in sorted order; arrays as --mv-palette-0…9. */
export declare function themeCss(t: ThemeTokens): string;
```
Colours are lowercase `#rrggbb`. Sizes are px numbers. Both themes have identical key sets.

```ts
// ---------- @miraviz/core: format (browser-safe) ----------
export declare function formatValue(v: number | null, unit?: string): string;
export declare function formatTime(tsMs: number, precision: 'ms' | 's' | 'min' | 'day'): string;   // UTC, §11
```
`formatValue`: null → `–`. `seconds`/`milliseconds`/`microseconds`/`nanoseconds` auto-scale to `ns µs ms s min h`.
`bytes` uses IEC (`B KiB MiB GiB TiB`, ×1024). `bytes/s` and `bits/s` scale the same way with a `/s` suffix (bits
use SI ×1000). `percent` → `x%`. `ratio` → `x×100%`. `count`, none or unknown units use SI suffixes `k M G T`, with an
unknown unit appended after a space. Values print with 3 significant digits, trailing zeros trimmed.

### 5.10 Render pipeline (`@miraviz/core`, stages injected)

```ts
/** Typed only with core function-type aliases (§1.3); core imports no stage package. */
export interface PipelineDeps {
  version: string;
  cwd: string;
  clock: { nowMs(): number };                          // used ONLY by fetch and live; render/validate never call it
  loadSources(): SourcesConfig | null;                  // null if the file is absent
  connectors(config: SourcesConfig): ConnectorRuntime;  // cli passes createConnectorRuntime with loadEnv(cwd)
  adapters: { parseFile: ParseFileFn };
  snapshots: { path: SnapshotPathFn; read: ReadSnapshotFn; write: WriteSnapshotFn };
  transform: { apply: ApplyTransformsFn; shapeOf: ShapeOfFn; downsample: DownsampleFn };
  profile: { summarize: SummarizeFn };
  echarts: { buildOption: BuildOptionFn; renderSvg: RenderOptionSvgFn };
  flame: { build: BuildFlameTreeFn; widgetData: FlameWidgetDataFn; svg: RenderFlameSvgFn };
  trace: { waterfall: BuildWaterfallFn; waterfallSvg: RenderWaterfallSvgFn;
           list: TraceListFn; listTable: TraceListTableFn; listScatter: TraceListScatterOptionFn };
  html: { renderPage: RenderPageFn; tableSvg: RenderTableSvgFn; logTable: LogTableDataFn };
  raster: { rasterize: RasterizeFn };
  themes: Readonly<Record<ThemeName, ThemeTokens>>;
}

export interface FetchOptions { dataIds?: string[]; from?: string; to?: string; sourceOverrides?: Record<string, string> }
export interface FetchEntryResult {
  dataId: string; source: string; connector: ConnectorType; ok: boolean;
  file?: string;                                         // snapshot written (relative path)
  kind?: Kind; count?: number;                           // series / entries / spans / samples
  truncation?: Truncation;
  error?: Diagnostic;                                    // F_* or E_SOURCE_TYPE…
}
export interface FetchResult { entries: FetchEntryResult[]; diagnostics: Diagnostic[] }   // diagnostics incl. W_SNAPSHOTS_NOT_IGNORED

export interface RenderOptions { formats: Array<'html' | 'svg' | 'png'>; theme?: ThemeName; outDir?: string }
export interface RenderResult {
  outputs: Array<{ format: 'html' | 'svg' | 'png'; file: string; bytes: number }>;
  diagnostics: Diagnostic[];                             // warnings only (errors abort with MiravizError)
}
export interface InitResult { file: string; from?: { file: string } | { source: string } }

export interface Pipeline {
  profile(path: string): Promise<ShapeSummary>;
  validate(specPath: string): Promise<ValidateResult>;
  fetch(specPath: string, opts: FetchOptions): Promise<FetchResult>;
  render(specPath: string, opts: RenderOptions): Promise<RenderResult>;
  init(specPath: string, from?: string): Promise<InitResult>;           // owned by task X1
  live(specPath: string): Promise<LiveSession>;
}
export declare function createPipeline(deps: PipelineDeps): Pipeline;   // skeleton by A5 (§1.4)

export interface PanelRequest { from?: string; to?: string; source?: Record<string, string> }   // §10.2
export interface LiveSession {
  readonly spec: Spec;
  readonly sources: SourcesConfig;
  liveHtml(): string;                                    // renderPage({ mode: 'live', … })
  panel(panelId: string, req: PanelRequest, signal: AbortSignal): Promise<PanelPayload>;   // throws FetchError / MiravizError
  saveSnapshot(req: PanelRequest, signal: AbortSignal): Promise<{ files: string[] }>;
}
```

Pipeline behaviour:
- **Paths:** spec and data paths resolve under cwd (`E_PATH`). Data `file` is relative to the spec's directory.
  `specName` = spec basename without `.miraviz.json`, or else without `.json`. **Write targets** (the snapshot
  directory, a temp file, an output file without `--out`) are checked after `realpath` of their nearest existing
  ancestor. One that resolves outside cwd (e.g. a `.miraviz` symlink) → `E_PATH`, and nothing is written.
- **render:** runs validate (all phases) first. Any error → `MiravizError` and no output. Then for each panel: load →
  transforms → downsample → build the payload (§6). It never resolves `now`, never calls connectors and never touches
  the network. Outputs go to `outDir ?? dirname(spec)` as `<specName>.html|.svg|.png`, overwriting.
  Default `formats` = `['html']` (D-03). `validate` and `render` share one entry loader (D-65); `render` uses the data
  and transform outcomes `validate` produced. `--out` may be anywhere and is created if missing; without it every
  target must resolve under cwd (D-62). All outputs are written as exclusive temp files, then renamed together; a
  failure removes the temps and writes nothing (D-63). `RenderResult.diagnostics` = validate's warnings plus panel
  `W_TRUNCATED` warnings, one per dataId, sorted (D-64). Widget heights, notices and the flame row cap: D-61.
- Output cap: each output file ≤ 25 MiB, else `E_OUTPUT_TOO_LARGE` and nothing is written.
- **fetch:** validates the parse, schema and reference phases first. Then fetches every selected source entry
  (default: all) with `range` resolved once from `--from/--to` or `spec.time` (pprof-http: `null`). `--data <id>`
  naming a file entry → `E_USAGE`. Each snapshot is written to `snapshotPath` (temp file + rename). Entries fail
  independently: a failure leaves no new snapshot for that entry and keeps any old one. `--from` and `--to` together
  satisfy the `time` requirement (D-37; `E_TIME` only if neither spec nor flags give a range). `W_SNAPSHOTS_NOT_IGNORED`
  only when ≥ 1 snapshot was written (D-36) and `<cwd>/.gitignore` (a regular file, ≤ 1 MiB read) has no line equal to
  `.miraviz`, `.miraviz/`, `/.miraviz` or `/.miraviz/`. Concurrency is capped per source by the connector runtime.
- **Live panel:** resolves the range from the request (default `spec.time`), checks overrides (§10.2), then fetches
  through connectors (file entries are read from the file), transforms, downsamples and builds the `PanelPayload`.
  Semantic rules are not re-run. Each panel's `TransformContext.range` is the resolved request range.
- **saveSnapshot** (all or nothing): (1) re-fetch every source entry with the request's range and overrides, into
  memory; (2) validate and render the static HTML in memory from those datasets; (3) only if every step succeeded,
  write each snapshot and `<specName>.html` to temp files in their target directories, then rename all of them. Any
  failure writes nothing and returns the error. This deliberately overwrites the snapshots from `fetch` and the
  HTML from `render` (same paths); the page says so on the button's tooltip. Temp files are exclusive and uniquely
  named; the saved `<specName>.html` has mode 0600 like snapshots (D-68); a symlink at a target is refused
  (`E_PATH`); an already aborted `signal` (also for a queued save) fails before anything is fetched or written.
- **init** (task X1): refuses to overwrite (`E_FILE_EXISTS`). `from` names an existing file → a `FileEntry` plus one panel picked
  from its summary: counter → `rate` + `line`; histogram → `histogram_quantile` 0.95 + `line`; gauge/unknown →
  `line`; log → `group_by_level` + `bar`; trace → `trace-list` + `scatter`; profile → `flame` + `flamegraph`.
  Otherwise, if it names a configured source → a `SourceEntry` whose query has the shape's required keys set to
  `""` / `0`, which Claude must fill (the starter is intentionally invalid). Otherwise `E_FILE_NOT_FOUND`. Without
  `from`: a skeleton with one file entry `"data.json"` and one `trend`/`line` panel. Title, ask and rationale get
  fixed placeholder sentences; `time` = `now-1h`..`now` when the source needs it. Offline (D-95): a source only supplies
  its connector type; per type: prometheus `trend`/`line`; loki, victorialogs, elasticsearch `log-volume`/`bar` +
  `group_by_level`; jaeger, tempo, zipkin `trace-list`/`scatter`; pyroscope, pprof-http `flame`/`flamegraph`. `from` is
  tried as a data file first, then as a source name. Parent directories of the spec are created.

### 5.11 Live server entry (`@miraviz/server`)

```ts
export interface LiveServerOptions {
  session: LiveSession;
  port?: number;                    // default 0 (random)
  maxResponseBytes?: number;        // default 33554432 (32 MiB)
  log?: (line: string) => void;     // default stderr; method, path, status, ms only; cli passes a no-op under --json
}
export interface LiveServer { url: string; port: number; close(): Promise<void> }   // url includes ?token=
export declare function startLiveServer(opts: LiveServerOptions): Promise<LiveServer>;   // binds 127.0.0.1 only (D-06)
```

### 5.12 Raster (`@miraviz/raster`)

```ts
export declare function rasterize(svg: string, opts?: { scale?: number /* default 2 */ }): Promise<Uint8Array>;   // PNG bytes
```
Uses `@resvg/resvg-wasm` with bundled Inter (Regular, Bold) and JetBrains Mono (Regular). System fonts are off, so
output is deterministic. CJK glyphs render as boxes (D-04).
Pixel cap (D-81, D-150): the output must be ≤ 16 384 px per side and ≤ 64 Mpx, measured on the ceiled pixmap
`ceil(w·z) × ceil(h·z)` (resvg rounds; the ceiling bounds it). `scale` is an upper bound: when that exceeds the cap the
zoom is lowered to `min(scale, 16 383 / max(w, h), sqrt((64 Mpx − 1) / (w·h)))` floored to 4 decimals, then by 0.0001
until the ceiled pixmap fits (deterministic), so a tall waterfall still renders. Only an SVG that exceeds the cap at scale 1 is
refused: `rasterize` rejects with an `Error` whose `code` is `"E_OUTPUT_TOO_LARGE"` and the render stage reports that
diagnostic. Every other failure is an `Error` with a fixed message (`raster: cannot initialise resvg`,
`raster: cannot render the SVG`, `raster: scale must be in (0, 8]`) that surfaces as `E_INTERNAL`. Only `data:image/`
`<image>` / `<feImage>` elements (any namespace prefix) whose every `href` / `*:href` attribute is a `data:image/` URI are
rendered; others are removed. A `<style>` block (unterminated: to the end of input) containing `url(`, `@import`, `&#`
or a backslash is refused with `raster: cannot render the SVG` (D-151). No italic or mono-bold faces are bundled (nearest face is used,
D-82). Assets (wasm, fonts, OFL texts) live in `plugin/bin/assets/` next to the bundle.

---

## 6. Panel payload format (snapshot HTML and live API)

One per-panel shape, `PanelPayload = { config, data }`, is used everywhere:
- **Snapshot HTML:** `miraviz-config` holds a `PageConfig` whose `panels[i]` are the payloads' `config`.
  `miraviz-data` holds a `PageData` whose `panels[id]` are the payloads' `data`.
- **Live API:** `POST /api/panels/:id/data` returns one `PanelPayload` (§10). The live page starts with `PageConfig`
  (same as snapshot, plus `live`) and an empty `PageData`.

```ts
// @miraviz/core: payload
export type WidgetType = 'echarts' | 'flame' | 'waterfall' | 'table';

export interface PageConfig {
  v: 1;
  mode: 'snapshot' | 'live';
  version: string;                         // miraviz version
  title: string; ask: string;
  theme: ThemeName;
  tokens: ThemeTokens;                     // the resolved theme; widgets read colours and sizes from here
  columns: 1 | 2 | 3 | 4;
  header: {
    sources: string[];                     // per data entry: "<file basename>" or "<source> (<connector>)"; spec data order
    range: { from: string; to: string } | null;   // ISO (§11): union of the loaded ranges (provenance ranges, else data extent)
    rangeText: string;                     // display: formatTime(fromMs,'s') + " – " + formatTime(toMs,'s') + " UTC"; "" if range is null
  };
  panels: PanelConfig[];                   // spec order
  live?: LiveConfig;                       // live mode only
}
export interface PanelConfig {
  id: string; title: string; rationale: string;
  intent: Intent; chart: Chart;
  widget: WidgetType;                      // chart → widget table below
  timeAxis: boolean;                       // joins the 'mv-time' sync group
  height: number;                          // px, from theme sizes (flame/waterfall: computed)
  dataIds: string[];
  option?: EChartsOptionJson;              // widget 'echarts' only; series[i].data removed (splitOption)
}
export interface PageData { v: 1; panels: Record<string, PanelData> }
export interface PanelData {
  truncation: Truncation;                  // union over the panel's inputs
  range: { fromMs: number; toMs: number } | null;
  notices: string[];                       // plain text shown on the panel, e.g. "showing 10,000 of 100,000 lines", "trace 1 of 7"; also render-time reductions (heatmap averaging, count_over_time fill, D-188); order: truncation, transform, chart; deduped
  warnings: Diagnostic[];                  // W_TRUNCATED and other W_* for this panel
  seriesData?: JsonValue[][];              // widget 'echarts': seriesData[i] === original option.series[i].data
  widget?: FlameWidgetData | WaterfallData | TableData;   // the other widgets
}
export interface PanelPayload { config: PanelConfig; data: PanelData }

export declare function splitOption(o: EChartsOptionJson): { option: EChartsOptionJson; seriesData: JsonValue[][] };
export declare function joinOption(o: EChartsOptionJson, seriesData: JsonValue[][]): EChartsOptionJson;   // browser-safe

// ---------- widget data ----------
export interface FlameWidgetData {
  unit: ProfileUnit; diff: boolean;
  totals: { value: number; baseline?: number };
  names: string[];                         // unique frame names, sorted
  /** Pre-order DFS, children by name. Non-diff: [nameIdx, depth, total, self].
   *  Diff: [nameIdx, depth, total, self, baselineTotal, baselineSelf]. Root ("all") is depth 0. */
  nodes: number[][];
  omitted?: number;                        // frames dropped by the depth/frame caps (D-72); absent when 0
  baselineOnly?: number;                   // diff: frames only in the baseline, not drawn (D-72); absent when 0
}
export interface WaterfallSpan {
  id: string;                              // spanId
  parent: number;                          // index into spans, −1 for the root
  depth: number;
  name: string;
  service: number;                         // index into services
  startUs: number;                         // offset from trace start, µs, 3 decimals
  durationUs: number;                      // 3 decimals
  status: SpanStatus;                      // `ok` is shown as `unset`: legacy Jaeger JSON cannot express it (D-114)
  critical: boolean;
  attrs: Array<[string, string]>;          // ≤ 32, keys sorted, values stringified and cut to 256 UTF-16 units including a trailing `…` (D-188)
}
export interface WaterfallData {
  traceId: string;
  start: string;                           // ISO (§11)
  durationUs: number;
  traceCount: number;                      // traces in the data; the waterfall shows one (§3.6)
  services: string[];                      // sorted
  spans: WaterfallSpan[];                  // pre-order (§5.7)
}
export interface TableColumn {
  key: string; label: string; type: 'time' | 'text' | 'number' | 'level' | 'duration';
  dict?: string[];                         // if present, the column's cells are integer indexes into dict (sorted, unique values)
}
export interface TableData {
  columns: TableColumn[];
  rows: Array<Array<string | number | null>>;   // time = tsMs, duration = ms, dict columns = index
  totalRows: number;                       // rows before the cap
  truncated: boolean;                      // rows.length < totalRows
}

// ---------- live only ----------
export interface LiveConfig {
  apiBase: '/api';
  initialRange: { from: string; to: string } | null;     // spec.time TimeExprs
  timePresets: string[];                   // ['now-5m','now-15m','now-1h','now-6h','now-24h','now-7d']
  refreshIntervalsSec: number[];           // [10, 30, 60, 300]; auto-refresh is off by default, minimum 10 s
  entries: Record<string, {
    type: ConnectorType | 'file';
    source?: string;                       // current source name
    options: string[];                     // configured sources of the same type, sorted (names only)
    timeless: boolean;                     // pprof-http or file
  }>;
  /** timeless = every data entry of the panel is a file or pprof-http entry. Timeless panels with at least one
   *  pprof-http entry show "capture again" instead of the time picker; file-only panels show neither. */
  panels: Record<string, { timeless: boolean }>;
}
```

Chart → widget: `table` → `table`, `waterfall` → `waterfall`, `flamegraph` → `flame`, everything else → `echarts`. The
trace-list `scatter` uses `traceListScatterOption`. `timeAxis` is true for the time-axis charts of §3.7, the `heatmap`
(D-167) and the trace `scatter`.

Table columns:
- log (`logTableData`): `ts` time; `level` level (normalized, `dict` column); `message` text; `labels` text
  (`k=v` pairs, sorted, space-separated, `dict` column, so each distinct label set is stored once).
  - Snapshot: ≤ `SNAPSHOT_LOG_TABLE_MAX_ROWS` (10 000) newest rows, messages cut to `SNAPSHOT_LOG_MESSAGE_MAX` (500)
    chars, ending in `…` within the cap (D-11, D-188). LG5 asserts that the 100k-line fixture renders to HTML < 3 MB, with the volume computed over all
    lines and the table capped at 10k.
  - Live: messages cut to 2000 chars (ending in `…` within the cap, D-188), rows added newest first while the canonical JSON of the `TableData` stays
    ≤ `LIVE_LOG_TABLE_MAX_BYTES` (16 MiB), so a response stays under the 32 MiB cap.
  - When capped, the notice is `showing <rows> of <total> lines` (numbers with `,` thousands separators), plus ` (fetch hit a limit)`
    when the LogData itself was truncated; text from core `logTableNotice` only (D-76). Snapshot rows: newest 10 000 and ≤ 2.5 MB (D-75).
- trace (`traceListTable`): `start` time, `traceId` text, `service` text, `root` text, `duration` duration, `spans`
  number, `errors` number.

---

## 7. Snapshot file format (`.miraviz/snapshots/*.json`)

```ts
// @miraviz/snapshot
export interface SerializedSpan extends Omit<Span, 'startNs' | 'endNs'> { startNs: string; endNs: string }   // decimal integer strings
export type SnapshotFormatVersion = 1 | 2;
/** Version-2 profile data (D-184): each distinct frame name and each distinct stack once. */
export interface SerializedProfileData {
  kind: 'profile';
  names: string[];                                        // first-seen order while walking `stacks`
  stacks: number[][];                                     // first-seen order while walking `samples`; indexes into `names`, root first
  samples: Array<{ stack: number; value: number }>;       // one per in-memory sample; index into `stacks`; values never merged
  unit: ProfileUnit;
  truncation: Truncation;
}
export type SerializedDataset =
  | MetricData | LogData | ProfileData          // ProfileData: the version-1 shape, still read as before
  | SerializedProfileData
  | { kind: 'trace'; spans: SerializedSpan[]; truncation: Truncation };

export interface SnapshotFile {
  miravizSnapshot: SnapshotFormatVersion;  // format version; the detection key (plan §5.2); 2 iff data is SerializedProfileData (D-184)
  miravizVersion: string;                  // CLI version that wrote it
  spec: { file: string; dataId: string };  // spec path relative to cwd (POSIX), data entry id
  provenance: SourceProvenance;            // §2: source, connector, flavor, query, range, fetchedAt, format
  data: SerializedDataset;
}

export declare function snapshotPath(cwd: string, specPath: string, dataId: string): string;
//   → <cwd>/.miraviz/snapshots/<spec path relative to cwd, POSIX, minus a trailing ".miraviz.json" only>/<dataId>.json
//   e.g. a/x.miraviz.json → .miraviz/snapshots/a/x/latency.json; a/x.json → .miraviz/snapshots/a/x.json/latency.json
//   (other extensions are kept, so a/x.json and a/x.miraviz.json never share a directory; b/x.miraviz.json never collides)
export declare function serializeDataset(d: Dataset): SerializedDataset;       // profiles are written indexed (SerializedProfileData), D-184
export declare function deserializeDataset(d: SerializedDataset): Dataset;     // expands SerializedProfileData; samples sharing a stack index share one array
export declare function snapshotFormatOf(d: SerializedDataset): SnapshotFormatVersion;   // 2 for SerializedProfileData, else 1
/** E_FILE_NOT_FOUND, E_FILE_TOO_LARGE (MAX_FILE_BYTES), E_PARSE: bad JSON, duplicate keys, miravizSnapshot not 1 or 2, version 2 with non-profile data, or a
 *  structural mismatch with SnapshotFile (checked field by field: types, enums, required keys; label/attr records
 *  built with nullProtoRecord). */
export declare function readSnapshot(path: string, cwd: string): Promise<SnapshotFile>;   // realpath under cwd else E_PATH (ELOOP too); regular files only (D-32)
export declare function writeSnapshot(path: string, s: SnapshotFile, cwd: string): Promise<void>;   // canonical JSON size counted first, without building it: over MAX_FILE_BYTES → E_FILE_TOO_LARGE before mkdir (D-131); mkdir -p; temp file (mode 0600, fsync) + rename; canonical JSON (§11); realpath under cwd (§5.10); mkdir/open/rename failures (ENOSPC, EACCES, EISDIR, ENOTDIR…) → E_PATH (D-32, D-34)
// Validation also checks: provenance.query via checkQueryShape(connector, query) and ≤ 64 KiB canonical JSON; range ints with
// fromMs < toMs and |ms| ≤ MAX_MS; metric/log timestamps ints ≤ MAX_MS; connector and format consistent with data.kind (loki and victorialogs: log or metric, D-86; every other connector exactly one kind);
// A file entry whose snapshot fails with E_PARSE at `/miravizSnapshot` gets the same suggestion as readSnapshot
// (SNAPSHOT_VERSION_SUGGESTION: "upgrade miraviz, or re-fetch the snapshot with this version", D-189), only when `miravizSnapshot` is an integer above 2; other errors there (wrong type, 0, 2 on non-profile data) keep "check the export; re-export from the source".
// truncation.hits[].max an integer ≥ 1, meta.step > 0, span endNs ≥ startNs, profile sample value ≥ 0 (D-145).
// A snapshot read as a FILE data entry (parseFile / parseStream "miraviz-snapshot") is capped like every adapter: ParseOptions.limits
// (series, latest points, newest log lines, traces, spans per trace) and the profile bounds (root-most MAX_STACK_DEPTH frames, the
// MAX_TOTAL_FRAMES budget, 1024-code-point frame names), each before the allocation it limits, flagged in truncation (D-145).
// parseSnapshotBytes(bytes, bounds?: SnapshotBounds) takes them from @miraviz/adapters; readSnapshot (source entries) passes none.
// serializeDataset lives in @miraviz/core (D-35).
```
- **Profile snapshots (version 2, D-184).** Only profile snapshots carry `miravizSnapshot: 2`; every other kind stays 1,
  byte-identical. Readers accept 1 (any kind; the old profile shape is read as before) and 2 (profile only); any other
  version is `E_PARSE` "unsupported snapshot format version (expected 1 or 2)". `names` are in first-seen order while
  walking `stacks`; `stacks` are in first-seen order while walking `samples`, frames root first; every index is an
  integer, in range and in first-seen order, every entry is used and no name or stack repeats, so the encoding is canonical up to JSON number spelling (`-0` is rejected; `1.0` and `1e0` read as `1`). Hard bounds on every
  read path (source and file entries), each checked before the allocation or walk it limits, each `E_PARSE` with a
  pointer: `names` ≤ MAX_TOTAL_FRAMES entries of ≤ 2·MAX_FRAME_NAME+1 UTF-16 units; `stacks` ≤ MAX_TOTAL_FRAMES /
  SAMPLE_FRAME_COST (250 000) entries of ≤ MAX_STACK_DEPTH indexes with Σ(length + SAMPLE_FRAME_COST) ≤ MAX_TOTAL_FRAMES;
  `samples` ≤ 250 000 entries with Σ over samples of (its stack's length + SAMPLE_FRAME_COST) ≤ MAX_TOTAL_FRAMES (the
  expansion bound). File entries also apply `cutFrameName` to `names` (flagged `maxFrameNameLength`); depth and budget
  overruns are `E_PARSE`, not the D-145 cut, because fetch never writes them. Older builds reject version 2 with their
  existing `E_PARSE`.
- Snapshots never contain secrets: `provenance` has the source **name** only, never the URL, headers or env values.
- A snapshot is found by path (spec path + data id). Its `spec.file` and `spec.dataId` must match the spec being
  validated or rendered, else `E_NO_SNAPSHOT` "snapshot was fetched for a different spec or entry" (D-65). Only a missing file (ENOENT) counts as not fetched; other read failures are `E_PATH`. `render` and `validate` use the
  snapshot for every source entry. `profile <snapshot>` reports `SummarySource` with the provenance.

---

## 8. Error code registry

`@miraviz/core` exports:

```ts
export type ErrorCode =
  // plan §9
  | 'E_COUNTER_NO_RATE' | 'E_HIST_RAW_BUCKETS' | 'E_TOO_MANY_SERIES' | 'E_INTENT_CHART_MISMATCH'
  | 'E_SIGNAL_CHART_MISMATCH' | 'E_UNKNOWN_LABEL' | 'E_UNIT_MIX' | 'E_SOURCE_UNKNOWN' | 'E_QUERY_SHAPE' | 'E_NO_SNAPSHOT'
  // added by A2 (see "Choices")
  | 'E_SPEC_PARSE' | 'E_SCHEMA' | 'E_UNKNOWN_FIELD' | 'E_DUPLICATE_ID' | 'E_UNKNOWN_DATA_REF' | 'E_TIME'
  | 'E_TRANSFORM_KIND' | 'E_SOURCE_TYPE'
  | 'E_USAGE' | 'E_PATH' | 'E_FILE_NOT_FOUND' | 'E_FILE_EXISTS' | 'E_FILE_TOO_LARGE' | 'E_FORMAT_UNKNOWN'
  | 'E_PARSE' | 'E_SOURCES_CONFIG' | 'E_OUTPUT_TOO_LARGE' | 'E_INTERNAL';
export type WarningCode =
  | 'W_LOG_SCALE' | 'W_GAPS' | 'W_STACKED_GAUGE' | 'W_TRUNCATED' | 'W_STALE_SNAPSHOT'   // plan §9
  | 'W_SNAPSHOTS_NOT_IGNORED';                                                         // added
export type ServerErrorCode = 'E_TOKEN' | 'E_HOST' | 'E_REQUEST' | 'E_NOT_FOUND';      // live API only (§10)

export interface CodeInfo {
  code: DiagnosticCode;
  severity: Severity;
  exit: 0 | 1 | 2 | 3 | 4 | null;          // null: HTTP-only codes
  http: number | null;                     // live API status: null for W_*; 422 for every E_* without its own status;
                                           // E_REQUEST: 400, and the emitter (server check, §10.2) picks 405 / 413 / 415
  message: string;                         // template; {placeholders} filled by the emitter
  suggestion?: string;                     // template
}
export declare const ERROR_CODES: Readonly<Record<DiagnosticCode, CodeInfo>>;
export declare function exitCodeFor(diagnostics: Diagnostic[]): 0 | 1 | 2 | 3 | 4;
```

**Exit codes (plan §11):** 0 ok (warnings allowed), 1 validation error, 2 input error, 3 internal, 4 backend error.
When several apply: **3 > 2 > 4 > 1 > 0**. Errors from a backend response never surface as exit 2: connectors wrap
adapter `E_PARSE` → `F_QUERY` and oversize → `F_LIMIT` (§5.2).

**HTTP status in the live API:** the HTTP column below. Warnings (`W_*`) have `http: null`: they never set a status.
For an error, an `–` there means **422** (e.g. `E_PARSE` from a file
entry, `E_TRANSFORM_KIND`, `E_UNKNOWN_LABEL`, `E_SIGNAL_CHART_MISMATCH`, `E_FILE_NOT_FOUND`, `E_OUTPUT_TOO_LARGE`
during "Save snapshot").

| Code | Sev | Exit | HTTP | Message template | Suggestion template |
|---|---|---|---|---|---|
| `E_SPEC_PARSE` | error | 1 | – | `spec is not valid JSON: {detail} at {line}:{col}` / `duplicate key "{key}" at {line}:{col}` | `fix the JSON syntax` / `remove one of the duplicate keys` |
| `E_SCHEMA` | error | 1 | – | `{pointer}: {detail}` (e.g. `must be ≤ 200 chars`, `must be one of …`) | did-you-mean over the enum, or the allowed range |
| `E_UNKNOWN_FIELD` | error | 1 | – | `unknown field "{name}"` | `did you mean "{x}"?` or `allowed: {fields}` |
| `E_DUPLICATE_ID` | error | 1 | – | `panel id "{id}" is used more than once` | `use a unique kebab-case id` |
| `E_UNKNOWN_DATA_REF` | error | 1 | – | `data entry "{id}" does not exist` | `did you mean "{x}"?` / `defined: {ids}` |
| `E_TIME` | error | 1 | – | `time is required: data entry "{id}" uses a time-ranged source` / `time range is empty: from ≥ to` | `add "time": {"from": "now-1h", "to": "now"}` / `swap from and to` |
| `E_TRANSFORM_KIND` | error | 1 | – | `{op} does not apply to {kind} data` | `{op} accepts {kinds}` |
| `E_SOURCE_TYPE` | error | 1 | 400 | `source "{name}" is {type}, but data entry "{id}" was written for {specType}` | `pick a source of type {specType}: {names}` |
| `E_COUNTER_NO_RATE` | error | 1 | – | `"{id}" is a counter plotted raw` | `add rate in the query (rate(x[5m])) or {"op": "rate"} as the first transform; if it is not a counter, set "metricType": "gauge" on the data entry` |
| `E_HIST_RAW_BUCKETS` | error | 1 | – | `histogram buckets plotted directly on {chart}` | `add {"op": "histogram_quantile", "q": 0.95} or use intent distribution with chart heatmap` |
| `E_TOO_MANY_SERIES` | error | 1 | – | `{n} series on {chart} (max 20)` | `add {"op": "topk", "k": 10, "by": "max"} or {"op": "sum", "by": [...]}` |
| `E_INTENT_CHART_MISMATCH` | error | 1 | – | `chart "{chart}" is not allowed for intent "{intent}"` | `use one of: {charts}` |
| `E_SIGNAL_CHART_MISMATCH` | error | 1 | – | `chart "{chart}" cannot show {kind} data`; mixed kinds: `chart "{chart}" cannot mix {a} and {b} data` (D-49) | `for {kind} use: {charts}` (plus `add bucketize` / `add diff` / `add group_by_level` where §3.6 says) |
| `E_UNKNOWN_LABEL` | error | 1 | – | `label "{label}" is not in the data at this step` | `did you mean "{x}"?` / `labels: {labels}` |
| `E_UNIT_MIX` | error | 1 | – | `units {u1} and {u2} share one axis` | `use chart line-dual-axis or split into two panels` |
| `E_SOURCE_UNKNOWN` | error | 1 | 400 | `source "{name}" is not in miraviz.sources.json` | `did you mean "{x}"?` / `run miraviz sources list` |
| `E_QUERY_SHAPE` | error | 1 | – | `query for {type}: {issue}` | `expected {shape}` |
| `E_NO_SNAPSHOT` | error | 1 | – | `data entry "{id}" has not been fetched` | `run miraviz fetch {spec} --data {id}` |
| `E_USAGE` | error | 2 | – | `{detail}` (unknown command/flag, missing argument, bad flag value, port in use) | `run miraviz {command} --help` |
| `E_PATH` | error | 2 | – | `path "{path}" is outside the working directory` | `move the file under {cwd} or use --out for outputs` |
| `E_FILE_NOT_FOUND` | error | 2 | – | `file "{path}" not found` | did-you-mean over sibling names |
| `E_FILE_EXISTS` | error | 2 | – | `"{path}" already exists` | `choose another name or delete it first` |
| `E_FILE_TOO_LARGE` | error | 2 | – | `"{path}" is {size}; the limit is {max}` | `export a shorter range or aggregate before exporting` |
| `E_FORMAT_UNKNOWN` | error | 2 | – | `cannot detect the format of "{path}"` | `supported: {formats}` |
| `E_PARSE` | error | 2 | – | `"{path}" is not valid {format}: {detail}` | `check the export; re-export from the source` |
| `E_SOURCES_CONFIG` | error | 2 | – | `miraviz.sources.json: {detail}` | did-you-mean / `see the sources reference` |
| `E_OUTPUT_TOO_LARGE` | error | 2 | – | `{format} output would be {size}; the limit is 25 MiB` | `reduce series (topk), range (window) or log lines` |
| `E_INTERNAL` | error | 3 | 500 | `internal error: {detail}` (also `not implemented` from pipeline stubs, §1.4) | `please report this with the spec` |
| `F_AUTH` | error | 4 | 502 | `{source}: authentication failed ({status})` / `env var {NAME} is not set` | `check auth in miraviz.sources.json and the env var in .env.local` |
| `F_TIMEOUT` | error | 4 | 504 | `{source}: no response within {ms} ms` | `narrow the time range or raise limits.timeoutMs` |
| `F_QUERY` | error | 4 | 502 | `{source}: query failed: {backend message}` | `fix the query (see the query guide for {type})` |
| `F_UNREACHABLE` | error | 4 | 502 | `{source}: cannot reach {host}: {reason}` | `check the url and that the backend is running; miraviz sources test {source}` |
| `F_LIMIT` | error | 4 | 502 | `{source}: response exceeds {limit}` | `aggregate in the query (sum by, rate), narrow the range, or pin a larger step` |
| `W_LOG_SCALE` | warning | 0 | – | `values span {x} orders of magnitude` | `set encoding.<axis>.scale to "log"` (`<axis>` = the axis that warns: `y`, `y2` or `x`, D-189) |
| `W_GAPS` | warning | 0 | – | `{p}% of points are missing` | `check scrape gaps, or resample to a coarser step` |
| `W_STACKED_GAUGE` | warning | 0 | – | `stacking gauge values that may not add up` | `use line/area, or stack rates and counts only` |
| `W_TRUNCATED` | warning | 0 | – | `data was truncated at {limit}={max}` | `aggregate in the query or narrow the range`; for `spansWithoutTimestamp` (D-189): `skipped {max} span(s) without a timestamp` and `the source emitted spans without a timestamp; they were skipped` |
| `W_STALE_SNAPSHOT` | warning | 0 | – | `snapshot for "{id}" was fetched with a different {query\|source}` | `run miraviz fetch {spec} --data {id}` |
| `W_SNAPSHOTS_NOT_IGNORED` | warning | 0 | – | `.miraviz/ is not in .gitignore; snapshots may contain sensitive data` | `add ".miraviz/" to .gitignore` |
| `E_TOKEN` | error | – | 401 | `missing or invalid session token` | – |
| `E_HOST` | error | – | 403 | `host or origin not allowed` | – |
| `E_REQUEST` | error | – | 400 (emitter picks 405 / 413 / 415, §10.2) | `{detail}` (unknown field, bad value, method, size, content type) | – |
| `E_NOT_FOUND` | error | – | 404 | `not found` | – |

Every code in this table gets a failing-fixture test (CLAUDE.md), except `E_INTERNAL`, which no valid fixture can
trigger. Its test injects a throwing stage through `PipelineDeps`.

---

## 9. CLI contracts (`miraviz`)

General:
- `miraviz --version` prints `<version>\n` and exits 0; with `--json` the document is `{ ok: true, version }`. `--help` on any command prints usage and exits 0; with `--json` it is `{ ok: true, usage: string[] }` (D-136).
- A word starting with `-` is always a flag and there is no `--` end-of-options marker; a file named `-x.json` is passed as `./-x.json` (D-136).
- An unknown command or flag, a missing argument or a bad flag value → `E_USAGE` (exit 2).
- **`--json`** (every command): stdout gets exactly one compact canonical JSON document (§11) plus `\n`. Nothing is
  written to stderr except on a crash (the live server's request log is silenced too). Without `--json`: readable
  text on stdout, diagnostics on stderr as `<severity> <code> <file>#<pointer>: <message> (<suggestion>)`. All
  untrusted text has already been through `sanitizeText`, so no terminal escape or bidi control reaches the terminal.
- **Failure envelope** (any command, `--json`): `{ "ok": false, "diagnostics": Diagnostic[] }` (≤ 50, sorted). The
  exit code comes from `exitCodeFor`.
- **Stdout caps:** `profile` ≤ 4096 bytes; `validate` ≤ 50 diagnostics; every other command ≤ 16 KiB, where lists are
  cut and `"truncated": true` is added. Human output obeys the same caps.
- Network only in `fetch`, `sources test`, `sources discover` (D-168) and `serve --live`. User-supplied paths must be under cwd (`E_PATH`), except
  the `--out` directory.

| Command | Args / flags | `--json` success output | Exit |
|---|---|---|---|
| `profile <data-file\|snapshot>` | `--json` | `ShapeSummary` (§5.4), no envelope; human output is the same summary as `key: value` lines, per kind including `profile.sampleCount`, `.unit`, `.total`, `.maxDepth`, `profile.topSelf[i]: <frame> self=<n> selfPct=<p>` (D-138) | 0; 2 input errors |
| `sources list` | `--json` | `{ ok: true, file: "miraviz.sources.json", sources: Array<{ name, type, flavor?, url, auth: Auth['type'], headers: string[] /* names only */ }> }` (sorted by name) | 0; 2 `E_SOURCES_CONFIG` |
| `sources test <name>` | `--json` | `{ ok: boolean, result: ProbeResult }` | 0 ok; 4 probe failed; 1 `E_SOURCE_UNKNOWN`; 2 config |
| `sources discover <source>` (D2, D-168) | `--kind <DiscoverKind>` (default: the type's first kind, §5.2.4), `--label <name>`, `--service <name>`, `--match <selector>`, `--from <TimeExpr> --to <TimeExpr>` (both or neither; default `now-1h` to `now`), `--limit <n>` (1–1000, default 500), `--json` | `{ ok: true, source, type, kind, label?, service?, names: string[], count, truncated }`; names only (§5.2.4); cut to the 16 KiB stdout cap from the end (`truncated: true`). Human output: one name per line, then `truncated: true` when cut; names with whitespace or other blank-looking characters (`\p{Z}`, U+2800, U+3164, U+FFA0, U+115F, U+1160), control, format or default-ignorable characters, or a leading `"`, are printed as JSON strings (D-189); private-use or unassigned characters, or a run of more than 3 combining marks, are printed as JSON strings too (D-189); a bare name never contains a space, so the `truncated: true` trailer cannot be forged. With `--json` every unsafe character of the document is written as `\uXXXX`; the 16 KiB cap is measured on that output. Never writes a file | 0; 1 `E_SOURCE_UNKNOWN`; 2 `E_USAGE` (flags, kind not offered by the type), `E_SOURCES_CONFIG`; 4 `F_*` with discovery advice (`F_TIMEOUT`: narrow `--from/--to` or `--match`, or raise `limits.timeoutMs`; `F_QUERY`: check `--match`, `--label`, `--service`; `F_LIMIT`: narrow with `--match` or a shorter range; `F_AUTH`, `F_UNREACHABLE` as for fetch) |
| `fetch <spec>` | `--data <id>` (repeatable; source entries only, a file entry → `E_USAGE`), `--from <TimeExpr> --to <TimeExpr>` (both or neither), `--source <dataId>=<name>` (repeatable; same connector type, else `E_SOURCE_TYPE`), `--json` | `{ ok: boolean, entries: FetchEntryResult[], diagnostics: Diagnostic[] }` (`ok` = no errors) | 0; 1 spec errors (nothing fetched); 2; 4 any `F_*` (successful entries are still written) |
| `validate <spec>` | `--json` | `{ ok: boolean /* = valid */, valid, errorCount, warningCount, diagnostics, truncated }` | 0 valid (warnings allowed); 1; 2 |
| `render <spec>` | `--html` `--svg` `--png` (any mix; none → HTML only, D-03), `--theme light\|dark`, `--out <dir>` (created if missing), `--json` | `{ ok: true, outputs: Array<{ format, file, bytes }>, diagnostics /* warnings */ }` | 0; 1; 2 |
| `init <spec>` (X1) | `--from <data-file\|source>`, `--json` | `{ ok: true, file, from?: { file } \| { source } }`; the containment check (`E_PATH`) runs before the existence check, so a path outside cwd never reveals whether it exists (D-138) | 0; 2 (`E_FILE_EXISTS`, `E_FILE_NOT_FOUND`) |
| `examples list` (X1) | `--json` | `{ ok: true, examples: Array<{ name, title, kind, intent, chart }> }` (sorted by name) | 0 |
| `examples show <name>` (X1) | `--json` | `{ ok: true, name, title, description, spec: Spec, files: string[] }` | 0; 2 (`E_USAGE` if `name` does not match `Id`; `E_FILE_NOT_FOUND` if unknown) |
| `examples copy <name>` (X1) | `--json` | `{ ok: true, dir, files: string[] }`: copies the spec and data into `<cwd>/<name>/` | 0; 2 (`E_USAGE`, `E_FILE_EXISTS`) |
| `serve <file.html>` (X1) | `--json` | `{ ok: true, file }`: opens the file in the default browser; no server, no network. Spawned with an argv array and **no shell**, always with the absolute path (so it never starts with `-`): macOS `/usr/bin/open <abs>`, Linux `xdg-open <abs>`, Windows `%SystemRoot%\System32\rundll32.exe url.dll,FileProtocolHandler <file:// URL>` (absolute opener paths, D-103) | 0; 2 |
| `serve --live <spec>` | `--port <n>` (1024–65535, default random), `--no-open`, `--json` | one line `{ ok: true, url, port }` (url = `http://127.0.0.1:<port>/?token=<token>`), then runs until SIGINT/SIGTERM | 0 on signal; 1 spec errors (parse/schema/reference); 2 config/port in use (`E_USAGE`) |
| `skills install \| uninstall \| status` (D3) | `--json` | `{ ok: true, dir, plugin, skills: Array<{ name, path, state, version? }> }` (`uninstall`: no `plugin`); `skills` is in the order `miraviz-visualize`, `miraviz-export`; `state` is `installed`/`updated` (install), `removed`/`missing`/`unmanaged`/`symlink` (uninstall), `installed`/`outdated`/`missing`/`unmanaged`/`symlink` (status, `version` from the marker) | 0; 2 (`E_USAGE`; `E_PATH`: symlink, relative `CLAUDE_CONFIG_DIR`, permission denied, root in another user's home; `E_FILE_EXISTS`: an unmanaged `miraviz-*` dir or file); 3 `E_INTERNAL` |

Notes:
- Examples (X1) ship read-only in `plugin/examples/<name>/` (`spec.miraviz.json` + data + `README`), located relative
  to the CLI bundle. These bundled assets are exempt from the cwd read rule. The release build copies the repo-root
  `examples/` into `plugin/examples/`; X1 owns that build step (tsup `onSuccess`, D-96). `examples list` derives `kind`
  from the first panel's intent; `show.description` is the spec's `ask`; output is cut at 16 KiB (D-96).
- `serve <file.html>` (D-97): the path must resolve under cwd (`E_PATH`), be a regular file (`E_FILE_NOT_FOUND`) ending
  in `.html` (else `E_USAGE`). `--help` with `--json` prints `{ ok: true, usage: string[] }` and exits 0.
- Human output of `profile` is the same summary as `key: value` lines (≤ 4096 bytes).
- `skills` (D3, D-176..D-179): one installer, `packages/cli/scripts/skills.mjs` (plain Node, built-ins only, no network), shipped in
  the npm package and bundled into the CLI; the npm `postinstall` is `node packages/cli/scripts/postinstall.mjs`. Target:
  `<claude-config>/skills/miraviz-<skill>` for `visualize` and `export`, `<claude-config>` = `$CLAUDE_CONFIG_DIR` when
  non-empty (must be absolute) else `<home>/.claude`. Source: `plugin/skills/<skill>/`, regular non-dot files only (no
  symlinks). The copy rewrites only the SKILL.md frontmatter `name` to `miraviz-<skill>` and links `](../<skill>/` to
  `](../miraviz-<skill>/`. A managed copy holds `.miraviz-managed.json` = `{"managedBy":"@mirastacklabs/miraviz","skill","version"}`
  (a regular file, ≤ 4 KB). Rules: write only in `<claude-config>/skills/miraviz-*` (creating `<claude-config>` and
  `skills/` when missing); `lstat` `<claude-config>`, `skills/` and the target and refuse any symlink; never replace or
  remove a directory without our marker; build into `skills/.miraviz-<skill>.tmp-*` (mode 0755) and swap in by rename
  (old copy renamed aside, then removed; restored if the swap fails); a created parent is lstat-ed again; markers are
  read with `O_NOFOLLOW`; as root (install and uninstall), refuse when the home, `<claude-config>` or `skills/` exists
  and is owned by another user. State `symlink` means a symlink or a non-directory (at the target or a parent).
  `install` never skips for the plugin but notes it; `status` reports `plugin: true` when
  `<claude-config>/plugins/installed_plugins.json` has a `miraviz@<marketplace>` entry with `scope: "user"`.
  Postinstall (always exit 0, one line on stdout, control characters replaced): silent in the development checkout
  (`pnpm-workspace.yaml` present); `MIRAVIZ_SKIP_SKILLS=1` → skip; not global (`npm_config_global` ≠ `true` and
  `npm_config_location` ≠ `global`) or not a top-level package (more than one `node_modules` in its path, i.e. a
  dependency of another global package) → hint `npx @mirastacklabs/miraviz skills install`; `CI` set and not `false`/`0`
  → skip; plugin installed (user scope) → skip; else install. Any problem → `miraviz: warning: Claude Code skills
  not installed: <message>; <fix>, then run \`miraviz skills install\`.` ("partly installed" when one skill made it).

---

## 10. Live server API (`miraviz serve --live`, plan §10.4, §16)

- Binds `127.0.0.1` only (D-06), port 0 (random) unless `--port`. Session token = 32 bytes from `crypto.randomBytes`,
  base64url (43 chars), one per process. The opened URL is `http://127.0.0.1:<port>/?token=<token>`. The page reads the
  token from `location.search`, removes it with `history.replaceState`, and keeps it in memory only.
- The server runs only queries defined in the spec, against configured sources. It never accepts query text, URLs,
  headers or credentials from the page.

### 10.1 Routes

| Method + path | Auth | Response |
|---|---|---|
| `GET /?token=<t>` | token in query (only here) | 200 `text/html; charset=utf-8`: `session.liveHtml()` |
| `POST /api/panels/:id/data` | header `X-Miraviz-Token` | 200 `PanelPayload` (§6) |
| `POST /api/snapshot` | header `X-Miraviz-Token` | 200 `{ ok: true, files: string[] }` (relative paths written) |
| anything else | after checks 1–3 | 404 `E_NOT_FOUND` |

### 10.2 Request checks (in this order; the first failure answers)

| # | Check | Failure |
|---|---|---|
| 1 | `Host` equals `127.0.0.1:<port>` or `localhost:<port>` (case-insensitive) | 403 `E_HOST` |
| 2 | If `Origin` is present, it equals `http://127.0.0.1:<port>` or `http://localhost:<port>` | 403 `E_HOST` |
| 3 | Token matches (constant-time compare): query `token` for `GET /`, `X-Miraviz-Token` for `/api/*`. A token in an API query string is ignored | 401 `E_TOKEN` |
| 4 | Route exists, method allowed, and for `/api/panels/:id/data` the `:id` is a panel id of the spec | 404 `E_NOT_FOUND`; 405 `E_REQUEST` |
| 5 | API: `Content-Type: application/json` | 415 `E_REQUEST` |
| 6 | API: body ≤ 4096 bytes | 413 `E_REQUEST` |
| 7 | Body is a JSON object (no duplicate keys) whose keys ⊆ {`from`, `to`, `source`}; any other key (`query`, `expr`, `url`, `headers`, …) is rejected | 400 `E_REQUEST` |
| 8 | `from`/`to`: both or neither, each a `TimeExpr` string within the §3.1 bounds, resolving to `from < to` | 400 `E_REQUEST` |
| 9 | `source`: an object whose keys are source-backed data ids of that panel (`/api/snapshot`: of the spec) and whose values match `SourceName` | 400 `E_REQUEST` |
| 10 | Each `source` value exists in the sources config | 400 `E_SOURCE_UNKNOWN` (fixed text, D-70) |
| 11 | Each `source` value has the same connector type as the entry's spec source | 400 `E_SOURCE_TYPE` (fixed text, D-70) |

Request body (`PanelRequest`, §5.10): `{ from?: TimeExpr, to?: TimeExpr, source?: Record<dataId, sourceName> }`.
Missing `from`/`to` → `spec.time`. Timeless panels (pprof-http, files) ignore them: a POST is "capture again".

### 10.3 Responses

- Errors: `{ "error": { "code": DiagnosticCode, "message": string } }`, using the HTTP status from §8 (`F_*` → 502,
  `F_TIMEOUT` → 504, `E_INTERNAL` → 500, any other `E_*` without its own status → 422). Messages are sanitized and
  secret-scrubbed (§5.2). Bodies never echo request content, URLs, headers or env values: on the live routes the
  `E_REQUEST` / `E_SOURCE_*` texts are fixed (D-70; `E_SOURCE_UNKNOWN` "source is not in miraviz.sources.json",
  `E_SOURCE_TYPE` "source has a different connector type"; the §8 templates apply to `fetch` and the CLI only).
- A failure answered before the request body is read (403, 401, 404, 405, 415, 413) sends `Connection: close` and
  does not drain the body (D-70). Also on every response: `X-Frame-Options: DENY`. Duplicate `Host`, `Origin`,
  token, `Content-Type` or `Content-Length` headers fail their check; a missing `Host` → 403; `Content-Type` is
  `application/json` with an optional `charset=utf-8` only.
- Response body cap 32 MiB: a larger payload → 502 `F_LIMIT`. Log tables are capped earlier (§6), so a log panel
  shows truncation rather than failing.
- Headers on every response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`. HTML: `Content-Security-Policy` = `CSP_LIVE` (core, §5.8). JSON:
  `Content-Type: application/json; charset=utf-8` and `Content-Security-Policy: default-src 'none'`.
- Per-source concurrency (`maxConcurrency`) and timeouts come from the source limits (shared `HttpClient`).
- Logs (stderr): method, path without query string, status, duration. Never the token, bodies or secrets. Silent
  under `--json`.
- Known exposure (D-69): the token in the opened URL is briefly visible to other local users in the process list of
  the browser-open command. Accepted: the URL form is fixed above and the server is loopback-only.

---

## 11. Determinism rules (plan §10.3)

Helpers exported by `@miraviz/core` (the `format` and `hydrate` modules are browser-safe):

```ts
export declare function canonicalJson(v: unknown): string;
export declare function roundSig(n: number, digits: number): number;
export declare function formatNumber(n: number, decimals: number): string;
export declare function escapeJsonForScript(json: string): string;     // the five characters of §5.8 → JSON unicode escapes
export declare function parseDuration(d: string): number;              // ms; throws on a bad pattern or > 3650 d (§3.1)
export declare function parseTimeExpr(t: string, nowMs: number | null): number;   // nowMs null + relative → throws (render paths); calendar + range bounds (§3.1)
export declare function autoStep(rangeMs: number, target: number): number;        // ms (§3.3)
export declare function hydrateOption(o: EChartsOptionJson): unknown;   // swaps $mv: placeholders for functions (§5.5)
export declare function fnv1a32(s: string): number;
```

- **No ambient inputs** in render paths (`core` render/validate, `adapters`, `snapshot` read, `transform`, `profile`,
  `render-*`, `html`, `raster`): no `Date.now()`, argument-less `new Date()`, `Math.random()`, `crypto.*`,
  `process.env`, locale APIs (`toLocaleString`, `Intl`, `localeCompare`) or iteration over unsorted Maps/Sets for
  output order. ESLint `no-restricted-syntax`/`no-restricted-properties` enforces this in those packages. The list is enforced by `eslint.config.js` (D-92), also forbidding `performance.now`, `crypto`, `os` and local-time `Date` getters;
  `tests/determinism.test.ts` (D-93) renders every implemented chart kind under different `TZ`, `LANG`, cwd and JSON key order and requires identical bytes. Clock use
  goes through `PipelineDeps.clock` (fetch and live only).
- **Canonical JSON** (`canonicalJson(v): string` in core) for snapshots, `miraviz-data`, `miraviz-config`, CLI
  `--json` and query comparison. Object keys sorted by UTF-16 code units at every level; arrays keep order; no
  whitespace; `undefined` members omitted. `NaN`/`±Infinity`/`bigint` throw (the model uses `null` and strings).
  `-0` → `0`.
- **Number precision:** computed values in payloads and summaries pass through `roundSig(n, 12)`
  (`Number(n.toPrecision(12))`), unless the field names its own rounding (1 decimal for `gapsPct`, `spanOrders`,
  `selfPct`; 3 decimals for waterfall µs). SVG numbers use `formatNumber(n, 2)`: round half away from zero to
  2 decimals, trim trailing zeros and a trailing `.`, `-0` → `0`, never exponent notation. Display text uses
  `formatValue` (3 significant digits).
- **Timestamps:** machine fields (`fetchedAt`, ranges, summary times, `WaterfallData.start`) are ISO-8601 UTC with
  milliseconds, `YYYY-MM-DDTHH:mm:ss.sssZ` (`Date.prototype.toISOString` of an explicit ms value). Display is always
  UTC: `formatTime` patterns `ms` `YYYY-MM-DD HH:mm:ss.SSS`, `s` `YYYY-MM-DD HH:mm:ss`, `min` `MM-DD HH:mm`, `day`
  `YYYY-MM-DD`. The header range ends with ` UTC`.
- **Ordering:** label keys sorted; series sorted by canonical label string (`{k="v",…}`, keys sorted, values escaped
  as JSON strings); log entries ts desc (stable); spans pre-order (§5.7); flame children by name; label/service lists
  as defined in §5.4; data entries and panels in spec order (JSON key order of the spec file); diagnostics per §5.6;
  SVG attributes sorted; profile snapshot `names`/`stacks`: first-seen order (§7). Every comparison is by UTF-16 code units, never by locale.
- **Discover names:** `sources discover` names are escaped instead of sanitized: controls, `Cf`, default-ignorable code points, U+2028/2029 and lone surrogates as `\uXXXX` (§5.2.4, D-189).
- **Hashing:** FNV-1a 32-bit over UTF-16 code units, for colour picks only.
- **HTML:** fixed template (§5.8) with no generation timestamp, no random ids (ids derive from panel ids), and generator
  meta = version only. ECharts is pinned to an exact version (no `^`/`~`) and has `animation: false`.
- **SVG/PNG:** SSR at fixed size (`theme.size.pageWidth` × computed height); resvg with bundled fonts only
  (`loadSystemFonts: false`) and scale 2.
- **Escaping:** HTML text escapes `& < > " '`. Embedded JSON per §5.8. SVG per §5.9. DOM insertion per §5.8. Every
  label, message and name from data or backends is untrusted.
- **Untrusted text (`sanitizeText(s, max)`):** used for every untrusted string that reaches a diagnostic, a summary,
  terminal output or a live error body. In order: (1) remove ANSI/ESC sequences (`ESC [ … final byte`, `ESC ] … BEL|ST`,
  and any other `ESC x`); (2) remove C0 controls except tab/newline, DEL, and C1 controls (U+0080–U+009F);
  (3) remove bidi controls U+202A–U+202E and U+2066–U+2069, zero-width/directional marks U+200B–U+200F, U+2060, U+061C and Unicode tag characters U+E0000–U+E007F (D-80); (4) collapse runs of whitespace (including tab/newline) to
  one space and trim; (5) cut to `max` UTF-16 units with "…" (implemented by `cutText`, D-188). The page and SVG do not use it; they rely on escaping.
- Live mode and `fetch` are not deterministic. Rendering a saved snapshot is.
- Golden tests compare bytes and update only through `pnpm golden:update`.

---

## Choices not specified by the plan

1. Every cross-package type (model types included) lives in `@miraviz/core` and is re-exported by the implementing package (e.g. `@miraviz/adapters`), so plan §5.1's import location still holds and there is no package cycle (§1.3).
2. The core render pipeline receives its stages as injected `PipelineDeps`; `cli` wires them; `server` receives a ready `LiveSession`.
3. `SvgNode`, `serializeSvg` and `composeSvg` live in `@miraviz/core` (plan §4 names no home for them).
4. The generic table widget, `renderTableSvg` and `logTableData` live in `@miraviz/html`; trace-list table and scatter builders in `@miraviz/render-trace`.
5. `@miraviz/html` imports `render-echarts`, `render-flame` and `render-trace` only for `ECHARTS_BUNDLE_JS` and their widget scripts.
6. Span `startNs`/`endNs` are `bigint` in memory and decimal strings on disk.
7. Log `ts` is integer epoch ms; entries are stored newest first.
8. A metric value is `null` for NaN, ±Inf or missing.
9. `MetricMeta.step` is in milliseconds.
10. Span attribute arrays and maps are stored as canonical JSON strings.
11. ~~Choice~~ **Decided by the user as D-15:** panel `data` is a string or a list of 1–4 data ids.
12. Spec limits: title 120, ask 500, panel title 80, ids 48, ≤ 16 data entries, ≤ 12 panels, ≤ 8 transforms, spec file ≤ 256 KiB.
13. `title` and `ask` are required; `$schema` accepts any string ≤ 256.
14. The spec pins the query step at `time.step` (global, one place).
15. `time` affects source-backed entries only; for files the header range comes from the data.
16. `TimeExpr` = `now` | `now-<Duration>` | ISO with zone; `Duration` has a single unit (`ms s m h d w`).
17. `autoStep` rounds up to a fixed "nice" list; count_over_time/group_by_level default to `autoStep(range, 100)`.
18. The `metricType` override is a field on the data entry.
19. Encoding is `x`/`y`/`y2` (`unit`, `scale`) plus `color` (a label name); `unit` is free text ≤ 32 chars.
20. The filter comparison field is named `operator` (`op` is the discriminator); regexes are fully anchored.
21. `window` takes absolute ISO times only (relative times would need a clock at render time).
22. `percentile` computes the q-quantile of raw values per `by` group, per optional `step` bucket (type-7 interpolation).
23. `rate` works on consecutive samples with counter-reset handling and sets the unit to `u/s`; `increase` is the same without dividing.
24. `sum`/`avg`/`min`/`max` require `by` (an empty array aggregates everything) and keep the metric type.
25. `count_over_time` has an optional `by`; `group_by_level` = count per normalized level.
26. `bucketize` takes `buckets` (2–100, default 20) and `scale`, and outputs cumulative `le` series (Prometheus convention).
27. `self_time`/`total_time` turn a profile into one single-point metric series per frame, for ranking charts.
28. `diff` outputs a separate kind, `profile-diff`; diff colour is the change in normalized share, clamped to ±10 %.
29. No implicit transforms: `log-volume` needs metric data (a LogQL/LogsQL metric query or `group_by_level`).
30. `histogram`/`heatmap` charts need histogram-typed data (`le` buckets); the suggestion is `bucketize`.
31. Bars, stat and gauge use the last non-null value of each series.
32. Gauge range: [0,100] for percent, [0,1] for ratio, else [0, niceCeil(max)].
33. When data holds several traces, the waterfall shows the longest one and notes "1 of N".
34. Scatter correlation joins points on equal timestamp and labels; data[0] → x, data[1] → y.
35. `E_TOO_MANY_SERIES` applies to `line`, `area`, `area-stacked`, `bar-stacked` (D-128) and `line-dual-axis` (per axis).
36. The level normalization table and the OTLP severity-number mapping in §3.7.
37. Sources config is read from cwd only; `flavor` exists only for `prometheus`/`elasticsearch`; VictoriaTraces = `jaeger` with a URL prefix.
38. `apikey` auth is allowed only for `elasticsearch`; `headers` may not carry auth, cookie or transport headers (full list in §4).
39. Per-source limits add `maxResponseBytes` (100 MiB) and `maxConcurrency` (4) to the plan's limits.
40. `.env.local` format, with `process.env` winning over `.env.local`.
41. A missing env var for auth is reported as `F_AUTH`.
42. Format detection order and the epoch-magnitude heuristic (§5.1.1, §5.1.2).
43. Adapter field defaults for CSV long/wide, NDJSON, ES and OTLP (§5.1.2).
44. Monotonic-check details for metric type inference (≥ 3 points, ≤ 1 reset).
45. Units are inferred from metric-name suffixes and the OTLP unit.
46. Truncation keeps the latest points, the newest logs, and the first series/spans/traces in input order.
47. ~~Files use DEFAULT_LIMITS~~ **Decided by the user as D-13 (as updated):** `FILE_LIMITS` raises only points per series, to 200 000, bounded by the 500 MB file cap. Series, log lines, spans per trace and traces keep the fetch limits (500 / 100 000 / 10 000 / 100) and truncate with `W_TRUNCATED`.
48. Tempo search fetches every found trace by id, so search results carry full spans.
49. A VictoriaLogs stats query is detected only by an explicit `| stats` pipe; the SK2 guide must always write it.
50. Pyroscope is queried through `SelectMergeProfile` with a hand-encoded protobuf request (Connect, `application/proto`); the response is raw pprof; the query is split at its first `{`.
51. pprof-http `url` is the base without `/debug/pprof`; cpu `seconds` defaults to 10 and extends the timeout.
52. The HTTP status → `F_*` mapping in §5.2.2.
53. Probe endpoints for `sources test` (§5.2.3).
54. Effective query limit = min(query `limit`, source limit).
55. Summary details: high cardinality > 50, sample rules, list caps, string caps, `labelsOmitted`/`servicesOmitted`, the 4 KB trimming order, hint strings, the template algorithm, and the spanOrders/gapsPct definitions.
56. Extra error codes: `E_SPEC_PARSE`, `E_SCHEMA`, `E_UNKNOWN_FIELD`, `E_DUPLICATE_ID`, `E_UNKNOWN_DATA_REF`, `E_TIME`, `E_TRANSFORM_KIND`, `E_SOURCE_TYPE`, `E_USAGE`, `E_PATH`, `E_FILE_NOT_FOUND`, `E_FILE_EXISTS`, `E_FILE_TOO_LARGE`, `E_FORMAT_UNKNOWN`, `E_PARSE`, `E_SOURCES_CONFIG`, `E_OUTPUT_TOO_LARGE`, `E_INTERNAL`, `W_SNAPSHOTS_NOT_IGNORED`, and the HTTP-only `E_TOKEN`, `E_HOST`, `E_REQUEST`, `E_NOT_FOUND`.
57. Each code has one fixed exit code; precedence is 3 > 2 > 4 > 1 > 0.
58. `Diagnostic` adds an optional `file`; diagnostics sort by severity, pointer, code.
59. did-you-mean uses case-insensitive Damerau-Levenshtein ≤ max(1, ⌊len/3⌋), up to 3 candidates.
60. Validation runs in phases (parse → schema → reference → data → semantic) and stops after a phase with errors.
61. `W_STACKED_GAUGE` fires for stacked gauges unless the chain has `rate`/`increase`/`count_over_time`/`group_by_level`.
62. `W_STALE_SNAPSHOT` also fires when the snapshot's source differs from the spec's.
63. The gitignore check reads `<cwd>/.gitignore` lines; no git subprocess.
64. Snapshot paths mirror the spec path: `.miraviz/snapshots/<spec rel path minus ext>/<dataId>.json`, overwritten on re-fetch.
65. Live "Save snapshot" is all or nothing: it re-fetches into memory, renders in memory, then renames temp files over the snapshot paths and `<specName>.html`.
66. Render outputs go next to the spec by default, named `<specName>.<ext>`; each file is capped at 25 MiB.
67. PNG is rendered at scale 2 (2400 px wide); SVG/PNG width is 1200 px.
68. ECharts formatters are `$mv:` placeholder strings, hydrated in the browser and in SSR.
69. HTML separates `option` from data by moving `series[i].data` into `miraviz-data` (`splitOption`/`joinOption`).
70. ECharts animation is off everywhere.
71. All displayed times are UTC.
72. Canonical JSON (sorted keys) is used for every machine output, including CLI `--json`.
73. Payload numbers are rounded to 12 significant digits; SVG coordinates to 2 decimals.
74. Theme token shape, sizes (page 1200, panel 320, …) and CSS variable naming (§5.9).
75. Flame colours come from an FNV-1a hash of the frame name; nodes under 0.5 px are dropped from SVG.
76. Critical path = repeatedly the child that ends last.
77. SVG caps: 500 waterfall rows, 50 table rows.
78. Log-table messages are cut to 500 chars in snapshots and 2000 live; live log tables are capped at 16 MiB of table JSON (newest first); label sets and levels are stored once per distinct value (`dict` columns).
79. `init` behaviour (X1): no overwrite, a per-kind starter panel, and for sources an intentionally incomplete query.
80. Examples (X1) are bundled under `plugin/examples/` (exempt from the cwd read rule); `copy` writes `<cwd>/<name>/`.
81. `serve <file.html>` (X1) opens the file with the OS opener, spawned with no shell; it starts no server.
82. Live token: `?token=` on the page only, `X-Miraviz-Token` header on the API; Host is checked before the token; Origin is checked when present.
83. Live request `source` is a map dataId → source name; `from`/`to` are optional `TimeExpr`s; body ≤ 4 KiB; response ≤ 32 MiB.
84. Live payloads do not re-run semantic validator rules.
85. Live time presets (5m…7d) and auto-refresh intervals (10/30/60/300 s, off by default).
86. Non-profile/validate stdout is capped at 16 KiB; `--data` and `--source` are repeatable.
87. `sources list` prints header names only, never header values.
88. Data `file` paths are relative to the spec's directory and must resolve under cwd.
89. Raw (ungzipped) protobuf pprof files are not auto-detected (the pprof adapter still parses raw protobuf when the format is given).
90. `E_TIME` checks mixed absolute/relative ranges only once they are resolved (fetch/live).
91. Ids and source names must start with a letter.
92. Duplicate JSON keys are rejected (`E_SPEC_PARSE` / `E_SOURCES_CONFIG` / `E_REQUEST`).
93. Without `miraviz.sources.json`, `validate`/`render` use snapshot provenance for connector types.
94. SSR SVG ids are rewritten to `p<panelIndex>-<n>`; `composeSvg` rewrites other panel-body ids to `p<panelIndex>-e<n>`.
95. The HTTP client does not follow redirects, counts decoded bytes, and scrubs secrets from error text.
96. `sanitizeText` is applied to untrusted text in diagnostics, summaries and terminal output.
97. Loki pages are at most 5 000 entries, paged backward with boundary de-duplication.
98. Prometheus pre-fails only above the 11 000-point backend cap; otherwise it truncates.
99. Live E_* errors without their own status return HTTP 422.
100. `filter` regexes reject backreferences, lookarounds and nested quantifiers, and match at most the first 1024 chars of a value.
101. Live `:id` is looked up before body checks; `PageConfig` carries the resolved `ThemeTokens`.
102. Widget and page behaviours are listed in §5.8, with the data each needs.
103. Schema unions stay `oneOf` (for type generation); a diagnostic mapper picks the branch by key presence and drops the other branches' errors and Ajv's `if` errors.
104. `CSP_SNAPSHOT` and `CSP_LIVE` are core constants; `html.cspFor` returns them and `server` sends `CSP_LIVE`.
105. Without the sources config, the `time` and `query-shape` rules run in a post-data pass after snapshots load.
106. Snapshot directories strip only a trailing `.miraviz.json` from the spec path.
107. `CodeInfo.http` is `null` for warnings; `E_REQUEST` defaults to 400 and the server check picks 405/413/415.

## Questions for the user

None open. The user resolved D-11 to D-15 (D-13, D-14 and D-15 came from the qa review of this PR):
- **D-13** (file limits): §2 `FILE_LIMITS` raises only points per series (200 000); the other limits equal the fetch
  limits (§5.1).
- **D-14** (ECharts bundle): one prebuilt `ECHARTS_BUNDLE_JS` with every chart type, inlined only when a page has an
  ECharts panel (§1.1, §5.5, §5.8).
- **D-15** (panel `data`): a string or a list of 1–4 data ids (§3.6).

The two conflicts found during A2 itself:
- **D-11** (100k log lines vs < 3 MB HTML): the volume chart uses all lines; the snapshot log table embeds at most
  `SNAPSHOT_LOG_TABLE_MAX_ROWS` = 10 000 newest lines, with a visible notice and the total count; the live page keeps
  its own cap (§3.6, §5.8, §6).
- **D-12** (`time` with pprof-http-only specs): `time` is required only when a source-backed entry uses a time-ranged
  connector (every type except `pprof-http`). The validator rule `E_TIME` enforces it; JSON Schema cannot, because
  connector types live in the sources config (§3.2, §3.3, §5.6).

## Review fixes

qa-reviewer findings on PR #2 (commit 14c116d). Where a finding offered alternatives, the simplest one that closes
it was chosen; it is named below.

- **Q01:** added §1.3. Every cross-package type, the `NameFn` function-type aliases, `FetchError`/`MiravizError` and
  the shared constants live in core. `PipelineDeps` uses only the aliases. `NormalizedLevel` is in themes,
  re-exported by core. `server` imports only core.
- **Q02:** tooltip formatters `escapeHtml` every data string (§5.5). DOM insertion is textContent-only (§5.8). The
  hostile-label golden fixture covers HTML, SVG (`SvgRaw`) and live error display (§5.8).
- **Q03:** ES `index` pattern plus `_all` (§3.5). `HttpRequest.path` is a list of encoded segments that rejects
  `/ ? #`, `.` and `..` (§5.2). Tempo/Zipkin `traceId` patterns added.
- **Q04:** Pyroscope request is `application/proto` with a hand-encoded 4-field `SelectMergeProfileRequest`
  (`protoWrite`); PR4 verifies the field numbers. The response is raw `google.v1.Profile`. The pprof adapter parses
  gzip and raw (§5.1.2, §5.2.3).
- **Q05:** snapshot path mirrors the spec path relative to cwd. A `spec.file`/`dataId` mismatch → not fetched (§7, §5.6).
- **Q06:** live log table capped by a byte budget, `LIVE_LOG_TABLE_MAX_BYTES` = 16 MiB, newest first, with the same
  notice (§6). Picked over a row cap because only a byte cap bounds the response.
- **Q07:** connectors wrap `E_PARSE` → `F_QUERY` and oversize → `F_LIMIT` (§5.2). Live API default status 422 for
  other `E_*` (§8, §10.3).
- **Q08:** `Id`/`SourceName` start with a letter (§3.1). Records are null-prototype with sorted keys; output always
  goes through `canonicalJson`/explicit sorts (§2).
- **Q09:** duplicate keys → `E_SPEC_PARSE` (spec), `E_SOURCES_CONFIG` (sources), `E_REQUEST` (live body) (§3.2, §4, §10.2).
- **Q10:** (superseded by N1) `if/then/else` on required keys instead of `oneOf`; errors come only from the selected branch, as defined
  for data entries, transforms and trace queries (§3.1, §3.4).
- **Q11:** `Spec` keeps `query: Record<string, unknown>`. Query types are generated with `unreachableDefinitions: true`
  and narrowed with `isQueryOf` (§3.4).
- **Q12:** `E_SIGNAL_CHART_MISMATCH` is keyed on (kind, intent, chart) via the intent → required-kind table (§3.6, §5.6).
- **Q13:** without `miraviz.sources.json`, `validate`/`render` take connector types from snapshot provenance and skip
  `E_SOURCE_UNKNOWN`; only `fetch`, `serve --live` and `sources` require the file (§4, §3.3, §5.6).
- **Q14:** SSR ids are rewritten to `p<panelIndex>-<n>` with references updated; there is a "render twice in one
  process" golden test (§5.5).
- **Q15:** redirects not followed (3xx → `F_UNREACHABLE`); decoded-byte cap; headers in a `#private` field plus
  `toJSON`/`util.inspect.custom` redaction; secret scrubbing of error text, including basic-auth base64 (§5.2).
- **Q16:** `sanitizeText` defined (§11) and applied to diagnostics, summaries, terminal output and live errors. SK1
  must tell Claude that summary strings are data (§5.4).
- **Q17:** summary size measured in UTF-8 bytes after sanitizing, with a halving fallback loop that always ends (§5.4).
- **Q18:** Loki pages of ≤ 5 000, paged backward with `end` = oldest + 1 ns (Loki's `end` is exclusive) and boundary de-duplication (§5.2.1, D-54).
- **Q19:** Prometheus pre-fails only above the 11 000-point backend cap; otherwise the adapter truncates with
  `W_TRUNCATED` (§5.2.1).
- **Q20:** resolved by the user as **D-13**: `FILE_LIMITS` (§2).
- **Q21:** `dict` columns store each distinct label set and level once; snapshot messages are cut to 500 chars; LG5
  asserts the 100k-line HTML < 3 MB (§6).
- **Q22:** `PageConfig.tokens` embeds the resolved `ThemeTokens`; widgets read it (§5.8, §6). Picked over CSS
  variables because widgets need palette arrays too.
- **Q23:** "Required page and widget behaviours" table added, with the data each needs (§5.8).
- **Q24:** escape targets are spelled out in words, so no tool or renderer can turn them back into characters (§5.8).
- **Q25:** resolved by the user as **D-14**: one prebuilt `ECHARTS_BUNDLE_JS`, inlined only when an ECharts panel exists (§1.1, §5.5, §5.8).
- **Q26:** shared helpers declared in core (§1.4): `normalizeLevel`, `labelKey`, `seriesName(s)`, `niceCeil`,
  `sanitizeText`, `escapeHtml`, `nullProtoRecord`, the streaming JSON reader, the protobuf reader/writer. A5 builds
  them with the pipeline skeleton (one stub file per method). `init`, `examples` and `serve <file.html>` reference X1.
- **Q27:** the `:id` lookup moved into check 4 (§10.2).
- **Q28:** opener spawned with an argv array, no shell, absolute path; Windows uses `rundll32 url.dll,FileProtocolHandler` (§9).
- **Q29:** `saveSnapshot` fetches and renders in memory, then renames temp files; any failure writes nothing. The
  overwrite is documented (§5.10).
- **Q30:** OTLP ids: 16/32 hex kept, otherwise base64-decoded to lowercase hex (§5.1.2).
- **Q31:** `shapeOf` added to transform exports; `splitOption`/`joinOption`/`escapeHtml` added to the browser-safe list (§1.1, §1.2).
- **Q32:** live server request log silenced under `--json` (§5.11, §9, §10.3).
- **Q33:** `PageConfig.header.rangeText` fixes the display format (§6).
- **Q34:** Ajv 8 2020 build with `{ strict, allErrors, discriminator: true, unicode: false }` (§3.1).
- **Q35:** calendar validity, Duration ≤ 3650 d, and a resolved-time range of 1970–2100 (§3.1, §11).
- **Q36:** backreferences, lookarounds and nested quantifiers rejected; values matched on their first 1024 chars
  (§3.7). Superseded in part by D-18: the regex is compiled with V8's linear-time engine (flag `l`), because the
  syntax checks alone let patterns like `(a|a)+` through.
- **Q37:** stats detection stays on an explicit `| stats` pipe; SK2 must write it (§5.2.1).
- **Q38:** Jaeger `minDuration` `d`/`w` converted to hours (§5.2.1).
- **Q39:** header deny-list extended with transport headers (§4).
- **Q40:** the `unknown-label` rule is the only emitter of `E_UNKNOWN_LABEL`; `DatasetShape.labels` is the union (§3.7, §5.3).
- **Q41:** `diff` baseline with a wrong kind or unit → `E_TRANSFORM_KIND`; not loaded → its load diagnostic; a zero
  total → share 0 (§3.7).
- **Q42:** log-volume bar is stacked and coloured by level; `W_LOG_SCALE` only applies to value-axis charts; `timeless`
  is defined for file-only panels; `TransformContext.range` is defined for render and live (§3.6, §3.7, §5.6, §6).
- **Q43:** realpath check on write targets (§5.10); example names use the `Id` pattern (§9); null-prototype records
  (§2); structural check on snapshot read (§7); build-time `</script` check (§5.8); ECharts bundle omitted when unused
  (§5.8); `fetch --data <file id>` → `E_USAGE` (§5.10, §9); lazy source resolution (§4); `E_COUNTER_NO_RATE`
  suggestion mentions the `metricType` override; `E_INTERNAL` exempt from the fixture rule and tested by injection
  (§8); the examples build copy step is owned by X1 (§9).
- **N1:** unions are `oneOf` again so json-schema-to-typescript generates `DataEntry` and the trace-query unions; the
  Q10 noise is handled by the diagnostic mapper, which picks the branch by `source` / `traceId` presence and drops the
  other branch's errors (§3.1, §3.4, §5.6).
- **N2:** `CSP_SNAPSHOT` and `CSP_LIVE` declared in core; `cspFor` returns them; `server` sends `CSP_LIVE` (§1.3, §5.8, §10.3).
- **N3:** the "never oneOf" line is reworded; any subschema with `if` carries `type: "object"` and `properties`, and
  the mapper drops Ajv's own `if` errors (§3.1).
- **N4:** `raster → core` allowed, type-only, for `RasterizeFn` (§1.2).
- **N5:** `QueryByType`, `QueryOf<T extends ConnectorType>` and a generic `isQueryOf` declared; trace queries split into
  named by-id/search interfaces; every query `$defs` schema and branch has a `title` equal to its TS name (§3.4, §3.5).
- **N6:** without the sources config, `time` and `query-shape` (`needsConnectorType`) run in a post-data pass after
  snapshots load; `runRules` accepts `'post-data'` (§3.3, §4, §5.6).
- **N7:** `composeSvg` rewrites ids in every panel body's `SvgElement` nodes to `p<panelIndex>-e<n>` with `url(#…)`
  references; ECharts `SvgRaw` keeps its `p<panelIndex>-<n>` ids (§5.9).
- **N8:** D-13 updated as the user decided: `FILE_LIMITS` raises only points per series (200 000); series, log lines,
  spans per trace and traces use the fetch limits (500 / 100 000 / 10 000 / 100) with `W_TRUNCATED` (§2, choice 47).
- **N9:** header cites D-01..D-15; X1 added to the §3, §5, §8 and §9 consumer rows (§0).
- **N10:** `snapshotPath` strips only a trailing `.miraviz.json`, so `a/x.json` and `a/x.miraviz.json` map to
  different directories (§7). `specName` for output files is unchanged.
- **N11:** `CodeInfo.http` is `number | null` (null for `W_*`); `E_REQUEST` is 400 by default and the emitting server
  check picks 405 / 413 / 415 (§8).
- **C3a review (D-129..D-133):** `streamJsonArray` gains `opts.maxElementBytes` and core exports `MAX_ELEMENT_BYTES`
  (128 MiB ceiling; `.cpuprofile` 64 MiB) (§1.4). speedscope and collapsed get the D-115 depth cap, frame budget and
  frame-table cap; speedscope sampled stacks merge (§5.1.2). `.cpuprofile` renumbers ids by sorting (no number-keyed
  Maps); its caps count node entries and child listings. `writeSnapshot` counts the canonical JSON size before
  serializing (§7); `canonicalJson` writes array holes as `null`. Streamed values are capped at `MAX_ELEMENT_VALUES`. Metric timestamps (`toEpochMs`, `nanosToMs`) must be safe integers with |ms| ≤ `MAX_MS`, else
  `E_PARSE`. `compileFilterRegex` runs the filter scan checks, which now reject an unbalanced `)` (§1.4, §3.7).
  `parseFile` opens data files with `O_NONBLOCK`, so a FIFO is `E_FILE_NOT_FOUND` "(not a regular file)" at once. `count_over_time`
  zero-fills only safe-integer bucket ranges.
- **E3 (D-185):** core exports `MAX_MEMBER_BYTES`, `isValueCapError` and `JsonReader` (§1.4); `ParseOptions.reread` (§5.1) is set by
  `parseFile` (positional reads on its one descriptor); speedscope retries a value-cap failure in streamed mode and bounds evented
  open frames and stacks by `MAX_EVENTED_ENTRIES` (§5.1.2).
- **LG1:** §5.1 'one record' = one element of the array streamed by `streamJsonArray` (e.g. one `resourceLogs` element, one Loki stream); such an element is held whole.
- **A4 review (D-18):** `filter` regexes compile via `compileFilterRegex` with V8's linear engine (§1.4, §3.7). A leading
  UTF-8 BOM is ignored by `parseSpec`. The `$defs` key is the literal `query/<type>` (pointer `#/$defs/query~1<type>`,
  §3.4/§3.5). pprof-http `seconds` is rejected unless `profile` is `cpu`. `E_SPEC_PARSE` location stays in the message
  (§5.6, §8). `window.start < end` is the validator's `E_TIME` rule (§5.6).
- **N12:** §3.6 series naming amended (D-17): a label missing on some series counts as a distinct value, so a single
  varying or color label that is absent on any series makes every series fall back to `labelKey`.
- **TR1 review (D-21, D-22):** the otlp-traces adapter and §5.1.1 row 7 also accept the Jaeger /api/v3 `{"result":{…}}`
  wrapper (one document or NDJSON) and the Tempo v2 `{"trace":{…}}` wrapper. Jaeger and Zipkin hex ids up to 32/16
  chars are kept lowercased and unpadded; base64 ids must be canonical and exactly 16 / 8 bytes (§5.1.1, §5.1.2).

### MT1 review fixes (PR #10)

- **MT1-1:** `sniffJson` returns "no match" on any mismatched closer and on a scalar that consumes no byte (it used
  to loop forever on `[}`).
- **MT1-2:** `parseFile` opens once (`O_NOFOLLOW` where available); stat, head and the stream use that descriptor.
- **MT1-3:** the containment test is `rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)`, so `..data/x`
  is inside. A NUL byte in a path → `E_PATH`; ENOENT/ENOTDIR/EISDIR → `E_FILE_NOT_FOUND`; an unreadable file →
  `E_FILE_NOT_FOUND` with "(unreadable)". Messages use the cwd-relative path.
- **MT1-4:** OTLP non-finite values, bounds and quantiles as in §5.1.2; unsupported kinds (D-19); scope labels (D-20).
- **MT1-5:** `sampleValue` accepts only decimal/exponent/NaN/±Inf text (no `0x10`). The mid-stream `E_FILE_TOO_LARGE`
  rewrite reads `"{path}" exceeds the limit of {max}` and keeps every diagnostic.
- **MT1-6:** `vm-export` detection also accepts a first line longer than the 64 KiB head that has `metric` and
  `values` but no `timestamps` yet (the key may lie beyond the head).
- **MT7 (D-98, D-99):** integration tests are `tests/integration/<profile>/*.it.ts` under `vitest.integration.config.ts`,
  started by `scripts/it.sh test <profile>` (`--network host`; env `MIRAVIZ_IT=1`, `IT_ANCHOR`, `IT_ENDPOINTS`); the default
  `vitest.config.ts` and CI never match them. A metrics query that matches no series is a successful fetch with
  `count: 0`. Live error bodies may name the source host (§8 `F_UNREACHABLE`), never a scheme, URL or credential.
- **LG5 (D-104 to D-106):** the shared helpers live in `tests/integration/support.ts`; `tests/integration/logs/*.it.ts` read their
  backends from `IT_ENDPOINTS` (run `scripts/it.sh test logs`, then separately `logs-compat`). Line-cap tests use a `<name>-cap`
  source with `limits.maxLogLines: 500`; a capped live response carries `truncation.hits` (`maxLogLines`), a notice and
  `W_TRUNCATED`. The 100k-line size check is `tests/log-perf.test.ts` (page < 3 MiB; table = newest 10 000 rows + notice).

### C3b review fixes (C3 parts A and A2; D-140 to D-147)

- **U1/U2/U3 (user):** §4 secret env allowlist and plain-http rule (D-140), `.env.local` realpath/O_NONBLOCK checks
  (D-142), `headersEnv` (D-141); §5.2 `loadEnv`/`resolveSource`/`probe` amended.
- **A-Q01:** the live `loadEntries` aborts sibling fetches on the first failure; the live server aborts a failed call's
  signal (D-143).
- **A-Q02 to A-Q06:** request deadline includes queue time; Loki/ES later pages get the remaining byte budget and a total
  4 × `timeoutMs` deadline; probes read ≤ 64 KiB + 1 (Jaeger services ≤ 1 MiB + 1); the shared Jaeger detection has its
  own controller and timeout (D-143). A-Q07 accepted as is (D-147).
- **A2-Q01, A2-Q09:** §7 snapshot file bounds and value checks (D-145). **A2-Q03:** `fetch` asks `git check-ignore` first,
  then an improved lexical check (D-146). **A2-Q04, A2-Q05:** §4 header denylist, header values and limit maxima (D-144).
  **A2-Q06:** the sources file is opened `O_RDONLY | O_NONBLOCK`, regular files only. **A2-Q07:** `CSP_LIVE` is built from
  `CSP_SNAPSHOT`. **A2-Q08:** D-112 text matches `jaeger.ts`.
- **C3b review round (D-143, D-144, D-146):** Q01 `fetch` runs git only by an absolute path from PATH entries outside cwd,
  never on win32; Q02 `.env.local` O_NOFOLLOW plus a post-open check; Q03 `readSnapshot` reads at most
  `MAX_FILE_BYTES` + 1 bytes from its descriptor; Q04 bearer/apikey values must be valid header values (`F_AUTH`);
  Q05 the `MIRAVIZ_*` residual is documented (D-140).

### D2 additions (D-168; D-171 to D-174)

- **§5.2.4 (new):** `sources discover` types (`DiscoverKind`, `DiscoverRequest`, `DiscoverResult`), constants
  (`DISCOVER_*`, `DISCOVER_KINDS`), connector exports `discoverSource` and `checkDiscoverRequest`, per-type endpoints,
  validation, bounds and the name pipeline (D-171, D-172). §1.1 lists the two new connector exports.
- **§9:** the `sources discover` row; "network only in" now names `sources discover` (plan §11, §12, §16 amended).
- No new error code (D-173): `E_USAGE`, `E_SOURCE_UNKNOWN`, `E_SOURCES_CONFIG` and the `F_*` codes cover every case.
