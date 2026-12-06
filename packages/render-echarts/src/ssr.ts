import * as echarts from "echarts/core";
import {
  BarChart,
  BoxplotChart,
  GaugeChart,
  HeatmapChart,
  LineChart,
  ScatterChart,
} from "echarts/charts";
import { GridComponent, LegendComponent, VisualMapComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { hydrateOption, type EChartsOptionJson } from "@miraviz/core";

// Only what the SSR charts need (tree-shaken): line/area, bar, stat (gauge tiles), scatter, heatmap (with its visual map), boxplot, axes and the legend.
echarts.use([
  LineChart,
  BarChart,
  GaugeChart,
  ScatterChart,
  HeatmapChart,
  BoxplotChart,
  GridComponent,
  LegendComponent,
  VisualMapComponent,
  SVGRenderer,
]);

/** A `<style>` block (its CSS may contain `>`), or any other tag. Text between tokens is never touched: it is
 *  escaped, so it never contains `<` or `>`. */
const TOKEN = /<style\b[^<>]*>[\s\S]*?<\/style>|<[^<>]*>/g;
const CLASS = /\bzr\d+-cls-\d+/g;

/** Rewrites zrender's process-wide SSR ids to `p<panelIndex>-<n>` (n = first occurrence in document order) and
 *  every reference to them. zrender also puts its instance counter into class names (`zr<N>-cls-<k>`, in `class`
 *  attributes and in the `<style>` block's selectors) and the class index is process-wide too; both are renumbered
 *  as `p<panelIndex>-cls-<n>` (n = first occurrence in document order) so the output is byte-stable.
 *  `<style>` blocks only get the class renumbering (they carry no ids). */
export function rewriteSvgIds(svg: string, panelIndex: number): string {
  const ids = new Map<string, string>();
  const idAttr = /(^|[\s])id="([^"]*)"/g;
  for (const tag of svg.match(TOKEN) ?? []) {
    if (tag.startsWith("<style")) continue;
    for (const m of tag.matchAll(idAttr)) {
      const id = m[2] as string;
      if (!ids.has(id)) ids.set(id, `p${panelIndex}-${ids.size}`);
    }
  }
  const classes = new Map<string, string>();
  const renameClasses = (text: string): string =>
    text.replace(CLASS, (c) => {
      let to = classes.get(c);
      if (to === undefined) {
        to = `p${panelIndex}-cls-${classes.size}`;
        classes.set(c, to);
      }
      return to;
    });
  const map = (id: string): string | undefined => ids.get(id);
  return svg.replace(TOKEN, (tag) =>
    tag.startsWith("<style")
      ? renameClasses(tag)
      : renameClasses(tag)
          .replace(/(^|[\s])id="([^"]*)"/g, (all, pre: string, id: string) => {
            const to = map(id);
            return to === undefined ? all : `${pre}id="${to}"`;
          })
          .replace(/url\(#([^)]*)\)/g, (all, id: string) => {
            const to = map(id);
            return to === undefined ? all : `url(#${to})`;
          })
          .replace(/((?:xlink:)?href=")#([^"]*)"/g, (all, pre: string, id: string) => {
            const to = map(id);
            return to === undefined ? all : `${pre}#${to}"`;
          }),
  );
}

/** Node only. hydrateOption → ECharts SSR (svg renderer) → id rewrite. */
export function renderOptionSvg(
  option: EChartsOptionJson,
  size: { width: number; height: number },
  panelIndex: number,
): string {
  const chart = echarts.init(null, null, {
    renderer: "svg",
    ssr: true,
    width: size.width,
    height: size.height,
  });
  try {
    chart.setOption(hydrateOption(option) as Parameters<typeof chart.setOption>[0]);
    return rewriteSvgIds(chart.renderToSVGString(), panelIndex);
  } finally {
    chart.dispose();
  }
}
