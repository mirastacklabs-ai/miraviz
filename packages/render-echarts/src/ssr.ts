import * as echarts from "echarts";
import { hydrateOption, type EChartsOptionJson } from "@miraviz/core";

/** Rewrites zrender's process-wide SSR ids to `p<panelIndex>-<n>` (n = first occurrence in document order) and
 *  every reference to them. zrender also puts its instance counter into class names (`zr<N>-cls-<k>`, in `class`
 *  attributes and the `<style>` block) and the class index is process-wide too; both are renumbered as
 *  `p<panelIndex>-cls-<n>` (n = first occurrence in document order) so the output is byte-stable.
 *  Only tag interiors are touched: text is escaped, so it never contains `<` or `>`. */
export function rewriteSvgIds(svg: string, panelIndex: number): string {
  const ids = new Map<string, string>();
  const idAttr = /(^|[\s])id="([^"]*)"/g;
  for (const tag of svg.match(/<[^<>]*>/g) ?? []) {
    for (const m of tag.matchAll(idAttr)) {
      const id = m[2] as string;
      if (!ids.has(id)) ids.set(id, `p${panelIndex}-${ids.size}`);
    }
  }
  const classes = new Map<string, string>();
  const map = (id: string): string | undefined => ids.get(id);
  return svg.replace(/<[^<>]*>/g, (tag) =>
    tag
      .replace(/\bzr\d+-cls-\d+/g, (c) => {
        let to = classes.get(c);
        if (to === undefined) {
          to = `p${panelIndex}-cls-${classes.size}`;
          classes.set(c, to);
        }
        return to;
      })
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
    chart.setOption(hydrateOption(option) as echarts.EChartsOption);
    return rewriteSvgIds(chart.renderToSVGString(), panelIndex);
  } finally {
    chart.dispose();
  }
}
