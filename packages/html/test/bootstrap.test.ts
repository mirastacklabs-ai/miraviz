import { describe, expect, it } from "vitest";
import { createEnv, renderPanel, showState } from "../src/browser/panels.js";
import { mountLive } from "../src/browser/live.js";
import { mountSnapshot } from "../src/browser/snapshot.js";
import type { PanelData, PanelPayload } from "@miraviz/core";
import { FakeDoc, FakeEl, fakeEcharts, fakeWin } from "./fake-dom.js";
import type { FetchFn } from "./fake-dom.js";
import { HOSTILE, MIXED, config, echartsPanel, pageData, widgetPanel } from "./fixtures.js";

function setup(panels = MIXED) {
  const cfg = config(panels);
  const doc = new FakeDoc();
  doc.json("miraviz-config", cfg);
  doc.json("miraviz-data", pageData(panels));
  const bodies = Object.fromEntries(panels.map((p) => [p.id, doc.panel(p.id)]));
  return { cfg, doc, bodies };
}

describe("snapshot bootstrap: synced zoom (echarts.connect('mv-time'))", () => {
  it("puts every timeAxis panel in the mv-time group and connects it; others stay out", () => {
    const { doc } = setup();
    const { api, calls } = fakeEcharts();
    const { win } = fakeWin("", api);
    mountSnapshot(doc, win);
    expect(calls.init).toHaveLength(3);
    const groups = calls.init.map((c) => c.chart.group);
    expect(groups).toEqual(["mv-time", "mv-time", ""]);
    expect(calls.connect.length).toBeGreaterThanOrEqual(1);
    expect(new Set(calls.connect)).toEqual(new Set(["mv-time"]));
    // the group is set before the connect that covers it
    expect(calls.connect).toHaveLength(2);
  });

  it("does not connect when no panel has a time axis", () => {
    const { doc } = setup([echartsPanel("a", false)]);
    const { api, calls } = fakeEcharts();
    mountSnapshot(doc, fakeWin("", api).win);
    expect(calls.init).toHaveLength(1);
    expect(calls.connect).toEqual([]);
  });

  it("inits with the canvas renderer, rejoins series data and hydrates formatters", () => {
    const { doc, bodies } = setup([echartsPanel("a", true)]);
    const { api, calls } = fakeEcharts();
    mountSnapshot(doc, fakeWin("", api).win);
    const c = calls.init[0]!;
    expect(c.el).toBe(bodies["a"]!.body);
    expect(c.opts).toEqual({ renderer: "canvas" });
    const opt = c.chart.options[0] as {
      series: Array<{ data: unknown; name: string }>;
      xAxis: { axisLabel: { formatter: unknown } };
    };
    expect(opt.series[0]!.data).toEqual([
      [1700000000000, 1],
      [1700000060000, 2],
    ]);
    expect(typeof opt.xAxis.axisLabel.formatter).toBe("function");
    expect(bodies["a"]!.body.style.height).toBe("240px");
  });

  it("resizes charts on window resize", () => {
    const { doc } = setup([echartsPanel("a", false)]);
    const { api, calls } = fakeEcharts();
    const { win, listeners } = fakeWin("", api);
    mountSnapshot(doc, win);
    for (const l of listeners["resize"] ?? []) l();
    expect(calls.init[0]!.chart.resized).toBe(1);
  });
});

describe("snapshot bootstrap: widgets, notices and errors", () => {
  it("hands widget panels to window.miravizWidgets[widget](el, data, config, tokens)", () => {
    const p = widgetPanel("f", "flame");
    const { doc, bodies, cfg } = setup([p]);
    const { win } = fakeWin();
    const seen: unknown[][] = [];
    win.miravizWidgets = { flame: (...a) => void seen.push(a) };
    mountSnapshot(doc, win);
    expect(seen).toHaveLength(1);
    const [el, data, c, tokens] = seen[0]!;
    expect(el).toBe(bodies["f"]!.body);
    expect(data).toEqual(pageData([p]).panels["f"]);
    expect(c).toEqual(p);
    expect(tokens).toEqual(cfg.tokens);
  });

  it("shows notices as text above the body", () => {
    const { doc, bodies } = setup([echartsPanel("a", false)]);
    mountSnapshot(doc, fakeWin("", fakeEcharts().api).win);
    const s = bodies["a"]!.section;
    const notices = s.querySelector("mv-notices") ?? s.querySelector(".mv-notices");
    expect(notices).not.toBeNull();
    expect(s.children.indexOf(notices as FakeEl)).toBeLessThan(
      s.children.indexOf(bodies["a"]!.body),
    );
    expect((notices as FakeEl).text()).toContain("showing 1 of 2");
  });

  it("a missing widget, a missing echarts bundle and absent data become text, not exceptions", () => {
    const { doc, bodies } = setup([widgetPanel("f", "flame"), echartsPanel("a", false)]);
    expect(() => mountSnapshot(doc, fakeWin().win)).not.toThrow();
    expect(bodies["f"]!.body.text()).toContain("flame widget unavailable");
    expect(bodies["a"]!.body.text()).toContain("chart unavailable");
    const d2 = new FakeDoc();
    d2.json("miraviz-config", config([echartsPanel("z", false)]));
    d2.json("miraviz-data", { v: 1, panels: {} });
    const b = d2.panel("z");
    mountSnapshot(d2, fakeWin("", fakeEcharts().api).win);
    expect(b.body.text()).toContain("no data");
  });

  it("a throwing widget with a hostile message is shown literally as text", () => {
    const { doc, bodies } = setup([widgetPanel("f", "flame")]);
    const { win } = fakeWin();
    win.miravizWidgets = {
      flame: () => {
        throw new Error(HOSTILE);
      },
    };
    mountSnapshot(doc, win);
    expect(bodies["f"]!.body.text()).toBe(`|render failed: ${HOSTILE}`);
  });

  it("showState clears stale notices; a throwing render is shown as text, not thrown", () => {
    const { cfg, doc, bodies } = setup([echartsPanel("a", false)]);
    const api = fakeEcharts().api;
    const env = createEnv(doc, fakeWin("", api).win, api, cfg);
    renderPanel(env, cfg.panels[0]!, pageData(cfg.panels).panels["a"]!);
    const box = bodies["a"]!.section.querySelector(".mv-notices") as FakeEl;
    expect(box.children).toHaveLength(1);
    showState(env, "a", "mv-error", "x");
    expect(box.children).toHaveLength(0);
    expect(() =>
      renderPanel(env, cfg.panels[0]!, { notices: undefined } as unknown as PanelData),
    ).not.toThrow();
    expect(bodies["a"]!.body.text()).toContain("render failed");
  });

  it("an unparsable data block puts every panel in an error state", () => {
    const { cfg } = setup([echartsPanel("a", false), echartsPanel("b", false)]);
    const d = new FakeDoc();
    d.json("miraviz-config", cfg);
    const bad = new FakeEl("script");
    bad.textContent = "{not json";
    d.byId.set("miraviz-data", bad);
    const a = d.panel("a");
    const b = d.panel("b");
    expect(() => mountSnapshot(d, fakeWin("", fakeEcharts().api).win)).not.toThrow();
    for (const x of [a, b]) {
      expect(x.body.children[0]!.className).toBe("mv-error");
      expect(x.body.text()).toContain("data unreadable");
    }
  });

  it("panel notices with hostile text are textContent only", () => {
    const { cfg } = setup([echartsPanel("a", false)]);
    const data = pageData(cfg.panels);
    data.panels["a"]!.notices = [HOSTILE];
    const d = new FakeDoc();
    d.json("miraviz-config", cfg);
    d.json("miraviz-data", data);
    const b = d.panel("a");
    mountSnapshot(d, fakeWin("", fakeEcharts().api).win);
    expect((b.section.querySelector(".mv-notices") as FakeEl).children[0]!.textContent).toBe(
      HOSTILE,
    );
  });
});

describe("live bootstrap shell", () => {
  function live(fetchFn: FetchFn, search = "?token=TOK123") {
    const panels = [echartsPanel("cpu", true), widgetPanel("f", "flame")];
    const cfg = config(panels, "light", "live");
    const doc = new FakeDoc();
    doc.json("miraviz-config", cfg);
    const controls = new FakeEl("div");
    doc.byId.set("mv-controls", controls);
    const bodies = Object.fromEntries(panels.map((p) => [p.id, doc.panel(p.id)]));
    const { api, calls } = fakeEcharts();
    const w = fakeWin(search, api);
    return { cfg, doc, controls, bodies, calls, ...w, run: () => mountLive(doc, w.win, fetchFn) };
  }
  const idOf = (url: string): string => decodeURIComponent(url.split("/")[3]!);
  const payload = (p: ReturnType<typeof echartsPanel>): PanelPayload => ({
    config: p,
    data: pageData([p]).panels[p.id]!,
  });

  it("POSTs /api/panels/:id/data with the in-memory token and removes it from the URL", async () => {
    const reqs: Array<{ url: string; init: Parameters<FetchFn>[1] }> = [];
    const fetchFn: FetchFn = async (url, init) => {
      reqs.push({ url, init });
      return { ok: true, json: async () => payload(echartsPanel(idOf(url), true)) };
    };
    const t = live(fetchFn);
    await t.run();
    expect(t.replaced).toEqual(["/"]);
    expect(reqs.map((r) => r.url).sort()).toEqual(["/api/panels/cpu/data", "/api/panels/f/data"]);
    for (const r of reqs) {
      expect(r.init.method).toBe("POST");
      expect(r.init.headers["X-Miraviz-Token"]).toBe("TOK123");
      expect(r.init.headers["Content-Type"]).toBe("application/json");
      expect(r.init.body).toBe("{}");
      expect(r.url.startsWith("/api/")).toBe(true);
    }
    expect(t.calls.init).toHaveLength(2); // the fake answers both panels with an echarts payload
    expect(t.calls.connect).toContain("mv-time");
  });

  it("encodes the panel id in the URL", async () => {
    const urls: string[] = [];
    const panels = [{ ...echartsPanel("a/b ?", false) }];
    const doc = new FakeDoc();
    doc.json("miraviz-config", config(panels, "light", "live"));
    doc.panel("a/b ?");
    await mountLive(doc, fakeWin("?token=t").win, async (u) => {
      urls.push(u);
      return { ok: false, json: async () => ({}) };
    });
    expect(urls).toEqual(["/api/panels/a%2Fb%20%3F/data"]);
  });

  it("shows the code and message of an error response as text, hostile text included", async () => {
    const fetchFn: FetchFn = async () => ({
      ok: false,
      json: async () => ({ error: { code: "F_QUERY", message: HOSTILE } }),
    });
    const t = live(fetchFn);
    await t.run();
    expect(t.bodies["cpu"]!.body.children[0]!.textContent).toBe(`F_QUERY: ${HOSTILE}`);
    expect(t.bodies["cpu"]!.body.children[0]!.className).toBe("mv-error");
    expect(t.calls.init).toHaveLength(0);
  });

  it("shows a network failure as text and a loading state while waiting", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const fetchFn: FetchFn = async () => {
      await gate;
      throw new Error("boom");
    };
    const t = live(fetchFn);
    const done = t.run();
    expect(t.bodies["cpu"]!.body.children[0]!.className).toBe("mv-loading");
    release();
    await done;
    expect(t.bodies["cpu"]!.body.children[0]!.textContent).toBe("F_NETWORK: boom");
  });

  it("refresh re-requests every panel and disposes the old charts", async () => {
    let n = 0;
    const fetchFn: FetchFn = async (url) => {
      n++;
      return { ok: true, json: async () => payload(echartsPanel(idOf(url), true)) };
    };
    const t = live(fetchFn);
    await t.run();
    const before = n;
    const button = t.controls.children[0]!;
    expect(button.textContent).toBe("Refresh");
    button.listeners["click"]![0]!();
    await new Promise((r) => setTimeout(r, 0));
    expect(n).toBe(before * 2);
    expect(t.calls.init[0]!.chart.disposed).toBe(1);
  });

  it("rejects a payload whose id or shape does not match the requested panel", async () => {
    const bad: unknown[] = [
      payload(echartsPanel("other", true)),
      null,
      "x",
      { config: echartsPanel("cpu", true) },
      { config: echartsPanel("cpu", true), data: { notices: "no" } },
    ];
    for (const body of bad) {
      const t = live(async () => ({ ok: true, json: async () => body }));
      await t.run();
      expect(t.bodies["cpu"]!.body.children[0]!.className).toBe("mv-error");
      expect(t.bodies["cpu"]!.body.children[0]!.textContent).toMatch(/^E_INTERNAL: /);
      expect(t.calls.init).toHaveLength(0);
    }
  });

  it("drops a stale response when a newer request for the same panel was made", async () => {
    const gates: Array<() => void> = [];
    let n = 0;
    const fetchFn: FetchFn = async (url) => {
      const mine = ++n;
      await new Promise<void>((r) => gates.push(r));
      const p = echartsPanel(idOf(url), false);
      return {
        ok: true,
        json: async () => ({
          config: p,
          data: { ...pageData([p]).panels[p.id]!, notices: [`resp ${mine}`] },
        }),
      };
    };
    const panels = [echartsPanel("cpu", false)];
    const doc = new FakeDoc();
    doc.json("miraviz-config", config(panels, "light", "live"));
    const controls = new FakeEl("div");
    doc.byId.set("mv-controls", controls);
    const b = doc.panel("cpu");
    const first = mountLive(doc, fakeWin("?token=t", fakeEcharts().api).win, fetchFn);
    controls.children[0]!.listeners["click"]![0]!(); // second request
    await new Promise((r) => setTimeout(r, 0));
    gates[1]!(); // newer answers first
    await new Promise((r) => setTimeout(r, 0));
    gates[0]!(); // stale answers last
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect((b.section.querySelector(".mv-notices") as FakeEl).children[0]!.textContent).toBe(
      "resp 2",
    );
  });

  it("createEnv registers one resize listener", () => {
    const w = fakeWin();
    createEnv(new FakeDoc(), w.win, undefined, config([]));
    expect(w.listeners["resize"]).toHaveLength(1);
  });
});
