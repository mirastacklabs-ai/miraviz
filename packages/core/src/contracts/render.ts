// contracts §5.5 (ECharts), §5.7 (flame, trace), §5.8 (html), §5.9 (SvgNode).
import type { ThemeTokens } from "@miraviz/themes";
import type { PanelDataset, ProfileUnit } from "./model.js";
import type { PageConfig, PageData } from "./payload.js";
import type { Panel } from "./spec.js";

// ---------- §5.5 ----------
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
/** Plain JSON: no functions, undefined, NaN or Infinity. Formatters are placeholder strings. */
export type EChartsOptionJson = { [k: string]: JsonValue };

export interface EChartsPanelInput {
  panel: Panel;
  inputs: Array<{ dataId: string; data: PanelDataset }>;
  theme: ThemeTokens;
  target: "html" | "svg";
  size: { width: number; height: number };
  /** Render-time reductions, shown as panel notices (D-188). */
  notice?: (text: string) => void;
}

// ---------- §5.7 ----------
export interface FlameNode {
  name: string;
  total: number;
  self: number;
  baselineTotal?: number;
  baselineSelf?: number;
  children: FlameNode[];
}
export interface FlameTree {
  root: FlameNode;
  unit: ProfileUnit;
  diff: boolean;
  totals: { value: number; baseline?: number };
  maxDepth: number;
  /** Frames not built because the tree hit its node cap, counted per sample (D-115); absent when 0. */
  omitted?: number;
}
export interface TraceListRow {
  traceId: string;
  startMs: number;
  durationMs: number;
  rootService: string;
  rootName: string;
  spanCount: number;
  errorCount: number;
}

// ---------- §5.8 ----------
export interface PageInput {
  mode: "snapshot" | "live";
  config: PageConfig;
  data: PageData;
  version: string;
}

// ---------- §5.9 ----------
export type SvgTag =
  | "svg"
  | "g"
  | "defs"
  | "clipPath"
  | "rect"
  | "line"
  | "path"
  | "circle"
  | "polyline"
  | "text"
  | "tspan"
  | "title"
  | "linearGradient"
  | "stop";
export interface SvgElement {
  tag: SvgTag;
  attrs?: Record<string, string | number>;
  children?: SvgNode[];
}
/** Escaped by the serializer. */
export interface SvgText {
  text: string;
}
/** ECharts SSR output ONLY (ids rewritten, §5.5); covered by the hostile-label fixture (§5.8). */
export interface SvgRaw {
  raw: string;
}
export type SvgNode = SvgElement | SvgText | SvgRaw;
