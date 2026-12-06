// contracts §6: panel payload format.
import type { ThemeName, ThemeTokens } from "@miraviz/themes";
import type { Diagnostic } from "./diagnostics.js";
import type { ProfileUnit, SpanStatus, Truncation } from "./model.js";
import type { EChartsOptionJson, JsonValue } from "./render.js";
import type { Chart, ConnectorType, Intent } from "./spec.js";

export type WidgetType = "echarts" | "flame" | "waterfall" | "table";

export interface PageConfig {
  v: 1;
  mode: "snapshot" | "live";
  version: string;
  title: string;
  ask: string;
  theme: ThemeName;
  tokens: ThemeTokens;
  columns: 1 | 2 | 3 | 4;
  header: {
    sources: string[];
    range: { from: string; to: string } | null;
    rangeText: string;
  };
  panels: PanelConfig[];
  live?: LiveConfig;
}
export interface PanelConfig {
  id: string;
  title: string;
  rationale: string;
  intent: Intent;
  chart: Chart;
  widget: WidgetType;
  timeAxis: boolean;
  height: number;
  dataIds: string[];
  option?: EChartsOptionJson;
}
export interface PageData {
  v: 1;
  panels: Record<string, PanelData>;
}
export interface PanelData {
  truncation: Truncation;
  range: { fromMs: number; toMs: number } | null;
  notices: string[];
  warnings: Diagnostic[];
  seriesData?: JsonValue[][];
  widget?: FlameWidgetData | WaterfallData | TableData;
}
export interface PanelPayload {
  config: PanelConfig;
  data: PanelData;
}

// ---------- widget data ----------
export interface FlameWidgetData {
  unit: ProfileUnit;
  diff: boolean;
  totals: { value: number; baseline?: number };
  names: string[];
  /** Pre-order DFS, children by name. Non-diff: [nameIdx, depth, total, self].
   *  Diff: [nameIdx, depth, total, self, baselineTotal, baselineSelf]. Root ("all") is depth 0. */
  nodes: number[][];
  /** Frames dropped by the depth/frame caps (absent when 0). */
  omitted?: number;
  /** Diff only: frames present only in the baseline, not drawn (absent when 0). */
  baselineOnly?: number;
}
export interface WaterfallSpan {
  id: string;
  parent: number;
  depth: number;
  name: string;
  service: number;
  startUs: number;
  durationUs: number;
  status: SpanStatus;
  critical: boolean;
  attrs: Array<[string, string]>;
}
export interface WaterfallData {
  traceId: string;
  start: string;
  durationUs: number;
  traceCount: number;
  services: string[];
  spans: WaterfallSpan[];
}
export interface TableColumn {
  key: string;
  label: string;
  type: "time" | "text" | "number" | "level" | "duration";
  dict?: string[];
}
export interface TableData {
  columns: TableColumn[];
  rows: Array<Array<string | number | null>>;
  totalRows: number;
  truncated: boolean;
}

// ---------- live only ----------
export interface LiveConfig {
  apiBase: "/api";
  initialRange: { from: string; to: string } | null;
  timePresets: string[];
  refreshIntervalsSec: number[];
  entries: Record<
    string,
    {
      type: ConnectorType | "file";
      source?: string;
      options: string[];
      timeless: boolean;
    }
  >;
  panels: Record<string, { timeless: boolean }>;
}
