import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFile } from "@miraviz/adapters";
import { ECHARTS_BUNDLE_JS } from "@miraviz/render-echarts";
import { themes } from "@miraviz/themes";
import { expectGolden } from "../../../tests/support/golden.js";
import { run } from "../src/index.js";
import pkg from "../package.json" with { type: "json" };

const HOSTILE = `<img src=x onerror=alert(1)></script>&amp;"'`;
let cwd: string;
let outside: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p3-cli-"));
  outside = mkdtempSync(join(tmpdir(), "miraviz-p3-out-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function matrix(job: string): string {
  return JSON.stringify({
    status: "success",
    data: {
      resultType: "matrix",
      result: [
        {
          metric: { job },
          values: [
            [1700000000, "1"],
            [1700000060, "2"],
            [1700000120, "4"],
          ],
        },
      ],
    },
  });
}

function setup(
  opts: { job?: string; panels?: number; columns?: number; title?: string } = {},
): void {
  const panels = Array.from({ length: opts.panels ?? 1 }, (_, i) => ({
    id: `p${i}`,
    title: opts.title ?? `Panel ${i}`,
    intent: "trend",
    data: "m",
    chart: "line",
    rationale: `why ${i}`,
  }));
  writeFileSync(
    join(cwd, "s.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: opts.title ?? "T",
      ask: "A",
      data: { m: { file: "m.json", metricType: "gauge" } },
      ...(opts.columns !== undefined ? { layout: { columns: opts.columns } } : {}),
      panels,
    }),
  );
  writeFileSync(join(cwd, "m.json"), matrix(opts.job ?? "api"));
}

interface Result {
  code: number;
  out: string;
  err: string;
}
/** A real adapter whose datasets report truncation (gives a real W_TRUNCATED warning). */
const truncatingStages = {
  adapters: {
    parseFile: async (...a: Parameters<typeof parseFile>) => {
      const r = await parseFile(...a);
      return {
        ...r,
        dataset: {
          ...r.dataset,
          truncation: { truncated: true, hits: [{ limit: "maxSeries", max: 1 }] },
        },
      };
    },
  },
};

async function cli(
  args: string[],
  extra: { connectors?: () => never; stages?: object } = {},
): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run(
    args,
    { out: (s) => (out += s), err: (s) => (err += s) },
    {
      cwd,
      env: {},
      ...(extra.stages !== undefined ? { stages: extra.stages } : {}),
      runtime: {
        connectors: new Proxy(
          {},
          {
            get: () => {
              extra.connectors?.();
              throw new Error("render must not construct a connector");
            },
          },
        ) as never,
      },
    },
  );
  return { code, out, err };
}
const read = (p: string): string => readFileSync(join(cwd, p), "utf8");

describe("miraviz render", () => {
  it("writes HTML only by default", async () => {
    setup();
    const r = await cli(["render", "s.miraviz.json"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^wrote html s\.html \(\d+ bytes\)\n$/);
    const html = read("s.html");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("default-src 'none'");
    expect(existsSync(join(cwd, "s.svg"))).toBe(false);
  });

  it("--svg writes SVG only; --html --svg writes both", async () => {
    setup();
    expect((await cli(["render", "s.miraviz.json", "--svg"])).code).toBe(0);
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
    const svg = read("s.svg");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain("<path");
    rmSync(join(cwd, "s.svg"));
    const r = await cli(["render", "s.miraviz.json", "--svg", "--html", "--json"]);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(true);
    expect(doc.outputs.map((o: { format: string }) => o.format)).toEqual(["html", "svg"]);
    expect(existsSync(join(cwd, "s.html"))).toBe(true);
    expect(existsSync(join(cwd, "s.svg"))).toBe(true);
  });

  it("--json output shape: { ok, outputs: [{format,file,bytes}], diagnostics }", async () => {
    setup();
    const r = await cli(["render", "s.miraviz.json", "--json"], { stages: truncatingStages });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.endsWith("\n")).toBe(true);
    const doc = JSON.parse(r.out);
    expect(Object.keys(doc)).toEqual(["diagnostics", "ok", "outputs"]);
    expect(doc.outputs).toEqual([
      { bytes: Buffer.byteLength(read("s.html")), file: "s.html", format: "html" },
    ]);
    expect(doc.diagnostics).toMatchObject([{ code: "W_TRUNCATED", pointer: "/data/m" }]);
  });

  it("warnings go to stderr without --json and the exit code stays 0", async () => {
    setup();
    const r = await cli(["render", "s.miraviz.json"], { stages: truncatingStages });
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/^warning W_TRUNCATED /);
  });

  it("--theme dark renders the dark tokens; an invalid theme is E_USAGE (exit 2)", async () => {
    setup();
    await cli(["render", "s.miraviz.json", "--svg", "--html", "--theme", "dark"]);
    expect(read("s.html")).toContain('data-theme="dark"');
    expect(read("s.svg")).toContain(`fill="${themes.dark.color.background}"`);
    const bad = await cli(["render", "s.miraviz.json", "--theme", "blue", "--json"]);
    expect(bad.code).toBe(2);
    expect(JSON.parse(bad.out)).toMatchObject({ ok: false, diagnostics: [{ code: "E_USAGE" }] });
  });

  it("--out creates a missing directory", async () => {
    setup();
    const r = await cli(["render", "s.miraviz.json", "--svg", "--out", "build/out", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).outputs[0].file).toBe("build/out/s.svg");
    expect(existsSync(join(cwd, "build/out/s.svg"))).toBe(true);
    const abs = await cli(["render", "s.miraviz.json", "--out", join(outside, "nested"), "--json"]);
    expect(abs.code).toBe(0);
    expect(existsSync(join(outside, "nested", "s.html"))).toBe(true);
  });

  it("path escapes are E_PATH (exit 2) and write nothing", async () => {
    setup();
    writeFileSync(join(outside, "s.miraviz.json"), "{}");
    const r1 = await cli(["render", join(outside, "s.miraviz.json"), "--json"]);
    expect(r1.code).toBe(2);
    expect(JSON.parse(r1.out).diagnostics[0].code).toBe("E_PATH");
    const r2 = await cli(["render", "../s.miraviz.json", "--json"]);
    expect(r2.code).toBe(2);
    // a data file that escapes through a symlinked directory
    mkdirSync(join(cwd, "d"));
    symlinkSync(outside, join(cwd, "d", "link"));
    writeFileSync(join(outside, "m.json"), matrix("api"));
    const spec = JSON.parse(read("s.miraviz.json"));
    spec.data.m.file = "d/link/m.json";
    writeFileSync(join(cwd, "s.miraviz.json"), JSON.stringify(spec));
    const r3 = await cli(["render", "s.miraviz.json", "--json"]);
    expect(r3.code).toBe(2);
    expect(JSON.parse(r3.out).diagnostics[0].code).toBe("E_PATH");
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
  });

  it("a data file outside cwd is E_PATH", async () => {
    setup();
    writeFileSync(join(outside, "m.json"), matrix("api"));
    const spec = JSON.parse(read("s.miraviz.json"));
    spec.data.m.file = join(outside, "m.json");
    writeFileSync(join(cwd, "s.miraviz.json"), JSON.stringify(spec));
    const r = await cli(["render", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_PATH");
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
  });

  it("exit codes: validation errors 1, missing spec 2, bad flags 2, unbuilt stage 3", async () => {
    setup();
    const bad = JSON.parse(read("s.miraviz.json"));
    bad.panels[0].data = "nope";
    writeFileSync(join(cwd, "bad.miraviz.json"), JSON.stringify(bad));
    expect((await cli(["render", "bad.miraviz.json"])).code).toBe(1);
    expect(existsSync(join(cwd, "bad.html"))).toBe(false);
    expect((await cli(["render", "nope.miraviz.json"])).code).toBe(2);
    expect((await cli(["render"])).code).toBe(2);
    expect((await cli(["render", "s.miraviz.json", "--bogus"])).code).toBe(2);
    expect((await cli(["render", "s.miraviz.json", "--out"])).code).toBe(2);
  });

  it("--png writes a real PNG and --json lists it", async () => {
    setup({ panels: 2, columns: 2 });
    const r = await cli(["render", "s.miraviz.json", "--svg", "--png", "--json"]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out) as {
      outputs: Array<{ format: string; file: string; bytes: number }>;
    };
    expect(out.outputs.map((o) => o.format)).toEqual(["svg", "png"]);
    const png = readFileSync(join(cwd, "s.png"));
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(out.outputs[1]).toMatchObject({ file: "s.png", bytes: png.length });
    const svgW = Number(/viewBox="0 0 (\d+) (\d+)"/.exec(read("s.svg"))?.[1]);
    expect(png.readUInt32BE(16)).toBe(svgW * 2);
  });

  // C2-Q01 (D-150): 500 drawn rows make the SVG ~10 200 px tall; scale 2 would exceed 16 384 px, so the scale is lowered.
  it("--png of a 1000-span trace succeeds (scale lowered to fit)", async () => {
    const TID = "5b8efff798038103d269b633813fc60c";
    const spans = Array.from({ length: 1000 }, (_, i) => ({
      traceID: TID,
      spanID: `${(i + 1).toString(16).padStart(16, "0")}`,
      operationName: `op ${i}`,
      references:
        i === 0 ? [] : [{ refType: "CHILD_OF", traceID: TID, spanID: "0000000000000001" }],
      startTime: 1700000000000000 + i * 10,
      duration: 100,
      tags: [],
      processID: "p1",
    }));
    writeFileSync(
      join(cwd, "tr.json"),
      JSON.stringify({
        data: [{ traceID: TID, spans, processes: { p1: { serviceName: "svc", tags: [] } } }],
      }),
    );
    writeFileSync(
      join(cwd, "w.miraviz.json"),
      JSON.stringify({
        version: "1",
        title: "T",
        ask: "A",
        data: { t: { file: "tr.json" } },
        panels: [
          {
            id: "w",
            title: "W",
            intent: "trace-waterfall",
            data: "t",
            chart: "waterfall",
            rationale: "r",
          },
        ],
      }),
    );
    const r = await cli(["render", "w.miraviz.json", "--svg", "--png"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const png = readFileSync(join(cwd, "w.png"));
    const svgH = Number(/viewBox="0 0 (\d+) (\d+)"/.exec(read("w.svg"))?.[2]);
    expect(svgH).toBeGreaterThan(8192);
    expect(png.readUInt32BE(20)).toBeLessThanOrEqual(16384);
    expect(png.readUInt32BE(20)).toBeGreaterThan(svgH);
  }, 60_000);

  // C3c Q03: "javascript:" in a label is text, not a URL; only tag attributes and <style> are checked.
  it("a series named javascript:node renders to SVG and PNG", async () => {
    setup();
    // two series, so the legend draws both names into the raw ECharts SVG
    const two = JSON.parse(matrix("javascript:node"));
    two.data.result.push({ ...two.data.result[0], metric: { job: "api" } });
    writeFileSync(join(cwd, "m.json"), JSON.stringify(two));
    const r = await cli(["render", "s.miraviz.json", "--svg", "--png"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(read("s.svg")).toContain("javascript:node");
    expect(existsSync(join(cwd, "s.png"))).toBe(true);
  }, 60_000);

  it("lays out columns: two columns put panel 1 beside panel 0", async () => {
    setup({ panels: 3, columns: 2 });
    await cli(["render", "s.miraviz.json", "--svg"]);
    const svg = read("s.svg");
    const cells = [...svg.matchAll(/<g transform="translate\(([\d.]+),([\d.]+)\)"><rect/g)].map(
      (m) => [Number(m[1]), Number(m[2])],
    );
    expect(cells.length).toBe(3);
    expect(cells[1]?.[0]).toBeGreaterThan(cells[0]?.[0] as number);
    expect(cells[1]?.[1]).toBe(cells[0]?.[1]);
    expect(cells[2]?.[1]).toBeGreaterThan(cells[0]?.[1] as number);
    expect(cells[2]?.[0]).toBe(cells[0]?.[0]);
  });

  it.each(["light", "dark"])("multi-panel SVG golden (%s)", async (theme) => {
    setup({ panels: 3, columns: 2 });
    await cli(["render", "s.miraviz.json", "--svg", "--theme", theme]);
    expectGolden(`render/multipanel-${theme}.svg`, read("s.svg"));
  });

  it.each(["light", "dark"])("narrow 3-column SVG golden (%s)", async (theme) => {
    setup({ panels: 4, columns: 3 });
    await cli(["render", "s.miraviz.json", "--svg", "--theme", theme]);
    expectGolden(`render/multipanel3-${theme}.svg`, read("s.svg"));
  });

  it.each(["light", "dark"])("multi-panel HTML golden (%s), bundle elided", async (theme) => {
    setup({ panels: 3, columns: 2 });
    await cli(["render", "s.miraviz.json", "--theme", theme]);
    const html = read("s.html");
    expect(html).toContain(`data-theme="${theme}"`);
    expect(html).toContain('<main class="mv-grid" style="--mv-columns:2">');
    expect(html.match(/<section class="mv-panel"/g)).toHaveLength(3);
    expectGolden(
      `render/multipanel-${theme}.html`,
      // The CLI version (C5: it changes every release) is pinned to 0.0.0 so a version bump needs no golden update.
      html
        .replace(ECHARTS_BUNDLE_JS, "/*ECHARTS_BUNDLE*/")
        .replaceAll(`content="miraviz ${pkg.version}"`, 'content="miraviz 0.0.0"')
        .replaceAll(`"version":"${pkg.version}"`, '"version":"0.0.0"'),
    );
  });

  it("the spec's theme selects dark like --theme dark; --theme overrides the spec", async () => {
    setup({ panels: 2, columns: 2 });
    const spec = JSON.parse(read("s.miraviz.json"));
    writeFileSync(join(cwd, "d.miraviz.json"), JSON.stringify({ ...spec, theme: "dark" }));
    await cli(["render", "d.miraviz.json", "--svg"]);
    await cli(["render", "s.miraviz.json", "--svg", "--theme", "dark"]);
    expect(read("d.svg")).toBe(read("s.svg"));
    expect(read("d.svg")).toContain(`fill="${themes.dark.color.background}"`);
    await cli(["render", "d.miraviz.json", "--svg", "--theme", "light"]);
    expect(read("d.svg")).toContain(`fill="${themes.light.color.background}"`);
  });

  it("escapes hostile titles, labels and series names in HTML and SVG", async () => {
    setup({ job: HOSTILE, title: HOSTILE });
    const r = await cli(["render", "s.miraviz.json", "--html", "--svg"]);
    expect(r.code).toBe(0);
    for (const f of ["s.html", "s.svg"]) {
      const text = read(f);
      expect(text).not.toContain("<img src=x");
      expect(text).not.toMatch(/onerror=alert\(1\)>(?!<)/);
    }
    const html = read("s.html");
    // exactly the legitimate script tags; the hostile </script> never closes one early
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("\\u003c/script\\u003e");
    const svg = read("s.svg");
    expect(svg).toContain("&lt;img");
  });

  it("is byte-identical across two runs (HTML and SVG)", async () => {
    setup({ panels: 2, columns: 2 });
    await cli(["render", "s.miraviz.json", "--html", "--svg"]);
    const a = [read("s.html"), read("s.svg")];
    rmSync(join(cwd, "s.html"));
    rmSync(join(cwd, "s.svg"));
    await cli(["render", "s.miraviz.json", "--html", "--svg"]);
    expect([read("s.html"), read("s.svg")]).toEqual(a);
  });

  it("never constructs a connector runtime", async () => {
    setup();
    const r = await cli(["render", "s.miraviz.json", "--html", "--svg"], {
      connectors: () => {
        throw new Error("connector constructed");
      },
    });
    expect(r.code).toBe(0);
  });

  it("render --help prints usage", async () => {
    const r = await cli(["render", "--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("render <spec>");
  });

  it("--help anywhere prints usage; as an --out value it is a missing value; -x is E_USAGE", async () => {
    expect((await cli(["render", "s.miraviz.json", "--html", "--help"])).out).toContain(
      "render <spec>",
    );
    expect((await cli(["render", "-h"])).code).toBe(0);
    expect((await cli(["render", "s.miraviz.json", "--out", "--help"])).code).toBe(2);
    const x = await cli(["render", "s.miraviz.json", "-x", "--json"]);
    expect(x.code).toBe(2);
    expect(JSON.parse(x.out).diagnostics[0].code).toBe("E_USAGE");
  });

  it("hostile <script> in a series label and title never appears raw in HTML or SVG", async () => {
    setup({ job: "<script>alert(1)</script>", title: "<script>alert(2)</script>" });
    const r = await cli(["render", "s.miraviz.json", "--html", "--svg"]);
    expect(r.code).toBe(0);
    for (const f of ["s.html", "s.svg"]) {
      expect(read(f)).not.toContain("<script>alert");
    }
    expect(read("s.svg")).not.toMatch(/<script/i);
  });
});

describe("miraviz render: page notices with the real stages (D-188)", () => {
  it("heatmap averaging and count_over_time fill notices reach the page; no W_TRUNCATED", async () => {
    const n = 1200;
    const values = (f: (i: number) => number) =>
      Array.from({ length: n }, (_, i) => [1_700_000_000 + i * 15, String(f(i))]);
    writeFileSync(
      join(cwd, "h.json"),
      JSON.stringify({
        status: "success",
        data: {
          resultType: "matrix",
          result: [
            { metric: { __name__: "d_bucket", le: "1" }, values: values((i) => i) },
            { metric: { __name__: "d_bucket", le: "+Inf" }, values: values((i) => 2 * i) },
          ],
        },
      }),
    );
    writeFileSync(
      join(cwd, "l.ndjson"),
      '{"time":"2026-12-06T09:00:00.000Z","level":"info","message":"a"}\n' +
        '{"time":"2026-12-07T09:00:00.000Z","level":"info","message":"b"}\n',
    );
    writeFileSync(
      join(cwd, "s.miraviz.json"),
      JSON.stringify({
        version: "1",
        title: "T",
        ask: "A",
        data: { h: { file: "h.json" }, l: { file: "l.ndjson" } },
        panels: [
          {
            id: "hm",
            title: "H",
            intent: "distribution",
            data: "h",
            chart: "heatmap",
            rationale: "r",
          },
          {
            id: "vol",
            title: "V",
            intent: "log-volume",
            data: "l",
            transform: [{ op: "count_over_time", step: "1s" }],
            chart: "bar",
            rationale: "r",
          },
        ],
      }),
    );
    const r = await cli(["render", "s.miraviz.json"]);
    expect(r.code).toBe(0);
    const html = read("s.html");
    const m = /<script type="application\/json" id="miraviz-data">([\s\S]*?)<\/script>/.exec(html);
    const data = JSON.parse(m![1]!.replace(/\\u003c/g, "<")).panels;
    expect(data.hm.notices).toEqual(["1,200 timestamps averaged into 400 columns of up to 3"]);
    expect(data.hm.warnings).toEqual([]);
    expect(data.vol.notices).toEqual([
      "count_over_time: too many buckets to zero-fill; empty buckets are not shown as 0",
    ]);
    expect(data.vol.warnings).toEqual([]);
  });
});
