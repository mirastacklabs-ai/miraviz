// Widget scripts inlined by renderPage, one per widget used on the page (contracts §5.8).
// TABLE_WIDGET_JS lives in table-widget.ts (LG3), the flame widget is FLAME_WIDGET_JS from
// @miraviz/render-flame (PR3) and the waterfall widget is WATERFALL_WIDGET_JS from @miraviz/render-trace (TR3).
import type { WidgetType } from "@miraviz/core";
import { FLAME_WIDGET_JS as FLAME_JS } from "@miraviz/render-flame";
import { WATERFALL_WIDGET_JS } from "@miraviz/render-trace";
import { TABLE_WIDGET_JS } from "./table-widget.js";

export { TABLE_WIDGET_JS };
const FLAME_WIDGET_JS: string = FLAME_JS;

/** Fixed order, so the page bytes do not depend on panel order. */
export const WIDGET_SCRIPTS: ReadonlyArray<readonly [Exclude<WidgetType, "echarts">, string]> = [
  ["table", TABLE_WIDGET_JS],
  ["flame", FLAME_WIDGET_JS],
  ["waterfall", WATERFALL_WIDGET_JS],
];
