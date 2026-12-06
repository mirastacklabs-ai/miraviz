// contracts §5.10 LiveSession.liveHtml, §6 LiveConfig: the live page shell (renderPage mode 'live', empty PageData).
import type { LiveConfig, PageConfig, SourceDef } from "../contracts/index.js";
import { basePanelConfig, headerSources } from "./live-payload.js";
import { panelTimeless, type LiveContext } from "./live-request.js";

const TIME_PRESETS = ["now-5m", "now-15m", "now-1h", "now-6h", "now-24h", "now-7d"];
const REFRESH_INTERVALS_SEC = [10, 30, 60, 300];

/** Names only: no urls, auth, headers or env-var names reach the page. */
function liveConfig(ctx: LiveContext): LiveConfig {
  const { spec, sources } = ctx;
  const names = Object.keys(sources.sources).sort();
  const entries: LiveConfig["entries"] = {};
  for (const id of Object.keys(spec.data)) {
    const e = spec.data[id];
    if (e === undefined) continue;
    if (!("source" in e)) {
      entries[id] = { type: "file", options: [], timeless: true };
      continue;
    }
    const type = (sources.sources[e.source] as SourceDef).type;
    entries[id] = {
      type,
      source: e.source,
      options: names.filter((n) => (sources.sources[n] as SourceDef).type === type),
      timeless: type === "pprof-http",
    };
  }
  const panels: LiveConfig["panels"] = {};
  for (const p of spec.panels) panels[p.id] = { timeless: panelTimeless(ctx, p) };
  return {
    apiBase: "/api",
    initialRange: spec.time === undefined ? null : { from: spec.time.from, to: spec.time.to },
    timePresets: [...TIME_PRESETS],
    refreshIntervalsSec: [...REFRESH_INTERVALS_SEC],
    entries,
    panels,
  };
}

export function livePageConfig(ctx: LiveContext): PageConfig {
  const { deps, spec, sources } = ctx;
  const theme = spec.theme ?? "light";
  const tokens = deps.themes[theme];
  return {
    v: 1,
    mode: "live",
    version: deps.version,
    title: spec.title,
    ask: spec.ask,
    theme,
    tokens,
    columns: spec.layout?.columns ?? 1,
    // The live page has no loaded range yet; the picker starts from live.initialRange.
    header: { sources: headerSources(spec, sources), range: null, rangeText: "" },
    panels: spec.panels.map((p) => basePanelConfig(p, tokens)),
    live: liveConfig(ctx),
  };
}

export function liveHtml(ctx: LiveContext): string {
  return ctx.deps.html.renderPage({
    mode: "live",
    config: livePageConfig(ctx),
    data: { v: 1, panels: {} },
    version: ctx.deps.version,
  });
}
