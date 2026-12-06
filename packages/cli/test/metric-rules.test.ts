// MT5 (contracts §5.6, §8): every metric rule, end to end through `miraviz validate` with the real adapters and
// transform stages, on the fixtures in test/fixtures/metric-rules (failing and passing counterparts, boundaries).
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../src/index.js";

const cwd = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "metric-rules");

interface Doc {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: Array<{
    code: string;
    severity: string;
    pointer: string;
    message: string;
    suggestion?: string;
  }>;
}

async function validate(name: string) {
  let out = "";
  let err = "";
  const code = await run(
    ["validate", `${name}.miraviz.json`, "--json"],
    { out: (s) => (out += s), err: (s) => (err += s) },
    { cwd },
  );
  return { code, err, doc: JSON.parse(out) as Doc };
}

const codes = (d: Doc): string[] => d.diagnostics.map((x) => x.code);

describe("E_COUNTER_NO_RATE", () => {
  it("fails a raw counter with exit 1 and sorted diagnostics", async () => {
    const { code, doc } = await validate("counter-no-rate");
    expect(code).toBe(1);
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics).toEqual([
      expect.objectContaining({
        code: "E_COUNTER_NO_RATE",
        severity: "error",
        pointer: "/panels/0/data",
        message: '"reqs" is a counter plotted raw',
        suggestion: expect.stringContaining("rate"),
      }),
    ]);
  });
  it("passes once rate is applied", async () => {
    const { code, doc } = await validate("counter-rate");
    expect(code).toBe(0);
    expect(doc.diagnostics).toEqual([]);
  });
});

describe("E_HIST_RAW_BUCKETS", () => {
  it("fails raw buckets on a line chart", async () => {
    const { code, doc } = await validate("hist-raw-buckets");
    expect(code).toBe(1);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer, d.message])).toEqual([
      ["E_HIST_RAW_BUCKETS", "/panels/0/chart", "histogram buckets plotted directly on line"],
    ]);
    expect(doc.diagnostics[0]?.suggestion).toContain("histogram_quantile");
  });
  it("passes with histogram_quantile", async () => {
    const { code, doc } = await validate("hist-quantile");
    expect(code).toBe(0);
    expect(doc.diagnostics).toEqual([]);
  });
});

describe("E_TOO_MANY_SERIES", () => {
  it("fails at 21 series", async () => {
    const { code, doc } = await validate("too-many-series");
    expect(code).toBe(1);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer, d.message])).toEqual([
      ["E_TOO_MANY_SERIES", "/panels/0/chart", "21 series on line (max 20)"],
    ]);
    expect(doc.diagnostics[0]?.suggestion).toContain("topk");
  });
  it("passes at exactly 20 series", async () => {
    const { code, doc } = await validate("series-20");
    expect(code).toBe(0);
    expect(doc.diagnostics).toEqual([]);
  });
});

describe("E_UNIT_MIX", () => {
  it("fails bytes and seconds on one axis", async () => {
    const { code, doc } = await validate("unit-mix");
    expect(code).toBe(1);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer, d.message])).toEqual([
      ["E_UNIT_MIX", "/panels/0/data", "units bytes and seconds share one axis"],
    ]);
    expect(doc.diagnostics[0]?.suggestion).toContain("line-dual-axis");
  });
  it("allows the same units, and different units on a dual axis", async () => {
    for (const name of ["unit-same", "unit-dual-axis"]) {
      const { code, doc } = await validate(name);
      expect([name, code, doc.diagnostics]).toEqual([name, 0, []]);
    }
  });
});

describe("W_LOG_SCALE", () => {
  it("warns above 3 orders and exits 0", async () => {
    const { code, doc } = await validate("log-scale");
    expect(code).toBe(0);
    expect(doc.ok).toBe(true);
    expect(doc.warningCount).toBe(1);
    expect(doc.diagnostics.map((d) => [d.code, d.severity, d.pointer, d.message])).toEqual([
      ["W_LOG_SCALE", "warning", "/panels/0/encoding", "values span 4 orders of magnitude"],
    ]);
  });
  it("is silent at exactly 3 orders or with a log axis", async () => {
    expect(codes((await validate("span-3")).doc)).toEqual([]);
    expect(codes((await validate("log-scale-set")).doc)).toEqual([]);
  });
});

describe("W_GAPS", () => {
  it("warns above 5% gaps", async () => {
    const { code, doc } = await validate("gaps");
    expect(code).toBe(0);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer, d.message])).toEqual([
      ["W_GAPS", "/panels/0/data", "10% of points are missing"],
    ]);
  });
  it("is silent at exactly 5%", async () => {
    expect(codes((await validate("gaps-5")).doc)).toEqual([]);
  });
});

describe("W_STACKED_GAUGE", () => {
  it("warns for a gauge on a stacked chart", async () => {
    const { code, doc } = await validate("stacked-gauge");
    expect(code).toBe(0);
    expect(doc.diagnostics.map((d) => [d.code, d.pointer, d.message])).toEqual([
      ["W_STACKED_GAUGE", "/panels/0/chart", "stacking gauge values that may not add up"],
    ]);
  });
  it("is silent for a gauge on line and for stacked rates", async () => {
    expect(codes((await validate("line-gauge")).doc)).toEqual([]);
    expect(codes((await validate("stacked-counter-rate")).doc)).toEqual([]);
  });
});
