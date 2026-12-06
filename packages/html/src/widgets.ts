// Widget scripts inlined by renderPage, one per widget used on the page (contracts §5.8).
// TABLE_WIDGET_JS lives in table-widget.ts (LG3); the flame / waterfall widgets to PR3 / TR3. Until those land, each is a stub that
// registers a widget showing "not implemented"; the owning task replaces the stub (import FLAME_WIDGET_JS from
// @miraviz/render-flame, WATERFALL_WIDGET_JS from @miraviz/render-trace) without changing renderPage.
import type { WidgetType } from "@miraviz/core";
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
const WATERFALL_WIDGET_JS: string = stub("waterfall");

/** Fixed order, so the page bytes do not depend on panel order. */
export const WIDGET_SCRIPTS: ReadonlyArray<readonly [Exclude<WidgetType, "echarts">, string]> = [
  ["table", TABLE_WIDGET_JS],
  ["flame", FLAME_WIDGET_JS],
  ["waterfall", WATERFALL_WIDGET_JS],
];
