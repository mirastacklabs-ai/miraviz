// contracts §5.10: render pipeline types. Typed only with core function-type aliases (fn.ts).
import type { ThemeName, ThemeTokens } from "@miraviz/themes";
import type { Diagnostic, ValidateResult } from "./diagnostics.js";
import type {
  ApplyTransformsFn,
  BuildFlameTreeFn,
  BuildOptionFn,
  BuildWaterfallFn,
  DownsampleFn,
  FlameWidgetDataFn,
  LogTableDataFn,
  ParseFileFn,
  RasterizeFn,
  ReadSnapshotFn,
  RenderFlameSvgFn,
  RenderOptionSvgFn,
  RenderPageFn,
  RenderTableSvgFn,
  RenderWaterfallSvgFn,
  ShapeOfFn,
  SnapshotPathFn,
  SummarizeFn,
  TraceListFn,
  TraceListScatterOptionFn,
  TraceListTableFn,
  WriteSnapshotFn,
} from "./fn.js";
import type { ConnectorRuntime } from "./connectors.js";
import type { Kind, Truncation } from "./model.js";
import type { PanelPayload } from "./payload.js";
import type { ShapeSummary } from "./summaries.js";
import type { ConnectorType, Spec } from "./spec.js";
import type { SourcesConfig } from "./sources.js";

export interface PipelineDeps {
  version: string;
  cwd: string;
  /** Used ONLY by fetch and live; render/validate never call it. */
  clock: { nowMs(): number };
  /** null if the file is absent. */
  loadSources(): SourcesConfig | null;
  /** cli passes createConnectorRuntime with loadEnv(cwd). */
  connectors(config: SourcesConfig): ConnectorRuntime;
  adapters: { parseFile: ParseFileFn };
  snapshots: { path: SnapshotPathFn; read: ReadSnapshotFn; write: WriteSnapshotFn };
  transform: { apply: ApplyTransformsFn; shapeOf: ShapeOfFn; downsample: DownsampleFn };
  profile: { summarize: SummarizeFn };
  echarts: { buildOption: BuildOptionFn; renderSvg: RenderOptionSvgFn };
  flame: { build: BuildFlameTreeFn; widgetData: FlameWidgetDataFn; svg: RenderFlameSvgFn };
  trace: {
    waterfall: BuildWaterfallFn;
    waterfallSvg: RenderWaterfallSvgFn;
    list: TraceListFn;
    listTable: TraceListTableFn;
    listScatter: TraceListScatterOptionFn;
  };
  html: { renderPage: RenderPageFn; tableSvg: RenderTableSvgFn; logTable: LogTableDataFn };
  raster: { rasterize: RasterizeFn };
  themes: Readonly<Record<ThemeName, ThemeTokens>>;
}

export interface FetchOptions {
  dataIds?: string[];
  from?: string;
  to?: string;
  sourceOverrides?: Record<string, string>;
}
export interface FetchEntryResult {
  dataId: string;
  source: string;
  connector: ConnectorType;
  ok: boolean;
  file?: string;
  kind?: Kind;
  count?: number;
  truncation?: Truncation;
  error?: Diagnostic;
}
export interface FetchResult {
  entries: FetchEntryResult[];
  diagnostics: Diagnostic[];
}

export interface RenderOptions {
  formats: Array<"html" | "svg" | "png">;
  theme?: ThemeName;
  outDir?: string;
}
export interface RenderResult {
  outputs: Array<{ format: "html" | "svg" | "png"; file: string; bytes: number }>;
  diagnostics: Diagnostic[];
}
export interface InitResult {
  file: string;
  from?: { file: string } | { source: string };
}

export interface Pipeline {
  profile(path: string): Promise<ShapeSummary>;
  validate(specPath: string): Promise<ValidateResult>;
  fetch(specPath: string, opts: FetchOptions): Promise<FetchResult>;
  render(specPath: string, opts: RenderOptions): Promise<RenderResult>;
  init(specPath: string, from?: string): Promise<InitResult>;
  live(specPath: string): Promise<LiveSession>;
}

export interface PanelRequest {
  from?: string;
  to?: string;
  source?: Record<string, string>;
}
export interface LiveSession {
  readonly spec: Spec;
  readonly sources: SourcesConfig;
  liveHtml(): string;
  panel(panelId: string, req: PanelRequest, signal: AbortSignal): Promise<PanelPayload>;
  saveSnapshot(req: PanelRequest, signal: AbortSignal): Promise<{ files: string[] }>;
}
