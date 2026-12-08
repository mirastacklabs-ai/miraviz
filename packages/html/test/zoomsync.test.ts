import { describe, expect, it } from "vitest";
import { mountSnapshot } from "../src/browser/snapshot.js";
import type { PanelConfig } from "@miraviz/core";
import { FakeDoc, fakeEcharts, fakeWin } from "./fake-dom.js";
import { config, echartsPanel, pageData } from "./fixtures.js";

const T = [1_000, 2_000, 4_000, 8_000];

function heat(id: string): PanelConfig {
  const p = echartsPanel(id, true);
  return {
    ...p,
    chart: "heatmap",
    option: { ...p.option, xAxis: { type: "category", data: ["a", "b", "c", "d"], mvTimes: T } },
  };
}

function mount() {
  const panels = [echartsPanel("l1", true), echartsPanel("l2", true), heat("h")];
  const doc = new FakeDoc();
  doc.json("miraviz-config", config(panels));
  doc.json("miraviz-data", pageData(panels));
  for (const p of panels) doc.panel(p.id);
  const { api, calls } = fakeEcharts();
  mountSnapshot(doc, fakeWin("", api).win);
  const [l1, l2, h] = calls.init.map((c) => c.chart);
  // getOption mirrors what ECharts reports: epoch ms on time axes, column indices on the heatmap
  l1!.zoomOption = { dataZoom: [{ xAxisIndex: 0, startValue: 3_000, endValue: 6_000 }] };
  h!.zoomOption = {
    xAxis: [{ mvTimes: T }],
    dataZoom: [{ xAxisIndex: 0, startValue: 1, endValue: 2.5 }],
  };
  return { l1: l1!, l2: l2!, h: h! };
}

describe("heatmap zoom sync by time (D-167, D-169)", () => {
  it("a line zoom is mirrored to the heatmap as a column range (ms -> index), silently", () => {
    const { l1, l2, h } = mount();
    l1.emit("datazoom", { batch: [{ start: 20, end: 60, startValue: 3_000, endValue: 6_000 }] });
    // 3000 is halfway between columns 1 (2000) and 2 (4000); 6000 is halfway between 2 and 3
    expect(h.dispatched).toEqual([
      {
        payload: { type: "dataZoom", dataZoomId: "mv-heatmap-x", startValue: 1.5, endValue: 2.5 },
        opts: { silent: true },
      },
    ]);
    expect(l2.dispatched).toEqual([]); // line-to-line stays with ECharts connect
  });

  it("a heatmap zoom is mirrored to every line as epoch ms (index -> ms)", () => {
    const { l1, l2, h } = mount();
    h.emit("datazoom", { batch: [{ start: 30, end: 80, startValue: 1, endValue: 2.5 }] });
    for (const l of [l1, l2]) {
      expect(l.dispatched).toEqual([
        {
          payload: { type: "dataZoom", dataZoomIndex: 0, startValue: 2_000, endValue: 6_000 },
          opts: { silent: true },
        },
      ]);
    }
    expect(h.dispatched).toEqual([]);
  });

  it("a reset is mirrored as 0..100 percent", () => {
    const { l1, h } = mount();
    l1.emit("datazoom", { batch: [{ start: 0, end: 100 }] });
    expect(h.dispatched[0]!.payload).toEqual({
      type: "dataZoom",
      dataZoomId: "mv-heatmap-x",
      start: 0,
      end: 100,
    });
  });

  it("clamps a window outside the heatmap's columns", () => {
    const { l1, h } = mount();
    l1.zoomOption = { dataZoom: [{ xAxisIndex: 0, startValue: 0, endValue: 99_000 }] };
    l1.emit("datazoom", { batch: [{ start: 1, end: 99 }] });
    expect(h.dispatched[0]!.payload).toMatchObject({ startValue: 0, endValue: 3 });
  });
});
