// Shared panel mounting for the snapshot and live bootstraps (contracts §5.8). Browser-safe, no network access.
// DOM safety: data reaches the page only through textContent, createElement/setAttribute with fixed names, or ECharts.
import { hydrateOption, joinOption } from "@miraviz/core";
import type { PageConfig, PageData, PanelConfig, PanelData } from "@miraviz/core";
import { bridgeZoom } from "./zoomsync.js";
import type { Doc, EchartsApi, EchartsInstance, El, Win } from "./types.js";

export const TIME_GROUP = "mv-time";

export interface Env {
  doc: Doc;
  win: Win;
  echarts: EchartsApi | undefined;
  config: PageConfig;
  charts: Map<string, EchartsInstance>;
  /** Called after a chart is created (the live page listens for zoom events). */
  onChart?: (id: string, chart: EchartsInstance) => void;
}

export function readJson<T>(doc: Doc, id: string): T {
  const el = doc.getElementById(id);
  if (el === null || el.textContent === null) throw new Error(`missing #${id}`);
  return JSON.parse(el.textContent) as T;
}

export function createEnv(
  doc: Doc,
  win: Win,
  echarts: EchartsApi | undefined,
  config: PageConfig,
): Env {
  const env: Env = { doc, win, echarts, config, charts: new Map() };
  win.addEventListener("resize", () => {
    for (const chart of env.charts.values()) chart.resize();
  });
  return env;
}

function textEl(doc: Doc, tag: string, className: string, text: string): El {
  const el = doc.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function parts(env: Env, id: string): { section: El; body: El } | null {
  const section = env.doc.getElementById(`mv-panel-${id}`);
  const body = section === null ? null : section.querySelector(".mv-body");
  return section !== null && body !== null ? { section, body } : null;
}

function clear(env: Env, id: string, body: El): void {
  env.charts.get(id)?.dispose();
  env.charts.delete(id);
  body.replaceChildren();
}

/** Plain-text state (loading, error) in a panel body. */
export function showState(env: Env, id: string, className: string, text: string): void {
  const p = parts(env, id);
  if (p === null) return;
  clear(env, id, p.body);
  p.section.querySelector(".mv-notices")?.replaceChildren();
  p.body.appendChild(textEl(env.doc, "p", className, text));
}

function showNotices(env: Env, section: El, body: El, notices: string[]): void {
  let box = section.querySelector(".mv-notices");
  if (box === null) {
    box = env.doc.createElement("div");
    box.className = "mv-notices";
    section.insertBefore(box, body);
  }
  box.replaceChildren(...notices.map((n) => textEl(env.doc, "p", "mv-notice", n)));
}

/** Renders one panel from its config and data. Errors are shown as text in the panel, never thrown. */
export function renderPanel(env: Env, cfg: PanelConfig, data: PanelData): void {
  try {
    const p = parts(env, cfg.id);
    if (p === null) return;
    clear(env, cfg.id, p.body);
    showNotices(env, p.section, p.body, data.notices);
    p.body.style.height = `${cfg.height}px`;
    if (cfg.widget === "echarts") {
      if (env.echarts === undefined || cfg.option === undefined)
        throw new Error("chart unavailable");
      const option = hydrateOption(joinOption(cfg.option, data.seriesData ?? []));
      const chart = env.echarts.init(p.body, null, { renderer: "canvas" });
      env.charts.set(cfg.id, chart);
      chart.setOption(option);
      if (cfg.timeAxis) {
        chart.group = TIME_GROUP;
        env.echarts.connect(TIME_GROUP);
        bridgeZoom(env.config.panels, env.charts, cfg.id, chart);
      }
      env.onChart?.(cfg.id, chart);
    } else {
      const widget = env.win.miravizWidgets?.[cfg.widget];
      if (widget === undefined) throw new Error(`${cfg.widget} widget unavailable`);
      widget(p.body, data, cfg, env.config.tokens);
    }
  } catch (e) {
    try {
      showState(
        env,
        cfg.id,
        "mv-error",
        `render failed: ${e instanceof Error ? e.message : "error"}`,
      );
    } catch {
      // nothing more can be shown for this panel
    }
  }
}

export function renderAll(env: Env, data: PageData): void {
  for (const cfg of env.config.panels) {
    const d = data.panels[cfg.id];
    if (d === undefined) showState(env, cfg.id, "mv-error", "no data");
    else renderPanel(env, cfg, d);
  }
}
