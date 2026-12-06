import type { EChartsOptionJson, EChartsPanelInput } from "@miraviz/core";
import { seriesNames } from "@miraviz/core";
import { metricInputs, placeholder, unitOf, type Obj } from "./common.js";

/** `stat`: one tile per series, the last non-null value with its unit. A tile is a gauge series with every
 *  gauge part hidden, so the value stays in `series[i].data` (§6) and is formatted by the `$mv:value` formatter. */
export function buildStat(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, size } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, input.panel.encoding?.color);
  const unit = unitOf(input, inputs);
  const n = series.length;
  const cols = Math.max(1, Math.min(n, Math.floor(size.width / 160)));
  const rows = Math.max(1, Math.ceil(n / cols));
  const hidden = { show: false };
  const tiles: Obj[] = series.map((s, i) => {
    let last: number | null = null;
    for (let k = s.points.length - 1; k >= 0; k--) {
      const v = (s.points[k] as [number, number | null])[1];
      if (v !== null) {
        last = v;
        break;
      }
    }
    const cx = (((i % cols) + 0.5) / cols) * 100;
    const cy = ((Math.floor(i / cols) + 0.5) / rows) * 100;
    return {
      id: `s${i}`,
      name: names[i] as string,
      type: "gauge",
      center: [`${Number(cx.toFixed(3))}%`, `${Number(cy.toFixed(3))}%`],
      radius: "10%",
      startAngle: 90,
      endAngle: -270,
      axisLine: hidden,
      axisTick: hidden,
      splitLine: hidden,
      axisLabel: hidden,
      pointer: hidden,
      progress: hidden,
      anchor: hidden,
      title: {
        show: true,
        offsetCenter: [0, "260%"],
        color: theme.color.textMuted,
        fontFamily: theme.font.sans,
        fontSize: theme.font.sizeBase,
      },
      detail: {
        show: true,
        offsetCenter: [0, 0],
        color: theme.color.text,
        fontFamily: theme.font.sans,
        fontSize: theme.font.sizeTitle * 2,
        fontWeight: "bold",
        formatter: placeholder("value", unit),
      },
      data: [{ name: names[i] as string, value: last }],
    };
  });
  return {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    series: tiles,
  };
}
