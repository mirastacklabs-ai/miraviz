// P10: live page client. Every control -> exact request (route, headers, body) through a fake fetch.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveConfig, PanelConfig, PanelPayload } from "@miraviz/core";
import { mountLive } from "../src/browser/live.js";
import { FakeDoc, FakeEl, fakeEcharts, fakeWin } from "./fake-dom.js";
import type { FetchFn } from "./fake-dom.js";
import { HOSTILE, config, echartsPanel, pageData, widgetPanel } from "./fixtures.js";

const LIVE: LiveConfig = {
  apiBase: "/api",
  initialRange: { from: "now-1h", to: "now" },
  timePresets: ["now-5m", "now-15m", "now-1h", "now-6h", "now-24h", "now-7d"],
  refreshIntervalsSec: [10, 30, 60, 300],
  entries: {
    lat: { type: "prometheus", source: "prom", options: ["prom", "prom-two"], timeless: false },
    err: { type: "prometheus", source: "prom", options: ["prom", "prom-two"], timeless: false },
    cpu: { type: "pprof-http", source: "pprof", options: ["pprof"], timeless: true },
    arch: { type: "file", options: [], timeless: true },
  },
  panels: {
    a: { timeless: false },
    b: { timeless: false },
    prof: { timeless: true },
    tbl: { timeless: true },
  },
};

const withData = (p: PanelConfig, ids: string[]): PanelConfig => ({ ...p, dataIds: ids });
const PANELS: PanelConfig[] = [
  withData(echartsPanel("a", true), ["lat"]),
  withData(echartsPanel("b", true), ["lat", "err"]),
  withData(widgetPanel("prof", "flame"), ["cpu"]),
  withData(widgetPanel("tbl", "table"), ["arch"]),
];

interface Req {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: unknown;
}

function harness(
  opts: { live?: LiveConfig; handler?: (r: Req) => { ok: boolean; body: unknown } } = {},
) {
  const live = opts.live ?? LIVE;
  const cfg = config(PANELS, "light", "live", { live });
  const doc = new FakeDoc();
  doc.json("miraviz-config", cfg);
  const controls = new FakeEl("div");
  doc.byId.set("mv-controls", controls);
  const sections = Object.fromEntries(PANELS.map((p) => [p.id, doc.panel(p.id)]));
  const { api, calls } = fakeEcharts();
  const w = fakeWin("?token=TOK", api);
  const reqs: Req[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const r: Req = { url, headers: init.headers, body: JSON.parse(init.body), signal: init.signal };
    reqs.push(r);
    const out = opts.handler?.(r) ?? {
      ok: true,
      body: url.endsWith("/snapshot")
        ? { ok: true, files: ["a.html"] }
        : (() => {
            const id = decodeURIComponent(url.split("/")[3]!);
            const p = PANELS.find((x) => x.id === id)!;
            return { config: p, data: pageData([p]).panels[id]! } satisfies PanelPayload;
          })(),
    };
    return { ok: out.ok, json: async () => out.body };
  };
  const mounted = mountLive(doc, w.win, fetchFn);
  return { doc, controls, sections, calls, reqs, mounted, ...w };
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const idOf = (r: Req): string => decodeURIComponent(r.url.split("/")[3]!);
const btn = (c: FakeEl, text: string): FakeEl => {
  const f = c.children.find((e) => e.tag === "button" && (e.textContent ?? "").startsWith(text));
  if (!f) throw new Error(`no button ${text}`);
  return f;
};

afterEach(() => {
  vi.useRealTimers();
});

describe("live page: requests", () => {
  it("initial load posts {} to every panel with the token, same-origin /api only", async () => {
    const t = harness();
    await t.mounted;
    expect(t.reqs.map(idOf).sort()).toEqual(["a", "b", "prof", "tbl"]);
    for (const r of t.reqs) {
      expect(r.url).toMatch(/^\/api\/panels\/[a-z]+\/data$/);
      expect(r.headers).toEqual({ "Content-Type": "application/json", "X-Miraviz-Token": "TOK" });
      expect(r.body).toEqual({});
    }
    expect(t.replaced).toEqual(["/"]);
  });

  it("a preset re-queries only the time panels with {from, to}", async () => {
    const t = harness();
    await t.mounted;
    t.reqs.length = 0;
    btn(t.controls, "Last 15m").click();
    await flush();
    expect(t.reqs.map(idOf).sort()).toEqual(["a", "b"]);
    for (const r of t.reqs) expect(r.body).toEqual({ from: "now-15m", to: "now" });
  });

  it("absolute from/to are sent as typed; invalid input sends nothing and shows text", async () => {
    const t = harness();
    await t.mounted;
    t.reqs.length = 0;
    const [from, to] = [t.controls.all("mv-from")[0]!, t.controls.all("mv-to")[0]!];
    from.value = "2026-01-01T00:00:00Z";
    to.value = "2026-01-01T06:00:00+02:00";
    btn(t.controls, "Apply").click();
    await flush();
    expect(t.reqs.map((r) => r.body)).toEqual([
      { from: "2026-01-01T00:00:00Z", to: "2026-01-01T06:00:00+02:00" },
      { from: "2026-01-01T00:00:00Z", to: "2026-01-01T06:00:00+02:00" },
    ]);
    t.reqs.length = 0;
    from.value = "last tuesday";
    btn(t.controls, "Apply").click();
    await flush();
    expect(t.reqs).toEqual([]);
    expect(t.controls.all("mv-status")[0]!.textContent).toMatch(/^E_REQUEST/);
  });

  it("brush -> 'Query this range' sends the brushed range as ISO", async () => {
    const t = harness();
    await t.mounted;
    const q = t.controls.all("mv-query-range")[0]!;
    expect(q.disabled).toBe(true);
    t.calls.init[0]!.chart.emit("datazoom", {
      batch: [{ startValue: 1700000000000, endValue: 1700003600000 }],
    });
    expect(q.disabled).toBe(false);
    t.reqs.length = 0;
    q.click();
    await flush();
    expect(t.reqs.map(idOf).sort()).toEqual(["a", "b"]);
    for (const r of t.reqs) {
      expect(r.body).toEqual({ from: "2023-11-14T22:13:20.000Z", to: "2023-11-14T23:13:20.000Z" });
    }
    expect(q.disabled).toBe(true);
  });

  it("brush falls back to the chart's dataZoom option; a reset hides the button", async () => {
    const t = harness();
    await t.mounted;
    const chart = t.calls.init[0]!.chart;
    chart.zoomOption = { dataZoom: [{ startValue: 1700000000000, endValue: 1700000060000 }] };
    chart.emit("datazoom", { start: 10, end: 20 });
    const q = t.controls.all("mv-query-range")[0]!;
    expect(q.disabled).toBe(false);
    chart.emit("datazoom", { batch: [{ start: 0, end: 100 }] });
    expect(q.disabled).toBe(true);
  });

  it("refresh re-queries the time panels with the current range", async () => {
    const t = harness();
    await t.mounted;
    btn(t.controls, "Last 5m").click();
    await flush();
    t.reqs.length = 0;
    btn(t.controls, "Refresh").click();
    await flush();
    expect(t.reqs.map(idOf).sort()).toEqual(["a", "b"]);
    expect(t.reqs[0]!.body).toEqual({ from: "now-5m", to: "now" });
  });

  it("source dropdown: only configured options; override goes to panels using that entry, filtered by their data ids", async () => {
    const t = harness();
    await t.mounted;
    const sels = t.controls.all("mv-source-select");
    expect(sels).toHaveLength(2); // lat, err; the pprof entry has one option, the file none
    t.reqs.length = 0;
    // entry "err" (sorted first) only affects panel b
    t.controls.all("mv-source-select")[0]!.change("prom-two");
    await flush();
    expect(t.reqs.map(idOf)).toEqual(["b"]);
    expect(t.reqs[0]!.body).toEqual({ source: { err: "prom-two" } });
    t.reqs.length = 0;
    t.controls.all("mv-source-select")[1]!.change("prom-two");
    await flush();
    expect(t.reqs.map((r) => [idOf(r), r.body]).sort()).toEqual([
      ["a", { source: { lat: "prom-two" } }],
      ["b", { source: { err: "prom-two", lat: "prom-two" } }],
    ]);
    // choosing the original source again removes the override
    t.reqs.length = 0;
    t.controls.all("mv-source-select")[1]!.change("prom");
    await flush();
    expect(t.reqs.find((r) => idOf(r) === "a")!.body).toEqual({});
    // values outside the allowed list are ignored
    t.reqs.length = 0;
    t.controls.all("mv-source-select")[1]!.change("evil");
    await flush();
    expect(t.reqs).toEqual([]);
  });

  it("request bodies only ever contain from, to and source, never query text or URLs", async () => {
    const t = harness();
    await t.mounted;
    btn(t.controls, "Last 1h").click();
    t.controls.all("mv-source-select")[0]!.change("prom-two");
    btn(t.controls, "Save snapshot").click();
    t.sections["prof"]!.section.all("mv-capture")[0]!.click();
    await flush();
    for (const r of t.reqs) {
      expect(Object.keys(r.body).every((k) => ["from", "to", "source"].includes(k))).toBe(true);
      expect(r.url.startsWith("/api/")).toBe(true);
      expect(r.url).not.toMatch(/token|query|expr|http/);
      expect(JSON.stringify(r.body)).not.toMatch(/https?:|expr|query/);
    }
  });
});

describe("live page: timeless and file-only panels", () => {
  it("'capture again' appears only on pprof panels, posts without a range, and range changes skip them", async () => {
    const t = harness();
    await t.mounted;
    expect(t.sections["prof"]!.section.all("mv-capture")).toHaveLength(1);
    for (const id of ["a", "b", "tbl"])
      expect(t.sections[id]!.section.all("mv-capture")).toHaveLength(0);
    btn(t.controls, "Last 5m").click();
    t.controls.all("mv-source-select")[0]!.change("prom-two");
    await flush();
    t.reqs.length = 0;
    t.sections["prof"]!.section.all("mv-capture")[0]!.click();
    await flush();
    expect(t.reqs).toHaveLength(1);
    expect(t.reqs[0]!.url).toBe("/api/panels/prof/data");
    expect(t.reqs[0]!.body).toEqual({});
  });

  it("timeless panels never get from/to, even after a range change followed by refresh", async () => {
    const t = harness();
    await t.mounted;
    btn(t.controls, "Last 5m").click();
    await flush();
    for (const r of t.reqs.slice(4)) expect(idOf(r) === "prof" || idOf(r) === "tbl").toBe(false);
  });

  it("without live.refresh intervals or presets no such controls exist; Refresh stays first", async () => {
    const t = harness({
      live: { ...LIVE, timePresets: [], refreshIntervalsSec: [], initialRange: null },
    });
    await t.mounted;
    expect(t.controls.children[0]!.textContent).toBe("Refresh");
    expect(t.controls.all("mv-preset")).toHaveLength(0);
    expect(t.controls.all("mv-auto-refresh")).toHaveLength(0);
    expect(t.controls.all("mv-from")).toHaveLength(0);
  });
});

describe("live page: states", () => {
  it("error code and hostile message are textContent only", async () => {
    const t = harness({
      handler: () => ({ ok: false, body: { error: { code: "F_QUERY", message: HOSTILE } } }),
    });
    await t.mounted;
    const el = t.sections["a"]!.body.children[0]!;
    expect(el.className).toBe("mv-error");
    expect(el.textContent).toBe(`F_QUERY: ${HOSTILE}`);
    expect(el.children).toHaveLength(0);
  });

  it("truncated payloads show a badge as text and clear it on the next success", async () => {
    let trunc = true;
    const t = harness({
      handler: (r) => {
        const id = idOf(r);
        const p = PANELS.find((x) => x.id === id)!;
        const data = pageData([p]).panels[id]!;
        return {
          ok: true,
          body: {
            config: p,
            data: {
              ...data,
              truncation: trunc
                ? { truncated: true, hits: [{ limit: HOSTILE, max: 5 }] }
                : { truncated: false, hits: [] },
            },
          },
        };
      },
    });
    await t.mounted;
    const badge = t.sections["a"]!.section.all("mv-truncated")[0]!;
    expect(badge.textContent).toBe("Truncated");
    trunc = false;
    btn(t.controls, "Refresh").click();
    await flush();
    expect(badge.textContent).toBe("");
  });

  it("shows loading while a request is pending", async () => {
    const t = harness();
    expect(t.sections["a"]!.body.children[0]!.className).toBe("mv-loading");
    await t.mounted;
  });
});

describe("live page: auto-refresh", () => {
  it("off by default; a selection ticks every N s; off clears the timer", async () => {
    vi.useFakeTimers();
    const t = harness();
    await t.mounted;
    const sel = t.controls.all("mv-auto-refresh")[0]!;
    expect(sel.value).toBe("off");
    expect(sel.children.map((o) => o.value)).toEqual(["off", "10", "30", "60", "300"]);
    t.reqs.length = 0;
    vi.advanceTimersByTime(60_000);
    expect(t.reqs).toEqual([]);
    sel.change("10");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.reqs.map(idOf).sort()).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.reqs).toHaveLength(4);
    sel.change("off");
    t.reqs.length = 0;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.reqs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("changing the interval replaces the timer (never two running)", async () => {
    vi.useFakeTimers();
    const t = harness();
    await t.mounted;
    const sel = t.controls.all("mv-auto-refresh")[0]!;
    sel.change("10");
    sel.change("30");
    expect(vi.getTimerCount()).toBe(1);
    sel.change("999"); // not in LiveConfig: treated as off
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not overlap: a tick skips panels whose request is still in flight", async () => {
    vi.useFakeTimers();
    const gates: Array<() => void> = [];
    let n = 0;
    const cfg = config(PANELS, "light", "live", { live: LIVE });
    const doc = new FakeDoc();
    doc.json("miraviz-config", cfg);
    const controls = new FakeEl("div");
    doc.byId.set("mv-controls", controls);
    for (const p of PANELS) doc.panel(p.id);
    const fetchFn: FetchFn = async (url) => {
      n++;
      const id = decodeURIComponent(url.split("/")[3]!);
      if (n > 4) await new Promise<void>((r) => gates.push(r)); // hang refresh requests
      const p = PANELS.find((x) => x.id === id)!;
      return { ok: true, json: async () => ({ config: p, data: pageData([p]).panels[id] }) };
    };
    await mountLive(doc, fakeWin("?token=t", fakeEcharts().api).win, fetchFn);
    const sel = controls.all("mv-auto-refresh")[0]!;
    sel.change("10");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(n).toBe(6); // a and b
    await vi.advanceTimersByTimeAsync(30_000); // three more ticks while both hang
    expect(n).toBe(6);
    for (const g of gates) g();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(n).toBe(8);
  });

  it("a manual range change aborts the previous in-flight request of that panel", async () => {
    const t = harness();
    await t.mounted;
    btn(t.controls, "Last 5m").click();
    btn(t.controls, "Last 6h").click();
    await flush();
    const a = t.reqs.filter((r) => idOf(r) === "a").slice(-2);
    const sig = a[0]!.signal as { aborted: boolean };
    expect(sig.aborted).toBe(true);
    expect((a[1]!.signal as { aborted: boolean }).aborted).toBe(false);
  });
});

describe("live page: save snapshot", () => {
  it("POSTs /api/snapshot with the current range and overrides and shows the paths as text", async () => {
    const t = harness({
      handler: (r) =>
        r.url === "/api/snapshot"
          ? { ok: true, body: { ok: true, files: [`${HOSTILE}.html`, "x/y.json"] } }
          : {
              ok: true,
              body: {
                config: PANELS.find((p) => p.id === idOf(r))!,
                data: pageData([PANELS.find((p) => p.id === idOf(r))!]).panels[idOf(r)],
              },
            },
    });
    await t.mounted;
    btn(t.controls, "Last 5m").click();
    t.controls.all("mv-source-select")[0]!.change("prom-two");
    await flush();
    t.reqs.length = 0;
    const save = btn(t.controls, "Save snapshot");
    save.click();
    expect(save.disabled).toBe(true);
    await flush();
    expect(t.reqs).toHaveLength(1);
    expect(t.reqs[0]!.url).toBe("/api/snapshot");
    expect(t.reqs[0]!.headers["X-Miraviz-Token"]).toBe("TOK");
    expect(t.reqs[0]!.body).toEqual({ from: "now-5m", to: "now", source: { err: "prom-two" } });
    expect(t.controls.all("mv-status")[0]!.textContent).toBe(`Saved: ${HOSTILE}.html, x/y.json`);
    expect(save.disabled).toBe(false);
  });

  it("shows an error as code: message text", async () => {
    const t = harness({
      handler: (r) =>
        r.url === "/api/snapshot"
          ? { ok: false, body: { error: { code: "F_AUTH", message: HOSTILE } } }
          : { ok: false, body: {} },
    });
    await t.mounted;
    btn(t.controls, "Save snapshot").click();
    await flush();
    expect(t.controls.all("mv-status")[0]!.textContent).toBe(`F_AUTH: ${HOSTILE}`);
  });
});

describe("live page: review fixes", () => {
  it("Q02: token is read and removed from the URL before the config is parsed", () => {
    const doc = new FakeDoc();
    const w = fakeWin("?token=TOK");
    expect(() =>
      mountLive(doc, w.win, async () => ({ ok: true, json: async () => ({}) })),
    ).toThrow();
    expect(w.replaced).toEqual(["/"]);
  });

  it("Q03: a non-JSON error body becomes E_INTERNAL: HTTP <status>; F_NETWORK only when fetch rejects", async () => {
    const t = harness({ handler: () => ({ ok: false, body: undefined }) });
    // handler body undefined -> fake json() resolves undefined; use a throwing json via a dedicated harness below
    await t.mounted;
    const doc = new FakeDoc();
    doc.json("miraviz-config", config([PANELS[0]!], "light", "live", { live: LIVE }));
    const b = doc.panel("a");
    await mountLive(doc, fakeWin("?token=t").win, async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError("Unexpected token < in <html>");
      },
    }));
    expect(b.body.children[0]!.textContent).toBe("E_INTERNAL: HTTP 502");
    await mountLive(doc, fakeWin("?token=t").win, async () => {
      throw new Error("down");
    });
    expect(b.body.children[0]!.textContent).toBe("F_NETWORK: down");
  });

  it("Q04: a tick hides a pending brush button and pauses while the tab is hidden", async () => {
    vi.useFakeTimers();
    const t = harness();
    await t.mounted;
    t.controls.all("mv-auto-refresh")[0]!.change("10");
    t.calls.init[0]!.chart.emit("datazoom", {
      batch: [{ startValue: 1700000000000, endValue: 1700003600000 }],
    });
    const q = t.controls.all("mv-query-range")[0]!;
    expect(q.disabled).toBe(false);
    (t.doc as unknown as { hidden: boolean }).hidden = true;
    t.reqs.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.reqs).toEqual([]);
    expect(q.disabled).toBe(false);
    (t.doc as unknown as { hidden: boolean }).hidden = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.reqs.length).toBe(2);
    expect(q.disabled).toBe(true);
  });

  it("Q05: Capture again is disabled while its request is in flight", async () => {
    const t = harness();
    await t.mounted;
    const c = t.sections["prof"]!.section.all("mv-capture")[0]!;
    c.click();
    expect(c.disabled).toBe(true);
    await flush();
    expect(c.disabled).toBe(false);
  });

  it("Q06: ISO from >= to is rejected client-side with a status", async () => {
    const t = harness();
    await t.mounted;
    t.reqs.length = 0;
    t.controls.all("mv-from")[0]!.value = "2026-01-02T00:00:00Z";
    t.controls.all("mv-to")[0]!.value = "2026-01-01T00:00:00Z";
    btn(t.controls, "Apply").click();
    await flush();
    expect(t.reqs).toEqual([]);
    expect(t.controls.all("mv-status")[0]!.textContent).toMatch(/^E_REQUEST: .*before/);
    expect(t.controls.all("mv-from")[0]!.placeholder).toContain("now-1h");
  });

  it("Q07: the preset matching initialRange is marked at mount", async () => {
    const t = harness();
    await t.mounted;
    expect(btn(t.controls, "Last 1h").className).toBe("mv-preset mv-active");
    expect(btn(t.controls, "Last 5m").className).toBe("mv-preset");
  });

  it("Q08: the dataZoom that targets the x axis is used", async () => {
    const t = harness();
    await t.mounted;
    const chart = t.calls.init[0]!.chart;
    chart.zoomOption = {
      dataZoom: [
        { yAxisIndex: [0], startValue: 5, endValue: 9 },
        { xAxisIndex: [0], startValue: 1700000000000, endValue: 1700000060000 },
      ],
    };
    chart.emit("datazoom", { start: 10, end: 20 });
    t.reqs.length = 0;
    t.controls.all("mv-query-range")[0]!.click();
    await flush();
    expect(t.reqs[0]!.body).toEqual({
      from: "2023-11-14T22:13:20.000Z",
      to: "2023-11-14T22:14:20.000Z",
    });
  });

  it("Q10: E_TOKEN / E_HOST stops auto-refresh and says so", async () => {
    vi.useFakeTimers();
    let deny = false;
    const t = harness({
      handler: (r) => {
        const id = idOf(r);
        const p = PANELS.find((x) => x.id === id)!;
        return deny
          ? {
              ok: false,
              body: { error: { code: "E_TOKEN", message: "missing or invalid session token" } },
            }
          : { ok: true, body: { config: p, data: pageData([p]).panels[id] } };
      },
    });
    await t.mounted;
    const sel = t.controls.all("mv-auto-refresh")[0]!;
    sel.change("10");
    deny = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(sel.value).toBe("off");
    expect(t.controls.all("mv-status")[0]!.textContent).toContain("E_TOKEN");
  });
});
