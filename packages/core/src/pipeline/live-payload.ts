// contracts §6: one PanelPayload per panel (transforms → downsample → widget data) for the live session (P9):
// live panels and the in-memory page of "Save snapshot". P3 (#21) has its own `buildPanel` for `render`; the two
// should be merged into one builder once both have landed.
import { basename } from "node:path";
import type { ThemeTokens } from "@miraviz/themes";
import {
  LIVE_LOG_TABLE_MAX_BYTES,
  SNAPSHOT_LOG_MESSAGE_MAX,
  SNAPSHOT_LOG_TABLE_MAX_ROWS,
} from "../constants.js";
import type {
  Chart,
  Dataset,
  Diagnostic,
  EChartsOptionJson,
  Panel,
  PanelConfig,
  PanelData,
  PanelDataset,
  PanelPayload,
  PipelineDeps,
  SourceDef,
  SourcesConfig,
  Spec,
  TraceData,
  Truncation,
  WidgetType,
} from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { formatTime } from "../format.js";
import { splitOption } from "../payload.js";
import { ERROR_CODES } from "../registry.js";
import { sanitizeText } from "../helpers/text.js";

/** §3.7: the time-axis charts (LTTB list); the trace-list scatter is added by `panelTimeAxis`. */
const TIME_AXIS_CHARTS: ReadonlySet<Chart> = new Set<Chart>([
  "line",
  "area",
  "area-stacked",
  "bar",
  "bar-stacked",
  "line-dual-axis",
]);
/** SVG waterfall row cap (§5.7); the HTML panel height uses the same cap. */
const WATERFALL_MAX_ROWS = 500;
/** Live log tables (§6). */
const LIVE_LOG_MESSAGE_MAX = 2000;

export const asArray = (d: string | string[]): string[] => (typeof d === "string" ? [d] : d);

/** The panel's data ids plus every `diff` baseline, without duplicates, in that order. */
export function panelInputIds(panel: Panel): string[] {
  const ids = [...asArray(panel.data)];
  for (const t of panel.transform ?? []) {
    if (t.op === "diff" && !ids.includes(t.baseline)) ids.push(t.baseline);
  }
  return ids;
}

/** Chart → widget (§6). */
export function panelWidget(panel: Panel): WidgetType {
  switch (panel.chart) {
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

export function panelTimeAxis(panel: Panel): boolean {
  if (panel.intent === "trace-list") return panel.chart === "scatter";
  return TIME_AXIS_CHARTS.has(panel.chart);
}

/** Height before any data is known (flame/waterfall: computed from data in `buildPanelPayload`). */
function defaultHeight(panel: Panel, theme: ThemeTokens): number {
  return panel.chart === "stat" ? theme.size.statHeight : theme.size.panelHeight;
}

/** PanelConfig without data-derived parts (`option`, computed heights): the live page's initial config. */
export function basePanelConfig(panel: Panel, theme: ThemeTokens): PanelConfig {
  return {
    id: panel.id,
    title: panel.title,
    rationale: panel.rationale,
    intent: panel.intent,
    chart: panel.chart,
    widget: panelWidget(panel),
    timeAxis: panelTimeAxis(panel),
    height: defaultHeight(panel, theme),
    dataIds: asArray(panel.data),
  };
}

/** `header.sources` (§6): per data entry, in spec order, "<file basename>" or "<source> (<connector>)". */
export function headerSources(
  spec: Spec,
  sources: SourcesConfig,
  overrides: Readonly<Record<string, string>> = {},
): string[] {
  return Object.keys(spec.data).map((id) => {
    const e = spec.data[id];
    if (e === undefined) return "";
    if (!("source" in e)) return basename(e.file);
    const name = Object.hasOwn(overrides, id) ? (overrides[id] as string) : e.source;
    const def = Object.hasOwn(sources.sources, name)
      ? (sources.sources[name] as SourceDef)
      : undefined;
    return def === undefined ? name : `${name} (${def.type})`;
  });
}

/** min..max timestamp of a dataset in ms, or null (profiles, empty data). */
export function datasetExtent(d: Dataset): { fromMs: number; toMs: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  const see = (t: number): void => {
    if (!Number.isFinite(t)) return;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  };
  switch (d.kind) {
    case "metric":
      for (const s of d.series) for (const [t] of s.points) see(t);
      break;
    case "log":
      for (const e of d.entries) see(e.ts);
      break;
    case "trace":
      for (const s of d.spans) {
        see(Number(s.startNs / 1_000_000n));
        see(Number(s.endNs / 1_000_000n));
      }
      break;
    case "profile":
      break;
  }
  return lo <= hi ? { fromMs: lo, toMs: hi } : null;
}

/** `header.range` and `header.rangeText` (§6) from a union of ranges. */
export function headerRange(ranges: Array<{ fromMs: number; toMs: number } | null>): {
  range: { from: string; to: string } | null;
  rangeText: string;
} {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of ranges) {
    if (r === null) continue;
    lo = Math.min(lo, r.fromMs);
    hi = Math.max(hi, r.toMs);
  }
  if (!(lo <= hi)) return { range: null, rangeText: "" };
  return {
    range: { from: new Date(lo).toISOString(), to: new Date(hi).toISOString() },
    rangeText: `${formatTime(lo, "s")} – ${formatTime(hi, "s")} UTC`,
  };
}

/** Panel cell width in px (the `composeSvg` grid formula, §5.9). */
export function cellWidth(theme: ThemeTokens, columns: number): number {
  return Math.floor((theme.size.pageWidth - (columns + 1) * theme.space.gap) / columns);
}

const thousands = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function unionTruncation(list: Truncation[]): Truncation {
  const seen = new Map<string, { limit: Truncation["hits"][number]["limit"]; max: number }>();
  for (const t of list) for (const h of t.hits) seen.set(`${h.limit}\u0000${h.max}`, h);
  const hits = [...seen.values()].sort((a, b) =>
    a.limit < b.limit ? -1 : a.limit > b.limit ? 1 : a.max - b.max,
  );
  return { truncated: list.some((t) => t.truncated), hits };
}

function truncatedWarnings(id: string, t: Truncation, file: string): Diagnostic[] {
  if (!t.truncated) return [];
  const info = ERROR_CODES.W_TRUNCATED;
  return t.hits.map((h) => ({
    code: "W_TRUNCATED" as const,
    severity: "warning" as const,
    pointer: `/data/${id}`,
    message: `data was truncated at ${h.limit}=${h.max}`,
    ...(info.suggestion !== undefined ? { suggestion: info.suggestion } : {}),
    file,
  }));
}

function mismatch(panel: Panel, kind: string, index: number, file: string): MiravizError {
  return new MiravizError(
    "E_SIGNAL_CHART_MISMATCH",
    `chart "${panel.chart}" cannot show ${kind} data`,
    {
      pointer: `/panels/${index}/chart`,
      file,
    },
  );
}

export interface PanelBuildInput {
  spec: Spec;
  specFile: string;
  panelIndex: number;
  /** Every loaded data entry the panel needs (its data ids and diff baselines). */
  entries: Readonly<Record<string, Dataset>>;
  /** TransformContext.range and PanelData.range (null for timeless panels). */
  range: { fromMs: number; toMs: number } | null;
  mode: "snapshot" | "live";
  theme: ThemeTokens;
  columns: number;
}

/** Transforms each input, downsamples it, and builds the widget payload (§6). Semantic rules are not run here. */
export function buildPanelPayload(deps: PipelineDeps, input: PanelBuildInput): PanelPayload {
  const { spec, specFile, panelIndex, entries, range, mode, theme } = input;
  const panel = spec.panels[panelIndex] as Panel;
  const ids = asArray(panel.data);
  const ctx = range === null ? { entries } : { entries, range };
  const outputs = ids.map((id) => {
    const d = entries[id];
    if (d === undefined) throw new MiravizError("E_INTERNAL", `data entry "${id}" is not loaded`);
    const out = deps.transform.apply(d, panel.transform ?? [], ctx);
    if (!out.ok) throw new MiravizError([{ ...out.error, file: out.error.file ?? specFile }]);
    return { dataId: id, data: deps.transform.downsample(out.output, panel.chart) };
  });

  const inputIds = panelInputIds(panel);
  const loaded = inputIds.flatMap((id) =>
    entries[id] !== undefined ? [[id, entries[id]] as const] : [],
  );
  const config: PanelConfig = basePanelConfig(panel, theme);
  const data: PanelData = {
    truncation: unionTruncation(loaded.map(([, d]) => d.truncation)),
    range,
    notices: [],
    warnings: loaded.flatMap(([id, d]) => truncatedWarnings(id, d.truncation, specFile)),
  };

  const widget = panelWidget(panel);
  const kinds = outputs.map((o) => o.data.kind);
  const only = (k: PanelDataset["kind"][]): void => {
    const bad = kinds.find((x) => !k.includes(x));
    if (bad !== undefined) throw mismatch(panel, bad, panelIndex, specFile);
  };
  const first = outputs[0]?.data as PanelDataset;

  if (widget === "echarts") {
    let option: EChartsOptionJson;
    if (panel.intent === "trace-list") {
      only(["trace"]);
      option = deps.trace.listScatter(deps.trace.list(first as TraceData), theme, "html");
    } else {
      only(["metric"]);
      option = deps.echarts.buildOption({
        panel,
        inputs: outputs,
        theme,
        target: "html",
        size: { width: cellWidth(theme, input.columns), height: config.height },
      });
    }
    const split = splitOption(option);
    config.option = split.option;
    data.seriesData = split.seriesData;
  } else if (widget === "table") {
    only(["log", "trace"]);
    if (first.kind === "log") {
      const caps =
        mode === "live"
          ? { maxBytes: LIVE_LOG_TABLE_MAX_BYTES, messageMax: LIVE_LOG_MESSAGE_MAX }
          : { maxRows: SNAPSHOT_LOG_TABLE_MAX_ROWS, messageMax: SNAPSHOT_LOG_MESSAGE_MAX };
      const t = deps.html.logTable(first, caps);
      if (t.truncated) {
        data.notices.push(`showing ${thousands(t.rows.length)} of ${thousands(t.totalRows)} lines`);
      }
      data.widget = t;
    } else {
      data.widget = deps.trace.listTable(deps.trace.list(first as TraceData));
    }
  } else if (widget === "waterfall") {
    only(["trace"]);
    const w = deps.trace.waterfall(first as TraceData);
    if (w.traceCount > 1) data.notices.push(`trace 1 of ${thousands(w.traceCount)}`);
    config.height =
      Math.max(1, Math.min(w.spans.length, WATERFALL_MAX_ROWS)) * theme.size.waterfallRowHeight;
    data.widget = w;
  } else {
    only(["profile", "profile-diff"]);
    const tree = deps.flame.build(
      first as Extract<PanelDataset, { kind: "profile" | "profile-diff" }>,
    );
    config.height = (tree.maxDepth + 1) * theme.size.flameRowHeight;
    data.widget = deps.flame.widgetData(tree);
  }
  data.notices = data.notices.map((n) => sanitizeText(n, 300));
  return { config, data };
}
