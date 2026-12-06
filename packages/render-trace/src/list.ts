// contracts §5.7 / §6: trace list rows, table and scatter option (render-echarts draws the option, §3.6).
import {
  roundSig,
  type EChartsOptionJson,
  type JsonValue,
  type TableData,
  type TraceData,
  type TraceListRow,
} from "@miraviz/core";
import type { ThemeTokens } from "@miraviz/themes";
import { groupTraces, rootOf } from "./model.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One row per trace, startMs descending, then traceId. */
export function traceList(d: TraceData): TraceListRow[] {
  const rows = groupTraces(d).map((t): TraceListRow => {
    const root = rootOf(t);
    return {
      traceId: t.traceId,
      startMs: Number(t.startNs / 1_000_000n),
      durationMs: roundSig(Number(t.endNs - t.startNs) / 1e6, 12),
      rootService: root.service,
      rootName: root.name,
      spanCount: t.spans.length,
      errorCount: t.spans.filter((s) => s.status === "error").length,
    };
  });
  return rows.sort((a, b) => b.startMs - a.startMs || cmp(a.traceId, b.traceId));
}

export function traceListTable(rows: TraceListRow[]): TableData {
  return {
    columns: [
      { key: "start", label: "Start", type: "time" },
      { key: "traceId", label: "Trace ID", type: "text" },
      { key: "service", label: "Service", type: "text" },
      { key: "root", label: "Root", type: "text" },
      { key: "duration", label: "Duration", type: "duration" },
      { key: "spans", label: "Spans", type: "number" },
      { key: "errors", label: "Errors", type: "number" },
    ],
    rows: rows.map((r) => [
      r.startMs,
      r.traceId,
      r.rootService === "" ? "(unknown)" : r.rootService,
      r.rootName,
      r.durationMs,
      r.spanCount,
      r.errorCount,
    ]),
    totalRows: rows.length,
    truncated: false,
  };
}

/** Scatter of trace duration (ms) over root start time, one series per root service (sorted; palette by index). */
export function traceListScatterOption(
  rows: TraceListRow[],
  theme: ThemeTokens,
  target: "html" | "svg",
): EChartsOptionJson {
  const services = [...new Set(rows.map((r) => r.rootService))].sort(cmp);
  const name = (s: string): string => (s === "" ? "(unknown)" : s);
  const text = {
    color: theme.color.textMuted,
    fontFamily: theme.font.sans,
    fontSize: theme.font.sizeSmall,
  };
  const byService = new Map<string, TraceListRow[]>();
  for (const r of rows) {
    const l = byService.get(r.rootService);
    if (l === undefined) byService.set(r.rootService, [r]);
    else l.push(r);
  }
  const series = services.map((svc, i): JsonValue => {
    const color = theme.palette[i % theme.palette.length] as string;
    return {
      id: `s${i}`,
      name: name(svc),
      type: "scatter",
      symbolSize: 8,
      itemStyle: { color, opacity: 0.85 },
      data: (byService.get(svc) ?? []).map((r) => [r.startMs, r.durationMs]),
    };
  });
  const option: { [k: string]: JsonValue } = {
    animation: false,
    useUTC: true,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    grid: { left: 8, right: 16, top: services.length > 1 ? 36 : 16, bottom: 8, containLabel: true },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: theme.color.axis } },
      axisTick: { lineStyle: { color: theme.color.axis } },
      axisLabel: { ...text, formatter: "$mv:time" },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      axisLabel: { ...text, formatter: "$mv:value:milliseconds" },
      splitLine: { lineStyle: { color: theme.color.grid } },
    },
    series,
  };
  if (services.length > 1) {
    option["legend"] = {
      type: "scroll",
      top: 4,
      left: 8,
      data: services.map(name),
      textStyle: text,
    };
  }
  if (target === "html") {
    option["tooltip"] = {
      trigger: "item",
      backgroundColor: theme.color.tooltipBg,
      borderColor: theme.color.border,
      textStyle: {
        color: theme.color.tooltipText,
        fontFamily: theme.font.sans,
        fontSize: theme.font.sizeSmall,
      },
      formatter: "$mv:tooltip:milliseconds",
    };
    option["dataZoom"] = [{ type: "inside", xAxisIndex: 0, filterMode: "none" }];
    option["toolbox"] = {
      right: 8,
      top: 0,
      itemSize: 12,
      feature: { dataZoom: { yAxisIndex: "none", filterMode: "none" } },
    };
  }
  return option;
}
