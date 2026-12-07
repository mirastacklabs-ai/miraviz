// contracts §6: builds one panel's payload (and, for static SVG, its body) from already transformed datasets.
// Shared by `render` (P3) and the live panel (P9). Pure apart from the injected stage functions.
import type { ThemeTokens } from "@miraviz/themes";
import type {
  Chart,
  Diagnostic,
  EChartsOptionJson,
  FlameWidgetData,
  LogData,
  Panel,
  PanelConfig,
  PanelDataset,
  PanelPayload,
  PipelineDeps,
  SvgNode,
  TableData,
  TraceData,
  Truncation,
  WaterfallData,
  WidgetType,
} from "../contracts/index.js";
import {
  SNAPSHOT_LOG_MESSAGE_MAX,
  SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES,
  SNAPSHOT_LOG_TABLE_MAX_ROWS,
} from "../constants.js";
import { logTableNotice } from "../helpers/text.js";
import { MiravizError } from "../errors.js";
import { splitOption } from "../payload.js";

/** Time-axis charts (contracts §3.7). The trace-list scatter is also a time axis (§6). */
const TIME_AXIS_CHARTS: ReadonlySet<Chart> = new Set<Chart>([
  "line",
  "area",
  "area-stacked",
  "bar",
  "bar-stacked",
  "line-dual-axis",
]);

/** SVG waterfalls show at most this many span rows (§5.7); tables at most `TABLE_SVG_ROWS`. */
const WATERFALL_SVG_ROWS = 500;
const TABLE_SVG_ROWS = 50;
/** Flame panels are at most this many rows tall (D-61): same cap as `FLAME_MAX_DEPTH` (128) in
 *  @miraviz/render-flame (PR3; not imported until it is on main), so a deep profile cannot build a huge SVG. */
export const FLAME_MAX_ROWS = 128;

/** Raw SVG from the echarts stage must be inert: no scripts, event attributes or external references (§11). */
const UNSAFE_SVG = [
  /<\s*script/i,
  /<\s*foreignObject/i,
  // Inside a tag only: escaped label text such as "one=1" or "url(x)" is harmless.
  /<[a-z][^>]*\son[a-z]+\s*=/i,
  /<[a-z][^>]*[\s:]href\s*=\s*["']?\s*(?!#)/i,
  /<[a-z][^>]*url\(\s*["']?\s*(?!#)/i,
  // C-Q02: animation elements can set an href or script URL without an href attribute.
  /<\s*(set|animate|animateTransform|animateMotion)\b/i,
  /attributeName\s*=\s*["']?\s*(xlink:)?href/i,
  /javascript\s*:/i,
];
/** Tags ECharts' SVG renderer emits (C-Q02: an allowlist, so `<set>`, `<animate>`, `<a>`, `<image>`, `<style>` etc. fail). */
const RAW_SVG_TAGS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "path",
  "text",
  "tspan",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "defs",
  "clipPath",
  "linearGradient",
  "radialGradient",
  "stop",
  "title",
  "use",
  "mask",
  "pattern",
  "style", // class rules only: its content is checked below
]);
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
function checkRawSvg(svg: string): string {
  let badTag = false;
  for (const m of svg.matchAll(/<\s*\/?\s*([a-zA-Z][\w:-]*)/g)) {
    if (!RAW_SVG_TAGS.has(m[1] as string)) {
      badTag = true;
      break;
    }
  }
  if (!badTag) {
    for (const m of svg.matchAll(STYLE_BLOCK)) {
      if (/@import|url\s*\(|\\|expression\s*\(/i.test(m[1] as string)) badTag = true;
    }
  }
  if (badTag || UNSAFE_SVG.some((re) => re.test(svg))) {
    throw new MiravizError("E_INTERNAL", "chart SVG failed the safety check", {
      suggestion: "please report this with the spec",
    });
  }
  return svg;
}

/** The pixel height of a stage's static SVG body when it is a sized `<svg>` element (flame, waterfall); else `fallback`. */
function bodyHeight(body: SvgNode, fallback: number): number {
  const h = "tag" in body && body.tag === "svg" ? body.attrs?.["height"] : undefined;
  return typeof h === "number" && Number.isFinite(h) && h > 0 ? h : fallback;
}

export type PanelStages = Pick<PipelineDeps, "echarts" | "flame" | "trace" | "html">;

export interface PanelInput {
  dataId: string;
  data: PanelDataset;
  /** The entry's range in ms: provenance range, else data extent; null when the entry has none. */
  range: { fromMs: number; toMs: number } | null;
}

export function widgetOf(chart: Chart): WidgetType {
  switch (chart) {
    case "table":
      return "table";
    case "waterfall":
      return "waterfall";
    case "flamegraph":
      return "flame";
    default:
      return "echarts";
  }
}

export function isTimeAxis(panel: Pick<Panel, "chart" | "intent">): boolean {
  return (
    TIME_AXIS_CHARTS.has(panel.chart) ||
    (panel.chart === "scatter" && panel.intent === "trace-list")
  );
}

function unionTruncation(inputs: readonly PanelInput[]): Truncation {
  const byLimit = new Map<string, Truncation["hits"][number]>();
  for (const i of inputs) {
    for (const h of i.data.truncation.hits) if (!byLimit.has(h.limit)) byLimit.set(h.limit, h);
  }
  const hits = [...byLimit.values()].sort((a, b) =>
    a.limit < b.limit ? -1 : a.limit > b.limit ? 1 : 0,
  );
  return { truncated: hits.length > 0, hits };
}

function unionRange(inputs: readonly PanelInput[]): { fromMs: number; toMs: number } | null {
  let r: { fromMs: number; toMs: number } | null = null;
  for (const i of inputs) {
    if (i.range === null) continue;
    r =
      r === null
        ? { fromMs: i.range.fromMs, toMs: i.range.toMs }
        : { fromMs: Math.min(r.fromMs, i.range.fromMs), toMs: Math.max(r.toMs, i.range.toMs) };
  }
  return r;
}

function single<K extends PanelDataset["kind"]>(
  panel: Panel,
  inputs: readonly PanelInput[],
  kind: K,
): Extract<PanelDataset, { kind: K }> {
  const d = inputs[0]?.data;
  if (d === undefined || d.kind !== kind) {
    throw new MiravizError("E_SIGNAL_CHART_MISMATCH", `panel "${panel.id}" needs ${kind} data`, {
      pointer: "/chart",
    });
  }
  return d as Extract<PanelDataset, { kind: K }>;
}

export interface BuiltPanel {
  payload: PanelPayload;
  /** Present only for `target: "svg"`. */
  body?: SvgNode;
}

/**
 * Builds the payload for one panel. `target: "html"` fills `config.option` (series data split out) and
 * `data.seriesData`; `target: "svg"` additionally returns the static SVG body (`bodyWidth` px wide).
 * `panelIndex` namespaces SSR ids (§5.5, §5.9).
 */
export function buildPanel(
  stages: PanelStages,
  theme: ThemeTokens,
  panel: Panel,
  inputs: readonly PanelInput[],
  opts: {
    target: "html" | "svg";
    panelIndex: number;
    bodyWidth: number;
    /** Log-table row cap; default `SNAPSHOT_LOG_TABLE_MAX_ROWS` (live mode passes its own). */
    logMaxRows?: number;
    /** Live mode (§6): replaces the log-table caps (byte budget, 2000-char messages); wins over `logMaxRows`. */
    logCaps?: { maxRows?: number; maxBytes?: number; messageMax: number };
  },
): BuiltPanel {
  const { target, panelIndex, bodyWidth } = opts;
  const widget = widgetOf(panel.chart);
  const dataIds = inputs.map((i) => i.dataId);
  const truncation = unionTruncation(inputs);
  const notices: string[] = truncation.hits.map((h) => `data truncated at ${h.limit}=${h.max}`);
  const warnings: Diagnostic[] = inputs
    .filter((i) => i.data.truncation.truncated)
    .map((i) => ({
      code: "W_TRUNCATED",
      severity: "warning",
      pointer: `/data/${i.dataId}`,
      message: `data "${i.dataId}" was truncated at a fetch limit`,
      suggestion: "aggregate in the query or narrow the range",
    }));

  let height = theme.size.panelHeight;
  let option: EChartsOptionJson | undefined;
  let widgetData: FlameWidgetData | WaterfallData | TableData | undefined;
  let body: SvgNode | undefined;
  const wantSvg = target === "svg";

  if (widget === "echarts") {
    height = panel.chart === "stat" ? theme.size.statHeight : theme.size.panelHeight;
    const size = { width: bodyWidth, height };
    if (panel.intent === "trace-list") {
      const rows = stages.trace.list(single(panel, inputs, "trace"));
      option = stages.trace.listScatter(rows, theme, target);
    } else {
      option = stages.echarts.buildOption({
        panel,
        inputs: inputs.map((i) => ({ dataId: i.dataId, data: i.data })),
        theme,
        target,
        size,
      });
    }
    if (wantSvg) body = { raw: checkRawSvg(stages.echarts.renderSvg(option, size, panelIndex)) };
  } else if (widget === "flame") {
    const d = inputs[0]?.data;
    if (d === undefined || (d.kind !== "profile" && d.kind !== "profile-diff")) {
      throw new MiravizError("E_SIGNAL_CHART_MISMATCH", `panel "${panel.id}" needs profile data`, {
        pointer: "/chart",
      });
    }
    const tree = stages.flame.build(d);
    widgetData = stages.flame.widgetData(tree);
    height = (Math.min(tree.maxDepth, FLAME_MAX_ROWS - 1) + 1) * theme.size.flameRowHeight;
    if (wantSvg) {
      body = stages.flame.svg(tree, theme, bodyWidth);
      height = bodyHeight(body, height); // C2-Q03: includes the note rows
    }
  } else if (widget === "waterfall") {
    const w = stages.trace.waterfall(single(panel, inputs, "trace") as TraceData);
    widgetData = w;
    if (w.traceCount > 1) notices.push(`trace 1 of ${w.traceCount}`);
    height = (Math.min(w.spans.length, WATERFALL_SVG_ROWS) + 1) * theme.size.waterfallRowHeight;
    if (wantSvg) {
      body = stages.trace.waterfallSvg(w, theme, bodyWidth);
      height = bodyHeight(body, height); // C2-Q02: includes the legend, "more spans" and "trace 1 of N" rows
    }
  } else {
    let table: TableData;
    if (panel.intent === "log-table") {
      const log: LogData = single(panel, inputs, "log");
      table = stages.html.logTable(
        log,
        opts.logCaps ?? {
          maxRows: opts.logMaxRows ?? SNAPSHOT_LOG_TABLE_MAX_ROWS,
          // D-75: the snapshot path also keeps the page-escaped JSON within budget (live passes its own caps)
          ...(opts.logMaxRows === undefined
            ? { maxPageBytes: SNAPSHOT_LOG_TABLE_MAX_PAGE_BYTES }
            : {}),
          messageMax: SNAPSHOT_LOG_MESSAGE_MAX,
        },
      );
      const notice = logTableNotice(table, log.truncation.truncated);
      if (notice !== null) notices.push(notice);
    } else {
      table = stages.trace.listTable(stages.trace.list(single(panel, inputs, "trace")));
    }
    widgetData = table;
    height =
      (Math.max(1, Math.min(table.rows.length, TABLE_SVG_ROWS)) + 1) * theme.size.tableRowHeight;
    if (wantSvg) body = stages.html.tableSvg(table, theme, bodyWidth, TABLE_SVG_ROWS);
  }

  const config: PanelConfig = {
    id: panel.id,
    title: panel.title,
    rationale: panel.rationale,
    intent: panel.intent,
    chart: panel.chart,
    widget,
    timeAxis: isTimeAxis(panel),
    height,
    dataIds,
  };
  const data: PanelPayload["data"] = {
    truncation,
    range: unionRange(inputs),
    notices,
    warnings,
  };
  if (option !== undefined) {
    const split = splitOption(option);
    config.option = split.option;
    data.seriesData = split.seriesData;
  }
  if (widgetData !== undefined) data.widget = widgetData;
  return body === undefined ? { payload: { config, data } } : { payload: { config, data }, body };
}
