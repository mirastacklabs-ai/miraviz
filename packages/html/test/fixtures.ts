import type { PageConfig, PageData, PageInput, PanelConfig, PanelData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import type { ThemeName } from "@miraviz/themes";

export const HOSTILE = "<img src=x onerror=alert(1)></script>&amp;\u2028\"'";

const noTrunc = { truncated: false } as unknown as PanelData["truncation"];

function panelData(extra: Partial<PanelData> = {}): PanelData {
  return { truncation: noTrunc, range: null, notices: [], warnings: [], ...extra };
}

export function echartsPanel(id: string, timeAxis: boolean, title = `Panel ${id}`): PanelConfig {
  return {
    id,
    title,
    rationale: `why ${id}`,
    intent: "trend",
    chart: "line",
    widget: "echarts",
    timeAxis,
    height: 240,
    dataIds: ["d"],
    option: {
      animation: false,
      xAxis: { type: timeAxis ? "time" : "category", axisLabel: { formatter: "$mv:time" } },
      yAxis: { type: "value" },
      series: [{ id: "s0", name: "a", type: "line" }],
    },
  };
}

export function widgetPanel(id: string, widget: "flame" | "waterfall" | "table"): PanelConfig {
  const chart = widget === "flame" ? "flamegraph" : widget;
  return {
    id,
    title: `Panel ${id}`,
    rationale: `why ${id}`,
    intent: "log-table",
    chart,
    widget,
    timeAxis: false,
    height: 300,
    dataIds: ["d"],
  };
}

export function config(
  panels: PanelConfig[],
  theme: ThemeName = "light",
  mode: "snapshot" | "live" = "snapshot",
  over: Partial<PageConfig> = {},
): PageConfig {
  return {
    v: 1,
    mode,
    version: "0.0.0-test",
    title: "Checkout latency",
    ask: "Why is checkout slow?",
    theme,
    tokens: getTheme(theme),
    columns: 2,
    header: {
      sources: ["metrics.json", "prod (prometheus)"],
      range: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-01T01:00:00.000Z" },
      rangeText: "2026-01-01 00:00:00 – 2026-01-01 01:00:00 UTC",
    },
    panels,
    ...over,
  };
}

export function pageData(panels: PanelConfig[]): PageData {
  const out: PageData = { v: 1, panels: {} };
  for (const p of panels) {
    out.panels[p.id] =
      p.widget === "echarts"
        ? panelData({
            seriesData: [
              [
                [1700000000000, 1],
                [1700000060000, 2],
              ],
            ],
            notices: ["showing 1 of 2"],
          })
        : panelData({ widget: { columns: [], rows: [], totalRows: 0, truncated: false } });
  }
  return out;
}

export const MIXED = [
  echartsPanel("cpu", true),
  echartsPanel("mem", true),
  echartsPanel("hist", false),
];

export function input(
  mode: "snapshot" | "live",
  theme: ThemeName,
  panels: PanelConfig[],
  over: Partial<PageConfig> = {},
): PageInput {
  const cfg = config(panels, theme, mode, over);
  return {
    mode,
    config: cfg,
    data: mode === "live" ? { v: 1, panels: {} } : pageData(panels),
    version: "0.0.0-test",
  };
}
