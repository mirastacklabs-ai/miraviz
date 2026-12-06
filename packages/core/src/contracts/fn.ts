// contracts §1.3: a `NameFn` alias for every stage function written as `export declare function name(...)`.
// A stage implements it as `export const name: NameFn = …`. PipelineDeps is typed only with these aliases.
import type { ThemeTokens } from "@miraviz/themes";
import type { DetectInput, ParseOptions, ParsedDataset } from "./adapters.js";
import type { ConnectorRuntime, ResolvedSource } from "./connectors.js";
import type {
  Dataset,
  FormatId,
  LoadedData,
  LogData,
  MetricPoint,
  MetricSeries,
  MetricType,
  PanelDataset,
  ProfileData,
  ProfileDiffData,
  TraceData,
} from "./model.js";
import type {
  EChartsOptionJson,
  EChartsPanelInput,
  FlameTree,
  PageInput,
  SvgNode,
  TraceListRow,
} from "./render.js";
import type { FlameWidgetData, TableData, WaterfallData } from "./payload.js";
import type { LiveServer, LiveServerOptions } from "./server.js";
import type { SerializedDataset, SnapshotFile } from "./snapshot.js";
import type { SourceDef, SourcesConfig } from "./sources.js";
import type { Chart, Transform } from "./spec.js";
import type { ShapeSummary, SummarySource } from "./summaries.js";
import type { DatasetShape, TransformContext, TransformOutcome } from "./transforms.js";

// ---------- @miraviz/adapters ----------
export type DetectFormatFn = (input: DetectInput) => FormatId | null;
export type ParseStreamFn = (
  format: FormatId,
  input: AsyncIterable<Uint8Array>,
  opts: ParseOptions,
) => Promise<ParsedDataset>;
export type ParseFileFn = (
  path: string,
  opts: ParseOptions & { cwd: string },
) => Promise<LoadedData>;
export type InferMetricTypeFn = (
  series: MetricSeries[],
  hints: { override?: MetricType; otlpType?: MetricType },
) => MetricType;

// ---------- @miraviz/connectors ----------
export type LoadEnvFn = (cwd: string) => Record<string, string>;
export type ResolveSourceFn = (
  name: string,
  def: SourceDef,
  env: Record<string, string>,
) => ResolvedSource;
export type CreateConnectorRuntimeFn = (opts: {
  config: SourcesConfig;
  env: Record<string, string>;
}) => ConnectorRuntime;

// ---------- @miraviz/transform ----------
export type ApplyTransformsFn = (
  input: Dataset,
  ops: Transform[],
  ctx: TransformContext,
) => TransformOutcome;
export type ShapeOfFn = (d: PanelDataset) => DatasetShape;
export type LttbFn = (points: MetricPoint[], threshold: number) => MetricPoint[];
export type DownsampleFn = (d: PanelDataset, chart: Chart, maxPoints?: number) => PanelDataset;

// ---------- @miraviz/profile ----------
export type SummarizeFn = (d: Dataset, source: SummarySource) => ShapeSummary;
export type MessageTemplateFn = (message: string) => string;

// ---------- @miraviz/render-echarts ----------
export type BuildOptionFn = (input: EChartsPanelInput) => EChartsOptionJson;
export type RenderOptionSvgFn = (
  option: EChartsOptionJson,
  size: { width: number; height: number },
  panelIndex: number,
) => string;

// ---------- @miraviz/render-flame ----------
export type BuildFlameTreeFn = (d: ProfileData | ProfileDiffData) => FlameTree;
export type FlameWidgetDataFn = (t: FlameTree) => FlameWidgetData;
export type RenderFlameSvgFn = (t: FlameTree, theme: ThemeTokens, width: number) => SvgNode;

// ---------- @miraviz/render-trace ----------
export type BuildWaterfallFn = (d: TraceData) => WaterfallData;
export type RenderWaterfallSvgFn = (w: WaterfallData, theme: ThemeTokens, width: number) => SvgNode;
export type TraceListFn = (d: TraceData) => TraceListRow[];
export type TraceListTableFn = (rows: TraceListRow[]) => TableData;
export type TraceListScatterOptionFn = (
  rows: TraceListRow[],
  theme: ThemeTokens,
  target: "html" | "svg",
) => EChartsOptionJson;

// ---------- @miraviz/html ----------
export type RenderPageFn = (input: PageInput) => string;
export type CspForFn = (mode: "snapshot" | "live") => string;
export type RenderTableSvgFn = (
  t: TableData,
  theme: ThemeTokens,
  width: number,
  maxRows?: number,
) => SvgNode;
export type LogTableDataFn = (
  d: LogData,
  caps?: { maxRows?: number; maxBytes?: number; maxPageBytes?: number; messageMax?: number },
) => TableData;

// ---------- @miraviz/raster ----------
export type RasterizeFn = (svg: string, opts?: { scale?: number }) => Promise<Uint8Array>;

// ---------- @miraviz/snapshot ----------
export type SnapshotPathFn = (cwd: string, specPath: string, dataId: string) => string;
export type SerializeDatasetFn = (d: Dataset) => SerializedDataset;
export type DeserializeDatasetFn = (d: SerializedDataset) => Dataset;
/** `path` is resolved against `cwd` and must stay under it (realpath-checked), D-32. */
export type ReadSnapshotFn = (path: string, cwd: string) => Promise<SnapshotFile>;
export type WriteSnapshotFn = (path: string, s: SnapshotFile, cwd: string) => Promise<void>;

// ---------- @miraviz/server ----------
export type StartLiveServerFn = (opts: LiveServerOptions) => Promise<LiveServer>;
