// renderPage (contracts §5.8): the self-contained HTML page. Deterministic: no clock, no randomness, fixed order.
import {
  CSP_LIVE,
  CSP_SNAPSHOT,
  MiravizError,
  canonicalJson,
  escapeHtml,
  escapeJsonForScript,
} from "@miraviz/core";
import type { PageInput } from "@miraviz/core";
import { ECHARTS_BUNDLE_JS } from "@miraviz/render-echarts";
import { themeCss } from "@miraviz/themes";
import { BASE_CSS } from "./css.js";
import { LIVE_BOOTSTRAP_JS, SNAPSHOT_BOOTSTRAP_JS } from "./generated/browser-scripts.generated.js";
import { WIDGET_SCRIPTS } from "./widgets.js";

export function cspFor(mode: "snapshot" | "live"): string {
  return mode === "live" ? CSP_LIVE : CSP_SNAPSHOT;
}

/** Build-time check (also run on every render, memoized): an inlined script must not be able to close its element. */
const checked = new Set<string>();
export function assertInlineSafe(name: string, src: string): string {
  if (checked.has(src)) return src;
  if (/<\/script|<!--/i.test(src)) {
    throw new MiravizError("E_INTERNAL", `inlined script "${name}" contains "</script" or "<!--"`);
  }
  checked.add(src);
  return src;
}

function jsonBlock(id: string, value: unknown): string {
  return `<script type="application/json" id="${id}">${escapeJsonForScript(canonicalJson(value))}</script>`;
}

export function renderPage(input: PageInput): string {
  const { mode, config, data, version } = input;
  if (config.mode !== mode) {
    throw new MiravizError(
      "E_INTERNAL",
      `page mode "${mode}" does not match config mode "${config.mode}"`,
    );
  }
  if (mode === "live" && Object.keys(data.panels).length > 0) {
    throw new MiravizError("E_INTERNAL", "a live page must not carry panel data");
  }
  if (!Number.isInteger(config.columns) || config.columns < 1 || config.columns > 4) {
    throw new MiravizError(
      "E_INTERNAL",
      `config.columns must be an integer 1..4, got ${String(config.columns)}`,
    );
  }
  const title = escapeHtml(config.title);
  const sources = config.header.sources.map(escapeHtml).join(", ");
  const range = escapeHtml(config.header.rangeText);
  const meta = [sources, range].filter((s) => s !== "").join(" · ");

  const panels = config.panels
    .map(
      (p) =>
        `<section class="mv-panel" id="mv-panel-${escapeHtml(p.id)}" data-widget="${escapeHtml(p.widget)}">` +
        `<h2>${escapeHtml(p.title)}</h2>` +
        `<p class="mv-rationale" title="${escapeHtml(p.rationale)}">${escapeHtml(p.rationale)}</p>` +
        `<div class="mv-body"></div></section>`,
    )
    .join("");

  const scripts: string[] = [];
  if (config.panels.some((p) => p.widget === "echarts")) {
    scripts.push(`<script>${assertInlineSafe("echarts bundle", ECHARTS_BUNDLE_JS)}</script>`);
  }
  scripts.push(jsonBlock("miraviz-data", data), jsonBlock("miraviz-config", config));
  const used = new Set(config.panels.map((p) => p.widget));
  const widgetJs = WIDGET_SCRIPTS.filter(([w]) => used.has(w)).map(([w, js]) =>
    assertInlineSafe(`${w} widget`, js),
  );
  if (widgetJs.length > 0) scripts.push(`<script>${widgetJs.join("\n")}</script>`);
  const bootstrap = mode === "live" ? LIVE_BOOTSTRAP_JS : SNAPSHOT_BOOTSTRAP_JS;
  scripts.push(`<script>${assertInlineSafe(`${mode} bootstrap`, bootstrap)}</script>`);

  return (
    `<!DOCTYPE html><html lang="en" data-theme="${escapeHtml(config.theme)}"><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${cspFor(mode)}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="generator" content="miraviz ${escapeHtml(version)}">` +
    `<title>${title}</title><style>${themeCss(config.tokens)}${BASE_CSS}</style></head><body>` +
    `<header class="mv-header"><h1>${title}</h1><p class="mv-ask">${escapeHtml(config.ask)}</p>` +
    `<p class="mv-meta">${meta}</p>` +
    (mode === "live" ? `<div class="mv-controls" id="mv-controls"></div>` : "") +
    `</header>` +
    `<main class="mv-grid" style="--mv-columns:${config.columns}">${panels}</main>` +
    scripts.join("") +
    `</body></html>`
  );
}
