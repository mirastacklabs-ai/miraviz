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

  it("prefers the event's own start/endValue over getOption (a toolbox brush is not in dataZoom[0])", () => {
    const { l1, h } = mount();
    // stale inside-zoom window in the option, the brush window in the event
    l1.zoomOption = { dataZoom: [{ xAxisIndex: 0, startValue: 1_000, endValue: 8_000 }] };
    l1.emit("datazoom", {
      batch: [
        { dataZoomId: "\0_ec_\0toolbox-dataZoom_xAxis0", startValue: 2_000, endValue: 4_000 },
      ],
    });
    expect(h.dispatched[0]!.payload).toMatchObject({ startValue: 1, endValue: 2 });
  });

  it("falls back to getOption when a heatmap-origin event has no start/endValue", () => {
    const { l1, l2, h } = mount();
    h.emit("datazoom", { batch: [{ start: 30, end: 80 }] });
    expect(l1.dispatched[0]!.payload).toMatchObject({ startValue: 2_000, endValue: 6_000 });
    expect(l2.dispatched).toHaveLength(1);
  });

  it("a heatmap ignores the echo of another chart's zoom (connect re-dispatches a line's brush in ms)", () => {
    const { l1, l2, h } = mount();
    h.emit("datazoom", {
      batch: [
        { dataZoomId: "\0_ec_\0toolbox-dataZoom_xAxis0", startValue: 3_000, endValue: 6_000 },
      ],
    });
    expect(l1.dispatched).toEqual([]);
    expect(l2.dispatched).toEqual([]);
    // its own zoom (own id) is forwarded
    h.emit("datazoom", { batch: [{ dataZoomId: "mv-heatmap-x", startValue: 1, endValue: 2.5 }] });
    expect(l1.dispatched).toHaveLength(1);
  });

  it("an event with no usable window sends nothing", () => {
    const { l1, h } = mount();
    l1.zoomOption = undefined;
    l1.emit("datazoom", { batch: [{ start: 10, end: 20 }] });
    expect(h.dispatched).toEqual([]);
  });

  it("a heatmap reset reaches the lines as 0..100", () => {
    const { l1, l2, h } = mount();
    h.emit("datazoom", { batch: [{ start: 0, end: 100 }] });
    for (const l of [l1, l2])
      expect(l.dispatched[0]!.payload).toEqual({
        type: "dataZoom",
        dataZoomIndex: 0,
        start: 0,
        end: 100,
      });
  });

  it("silent dispatch never re-broadcasts: only the source's event handlers run bridges", () => {
    const { l1, l2, h } = mount();
    l1.emit("datazoom", { batch: [{ start: 20, end: 60, startValue: 3_000, endValue: 6_000 }] });
    expect(h.dispatched.every((d) => (d.opts as { silent: boolean }).silent)).toBe(true);
    expect(l2.dispatched).toEqual([]);
    expect(l1.dispatched).toEqual([]);
  });
});

function mountWith(heats: PanelConfig[], lines = 1) {
  const panels = [
    ...Array.from({ length: lines }, (_, i) => echartsPanel(`l${i}`, true)),
    ...heats,
  ];
  const doc = new FakeDoc();
  doc.json("miraviz-config", config(panels));
  doc.json("miraviz-data", pageData(panels));
  for (const p of panels) doc.panel(p.id);
  const { api, calls } = fakeEcharts();
  mountSnapshot(doc, fakeWin("", api).win);
  // getOption mirrors the heatmap's xAxis (ECharts keeps unknown axis keys such as mvTimes)
  return calls.init.map((c, i) => {
    const p = panels[i] as PanelConfig;
    if (p.chart === "heatmap")
      c.chart.zoomOption = {
        xAxis: [{ mvTimes: (p.option?.["xAxis"] as { mvTimes?: unknown }).mvTimes }],
      };
    return c.chart;
  });
}

function heatWith(id: string, mvTimes: unknown): PanelConfig {
  const p = heat(id);
  return {
    ...p,
    option: { ...p.option, xAxis: { type: "category", data: ["a"], mvTimes: mvTimes as never } },
  };
}

describe("heatmap zoom sync: edge cases", () => {
  it("a single column maps every ms to index 0", () => {
    const [l, h] = mountWith([heatWith("h", [5_000])]);
    l!.emit("datazoom", { batch: [{ startValue: 1_000, endValue: 9_000 }] });
    expect(h!.dispatched[0]!.payload).toMatchObject({ startValue: 0, endValue: 0 });
    h!.zoomOption = {
      xAxis: [{ mvTimes: [5_000] }],
      dataZoom: [{ xAxisIndex: 0, startValue: 0, endValue: 0 }],
    };
    h!.emit("datazoom", { batch: [{ startValue: 0, endValue: 0 }] });
    expect(l!.dispatched[0]!.payload).toMatchObject({ startValue: 5_000, endValue: 5_000 });
  });

  it.each([[[]], [[1_000, Number.NaN]], ["x"], [undefined]])(
    "unusable mvTimes %j: nothing is sent to or from the heatmap, never an index as ms",
    (mvTimes) => {
      const [l, h] = mountWith([heatWith("h", mvTimes)]);
      l!.emit("datazoom", { batch: [{ startValue: 1_000, endValue: 9_000 }] });
      expect(h!.dispatched).toEqual([]);
      h!.zoomOption = { dataZoom: [{ xAxisIndex: 0, startValue: 0, endValue: 3 }] };
      h!.emit("datazoom", { batch: [{ startValue: 0, endValue: 3 }] });
      expect(l!.dispatched).toEqual([]);
    },
  );

  it("duplicate column times do not divide by zero", () => {
    const [l, h] = mountWith([heatWith("h", [1_000, 1_000, 2_000])]);
    l!.emit("datazoom", { batch: [{ startValue: 1_000, endValue: 1_500 }] });
    const p = h!.dispatched[0]!.payload as { startValue: number; endValue: number };
    expect(Number.isFinite(p.startValue) && Number.isFinite(p.endValue)).toBe(true);
    expect(p.endValue).toBeCloseTo(1.5);
  });

  it("two heatmaps follow each other and the line, each in its own column units", () => {
    const [l, h1, h2] = mountWith([
      heatWith("h1", [0, 10_000, 20_000]),
      heatWith("h2", [0, 5_000, 10_000, 15_000, 20_000]),
    ]);
    h1!.zoomOption = {
      xAxis: [{ mvTimes: [0, 10_000, 20_000] }],
      dataZoom: [{ xAxisIndex: 0, startValue: 0.5, endValue: 1.5 }],
    };
    h1!.emit("datazoom", { batch: [{ startValue: 0.5, endValue: 1.5 }] });
    expect(l!.dispatched[0]!.payload).toMatchObject({ startValue: 5_000, endValue: 15_000 });
    expect(h2!.dispatched[0]!.payload).toMatchObject({
      dataZoomId: "mv-heatmap-x",
      startValue: 1,
      endValue: 3,
    });
    expect(h1!.dispatched).toEqual([]);
  });
});
