// Widget scripts inlined by renderPage, one per widget used on the page (contracts §5.8).
// TABLE_WIDGET_JS lives in table-widget.ts (LG3) and FLAME_WIDGET_JS belongs to PR3 (stub until it lands: it registers a
// widget showing "not implemented"; the owning task replaces it without changing renderPage). The waterfall widget is
// WATERFALL_WIDGET_JS from @miraviz/render-trace (TR3).
import type { WidgetType } from "@miraviz/core";
import { WATERFALL_WIDGET_JS } from "@miraviz/render-trace";
import { TABLE_WIDGET_JS } from "./table-widget.js";

function stub(name: string): string {
  return (
    `(function(){var w=window;w.miravizWidgets=w.miravizWidgets||{};` +
    `w.miravizWidgets.${name}=function(el){var p=document.createElement("p");` +
    `p.textContent="${name} widget not implemented";el.appendChild(p)}})();`
  );
}

export { TABLE_WIDGET_JS };
const FLAME_WIDGET_JS: string = stub("flame");

/** Fixed order, so the page bytes do not depend on panel order. */
export const WIDGET_SCRIPTS: ReadonlyArray<readonly [Exclude<WidgetType, "echarts">, string]> = [
  ["table", TABLE_WIDGET_JS],
  ["flame", FLAME_WIDGET_JS],
  ["waterfall", WATERFALL_WIDGET_JS],
];
