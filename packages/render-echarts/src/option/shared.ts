import {
  MiravizError,
  type EChartsPanelInput,
  type MetricData,
  type ThemeTokens,
} from "@miraviz/core";
import { placeholder, type Obj } from "./common.js";

/** Muted axis-label text style shared by the M7a charts. */
export function textStyle(theme: ThemeTokens): Obj {
  return {
    color: theme.color.textMuted,
    fontFamily: theme.font.sans,
    fontSize: theme.font.sizeSmall,
  };
}

/** Tooltip box (html target only). `formatter` is a `$mv:` placeholder; absent = ECharts' default formatter, which
 *  HTML-encodes every name and value (D-90). */
export function tooltipBox(theme: ThemeTokens, trigger: "axis" | "item", formatter?: string): Obj {
  return {
    trigger,
    backgroundColor: theme.color.tooltipBg,
    borderColor: theme.color.border,
    textStyle: {
      color: theme.color.tooltipText,
      fontFamily: theme.font.sans,
      fontSize: theme.font.sizeSmall,
    },
    ...(formatter === undefined ? {} : { formatter }),
  };
}

/** The panel's value axis: `value` or `log`, with the unit formatter. */
export function valueAxis(
  theme: ThemeTokens,
  unit: string | undefined,
  scale: "linear" | "log" | undefined,
  extra: Obj = {},
): Obj {
  return {
    type: scale === "log" ? "log" : "value",
    axisLabel: { ...textStyle(theme), formatter: placeholder("value", unit) },
    splitLine: { lineStyle: { color: theme.color.grid } },
    ...extra,
  };
}

/** Exactly two metric inputs (scatter, line-dual-axis); anything else is a pipeline bug (E_INTERNAL). */
export function pairOf(
  input: EChartsPanelInput,
  inputs: Array<{ data: MetricData }>,
): [MetricData, MetricData] {
  const [a, b] = inputs;
  if (inputs.length !== 2 || a === undefined || b === undefined) {
    throw new MiravizError(
      "E_INTERNAL",
      `chart ${input.panel.chart} needs exactly two data entries`,
    );
  }
  return [a.data, b.data];
}
