import type { EChartsOptionJson, EChartsPanelInput } from "@miraviz/core";
import { seriesNames } from "@miraviz/core";
import { metricInputs, placeholder, unitOf, type Obj } from "./common.js";
import { GLYPH, clamp, ellipsize, lastValue, tileGrid } from "./shared.js";

/** `stat`: one tile per series, the last non-null value with its unit. A tile is a gauge series with every
 *  gauge part hidden, so the value stays in `series[i].data` (§6) and is formatted by the `$mv:value` formatter. */
export function buildStat(input: EChartsPanelInput): EChartsOptionJson {
  const { theme, size } = input;
  const inputs = metricInputs(input);
  const series = inputs.flatMap((i) => i.data.series);
  const names = seriesNames(series, input.panel.encoding?.color);
  const unit = unitOf(input, inputs);
  const n = series.length;
  const { cols, rows } = tileGrid(Math.max(1, n), size.width, size.height);
  const tileW = size.width / cols;
  const tileH = size.height / rows;
  // Font scaling: the value (~9 chars) must fit the tile width, value + name its height; names are cut to fit.
  const nameFont = clamp(Math.floor(tileH * 0.16), 9, theme.font.sizeBase);
  const valueFont = clamp(
    Math.min(Math.floor(tileW / (9 * GLYPH)), Math.floor(tileH * 0.4), theme.font.sizeTitle * 2),
    10,
    theme.font.sizeTitle * 2,
  );
  const maxChars = Math.max(3, Math.floor((tileW - 8) / (nameFont * GLYPH)));
  const nameY = Math.round(valueFont * 0.5 + nameFont * 0.9);
  const hidden = { show: false };
  const tiles: Obj[] = series.map((s, i) => {
    const last = lastValue(s.points);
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
        offsetCenter: [0, nameY],
        color: theme.color.textMuted,
        fontFamily: theme.font.sans,
        fontSize: nameFont,
      },
      detail: {
        show: true,
        offsetCenter: [0, 0],
        color: theme.color.text,
        fontFamily: theme.font.sans,
        fontSize: valueFont,
        fontWeight: "bold",
        formatter: placeholder("value", unit),
      },
      data: [{ name: ellipsize(names[i] as string, maxChars), value: last }],
    };
  });
  return {
    animation: false,
    backgroundColor: theme.color.background,
    textStyle: { color: theme.color.text, fontFamily: theme.font.sans },
    series: tiles,
  };
}
