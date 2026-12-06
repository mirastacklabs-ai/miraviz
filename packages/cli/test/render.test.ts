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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { themes } from "@miraviz/themes";
import type { Diagnostic, PipelineDeps, ValidateResult } from "@miraviz/core";
import { expectGolden } from "../../../tests/support/golden.js";
import { run } from "../src/index.js";

// P2 owns the validator; its result is injected here (the rules have their own tests).
const validate = vi.hoisted(() => vi.fn());
vi.mock("../../core/src/pipeline/validate.js", () => ({ validate }));

const OK: ValidateResult = {
  valid: true,
  errorCount: 0,
  warningCount: 0,
  diagnostics: [],
  truncated: false,
};
const HOSTILE = `<img src=x onerror=alert(1)></script>&amp;"'`;
let cwd: string;
let outside: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p3-cli-"));
  outside = mkdtempSync(join(tmpdir(), "miraviz-p3-out-"));
  validate.mockReset();
  validate.mockResolvedValue(OK);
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
      data: { m: { file: "m.json" } },
      ...(opts.columns !== undefined ? { layout: { columns: opts.columns } } : {}),
      panels,
    }),
  );
  writeFileSync(join(cwd, "m.json"), matrix(opts.job ?? "api"));
}

/** Real html + render-echarts stages; the transform stage (MT2) is an identity stand-in until it is wired. */
const stages: Partial<PipelineDeps> = {
  transform: {
    apply: (input) => ({ ok: true, output: input, steps: [] }),
    shapeOf: () => {
      throw new Error("unused");
    },
    downsample: (d) => d,
  },
};

interface Result {
  code: number;
  out: string;
  err: string;
}
async function cli(args: string[], extra: { connectors?: () => never } = {}): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run(
    args,
    { out: (s) => (out += s), err: (s) => (err += s) },
    {
      cwd,
      stages,
      env: {},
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
    const warn: Diagnostic = {
      code: "W_GAPS",
      severity: "warning",
      pointer: "/panels/0/data",
      message: "gaps",
    };
    validate.mockResolvedValue({ ...OK, warningCount: 1, diagnostics: [warn] });
    const r = await cli(["render", "s.miraviz.json", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.endsWith("\n")).toBe(true);
    const doc = JSON.parse(r.out);
    expect(Object.keys(doc)).toEqual(["diagnostics", "ok", "outputs"]);
    expect(doc.outputs).toEqual([
      { bytes: Buffer.byteLength(read("s.html")), file: "s.html", format: "html" },
    ]);
    expect(doc.diagnostics).toEqual([warn]);
  });

  it("warnings go to stderr without --json and the exit code stays 0", async () => {
    setup();
    validate.mockResolvedValue({
      ...OK,
      warningCount: 1,
      diagnostics: [{ code: "W_GAPS", severity: "warning", pointer: "/p", message: "gaps" }],
    });
    const r = await cli(["render", "s.miraviz.json"]);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/^warning W_GAPS /);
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
    validate.mockResolvedValueOnce({
      valid: false,
      errorCount: 1,
      warningCount: 0,
      truncated: false,
      diagnostics: [{ code: "E_SCHEMA", severity: "error", pointer: "/x", message: "bad" }],
    });
    expect((await cli(["render", "s.miraviz.json"])).code).toBe(1);
    expect(existsSync(join(cwd, "s.html"))).toBe(false);
    expect((await cli(["render", "nope.miraviz.json"])).code).toBe(2);
    expect((await cli(["render"])).code).toBe(2);
    expect((await cli(["render", "s.miraviz.json", "--bogus"])).code).toBe(2);
    expect((await cli(["render", "s.miraviz.json", "--out"])).code).toBe(2);
    const png = await cli(["render", "s.miraviz.json", "--png", "--json"]);
    expect(png.code).toBe(3);
    expect(JSON.parse(png.out).diagnostics[0]).toMatchObject({
      code: "E_INTERNAL",
      message: "not implemented",
    });
    expect(existsSync(join(cwd, "s.png"))).toBe(false);
  });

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

  it("never constructs a connector runtime or reads the sources config", async () => {
    setup();
    writeFileSync(join(cwd, "miraviz.sources.json"), "{ not json");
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
});
