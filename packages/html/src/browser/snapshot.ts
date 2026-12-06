// Snapshot bootstrap (contracts §5.8): reads the two JSON blocks and renders every panel. No network access.
import type { PageConfig, PageData } from "@miraviz/core";
import { createEnv, readJson, renderAll } from "./panels.js";
import type { Doc, Win } from "./types.js";

export function mountSnapshot(doc: Doc, win: Win): void {
  const data = readJson<PageData>(doc, "miraviz-data");
  const config = readJson<PageConfig>(doc, "miraviz-config");
  renderAll(createEnv(doc, win, win.echarts, config), data);
}
