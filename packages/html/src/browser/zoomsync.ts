// Time-based zoom sync between heatmap panels and the other time panels (D-167, D-169). ECharts' own connect syncs
// dataZoom by percent, which only matches when every panel spans the same time range. The heatmap's x axis is a
// category axis of time buckets (D-90) with its own zoom id (so connect never reaches it); this module maps its column
// range to epoch ms (`xAxis.mvTimes`) and applies the same ms window to the other time panels, and back.
// Browser-safe, no network, no randomness.
import type { PanelConfig } from "@miraviz/core";
import type { EchartsInstance } from "./types.js";

/** Id of the heatmap's x dataZoom (same value as HEATMAP_ZOOM_ID in @miraviz/render-echarts). */
const HEATMAP_ZOOM_ID = "mv-heatmap-x";

type Win = [number, number];
interface ZoomItem {
  dataZoomId?: unknown;
  xAxisIndex?: unknown;
  start?: unknown;
  end?: unknown;
  startValue?: unknown;
  endValue?: unknown;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** The column times (epoch ms) of a heatmap chart; null for every other chart. */
function columnTimes(chart: EchartsInstance): number[] | null {
  const o = chart.getOption?.() as
    { xAxis?: Array<{ mvTimes?: unknown }> | { mvTimes?: unknown } } | undefined;
  const x = Array.isArray(o?.xAxis) ? o?.xAxis[0] : o?.xAxis;
  const t = x?.mvTimes;
  return Array.isArray(t) && t.length > 0 && t.every(isNum) ? (t as number[]) : null;
}

function indexToMs(times: number[], i: number): number {
  const last = times.length - 1;
  const c = Math.min(Math.max(i, 0), last);
  const lo = Math.floor(c);
  const hi = Math.min(lo + 1, last);
  return (times[lo] as number) + ((times[hi] as number) - (times[lo] as number)) * (c - lo);
}

function msToIndex(times: number[], ms: number): number {
  const last = times.length - 1;
  if (ms <= (times[0] as number)) return 0;
  if (ms >= (times[last] as number)) return last;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] as number) <= ms) lo = mid;
    else hi = mid;
  }
  const a = times[lo] as number;
  const b = times[hi] as number;
  return lo + (b === a ? 0 : (ms - a) / (b - a));
}

/** The zoom window of an event: the batch item's own numeric startValue/endValue first (a toolbox brush lives in an
 *  internal dataZoom model that `getOption().dataZoom[0]` does not reflect), else the chart's x dataZoom option. */
function zoomItem(chart: EchartsInstance, params: unknown): ZoomItem | null {
  const p = params as { batch?: unknown[] } | null;
  const item = (Array.isArray(p?.batch) ? p?.batch[0] : params) as ZoomItem | null;
  if (item !== null && item !== undefined && isNum(item.startValue) && isNum(item.endValue))
    return item;
  const zs = (chart.getOption?.() as { dataZoom?: ZoomItem[] } | undefined)?.dataZoom ?? [];
  const dz =
    zs.find(
      (z) => z.xAxisIndex === 0 || (Array.isArray(z.xAxisIndex) && z.xAxisIndex.includes(0)),
    ) ?? zs[0];
  return dz !== undefined && isNum(dz.startValue) && isNum(dz.endValue) ? dz : null;
}

/** The chart's current x window in epoch ms (a heatmap's column range mapped through its times); null when unknown.
 *  `heatmap`: the panel config says heatmap, so without usable column times the window is unknown, never raw indices. */
export function zoomWindowMs(chart: EchartsInstance, params: unknown, heatmap = false): Win | null {
  const z = zoomItem(chart, params);
  if (z === null || !isNum(z.startValue) || !isNum(z.endValue)) return null;
  const times = columnTimes(chart);
  if (times === null) return heatmap ? null : [z.startValue, z.endValue];
  return [indexToMs(times, z.startValue), indexToMs(times, z.endValue)];
}

/** True for a heatmap event that is not the heatmap's own zoom: ECharts' connect re-dispatches another chart's zoom
 *  (e.g. a line's toolbox brush, in epoch ms) to every chart in the group, and the receiver emits an event for it even
 *  though no zoom model matched. Its values are not column indices, so it must never be read or forwarded (D-169). */
export function isForeignZoom(params: unknown, heatmap: boolean): boolean {
  if (!heatmap) return false;
  const p = params as { batch?: unknown[] } | null;
  const item = (Array.isArray(p?.batch) ? p?.batch[0] : params) as ZoomItem | null;
  return typeof item?.dataZoomId === "string" && item.dataZoomId !== HEATMAP_ZOOM_ID;
}

/** True when the event is a zoom reset (the full 0..100 range). */
export function isZoomReset(params: unknown): boolean {
  const p = params as { batch?: unknown[] } | null;
  const item = (Array.isArray(p?.batch) ? p?.batch[0] : params) as ZoomItem | null;
  return item?.start === 0 && item?.end === 100;
}

function apply(target: EchartsInstance, win: Win | "reset", heatmap: boolean): void {
  const times = columnTimes(target);
  if (heatmap && times === null) return; // a heatmap without column times: never send ms as an index
  const heat = times !== null;
  const base = heat ? { dataZoomId: HEATMAP_ZOOM_ID } : { dataZoomIndex: 0 };
  const range =
    win === "reset"
      ? { start: 0, end: 100 }
      : heat
        ? { startValue: msToIndex(times, win[0]), endValue: msToIndex(times, win[1]) }
        : { startValue: win[0], endValue: win[1] };
  // silent: no event, so the receiving chart does not echo the zoom back or re-broadcast it
  target.dispatchAction?.({ type: "dataZoom", ...base, ...range }, { silent: true });
}

/** Keeps heatmap panels and the other time panels on the same ms window. Line-to-line sync stays with ECharts'
 *  connect; a line zoom is mirrored to the heatmaps, a heatmap zoom to every other time panel. */
export function bridgeZoom(
  panels: readonly PanelConfig[],
  charts: ReadonlyMap<string, EchartsInstance>,
  id: string,
  chart: EchartsInstance,
): void {
  const heatmap = (pid: string): boolean => panels.find((p) => p.id === pid)?.chart === "heatmap";
  const self = heatmap(id);
  chart.on?.("datazoom", (params) => {
    if (isForeignZoom(params, self)) return;
    const win = isZoomReset(params) ? "reset" : zoomWindowMs(chart, params, self);
    if (win === null) return;
    for (const p of panels) {
      const t = charts.get(p.id);
      if (!p.timeAxis || p.id === id || t === undefined) continue;
      if (self || heatmap(p.id)) apply(t, win, heatmap(p.id));
    }
  });
}
