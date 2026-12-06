// Snapshot bootstrap (contracts §5.8): reads the two JSON blocks and renders every panel. No network access.
import type { PageConfig, PageData } from "@miraviz/core";
import { createEnv, readJson, renderAll, showState } from "./panels.js";
import type { Doc, Win } from "./types.js";

export function mountSnapshot(doc: Doc, win: Win): void {
  const config = readJson<PageConfig>(doc, "miraviz-config");
  const env = createEnv(doc, win, win.echarts, config);
  let data: PageData;
  try {
    data = readJson<PageData>(doc, "miraviz-data");
  } catch {
    for (const p of config.panels) showState(env, p.id, "mv-error", "data unreadable");
    return;
  }
  renderAll(env, data);
}
