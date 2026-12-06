// Widget scripts inlined by renderPage, one per widget used on the page (contracts §5.8).
// TABLE_WIDGET_JS belongs to LG3 and FLAME_WIDGET_JS to PR3. Until those land, each is a stub that registers a
// widget showing "not implemented"; the owning task replaces the stub without changing renderPage. The waterfall
// widget is WATERFALL_WIDGET_JS from @miraviz/render-trace (TR3).
import type { WidgetType } from "@miraviz/core";
import { FLAME_WIDGET_JS as FLAME_JS } from "@miraviz/render-flame";
import { WATERFALL_WIDGET_JS } from "@miraviz/render-trace";

function stub(name: string): string {
  return (
    `(function(){var w=window;w.miravizWidgets=w.miravizWidgets||{};` +
    `w.miravizWidgets.${name}=function(el){var p=document.createElement("p");` +
    `p.textContent="${name} widget not implemented";el.appendChild(p)}})();`
  );
}

/** Virtualized table widget (task LG3). Registers window.miravizWidgets.table. */
export const TABLE_WIDGET_JS: string = stub("table");
const FLAME_WIDGET_JS: string = FLAME_JS;

/** Fixed order, so the page bytes do not depend on panel order. */
export const WIDGET_SCRIPTS: ReadonlyArray<readonly [Exclude<WidgetType, "echarts">, string]> = [
  ["table", TABLE_WIDGET_JS],
  ["flame", FLAME_WIDGET_JS],
  ["waterfall", WATERFALL_WIDGET_JS],
];
