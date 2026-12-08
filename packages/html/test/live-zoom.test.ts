// zoomRange on the live page: a brush on a heatmap or a line sends ISO from/to in epoch ms, never column indices.
import { describe, expect, it } from "vitest";
import type { LiveConfig, PanelConfig, PanelPayload } from "@miraviz/core";
import { mountLive } from "../src/browser/live.js";
import { FakeDoc, FakeEl, fakeEcharts, fakeWin } from "./fake-dom.js";
import { config, echartsPanel, pageData } from "./fixtures.js";

const T = [1_700_000_000_000, 1_700_000_060_000, 1_700_000_180_000];
const LIVE: LiveConfig = {
  apiBase: "/api",
  initialRange: { from: "now-1h", to: "now" },
  timePresets: ["now-1h"],
  refreshIntervalsSec: [10],
  entries: { lat: { type: "prometheus", source: "prom", options: ["prom"], timeless: false } },
  panels: { l: { timeless: false }, h: { timeless: false }, bad: { timeless: false } },
};

function heat(id: string, withTimes: boolean): PanelConfig {
  const p = echartsPanel(id, true);
  return {
    ...p,
    id,
    chart: "heatmap",
    dataIds: ["lat"],
    option: {
      ...p.option,
      xAxis: { type: "category", data: ["a", "b", "c"], ...(withTimes ? { mvTimes: T } : {}) },
    },
  };
}

async function setup() {
  const panels = [
    { ...echartsPanel("l", true), dataIds: ["lat"] },
    heat("h", true),
    heat("bad", false),
  ];
  const doc = new FakeDoc();
  doc.json("miraviz-config", config(panels, "light", "live", { live: LIVE }));
  const controls = new FakeEl("div");
  doc.byId.set("mv-controls", controls);
  for (const p of panels) doc.panel(p.id);
  const { api, calls } = fakeEcharts();
  const reqs: Array<Record<string, unknown>> = [];
  const fetchFn = async (url: string, init: { body: string }) => {
    reqs.push(JSON.parse(init.body));
    const id = decodeURIComponent(url.split("/")[3]!);
    const p = panels.find((x) => x.id === id)!;
    return {
      ok: true,
      json: async () => ({ config: p, data: pageData([p]).panels[id]! }) satisfies PanelPayload,
    };
  };
  await mountLive(doc, fakeWin("?token=T", api).win, fetchFn);
  const q = controls.all("mv-query-range")[0]!;
  const [l, h, bad] = calls.init.map((c) => c.chart);
  return { l: l!, h: h!, bad: bad!, q };
}

describe("live zoomRange (D-169)", () => {
  it("a line brush sends its own ms window", async () => {
    const { l, q } = await setup();
    l.emit("datazoom", { batch: [{ startValue: T[0], endValue: T[2] }] });
    expect(q.disabled).toBe(false);
    expect(q.textContent).toContain("2023-11-14T22:13:20.000Z");
    expect(q.textContent).toContain("2023-11-14T22:16:20.000Z");
  });

  it("a heatmap brush sends ms mapped through mvTimes, not column indices", async () => {
    const { h, q } = await setup();
    h.zoomOption = {
      xAxis: [{ mvTimes: T }],
      dataZoom: [{ xAxisIndex: 0, startValue: 0, endValue: 2 }],
    };
    h.emit("datazoom", { batch: [{ dataZoomId: "mv-heatmap-x", startValue: 1, endValue: 2 }] });
    expect(q.disabled).toBe(false);
    expect(q.textContent).toContain("2023-11-14T22:14:20.000Z");
    expect(q.textContent).toContain("2023-11-14T22:16:20.000Z");
    expect(q.textContent).not.toContain("1970");
  });

  it("a heatmap ignores the echo of a line's toolbox brush (ms values with a foreign zoom id)", async () => {
    const { h, q } = await setup();
    h.zoomOption = { xAxis: [{ mvTimes: T }] };
    h.emit("datazoom", {
      batch: [{ dataZoomId: "toolbox-dataZoom_xAxis0", startValue: T[0], endValue: T[2] }],
    });
    expect(q.disabled).toBe(true);
  });

  it("a heatmap without column times offers no range (never 1970)", async () => {
    const { bad, q } = await setup();
    bad.zoomOption = { dataZoom: [{ xAxisIndex: 0, startValue: 0, endValue: 2 }] };
    bad.emit("datazoom", { batch: [{ startValue: 0, endValue: 2 }] });
    expect(q.disabled).toBe(true);
  });
});
