// P9: the live session (contracts §5.10 "Live panel", "saveSnapshot", §6 LiveConfig, §10.2 checks 8–11).
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CSP_LIVE,
  FetchError,
  MiravizError,
  canonicalJson,
  createPipeline,
  type LiveSession,
  type PageConfig,
  type PipelineDeps,
} from "../src/index.js";
import {
  NOW,
  SOURCES,
  logs,
  makeDeps,
  profile as profileData,
  metric,
  spec,
  writeSpec,
  type Recorder,
} from "./live-fakes.js";

let cwd: string;
let outside: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p9-core-"));
  outside = mkdtempSync(join(tmpdir(), "miraviz-p9-out-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const signal = new AbortController().signal;

async function session(
  opts: Parameters<typeof makeDeps>[1] = {},
  s: unknown = spec(),
): Promise<{ s: LiveSession; rec: Recorder; deps: PipelineDeps }> {
  writeSpec(cwd, s);
  const { deps, rec } = makeDeps(cwd, opts);
  return { s: await createPipeline(deps).live("s.miraviz.json"), rec, deps };
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  if (e instanceof MiravizError) return e.diagnostics[0]?.code;
  if (e instanceof FetchError) return e.code;
  return e === undefined ? undefined : "thrown";
}

describe("live(): startup checks", () => {
  it("returns a session exposing the parsed spec and sources", async () => {
    const { s, rec } = await session();
    expect(s.spec.title).toBe("Checkout latency");
    expect(Object.keys(s.sources.sources)).toContain("prom");
    expect(rec.connectorsCreated).toBe(0); // lazy: nothing is fetched at startup
  });

  it("spec parse errors → E_SPEC_PARSE", async () => {
    writeSpec(cwd, "{nope");
    const { deps } = makeDeps(cwd);
    expect(await codeOf(createPipeline(deps).live("s.miraviz.json"))).toBe("E_SPEC_PARSE");
  });

  it("reference errors → MiravizError (unknown data ref, unknown source)", async () => {
    const bad = spec({
      data: { latency: { source: "nope", query: { expr: "up" } } },
      panels: [
        { id: "p", title: "t", intent: "trend", data: "latency", chart: "line", rationale: "r" },
      ],
    });
    writeSpec(cwd, bad);
    const { deps } = makeDeps(cwd);
    expect(await codeOf(createPipeline(deps).live("s.miraviz.json"))).toBe("E_SOURCE_UNKNOWN");
  });

  it("source entries without miraviz.sources.json → E_SOURCES_CONFIG", async () => {
    writeSpec(cwd);
    const { deps } = makeDeps(cwd, { sources: null });
    expect(await codeOf(createPipeline(deps).live("s.miraviz.json"))).toBe("E_SOURCES_CONFIG");
  });

  it("a file-only spec needs no sources config", async () => {
    const fileOnly = spec({
      time: undefined,
      data: { archive: { file: "archive.json" } },
      panels: [
        { id: "p", title: "t", intent: "trend", data: "archive", chart: "line", rationale: "r" },
      ],
    });
    const { s } = await session({ sources: null }, fileOnly);
    expect(s.sources).toEqual({ sources: {} });
  });

  it("a spec outside cwd → E_PATH", async () => {
    const { deps } = makeDeps(cwd);
    writeFileSync(join(outside, "x.miraviz.json"), JSON.stringify(spec()));
    expect(await codeOf(createPipeline(deps).live(join(outside, "x.miraviz.json")))).toBe("E_PATH");
  });
});

describe("liveHtml", () => {
  it("renders the live page with an empty PageData and the LiveConfig (names only, no urls or env names)", async () => {
    const { s, rec } = await session();
    const html = s.liveHtml();
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    const page = rec.pages[0]!;
    expect(page.mode).toBe("live");
    expect(page.version).toBe("9.9.9");
    expect(page.data).toEqual({ v: 1, panels: {} });
    const c = page.config;
    expect(c.mode).toBe("live");
    expect(c.columns).toBe(1);
    expect(c.theme).toBe("light");
    expect(c.header.sources).toEqual([
      "prom (prometheus)",
      "prom (prometheus)",
      "logs (loki)",
      "pprof (pprof-http)",
      "archive.json",
    ]);
    expect(c.header.range).toBeNull();
    expect(c.panels.map((p) => [p.id, p.widget, p.timeAxis])).toEqual([
      ["p-lat", "echarts", true],
      ["p-cmp", "echarts", true],
      ["p-logs", "table", false],
      ["p-cpu", "flame", false],
      ["p-file", "echarts", false],
    ]);
    expect(c.panels.every((p) => p.option === undefined)).toBe(true);
    expect(c.live).toEqual({
      apiBase: "/api",
      initialRange: { from: "now-1h", to: "now" },
      timePresets: ["now-5m", "now-15m", "now-1h", "now-6h", "now-24h", "now-7d"],
      refreshIntervalsSec: [10, 30, 60, 300],
      entries: {
        latency: {
          type: "prometheus",
          source: "prom",
          options: ["prom", "prom-three", "prom-two"],
          timeless: false,
        },
        errors: {
          type: "prometheus",
          source: "prom",
          options: ["prom", "prom-three", "prom-two"],
          timeless: false,
        },
        lines: { type: "loki", source: "logs", options: ["logs"], timeless: false },
        cpu: { type: "pprof-http", source: "pprof", options: ["pprof"], timeless: true },
        archive: { type: "file", options: [], timeless: true },
      },
      panels: {
        "p-lat": { timeless: false },
        "p-cmp": { timeless: false },
        "p-logs": { timeless: false },
        "p-cpu": { timeless: true },
        "p-file": { timeless: true },
      },
    });
    const all = JSON.stringify(c);
    expect(all).not.toContain("internal.test");
    expect(all).not.toContain("PROM_TOKEN");
    expect(CSP_LIVE).toContain("connect-src 'self'");
  });

  it("is computed once", async () => {
    const { s, rec } = await session();
    expect(s.liveHtml()).toBe(s.liveHtml());
    expect(rec.pages).toHaveLength(1);
  });
});

describe("panel", () => {
  it("defaults to spec.time resolved against the clock, with the auto step, and builds an echarts payload", async () => {
    const { s, rec } = await session();
    const p = await s.panel("p-lat", {}, signal);
    expect(rec.fetches).toEqual([
      {
        source: "prom",
        query: { expr: "up" },
        range: { fromMs: NOW - 3_600_000, toMs: NOW, stepMs: 5000 },
      },
    ]);
    expect(rec.transformCtx[0]?.range).toEqual({ fromMs: NOW - 3_600_000, toMs: NOW });
    expect(p.config).toMatchObject({ id: "p-lat", widget: "echarts", timeAxis: true, height: 320 });
    expect(p.config.option).toEqual({ animation: false, series: [{ id: "s0", name: "latency" }] });
    expect(p.data.seriesData).toEqual([
      [
        [NOW - 60_000, 1],
        [NOW, 2],
      ],
    ]);
    expect(p.data.range).toEqual({ fromMs: NOW - 3_600_000, toMs: NOW });
    expect(p.data.notices).toEqual([]);
    expect(p.data.warnings).toEqual([]);
  });

  it("uses the request range and source overrides", async () => {
    const { s, rec } = await session();
    await s.panel(
      "p-cmp",
      { from: "2026-12-06T10:00:00Z", to: "2026-12-06T11:00:00Z", source: { errors: "prom-two" } },
      signal,
    );
    const from = Date.parse("2026-12-06T10:00:00Z");
    expect(rec.fetches.map((f) => [f.source, f.range])).toEqual([
      ["prom", { fromMs: from, toMs: from + 3_600_000, stepMs: 5000 }],
      ["prom-two", { fromMs: from, toMs: from + 3_600_000, stepMs: 5000 }],
    ]);
  });

  it("a pinned spec step is used", async () => {
    const { s, rec } = await session({}, spec({ time: { from: "now-1h", to: "now", step: "1m" } }));
    await s.panel("p-lat", { from: "now-6h", to: "now" }, signal);
    expect(rec.fetches[0]?.range).toEqual({
      fromMs: NOW - 6 * 3_600_000,
      toMs: NOW,
      stepMs: 60_000,
    });
  });

  it("timeless panels fetch without a range (pprof-http) and report range null", async () => {
    const { s, rec } = await session();
    const p = await s.panel("p-cpu", { from: "now-5m", to: "now" }, signal);
    expect(rec.fetches[0]).toMatchObject({ source: "pprof", range: null });
    expect(p.config.widget).toBe("flame");
    expect(p.config.height).toBe(3 * 18);
    expect(p.data.widget).toMatchObject({ unit: "count", nodes: [[0, 0, 5, 0]] });
    expect(p.data.range).toBeNull();
  });

  it("file entries are read from the file (relative to the spec directory), never via connectors", async () => {
    const { s, rec } = await session();
    const p = await s.panel("p-file", {}, signal);
    expect(rec.fetches).toEqual([]);
    expect(rec.parsed).toEqual([join(cwd, "archive.json")]);
    expect(p.config).toMatchObject({ widget: "echarts", timeAxis: false, height: 140 });
  });

  it("carries transform notices (D-188) and no W_TRUNCATED", async () => {
    const { s, deps } = await session();
    (deps.transform as { apply: unknown }).apply = (input: unknown) => ({
      ok: true,
      output: input,
      steps: [],
      notices: ["count_over_time: too many buckets to zero-fill; empty buckets are not shown as 0"],
    });
    const p = await s.panel("p-lat", {}, signal);
    expect(p.data.notices).toEqual([
      "count_over_time: too many buckets to zero-fill; empty buckets are not shown as 0",
    ]);
    expect(p.data.warnings).toEqual([]);
  });

  it("log tables use the live caps and add the truncation notice", async () => {
    const { s } = await session({
      handler: () => ({
        dataset: logs(12345),
        format: "loki-streams",
        truncation: logs(1).truncation,
      }),
    });
    const p = await s.panel("p-logs", {}, signal);
    expect(p.config.widget).toBe("table");
    expect(p.data.notices).toEqual(["showing 2 of 12,345 lines"]);
  });

  it("truncation is the union over the inputs, with one W_TRUNCATED per hit", async () => {
    const t = { truncated: true, hits: [{ limit: "maxSeries" as const, max: 500 }] };
    const { s } = await session({
      handler: () => {
        const d = { ...metric(), truncation: t };
        return { dataset: d, format: "prometheus-matrix", truncation: t };
      },
    });
    const p = await s.panel("p-cmp", {}, signal);
    expect(p.data.truncation).toEqual(t);
    expect(p.data.warnings.map((w) => [w.code, w.pointer, w.message])).toEqual([
      ["W_TRUNCATED", "/data/latency", 'data "latency" was truncated at a fetch limit'],
      ["W_TRUNCATED", "/data/errors", 'data "errors" was truncated at a fetch limit'],
    ]);
  });

  it("a transform error surfaces as its diagnostic", async () => {
    const { s } = await session({
      over: {
        transform: {
          apply: () => ({
            ok: false,
            error: {
              code: "E_TRANSFORM_KIND",
              severity: "error",
              pointer: "/panels/0/transform/0/op",
              message: "rate does not apply to log data",
            },
            steps: [],
          }),
          shapeOf: () => {
            throw new Error("unused");
          },
          downsample: (d) => d,
        },
      },
    });
    expect(await codeOf(s.panel("p-lat", {}, signal))).toBe("E_TRANSFORM_KIND");
  });

  it("connector errors propagate as FetchError", async () => {
    const { s } = await session({
      handler: () => {
        throw new FetchError("F_TIMEOUT", "prom: no response within 30000 ms");
      },
    });
    expect(await codeOf(s.panel("p-lat", {}, signal))).toBe("F_TIMEOUT");
  });

  it("an unknown panel id → E_NOT_FOUND", async () => {
    const { s } = await session();
    expect(await codeOf(s.panel("nope", {}, signal))).toBe("E_NOT_FOUND");
    expect(await codeOf(s.panel("__proto__", {}, signal))).toBe("E_NOT_FOUND");
  });

  it("creates the connector runtime once per session (shared per-source concurrency)", async () => {
    const { s, rec } = await session();
    await s.panel("p-lat", {}, signal);
    await s.panel("p-cmp", {}, signal);
    expect(rec.connectorsCreated).toBe(1);
  });
});

describe("panel request checks 7–11 (contracts §10.2), in order", () => {
  const cases: Array<[string, unknown, string, RegExp?]> = [
    ["7: not an object", [], "E_REQUEST"],
    ["7: unknown key query", { query: "up" }, "E_REQUEST"],
    ["7: unknown key expr", { expr: "up" }, "E_REQUEST"],
    ["7: unknown key url", { url: "http://x" }, "E_REQUEST"],
    ["7: unknown key headers", { headers: {} }, "E_REQUEST"],
    ["8: from without to", { from: "now-1h" }, "E_REQUEST", /together/],
    ["8: to without from", { to: "now" }, "E_REQUEST", /together/],
    ["8: non-string", { from: 1, to: 2 }, "E_REQUEST"],
    ["8: bad time", { from: "yesterday", to: "now" }, "E_REQUEST"],
    ["8: duration over 3650d", { from: "now-3651d", to: "now" }, "E_REQUEST"],
    ["8: out of 1970..2100", { from: "1969-12-31T00:00:00Z", to: "now" }, "E_REQUEST"],
    ["8: from ≥ to", { from: "now", to: "now-1h" }, "E_REQUEST", /empty/],
    ["8: huge string", { from: "x".repeat(5000), to: "now" }, "E_REQUEST"],
    ["9: source not an object", { source: "prom" }, "E_REQUEST"],
    ["9: source array", { source: ["prom"] }, "E_REQUEST"],
    ["9: key is a data id of another panel", { source: { errors: "prom-two" } }, "E_REQUEST"],
    ["9: key is a file entry", { source: { archive: "prom-two" } }, "E_REQUEST"],
    ["9: key unknown", { source: { nope: "prom-two" } }, "E_REQUEST"],
    ["9: key __proto__", JSON.parse('{"source":{"__proto__":"prom"}}'), "E_REQUEST"],
    ["9: value not a SourceName", { source: { latency: "Prom Two" } }, "E_REQUEST"],
    ["9: value not a string", { source: { latency: 3 } }, "E_REQUEST"],
    ["10: unknown source", { source: { latency: "nope" } }, "E_SOURCE_UNKNOWN"],
    ["11: different connector type", { source: { latency: "logs" } }, "E_SOURCE_TYPE"],
    // first failure answers:
    ["7 before 8", { from: "bad", query: "x" }, "E_REQUEST", /may only contain/],
    ["8 before 9", { from: "bad", to: "now", source: 1 }, "E_REQUEST", /from/],
    ["9 before 10", { source: { latency: "nope", errors: "x" } }, "E_REQUEST"],
    [
      "10 before 11",
      { source: { latency: "nope" }, from: "now-1h", to: "now" },
      "E_SOURCE_UNKNOWN",
    ],
  ];
  it.each(cases)("%s", async (_name, req, code, msg) => {
    const { s, rec } = await session();
    const e = await s.panel("p-lat", req as never, signal).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(MiravizError);
    const d = (e as MiravizError).diagnostics[0]!;
    expect(d.code).toBe(code);
    if (msg) expect(d.message).toMatch(msg);
    expect(rec.fetches).toEqual([]); // nothing reaches a backend
    expect(d.message).not.toContain("xxxxxxxx");
  });

  it("E_SOURCE_TYPE / E_SOURCE_UNKNOWN use the §8 templates", async () => {
    const { s } = await session();
    const t = await s
      .panel("p-lat", { source: { latency: "logs" } }, signal)
      .catch((e: unknown) => e);
    expect((t as MiravizError).diagnostics[0]?.message).toBe(
      "source has a different connector type",
    );
    const u = await s
      .panel("p-lat", { source: { latency: "nope" } }, signal)
      .catch((e: unknown) => e);
    expect((u as MiravizError).diagnostics[0]?.message).toBe(
      "source is not in miraviz.sources.json",
    );
  });

  it("an override for the pprof (timeless) entry of its panel is accepted", async () => {
    const { s } = await session();
    await expect(s.panel("p-cpu", { source: { cpu: "pprof" } }, signal)).resolves.toBeTruthy();
  });

  it("diff baselines count as data ids of the panel", async () => {
    const withDiff = spec({
      data: {
        cpu: { source: "pprof", query: { profile: "cpu" } },
        base: { source: "pprof", query: { profile: "cpu" } },
      },
      panels: [
        {
          id: "p-diff",
          title: "t",
          intent: "flame-diff",
          data: "cpu",
          transform: [{ op: "diff", baseline: "base" }],
          chart: "flamegraph",
          rationale: "r",
        },
      ],
    });
    const { s, rec } = await session({}, withDiff);
    await s.panel("p-diff", { source: { base: "pprof" } }, signal);
    expect(rec.fetches.map((f) => f.source)).toEqual(["pprof", "pprof"]);
  });
});

describe("saveSnapshot (all or nothing)", () => {
  const snapDir = (): string => join(cwd, ".miraviz", "snapshots", "s");

  it("re-fetches every source entry, writes snapshots (via snapshots.write with cwd) and the static HTML", async () => {
    const { s, rec } = await session();
    const r = await s.saveSnapshot(
      { from: "now-6h", to: "now", source: { errors: "prom-two" } },
      signal,
    );
    expect(r.files).toEqual([
      ".miraviz/snapshots/s/latency.json",
      ".miraviz/snapshots/s/errors.json",
      ".miraviz/snapshots/s/lines.json",
      ".miraviz/snapshots/s/cpu.json",
      "s.html",
    ]);
    expect(rec.writes.every((w) => w.cwd === cwd)).toBe(true);
    const errs = JSON.parse(readFileSync(join(snapDir(), "errors.json"), "utf8"));
    expect(errs).toMatchObject({
      miravizSnapshot: 1,
      miravizVersion: "9.9.9",
      spec: { file: "s.miraviz.json", dataId: "errors" },
      provenance: {
        type: "source",
        source: "prom-two",
        connector: "prometheus",
        query: { expr: "errors" },
        range: {
          from: "now-6h",
          to: "now",
          fromMs: NOW - 6 * 3_600_000,
          toMs: NOW,
          stepMs: 30_000,
        },
        fetchedAt: new Date(NOW).toISOString(),
      },
    });
    const cpu = JSON.parse(readFileSync(join(snapDir(), "cpu.json"), "utf8"));
    expect(cpu.provenance.range).toBeNull();
    // D-184: a saved profile is an indexed (version 2) snapshot; the other kinds stay version 1.
    expect(cpu.miravizSnapshot).toBe(2);
    expect(Array.isArray(cpu.data.names)).toBe(true);
    expect(errs.miravizSnapshot).toBe(1);
    const html = readFileSync(join(cwd, "s.html"), "utf8");
    const page = rec.pages.at(-1)!;
    expect(page.mode).toBe("snapshot");
    expect(html).toBe(`<!DOCTYPE html><html>${canonicalJson(page.config)}</html>`);
    const cfg = page.config as PageConfig;
    expect(cfg.live).toBeUndefined();
    expect(cfg.header.sources[1]).toBe("prom-two (prometheus)");
    expect(cfg.header.range).toEqual({
      from: new Date(NOW - 6 * 3_600_000).toISOString(),
      to: new Date(NOW).toISOString(),
    });
    expect(cfg.header.rangeText).toBe("2026-12-06 06:00:00 – 2026-12-06 12:00:00 UTC");
    expect(Object.keys(page.data.panels)).toEqual(["p-lat", "p-cmp", "p-logs", "p-cpu", "p-file"]);
    // snapshot caps for the log table (D-11), not the live ones
    expect(page.data.panels["p-logs"]?.notices).toEqual([]);
    // no temp or backup files left behind
    expect(readdirSync(snapDir()).sort()).toEqual([
      "cpu.json",
      "errors.json",
      "latency.json",
      "lines.json",
    ]);
    expect(readdirSync(cwd).filter((n) => n.startsWith("."))).toEqual([".miraviz"]);
  });

  function seedOld(): void {
    mkdirSync(snapDir(), { recursive: true });
    writeFileSync(join(snapDir(), "latency.json"), "OLD-LATENCY");
    writeFileSync(join(cwd, "s.html"), "OLD-HTML");
  }
  function assertUntouched(): void {
    expect(readdirSync(snapDir()).sort()).toEqual(["latency.json"]);
    expect(readFileSync(join(snapDir(), "latency.json"), "utf8")).toBe("OLD-LATENCY");
    expect(readFileSync(join(cwd, "s.html"), "utf8")).toBe("OLD-HTML");
    expect(readdirSync(cwd).sort()).toEqual([".miraviz", "s.html", "s.miraviz.json"]);
  }

  it("a fetch failure on one entry writes nothing", async () => {
    let n = 0;
    const { s } = await session({
      handler: () => {
        if (++n === 2) throw new FetchError("F_QUERY", "prom: query failed: boom");
        return { dataset: metric(), format: "prometheus-matrix", truncation: metric().truncation };
      },
    });
    seedOld();
    expect(await codeOf(s.saveSnapshot({}, signal))).toBe("F_QUERY");
    assertUntouched();
  });

  it("a failure while writing the temp files (second write) writes nothing and leaves no temp files", async () => {
    const { s, rec, deps } = await session();
    let n = 0;
    const real = deps.snapshots.write;
    deps.snapshots.write = async (p, f, c) => {
      if (++n === 2) throw new MiravizError("E_PATH", "cannot write: ENOSPC");
      return real(p, f, c);
    };
    seedOld();
    expect(await codeOf(s.saveSnapshot({}, signal))).toBe("E_PATH");
    assertUntouched();
    expect(rec.writes.length).toBe(1);
  });

  it("a failure while renaming (target is a directory) restores the old files", async () => {
    const { s } = await session();
    mkdirSync(snapDir(), { recursive: true });
    writeFileSync(join(snapDir(), "latency.json"), "OLD-LATENCY");
    mkdirSync(join(cwd, "s.html")); // the last rename cannot replace a directory
    const code = await codeOf(s.saveSnapshot({}, signal));
    expect(code).toBe("E_PATH");
    expect(readdirSync(snapDir()).sort()).toEqual(["latency.json"]);
    expect(readFileSync(join(snapDir(), "latency.json"), "utf8")).toBe("OLD-LATENCY");
    expect(readdirSync(join(cwd, "s.html"))).toEqual([]);
    expect(readdirSync(cwd).filter((n) => n.startsWith(".") && n !== ".miraviz")).toEqual([]);
  });

  it("an HTML over 25 MiB → E_OUTPUT_TOO_LARGE and nothing is written", async () => {
    const { s } = await session({
      over: {
        html: {
          renderPage: () => "x".repeat(25 * 1048576 + 1),
          tableSvg: () => ({ tag: "g" }),
          logTable: () => ({ columns: [], rows: [], totalRows: 0, truncated: false }),
        },
      },
    });
    seedOld();
    expect(await codeOf(s.saveSnapshot({}, signal))).toBe("E_OUTPUT_TOO_LARGE");
    assertUntouched();
  });

  it("a .miraviz symlink pointing outside cwd → E_PATH and nothing is written", async () => {
    const { s } = await session();
    symlinkSync(outside, join(cwd, ".miraviz"));
    expect(await codeOf(s.saveSnapshot({}, signal))).toBe("E_PATH");
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
  });

  it("checks the request like a panel request, with source keys from the whole spec", async () => {
    const { s, rec } = await session();
    expect(await codeOf(s.saveSnapshot({ query: "up" } as never, signal))).toBe("E_REQUEST");
    expect(await codeOf(s.saveSnapshot({ source: { archive: "prom" } }, signal))).toBe("E_REQUEST");
    expect(await codeOf(s.saveSnapshot({ source: { lines: "prom" } }, signal))).toBe(
      "E_SOURCE_TYPE",
    );
    expect(rec.fetches).toEqual([]);
  });
});

describe("saveSnapshot hardening (PR #22 review)", () => {
  it("Q01: the saved html is written with mode 0600", async () => {
    const { s } = await session();
    await s.saveSnapshot({}, signal);
    expect(statSync(join(cwd, "s.html")).mode & 0o777).toBe(0o600);
  });

  it("Q05: a symlink at a target is refused: E_PATH, the pointee and the link are untouched", async () => {
    const { s } = await session();
    writeFileSync(join(cwd, "real.html"), "keep");
    symlinkSync(join(cwd, "real.html"), join(cwd, "s.html"));
    expect(await codeOf(s.saveSnapshot({}, signal))).toBe("E_PATH");
    expect(readFileSync(join(cwd, "real.html"), "utf8")).toBe("keep");
    expect(lstatSync(join(cwd, "s.html")).isSymbolicLink()).toBe(true);
    expect(readdirSync(cwd).filter((n) => n.includes(".save."))).toEqual([]);
    expect(existsSync(join(cwd, ".miraviz", "snapshots", "s", "latency.json"))).toBe(false);
  });

  it("Q06: an already aborted signal fails before anything is fetched or written", async () => {
    const { s, rec } = await session();
    const ac = new AbortController();
    ac.abort();
    expect(await codeOf(s.saveSnapshot({}, ac.signal))).toBe("E_INTERNAL");
    expect(rec.fetches).toEqual([]);
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
  });

  it("Q06: a queued save whose signal aborts while it waits does not run", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { s, rec } = await session({
      handler: async (call) => {
        await gate;
        const d =
          call.source === "logs" ? logs() : call.source === "pprof" ? profileData() : metric();
        return { dataset: d, format: "prometheus-matrix", truncation: d.truncation };
      },
    });
    const first = s.saveSnapshot({}, signal);
    const ac = new AbortController();
    const second = s.saveSnapshot({}, ac.signal);
    ac.abort();
    release();
    await first;
    const afterFirst = rec.fetches.length;
    expect(await codeOf(second)).toBe("E_INTERNAL");
    expect(rec.fetches.length).toBe(afterFirst); // the second save never fetched
  });
});

it("SOURCES fixture sanity", () => {
  expect(SOURCES.sources.prom?.type).toBe("prometheus");
});

describe("C3b A-Q01: loadEntries aborts sibling fetches on the first failure", () => {
  it("a failing entry aborts the other entries' in-flight fetches", async () => {
    const signals: AbortSignal[] = [];
    const { s } = await session({
      over: {
        connectors: (config) => ({
          sources: config,
          fetch: async (_source, query, _range, o) => {
            signals.push(o.signal);
            if ((query as { expr?: string }).expr === "errors") {
              throw new FetchError("F_QUERY", "bad query");
            }
            // waits until aborted (or 1 s, so the test cannot hang without the fix)
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 1000);
              o.signal.addEventListener("abort", () => {
                clearTimeout(t);
                resolve();
              });
            });
            throw new FetchError("F_UNREACHABLE", "aborted");
          },
          probe: async () => {
            throw new Error("unused");
          },
        }),
      },
    });
    const started = performance.now();
    await expect(s.panel("p-cmp", {}, signal)).rejects.toMatchObject({ code: "F_QUERY" });
    expect(signals).toHaveLength(2);
    expect(signals.every((x) => x.aborted)).toBe(true);
    expect(performance.now() - started).toBeLessThan(900);
  });

  it("the caller's own signal still aborts every fetch", async () => {
    const ac = new AbortController();
    const signals: AbortSignal[] = [];
    const { s } = await session({
      over: {
        connectors: (config) => ({
          sources: config,
          fetch: async (_source, _query, _range, o) => {
            signals.push(o.signal);
            await new Promise<void>((resolve) =>
              o.signal.addEventListener("abort", () => resolve()),
            );
            throw new FetchError("F_UNREACHABLE", "aborted");
          },
          probe: async () => {
            throw new Error("unused");
          },
        }),
      },
    });
    const p = s.panel("p-cmp", {}, ac.signal);
    setTimeout(() => ac.abort(), 20);
    await expect(p).rejects.toBeDefined();
    expect(signals.every((x) => x.aborted)).toBe(true);
  });
});
