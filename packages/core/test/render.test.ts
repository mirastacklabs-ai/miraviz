/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { themes } from "@miraviz/themes";
import {
  MiravizError,
  canonicalJson,
  createPipeline,
  type Dataset,
  type LoadedData,
  type PipelineDeps,
  type SnapshotFile,
} from "../src/index.js";
import { sourcesConfig } from "./validator/helpers.js";

const NONE = { truncated: false, hits: [] };
const HOSTILE = `<img src=x onerror=alert(1)></script>&amp;"'`;

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p3-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function metric(name = "up"): Dataset {
  return {
    kind: "metric",
    series: [
      {
        labels: { __name__: name },
        points: [
          [1000, 1],
          [2000, 2],
          [3000, 3],
        ],
      },
    ],
    meta: { type: "gauge" },
    truncation: NONE,
  };
}

interface Calls {
  clock: number;
  connectors: number;
  loadSources: number;
  buildOption: Array<{ target: string; size: { width: number; height: number } }>;
  renderSvg: number;
  rasterize: number;
}

function makeDeps(over: Partial<PipelineDeps> = {}): { deps: PipelineDeps; calls: Calls } {
  const calls: Calls = {
    clock: 0,
    connectors: 0,
    loadSources: 0,
    buildOption: [],
    renderSvg: 0,
    rasterize: 0,
  };
  const deps: PipelineDeps = {
    version: "9.9.9",
    cwd,
    clock: {
      nowMs: () => {
        calls.clock++;
        return 0;
      },
    },
    loadSources: () => {
      calls.loadSources++;
      return null;
    },
    connectors: () => {
      calls.connectors++;
      throw new Error("network");
    },
    adapters: {
      parseFile: async (path: string): Promise<LoadedData> => {
        if (path.includes("missing")) throw new MiravizError("E_FILE_NOT_FOUND", "nope");
        return {
          dataset: metric(path.includes("hostile") ? HOSTILE : "up"),
          provenance: {
            type: "file",
            file: path.slice(cwd.length + 1),
            format: "prometheus-matrix",
          },
        };
      },
    },
    snapshots: {
      path: (c, _s, id) => join(c, ".miraviz", "snapshots", `${id}.json`),
      read: async () => {
        throw new Error("unused");
      },
      write: async () => {
        throw new Error("unused");
      },
    },
    transform: {
      apply: (input) => ({ ok: true, output: input, steps: [] }),
      shapeOf: () => {
        throw new Error("unused");
      },
      downsample: (d) => d,
    },
    profile: { summarize: (d: Dataset) => ({ truncated: d.truncation.truncated }) as never },
    echarts: {
      buildOption: (input) => {
        calls.buildOption.push({ target: input.target, size: input.size });
        return {
          title: input.panel.title,
          target: input.target,
          series: [{ id: "s0", name: "x", data: [[1, 2]] }],
        };
      },
      renderSvg: (option, size, i) => {
        calls.renderSvg++;
        return `<svg width="${size.width}" height="${size.height}"><text id="p${i}-0">${String(option["title"]).replace(/[<>&]/g, "_")}</text></svg>`;
      },
    },
    flame: {} as any,
    trace: {} as any,
    html: {
      renderPage: (input) => `<!DOCTYPE html>${canonicalJson(input)}`,
      tableSvg: () => {
        throw new Error("unused");
      },
      logTable: () => {
        throw new Error("unused");
      },
    },
    raster: {
      rasterize: async () => {
        calls.rasterize++;
        throw new MiravizError("E_INTERNAL", "not implemented");
      },
    },
    themes,
    ...over,
  };
  return { deps, calls };
}

const truncatedFile = async () => ({
  dataset: {
    ...metric(),
    truncation: { truncated: true, hits: [{ limit: "maxSeries", max: 500 }] },
  },
  provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
});

const snapshotFile = (file: string, dataId: string): SnapshotFile =>
  ({
    miravizSnapshot: 1,
    miravizVersion: "0",
    spec: { file, dataId },
    provenance: {
      type: "source",
      source: "prom",
      connector: "prometheus",
      query: { expr: "up" },
      range: { from: "now-1h", to: "now", fromMs: 0, toMs: 7_200_000, stepMs: 1000 },
      fetchedAt: "2026-01-01T00:00:00.000Z",
      format: "prometheus-matrix",
    },
    data: metric(),
  }) as unknown as SnapshotFile;

function writeSpec(
  panels: number,
  extra: Record<string, unknown> = {},
  name = "demo.miraviz.json",
  dir = cwd,
): string {
  const spec = {
    version: "1",
    title: "Demo",
    ask: "How is it?",
    data: { m: { file: "m.json" } },
    panels: Array.from({ length: panels }, (_, i) => ({
      id: `p${i}`,
      title: `Panel ${i}`,
      intent: "trend",
      data: "m",
      chart: "line",
      rationale: `why ${i}`,
    })),
    ...extra,
  };
  writeFileSync(join(dir, name), JSON.stringify(spec));
  return name;
}

const read = (p: string): string => readFileSync(join(cwd, p), "utf8");

describe("render", () => {
  it("writes only HTML by default (D-03) next to the spec", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(1);
    const r = await createPipeline(deps).render(spec, { formats: ["html"] });
    expect(r.outputs.map((o) => [o.format, o.file])).toEqual([["html", "demo.html"]]);
    expect(r.outputs[0]?.bytes).toBe(Buffer.byteLength(read("demo.html")));
    expect(existsSync(join(cwd, "demo.svg"))).toBe(false);
    const page = JSON.parse(read("demo.html").slice("<!DOCTYPE html>".length));
    expect(page.mode).toBe("snapshot");
    expect(page.version).toBe("9.9.9");
    expect(page.config.theme).toBe("light");
    expect(page.config.columns).toBe(1);
    expect(page.config.header.sources).toEqual(["m.json"]);
    expect(page.config.panels[0]).toMatchObject({
      id: "p0",
      widget: "echarts",
      timeAxis: true,
      height: 320,
      dataIds: ["m"],
    });
    expect(page.config.panels[0].option.series[0].data).toBeUndefined();
    expect(page.data.panels.p0.seriesData).toEqual([[[1, 2]]]);
    expect(page.config.header.range).toEqual({
      from: "1970-01-01T00:00:01.000Z",
      to: "1970-01-01T00:00:03.000Z",
    });
    expect(page.config.header.rangeText).toBe("1970-01-01 00:00:01 – 1970-01-01 00:00:03 UTC");
  });

  it("an empty format list means HTML only", async () => {
    const { deps } = makeDeps();
    const r = await createPipeline(deps).render(writeSpec(1), { formats: [] });
    expect(r.outputs.map((o) => o.format)).toEqual(["html"]);
  });

  it("--svg writes one multi-panel SVG, with html and svg in a fixed order", async () => {
    const { deps, calls } = makeDeps();
    const r = await createPipeline(deps).render(writeSpec(2), { formats: ["svg", "html"] });
    expect(r.outputs.map((o) => o.format)).toEqual(["html", "svg"]);
    const svg = read("demo.svg");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(calls.renderSvg).toBe(2);
    expect(calls.buildOption.map((b) => b.target)).toEqual(["html", "html", "svg", "svg"]);
    expect(svg).toContain("Panel 0");
    expect(svg).toContain("Panel 1");
  });

  it("lays panels out in columns, row by row in spec order (golden numbers)", async () => {
    const { deps } = makeDeps();
    const t = themes.light;
    const spec = writeSpec(3, { layout: { columns: 2 } });
    await createPipeline(deps).render(spec, { formats: ["svg"] });
    const svg = read("demo.svg");
    const gap = t.space.gap;
    const cellW = (t.size.pageWidth - 3 * gap) / 2;
    const xs = [...svg.matchAll(/<g transform="translate\(([\d.]+),([\d.]+)\)"><rect/g)].map(
      (m) => [Number(m[1]), Number(m[2])],
    );
    expect(xs.length).toBe(3);
    expect(xs[0]?.[0]).toBe(gap);
    expect(xs[1]?.[0]).toBe(gap + cellW + gap);
    expect(xs[2]?.[0]).toBe(gap);
    expect(xs[0]?.[1]).toBe(xs[1]?.[1]);
    expect((xs[2]?.[1] as number) > (xs[0]?.[1] as number)).toBe(true);
    // ordering in the document follows spec order
    expect(svg.indexOf("Panel 0")).toBeLessThan(svg.indexOf("Panel 1"));
    expect(svg.indexOf("Panel 1")).toBeLessThan(svg.indexOf("Panel 2"));
  });

  it("passes the cell body width to the chart builders", async () => {
    const { deps, calls } = makeDeps();
    const t = themes.light;
    await createPipeline(deps).render(writeSpec(2, { layout: { columns: 2 } }), {
      formats: ["svg"],
    });
    const cellW = (t.size.pageWidth - 3 * t.space.gap) / 2;
    expect(calls.buildOption[0]?.size).toEqual({
      width: cellW - 2 * t.space.panelPadding,
      height: t.size.panelHeight,
    });
  });

  it("--theme overrides spec.theme; spec.theme overrides the light default", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(1, { theme: "dark" });
    await createPipeline(deps).render(spec, { formats: ["html", "svg"] });
    expect(JSON.parse(read("demo.html").slice(15)).config.theme).toBe("dark");
    expect(read("demo.svg")).toContain(themes.dark.color.background);
    await createPipeline(deps).render(spec, { formats: ["html", "svg"], theme: "light" });
    expect(JSON.parse(read("demo.html").slice(15)).config.theme).toBe("light");
    expect(read("demo.svg")).toContain(themes.light.color.background);
  });

  it("--out creates the directory (also outside cwd) and reports files", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(1);
    const r = await createPipeline(deps).render(spec, { formats: ["html"], outDir: "out/deep/er" });
    expect(r.outputs[0]?.file).toBe("out/deep/er/demo.html");
    expect(existsSync(join(cwd, "out/deep/er/demo.html"))).toBe(true);
    const other = mkdtempSync(join(tmpdir(), "miraviz-p3-out-"));
    try {
      const r2 = await createPipeline(deps).render(spec, {
        formats: ["svg"],
        outDir: join(other, "x"),
      });
      expect(r2.outputs[0]?.file).toBe(join(other, "x", "demo.svg"));
      expect(existsSync(join(other, "x", "demo.svg"))).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("--out that is a file is E_PATH and writes nothing", async () => {
    const { deps } = makeDeps();
    writeFileSync(join(cwd, "afile"), "x");
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["html"], outDir: "afile" }),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_PATH" }],
    });
  });

  it("names the outputs after the spec (.miraviz.json or .json)", async () => {
    const { deps } = makeDeps();
    writeSpec(1, {}, "plain.json");
    const r = await createPipeline(deps).render("plain.json", { formats: ["html"] });
    expect(r.outputs[0]?.file).toBe("plain.html");
  });

  it("path escapes are E_PATH and nothing is written", async () => {
    const { deps } = makeDeps();
    const outside = mkdtempSync(join(tmpdir(), "miraviz-p3-esc-"));
    try {
      writeSpec(1, {}, "x.miraviz.json", outside);
      await expect(
        createPipeline(deps).render(join(outside, "x.miraviz.json"), { formats: ["html"] }),
      ).rejects.toMatchObject({
        diagnostics: [{ code: "E_PATH" }],
      });
      await expect(
        createPipeline(deps).render("../x.miraviz.json", { formats: ["html"] }),
      ).rejects.toMatchObject({
        diagnostics: [{ code: "E_PATH" }],
      });
      // a symlinked sub-directory that leaves cwd: the output target resolves outside → E_PATH, nothing written
      mkdirSync(join(cwd, "sub"));
      writeSpec(1, {}, "demo.miraviz.json", join(cwd, "sub"));
      symlinkSync(join(outside, "demo.html"), join(cwd, "sub", "demo.html"));
      writeFileSync(join(outside, "demo.html"), "ORIGINAL");
      await expect(
        createPipeline(deps).render("sub/demo.miraviz.json", { formats: ["html"] }),
      ).rejects.toMatchObject({
        diagnostics: [{ code: "E_PATH" }],
      });
      expect(readFileSync(join(outside, "demo.html"), "utf8")).toBe("ORIGINAL");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("validate errors abort with no output; warnings are returned", async () => {
    const { deps } = makeDeps();
    const bad = writeSpec(1, {
      panels: [
        { id: "p0", title: "P", intent: "trend", data: "nope", chart: "line", rationale: "r" },
      ],
    });
    await expect(createPipeline(deps).render(bad, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [{ code: "E_UNKNOWN_DATA_REF" }],
    });
    expect(existsSync(join(cwd, "demo.html"))).toBe(false);
    (deps.adapters as any).parseFile = truncatedFile;
    const r = await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    expect(r.diagnostics.map((d) => [d.code, d.pointer])).toEqual([["W_TRUNCATED", "/data/m"]]);
  });

  it("D-64: panel truncation warnings join the result once per dataId, sorted", async () => {
    const cut = { truncated: true, hits: [{ limit: "maxSeries", max: 1 }] };
    const { deps } = makeDeps({
      transform: {
        apply: (input: Dataset) => ({ ok: true, output: input, steps: [] }),
        shapeOf: () => {
          throw new Error("unused");
        },
        // truncation that only the downsample adds: validate cannot see it
        downsample: (d: any) => ({ ...d, truncation: cut }),
      },
    });
    writeSpec(2, { data: { m: { file: "m.json" }, a: { file: "m.json" } } });
    const spec = JSON.parse(read("demo.miraviz.json"));
    spec.panels[1].data = "a";
    writeFileSync(join(cwd, "demo.miraviz.json"), JSON.stringify(spec));
    const r = await createPipeline(deps).render("demo.miraviz.json", { formats: ["html", "svg"] });
    expect(r.diagnostics.map((d) => [d.code, d.pointer])).toEqual([
      ["W_TRUNCATED", "/data/a"],
      ["W_TRUNCATED", "/data/m"],
    ]);
  });

  it("a source entry without a snapshot is E_NO_SNAPSHOT", async () => {
    const { deps } = makeDeps({
      loadSources: () => sourcesConfig(),
      snapshots: {
        path: (c, _s, id) => join(c, ".miraviz", "snapshots", `${id}.json`),
        read: async () => {
          throw new MiravizError("E_FILE_NOT_FOUND", "nope");
        },
        write: async () => undefined,
      },
    });
    const spec = writeSpec(1, {
      data: { m: { source: "prom", query: { expr: "up" } } },
      time: { from: "now-1h", to: "now" },
    });
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [
        {
          code: "E_NO_SNAPSHOT",
          pointer: "/data/m",
          suggestion: "run miraviz fetch demo.miraviz.json --data m",
        },
      ],
    });
  });

  it("source entries load their snapshot; header shows '<source> (<connector>)' and the provenance range", async () => {
    const { deps } = makeDeps({
      loadSources: () => sourcesConfig(),
      snapshots: {
        path: (c, _s, id) => join(c, ".miraviz", "snapshots", `${id}.json`),
        read: async () => snapshotFile("demo.miraviz.json", "m"),
        write: async () => undefined,
      },
    });
    const spec = writeSpec(1, {
      data: { m: { source: "prom", query: { expr: "up" } } },
      time: { from: "now-1h", to: "now" },
    });
    await createPipeline(deps).render(spec, { formats: ["html"] });
    const page = JSON.parse(read("demo.html").slice(15));
    expect(page.config.header.sources).toEqual(["prom (prometheus)"]);
    expect(page.config.header.range).toEqual({
      from: "1970-01-01T00:00:00.000Z",
      to: "1970-01-01T02:00:00.000Z",
    });
  });

  it("applies transforms per entry and reports a transform error with a full pointer", async () => {
    const { deps } = makeDeps({
      transform: {
        apply: () => ({
          ok: false,
          error: { code: "E_TRANSFORM_KIND", severity: "error", pointer: "/1/op", message: "kind" },
          steps: [],
        }),
        shapeOf: () => {
          throw new Error("unused");
        },
        downsample: (d) => d,
      },
    });
    const spec = writeSpec(1);
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [
        {
          code: "E_TRANSFORM_KIND",
          pointer: "/panels/0/transform/1/op",
          file: "demo.miraviz.json",
        },
      ],
    });
  });

  it("is byte-identical across two runs (HTML and SVG)", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(3, { layout: { columns: 2 } });
    await createPipeline(deps).render(spec, { formats: ["html", "svg"] });
    const a = [read("demo.html"), read("demo.svg")];
    rmSync(join(cwd, "demo.html"));
    rmSync(join(cwd, "demo.svg"));
    await createPipeline(deps).render(spec, { formats: ["html", "svg"] });
    expect([read("demo.html"), read("demo.svg")]).toEqual(a);
  });

  it("never touches the network or the clock", async () => {
    const { deps, calls } = makeDeps();
    await createPipeline(deps).render(writeSpec(1), { formats: ["html", "svg"] });
    expect(calls.clock).toBe(0);
    expect(calls.connectors).toBe(0);
  });

  it("escapes hostile titles and labels in the SVG", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(1, {
      title: HOSTILE,
      ask: HOSTILE,
      panels: [
        { id: "p0", title: HOSTILE, intent: "trend", data: "m", chart: "line", rationale: HOSTILE },
      ],
    });
    await createPipeline(deps).render(spec, { formats: ["svg"] });
    const svg = read("demo.svg");
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("</script>");
    expect(svg).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("png goes through the raster stage; its failure writes nothing", async () => {
    const { deps, calls } = makeDeps();
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["html", "png"] }),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_INTERNAL", message: "not implemented" }],
    });
    expect(calls.rasterize).toBe(1);
    expect(existsSync(join(cwd, "demo.html"))).toBe(false);
    expect(existsSync(join(cwd, "demo.png"))).toBe(false);
  });

  it("png bytes come from rasterize(svg, scale 2)", async () => {
    let got: { svg: string; opts: unknown } | undefined;
    const { deps } = makeDeps({
      raster: {
        rasterize: async (svg, opts) => {
          got = { svg, opts };
          return new Uint8Array([137, 80, 78, 71]);
        },
      },
    });
    const r = await createPipeline(deps).render(writeSpec(1), { formats: ["png"] });
    expect(r.outputs).toEqual([{ format: "png", file: "demo.png", bytes: 4 }]);
    expect(got?.svg.startsWith("<svg")).toBe(true);
    expect(got?.opts).toEqual({ scale: 2 });
  });

  it("a raster size refusal (code E_OUTPUT_TOO_LARGE) maps to the diagnostic; other raster errors stay as thrown", async () => {
    const big = Object.assign(new Error("raster: image too large"), { code: "E_OUTPUT_TOO_LARGE" });
    const { deps } = makeDeps({
      raster: {
        rasterize: async () => {
          throw big;
        },
      },
    });
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["png"] }),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_OUTPUT_TOO_LARGE", severity: "error" }] });
    expect(existsSync(join(cwd, "demo.png"))).toBe(false);
  });

  it("an output over 25 MiB is E_OUTPUT_TOO_LARGE and nothing is written", async () => {
    const { deps } = makeDeps({
      html: {
        renderPage: () => "x".repeat(25 * 1024 * 1024 + 1),
        tableSvg: () => {
          throw new Error("unused");
        },
        logTable: () => {
          throw new Error("unused");
        },
      },
    });
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["html", "svg"] }),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_OUTPUT_TOO_LARGE" }],
    });
    expect(existsSync(join(cwd, "demo.svg"))).toBe(false);
  });

  it("panels with an unimplemented stage surface its E_INTERNAL error", async () => {
    const { deps } = makeDeps({
      flame: {
        build: () => {
          throw new MiravizError("E_INTERNAL", "not implemented");
        },
      } as any,
    });
    const spec = writeSpec(1, {
      panels: [
        { id: "f", title: "F", intent: "flame", data: "m", chart: "flamegraph", rationale: "r" },
      ],
    });
    // make the fake dataset a profile
    (deps.adapters as any).parseFile = async () => ({
      dataset: { kind: "profile", samples: [], unit: "count", truncation: NONE },
      provenance: { type: "file", file: "m.json", format: "pprof" },
    });
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [{ code: "E_INTERNAL", message: "not implemented" }],
    });
  });

  it("log-table notice comes from logTableNotice, with the fetch-limit suffix (D-76, Q03/Q04)", async () => {
    const table = { columns: [], rows: [[1], [2]], totalRows: 5, truncated: true };
    const { deps } = makeDeps({
      html: {
        renderPage: (input) => `<!DOCTYPE html>${canonicalJson(input)}`,
        tableSvg: () => {
          throw new Error("unused");
        },
        logTable: () => table as any,
      },
    });
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        kind: "log",
        entries: [],
        truncation: { truncated: true, hits: [{ limit: "maxLogLines", max: 5 }] },
      },
      provenance: { type: "file", file: "m.json", format: "loki-streams" },
    });
    const spec = writeSpec(1, {
      panels: [
        { id: "t", title: "T", intent: "log-table", data: "m", chart: "table", rationale: "r" },
      ],
    });
    await createPipeline(deps).render(spec, { formats: ["html"] });
    const d = JSON.parse(read("demo.html").slice(15)).data.panels.t;
    expect(d.notices).toContain("showing 2 of 5 lines (fetch hit a limit)");
  });

  it.each([
    [1, "skipped 1 span without a timestamp"],
    [3, "skipped 3 spans without a timestamp"],
  ])("D-189: spansWithoutTimestamp=%i notice reads %s", async (n, text) => {
    const { deps } = makeDeps();
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        ...metric(),
        truncation: { truncated: true, hits: [{ limit: "spansWithoutTimestamp", max: n }] },
      },
      provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
    });
    await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    const d = JSON.parse(read("demo.html").slice(15)).data.panels.p0;
    expect(d.notices).toEqual([text]);
    expect(d.warnings[0]).toMatchObject({ code: "W_TRUNCATED" });
  });

  it("D-189: skipped-span counts add up over inputs; the warning advice fits", async () => {
    const { deps } = makeDeps();
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        ...metric(),
        truncation: { truncated: true, hits: [{ limit: "spansWithoutTimestamp", max: 2 }] },
      },
      provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
    });
    const spec = writeSpec(1);
    await createPipeline(deps).render(spec, { formats: ["html"] });
    const one = JSON.parse(read("demo.html").slice(15)).data.panels.p0;
    expect(one.warnings[0].suggestion).toBe(
      "the source emitted spans without a timestamp; they were skipped",
    );
    expect(one.warnings[0].message).toBe('data "m" had spans without a timestamp skipped');

    // two inputs: the counts are summed in the notice
    writeFileSync(
      join(cwd, "two.miraviz.json"),
      JSON.stringify({
        version: "1",
        title: "Demo",
        ask: "How is it?",
        data: { m: { file: "m.json" }, n: { file: "n.json" } },
        panels: [
          {
            id: "p0",
            title: "P",
            intent: "trend",
            data: ["m", "n"],
            chart: "line",
            rationale: "r",
          },
        ],
      }),
    );
    await createPipeline(deps).render("two.miraviz.json", { formats: ["html"] });
    const two = JSON.parse(read("two.html").slice(15)).data.panels.p0;
    expect(two.notices).toEqual(["skipped 4 spans without a timestamp"]);
    expect(two.truncation.hits).toEqual([{ limit: "spansWithoutTimestamp", max: 4 }]);
  });

  it("merges truncation into notices and warnings", async () => {
    const { deps } = makeDeps();
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        ...metric(),
        truncation: { truncated: true, hits: [{ limit: "maxSeries", max: 500 }] },
      },
      provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
    });
    await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    const d = JSON.parse(read("demo.html").slice(15)).data.panels.p0;
    expect(d.notices).toEqual(["data truncated at maxSeries=500"]);
    expect(d.truncation).toEqual({ truncated: true, hits: [{ limit: "maxSeries", max: 500 }] });
    expect(d.warnings[0]).toMatchObject({ code: "W_TRUNCATED", pointer: "/data/m" });
  });
});

describe("render: render-time notices (D-188)", () => {
  it("orders truncation, transform and chart notices, deduped, with no W_TRUNCATED for them", async () => {
    const { deps } = makeDeps({
      transform: {
        apply: (input: Dataset) => ({
          ok: true,
          output: input,
          steps: [],
          notices: ["from transform", "dup"],
        }),
        shapeOf: () => {
          throw new Error("unused");
        },
        downsample: (d: unknown) => d as never,
      },
      echarts: {
        buildOption: (input: { notice?: (t: string) => void }) => {
          input.notice?.("from chart");
          input.notice?.("dup");
          input.notice?.("from chart");
          return { series: [{ id: "s0", name: "x", data: [[1, 2]] }] };
        },
        renderSvg: () => "<svg></svg>",
      } as never,
    });
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        ...metric(),
        truncation: { truncated: true, hits: [{ limit: "maxSeries", max: 500 }] },
      },
      provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
    });
    await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    const d = JSON.parse(read("demo.html").slice(15)).data.panels.p0;
    expect(d.notices).toEqual([
      "data truncated at maxSeries=500",
      "from transform",
      "dup",
      "from chart",
    ]);
  });
  it("no notices: empty list and no W_TRUNCATED", async () => {
    const { deps } = makeDeps();
    await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    const d = JSON.parse(read("demo.html").slice(15)).data.panels.p0;
    expect(d.notices).toEqual([]);
    expect(d.warnings).toEqual([]);
  });
});

describe("render: writing (D-63)", () => {
  it("does not write through a planted temp symlink and leaves no temp files", async () => {
    const { deps } = makeDeps();
    const outside = mkdtempSync(join(tmpdir(), "miraviz-p3-tmp-"));
    try {
      writeFileSync(join(outside, "victim"), "ORIGINAL");
      symlinkSync(join(outside, "victim"), join(cwd, ".demo.html.tmp"));
      symlinkSync(join(outside, "victim"), join(cwd, `.demo.html.${process.pid}-0.tmp`));
      await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
      expect(readFileSync(join(outside, "victim"), "utf8")).toBe("ORIGINAL");
      expect(existsSync(join(cwd, "demo.html"))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("a failure leaves existing outputs untouched and no temp files", async () => {
    const { deps } = makeDeps();
    const spec = writeSpec(1);
    writeFileSync(join(cwd, "demo.html"), "OLD");
    mkdirSync(join(cwd, "demo.svg"));
    await expect(
      createPipeline(deps).render(spec, { formats: ["html", "svg"] }),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_PATH" }] });
    expect(read("demo.html")).toBe("OLD");
    expect(readdirSync(cwd).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("sanitizes paths in error messages", async () => {
    const { deps } = makeDeps();
    writeFileSync(join(cwd, "bad\u001b[31mfile"), "x");
    const e = await createPipeline(deps)
      .render(writeSpec(1), { formats: ["html"], outDir: "bad\u001b[31mfile" })
      .catch((x: MiravizError) => x);
    expect((e as MiravizError).diagnostics[0]?.message).not.toContain("\u001b");
  });
});

describe("render: shared entry loader", () => {
  const withSnapshot = (read: () => Promise<unknown>) =>
    makeDeps({
      loadSources: () => sourcesConfig(),
      snapshots: {
        path: (c, _s, id) => join(c, ".miraviz", "snapshots", `${id}.json`),
        read: read as never,
        write: async () => undefined,
      },
    }).deps;
  const sourceSpec = (): string =>
    writeSpec(1, {
      data: { m: { source: "prom", query: { expr: "up" } } },
      time: { from: "now-1h", to: "now" },
    });

  it("a malformed snapshot gives the same code in validate and render", async () => {
    const deps = withSnapshot(async () => {
      throw new MiravizError("E_PARSE", "bad snapshot", { pointer: "/data/series" });
    });
    const spec = sourceSpec();
    const v = await createPipeline(deps).validate(spec);
    const r = await createPipeline(deps)
      .render(spec, { formats: ["html"] })
      .catch((x: MiravizError) => x);
    expect(v.diagnostics[0]).toMatchObject({ code: "E_PARSE", pointer: "/data/m" });
    expect(v.diagnostics[0]?.message).toContain("(at /data/series)");
    expect((r as MiravizError).diagnostics[0]).toEqual(v.diagnostics[0]);
  });

  it("D-65: a snapshot of another spec or entry is E_NO_SNAPSHOT in both", async () => {
    const deps = withSnapshot(async () => snapshotFile("other.miraviz.json", "m"));
    const spec = sourceSpec();
    const want = {
      code: "E_NO_SNAPSHOT",
      pointer: "/data/m",
      message: "snapshot was fetched for a different spec or entry",
      suggestion: "run miraviz fetch demo.miraviz.json --data m",
    };
    expect((await createPipeline(deps).validate(spec)).diagnostics[0]).toMatchObject(want);
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [want],
    });
  });

  it("a snapshot that exists but cannot be read is E_PATH, not 'not fetched'", async () => {
    const deps = withSnapshot(async () => {
      throw new MiravizError("E_FILE_NOT_FOUND", "unreadable");
    });
    mkdirSync(join(cwd, ".miraviz", "snapshots"), { recursive: true });
    writeFileSync(join(cwd, ".miraviz", "snapshots", "m.json"), "x");
    const v = await createPipeline(deps).validate(sourceSpec());
    expect(v.diagnostics[0]).toMatchObject({ code: "E_PATH", pointer: "/data/m" });
  });
});

describe("render: guards", () => {
  it("an extent outside Date's range gives header range null, not a RangeError", async () => {
    const { deps } = makeDeps();
    (deps.adapters as any).parseFile = async () => ({
      dataset: {
        ...metric(),
        series: [
          {
            labels: {},
            points: [
              [9e15, 1],
              [9.1e15, 2],
            ],
          },
        ],
      },
      provenance: { type: "file", file: "m.json", format: "prometheus-matrix" },
    });
    await createPipeline(deps).render(writeSpec(1), { formats: ["html"] });
    const page = JSON.parse(read("demo.html").slice(15));
    expect(page.config.header.range).toBeNull();
    expect(page.config.header.rangeText).toBe("");
  });

  it("raw chart SVG with a script, event attribute or external reference is E_INTERNAL", async () => {
    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      '<svg><rect onclick="x()"/></svg>',
      '<svg><image href="https://evil/x.png"/></svg>',
      '<svg><rect style="fill:url(https://evil/x)"/></svg>',
      // C-Q02: animation can set an href or a script URL without an href attribute
      '<svg><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>',
      '<svg><rect><animate attributeName="xlink:href" to="x"/></rect></svg>',
      '<svg><set attributeName="href" to="https://evil/"/></svg>',
      '<svg><rect fill="javascript:x"/></svg>',
    ]) {
      const { deps } = makeDeps({
        echarts: { buildOption: () => ({ series: [] }), renderSvg: () => bad } as never,
      });
      await expect(
        createPipeline(deps).render(writeSpec(1), { formats: ["svg"] }),
      ).rejects.toMatchObject({ diagnostics: [{ code: "E_INTERNAL" }] });
    }
    // ECharts' own class rules in <style> are fine; a <style> that loads or escapes is not
    for (const css of ["@import 'x'", "a{fill:url(https://evil/x)}", "a{fill:u\\72l(x)}"]) {
      const { deps } = makeDeps({
        echarts: {
          buildOption: () => ({ series: [] }),
          renderSvg: () => `<svg><style>${css}</style></svg>`,
        } as never,
      });
      await expect(
        createPipeline(deps).render(writeSpec(1), { formats: ["svg"] }),
      ).rejects.toMatchObject({ diagnostics: [{ code: "E_INTERNAL" }] });
    }
    {
      const { deps } = makeDeps({
        echarts: {
          buildOption: () => ({ series: [] }),
          renderSvg: () => "<svg><style>.p0-cls-0{cursor:pointer;}</style></svg>",
        } as never,
      });
      await createPipeline(deps).render(writeSpec(1), { formats: ["svg"] });
    }
    // escaped text that merely looks like attributes is fine
    const { deps } = makeDeps({
      echarts: {
        buildOption: () => ({ series: [] }),
        renderSvg: () =>
          '<svg><text>one=1 href=x url(y) &lt;script&gt;</text><rect fill="url(#g)"/></svg>',
      } as never,
    });
    await createPipeline(deps).render(writeSpec(1), { formats: ["svg"] });
  });

  it("SVG panel heights come from the stage's sized <svg> body (C2-Q02, C2-Q03)", async () => {
    const sized = (height: number) => ({ tag: "svg", attrs: { width: 10, height }, children: [] });
    for (const [chart, kind, stages, want] of [
      [
        "flamegraph",
        "profile",
        {
          flame: { build: () => ({ maxDepth: 2 }), widgetData: () => ({}), svg: () => sized(77) },
        },
        77,
      ],
      [
        "waterfall",
        "trace",
        {
          trace: {
            waterfall: () => ({ traceCount: 3, spans: [{}, {}], services: [], durationUs: 1 }),
            waterfallSvg: () => sized(333),
          },
        },
        333,
      ],
    ] as const) {
      const { deps } = makeDeps(stages as any);
      (deps.adapters as any).parseFile = async () => ({
        dataset: { kind, samples: [], spans: [], unit: "count", truncation: NONE },
        provenance: { type: "file", file: "m.json", format: "pprof" },
      });
      const spec = writeSpec(1, {
        panels: [
          {
            id: "f",
            title: "F",
            intent: chart === "waterfall" ? "trace-waterfall" : "flame",
            data: "m",
            chart,
            rationale: "r",
          },
        ],
      });
      await createPipeline(deps).render(spec, { formats: ["svg"] });
      expect(read("demo.svg"), chart).toContain(`<svg height="${want}"`);
    }
  });

  it("an over-cap SVG is E_OUTPUT_TOO_LARGE before it reaches the rasterizer (C2-Q05)", async () => {
    const { deps, calls } = makeDeps({
      echarts: {
        buildOption: () => ({ series: [] }),
        renderSvg: () => `<svg>${"<g/>".repeat(7 * 1024 * 1024)}</svg>`,
      } as never,
    });
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["png"] }),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_OUTPUT_TOO_LARGE" }] });
    expect(calls.rasterize).toBe(0);
  });

  it("the pre-rasterize SVG guard counts UTF-8 bytes, not UTF-16 units (C3c Q07)", async () => {
    // 13 Mi two-byte chars: 13 Mi UTF-16 units (under 25 MiB) but 26 MiB of UTF-8
    const { deps, calls } = makeDeps({
      echarts: {
        buildOption: () => ({ series: [] }),
        renderSvg: () => `<svg><text>${"é".repeat(13 * 1024 * 1024)}</text></svg>`,
      } as never,
    });
    await expect(
      createPipeline(deps).render(writeSpec(1), { formats: ["png"] }),
    ).rejects.toMatchObject({ diagnostics: [{ code: "E_OUTPUT_TOO_LARGE" }] });
    expect(calls.rasterize).toBe(0);
  });

  it("a deep flame graph is capped to FLAME_MAX_ROWS rows of height", async () => {
    const { deps } = makeDeps({
      flame: {
        build: () => ({ maxDepth: 100000 }),
        widgetData: () => ({}),
        svg: () => ({ raw: "<g/>" }),
      } as any,
    });
    (deps.adapters as any).parseFile = async () => ({
      dataset: { kind: "profile", samples: [], unit: "count", truncation: NONE },
      provenance: { type: "file", file: "m.json", format: "pprof" },
    });
    const spec = writeSpec(1, {
      panels: [
        { id: "f", title: "F", intent: "flame", data: "m", chart: "flamegraph", rationale: "r" },
      ],
    });
    await createPipeline(deps).render(spec, { formats: ["html"] });
    const page = JSON.parse(read("demo.html").slice(15));
    expect(page.config.panels[0].height).toBe(128 * themes.light.size.flameRowHeight);
  });
});
