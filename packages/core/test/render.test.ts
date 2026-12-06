/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { themes } from "@miraviz/themes";
import {
  MiravizError,
  canonicalJson,
  createPipeline,
  type Dataset,
  type LoadedData,
  type PipelineDeps,
  type ValidateResult,
} from "../src/index.js";
import { validate } from "../src/pipeline/validate.js";

vi.mock("../src/pipeline/validate.js", () => ({ validate: vi.fn() }));

const OK: ValidateResult = {
  valid: true,
  errorCount: 0,
  warningCount: 0,
  diagnostics: [],
  truncated: false,
};
const NONE = { truncated: false, hits: [] };
const HOSTILE = `<img src=x onerror=alert(1)></script>&amp;"'`;

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p3-"));
  vi.mocked(validate).mockReset();
  vi.mocked(validate).mockResolvedValue(OK);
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
    profile: {
      summarize: () => {
        throw new Error("unused");
      },
    },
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
    const spec = writeSpec(1);
    const err = { code: "E_SCHEMA", severity: "error", pointer: "/x", message: "bad" } as const;
    vi.mocked(validate).mockResolvedValueOnce({
      ...OK,
      valid: false,
      errorCount: 1,
      diagnostics: [err],
    });
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [err],
    });
    expect(existsSync(join(cwd, "demo.html"))).toBe(false);
    const warn = {
      code: "W_GAPS",
      severity: "warning",
      pointer: "/panels/0/data",
      message: "gaps",
    } as const;
    vi.mocked(validate).mockResolvedValueOnce({ ...OK, warningCount: 1, diagnostics: [warn] });
    const r = await createPipeline(deps).render(spec, { formats: ["html"] });
    expect(r.diagnostics).toEqual([warn]);
  });

  it("a source entry without a snapshot is E_NO_SNAPSHOT", async () => {
    const { deps } = makeDeps({
      adapters: {
        parseFile: async () => {
          throw new MiravizError("E_FILE_NOT_FOUND", "nope");
        },
      },
    });
    const spec = writeSpec(1, {
      data: { m: { source: "prom", query: { expr: "up" } } },
      time: { from: "now-1h", to: "now" },
    });
    await expect(createPipeline(deps).render(spec, { formats: ["html"] })).rejects.toMatchObject({
      diagnostics: [{ code: "E_NO_SNAPSHOT", pointer: "/data/m" }],
    });
  });

  it("source entries load their snapshot; header shows '<source> (<connector>)' and the provenance range", async () => {
    const seen: string[] = [];
    const { deps } = makeDeps({
      adapters: {
        parseFile: async (path: string) => {
          seen.push(path);
          return {
            dataset: metric(),
            provenance: {
              type: "source",
              source: "prom",
              connector: "prometheus",
              query: { expr: "up" } as any,
              range: { from: "now-1h", to: "now", fromMs: 0, toMs: 7_200_000, stepMs: 1000 },
              fetchedAt: "2026-01-01T00:00:00.000Z",
              format: "prometheus-matrix",
            },
          };
        },
      },
    });
    const spec = writeSpec(1, {
      data: { m: { source: "prom", query: { expr: "up" } } },
      time: { from: "now-1h", to: "now" },
    });
    await createPipeline(deps).render(spec, { formats: ["html"] });
    expect(seen).toEqual([join(cwd, ".miraviz", "snapshots", "m.json")]);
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
      diagnostics: [{ code: "E_TRANSFORM_KIND", pointer: "/panels/0/transform/1/op" }],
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

  it("never touches the network, the sources config or the clock", async () => {
    const { deps, calls } = makeDeps();
    await createPipeline(deps).render(writeSpec(1), { formats: ["html", "svg"] });
    expect(calls.clock).toBe(0);
    expect(calls.connectors).toBe(0);
    expect(calls.loadSources).toBe(0);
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
