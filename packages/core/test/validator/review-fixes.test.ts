// PR #19 review fixes Q01-Q12.
import { describe, expect, it } from "vitest";
import {
  MiravizError,
  checkEntryStates,
  runRules,
  sanitizeText,
  sortDiagnostics,
  type Diagnostic,
} from "../../src/index.js";
import { makeDiagnostic } from "../../src/validator/diag.js";
import { ctx, has, loadedMetric, ok, panelState, shape, spec } from "./helpers.js";

const ref = (s: ReturnType<typeof spec>, over = {}) => runRules(ctx(s, over), "reference");

describe("Q01 path rule normalizes the spec directory", () => {
  const withFile = (file: string) => {
    const s = spec();
    s.data.archive.file = file;
    return s;
  };
  it("flags ../ from a spec at the cwd root (leading ./ skipped)", () => {
    const d = ref(withFile("../secret.json"), { specFile: "./spec.miraviz.json" });
    expect(has(d, "E_PATH", "/data/archive/file")).toBeDefined();
  });
  it("allows a/../s.json", () => {
    const d = ref(withFile("a/../s.json"), { specFile: "specs/x.miraviz.json" });
    expect(d.filter((x) => x.code === "E_PATH")).toEqual([]);
  });
  it("flags an absolute spec path and a spec path with a leading ..", () => {
    expect(
      has(ref(withFile("d.json"), { specFile: "/abs/x.json" }), "E_PATH", "/data/archive/file"),
    ).toBeDefined();
    expect(
      has(ref(withFile("d.json"), { specFile: "../x.json" }), "E_PATH", "/data/archive/file"),
    ).toBeDefined();
  });
  it("allows a nested spec reaching a sibling under cwd", () => {
    const d = ref(withFile("../d.json"), { specFile: "specs/x.json" });
    expect(d.filter((x) => x.code === "E_PATH")).toEqual([]);
  });
});

describe("Q02 prototype-named data ids", () => {
  it("checkEntryStates does not crash on a data id `constructor`", () => {
    const s = spec();
    s.data["constructor"] = { file: "c.json" };
    s.panels[0].data = "constructor";
    const c = ctx(s, { entries: { archive: { status: "not-fetched" } } });
    expect(() => checkEntryStates(c, {})).not.toThrow();
    expect(() => runRules(c, "semantic")).not.toThrow();
  });
  it("a loaded truncated entry named constructor reads its own truncation", () => {
    const s = spec();
    s.data["constructor"] = { source: "prom", query: { expr: "up" } };
    const c = ctx(s, {
      entries: { constructor: loadedMetric({ summary: { truncated: true } }) },
    });
    const d = checkEntryStates(c, {
      constructor: { truncated: true, hits: [{ limit: "maxSeries", max: 5 }] } as never,
    });
    expect(d.find((x) => x.code === "W_TRUNCATED")?.message).toContain("maxSeries=5");
  });
});

describe("Q04 source-unknown fallback", () => {
  it("falls back to `run miraviz sources list`, not a defined: list", () => {
    const s = spec();
    s.data.latency.source = "zzzzzzzz";
    const x = has(ref(s), "E_SOURCE_UNKNOWN", "/data/latency/source");
    expect(x?.suggestion).toBe("run miraviz sources list");
  });
});

describe("Q05 no double report after a failed transform", () => {
  it("skips label checks at and after the failing op", () => {
    const s = spec();
    s.panels[0].transform = [
      { op: "filter", label: "job", equals: "a" },
      { op: "rate" },
      { op: "sum", by: ["nope"] },
    ];
    const failed = {
      ok: false,
      error: {
        code: "E_TRANSFORM_KIND",
        severity: "error",
        pointer: "/1/op",
        message: "rate needs a counter",
      },
      steps: [shape(), shape()],
    } as never;
    const d = runRules(ctx(s, { panels: [panelState(0, ["latency", failed])] }), "semantic");
    expect(d.map((x) => x.code)).toEqual(["E_TRANSFORM_KIND"]);
  });
  it("still checks ops before the failing op", () => {
    const s = spec();
    s.panels[0].transform = [{ op: "filter", label: "nope", equals: "a" }, { op: "rate" }];
    const failed = {
      ok: false,
      error: { code: "E_TRANSFORM_KIND", severity: "error", pointer: "/1/op", message: "m" },
      steps: [shape(), shape()],
    } as never;
    const d = runRules(ctx(s, { panels: [panelState(0, ["latency", failed])] }), "semantic");
    expect(d.map((x) => x.code).sort()).toEqual(["E_TRANSFORM_KIND", "E_UNKNOWN_LABEL"]);
  });
});

describe("Q06 missing time names the first time-ranged entry in spec order", () => {
  it("uses Object.keys order, not sorted", () => {
    const s = spec();
    delete s.time;
    s.data = {
      zeta: { source: "prom", query: { expr: "up" } },
      alpha: { source: "prom", query: { expr: "up" } },
    };
    s.panels[0].data = "zeta";
    const x = has(ref(s), "E_TIME", "/time");
    expect(x?.message).toContain('"zeta"');
  });
});

describe("Q07 query-shape ignores prototype type names", () => {
  it("does not read the prototype for an unknown connector type", () => {
    const s = spec();
    const c = ctx(s, {
      sources: { sources: { prom: { type: "constructor", url: "http://x" } } } as never,
    });
    expect(() => runRules(c, "reference")).not.toThrow();
  });
});

describe("Q08 capped candidate lists", () => {
  it("lists at most 10 ids and `(+N more)`", () => {
    const s = spec();
    for (let i = 0; i < 15; i++) s.data[`entry-${String(i).padStart(2, "0")}`] = { file: "a.json" };
    s.panels[0].data = "qqqqqqqq";
    const x = has(ref(s), "E_UNKNOWN_DATA_REF", "/panels/0/data");
    expect(x?.suggestion).toMatch(/^defined: (\S+, ){9}\S+ \(\+7 more\)$/);
  });
});

describe("Q09 sortDiagnostics tie-breaker", () => {
  it("orders otherwise-equal diagnostics by file, independent of input order", () => {
    const mk = (file: string): Diagnostic => ({
      code: "E_PATH",
      severity: "error",
      pointer: "/x",
      message: "m",
      file,
    });
    const a = sortDiagnostics([mk("b"), mk("a")]);
    const b = sortDiagnostics([mk("a"), mk("b")]);
    expect(a).toEqual(b);
    expect(a.map((x) => x.file)).toEqual(["a", "b"]);
  });
});

describe("Q10 E_TIME suggestions", () => {
  it("parse errors for from, to, step and window carry a suggestion", () => {
    const s = spec();
    s.time = { from: "yesterday", to: "tomorrow", step: "fast" };
    s.panels[0].transform = [{ op: "window", start: "x", end: "y" }];
    const d = ref(s).filter((x) => x.code === "E_TIME");
    expect(d.length).toBeGreaterThanOrEqual(5);
    for (const x of d) expect(x.suggestion, x.pointer).toBeTruthy();
    expect(has(d, "E_TIME", "/time/from")?.suggestion).toBe(
      "use now, now-<duration> or an ISO time with a zone",
    );
  });
});

describe("Q11 query shape strings list optional fields", () => {
  it("shows optional fields for every connector type", () => {
    const shapeOf = (type: string, query: unknown): string | undefined => {
      const s = spec();
      s.data.latency.query = query;
      const c = ctx(s, { sources: { sources: { prom: { type, url: "http://x" } } } as never });
      return (
        has(runRules(c, "reference"), "E_QUERY_SHAPE", "/data/latency/query")?.suggestion ??
        runRules(c, "reference").find((x) => x.code === "E_QUERY_SHAPE")?.suggestion
      );
    };
    expect(shapeOf("jaeger", { bogus: 1 })).toContain('"operation"?');
    expect(shapeOf("zipkin", { bogus: 1 })).toContain('"spanName"?');
    expect(shapeOf("pprof-http", { bogus: 1 })).toContain('"seconds"?');
    expect(shapeOf("elasticsearch", { bogus: 1 })).toContain('"labels"?');
    expect(shapeOf("loki", { bogus: 1 })).toContain('"limit"?');
  });
});

describe("Q12 passed-through load diagnostics are re-sanitized", () => {
  it("cuts and strips control characters", () => {
    const s = spec();
    const bad: Diagnostic = {
      code: "E_PARSE",
      severity: "error",
      pointer: "",
      message: `x\u001b[31m${"y".repeat(500)}`,
      suggestion: "z".repeat(500),
    };
    const d = checkEntryStates(
      ctx(s, { entries: { archive: { status: "failed", diagnostics: [bad] } } }),
    );
    expect(d[0]?.message.length).toBeLessThanOrEqual(300);
    expect(d[0]?.message).not.toContain("\u001b");
    expect(d[0]?.suggestion?.length).toBeLessThanOrEqual(300);
  });
});

void ok;

describe("D2-Q05 diagnostic file is sanitized at construction", () => {
  it("makeDiagnostic and MiravizError strip control characters from file", () => {
    const bad = "a\u001b[31m\u0007b.json";
    const d = makeDiagnostic({ specFile: bad }, "E_SCHEMA", "/x", "m");
    expect(d.file).toBe(sanitizeText(bad, 128));
    expect(d.file).not.toContain("\u001b");
    const e = new MiravizError("E_PATH", "m", { file: bad });
    expect(e.diagnostics[0]?.file).toBe(sanitizeText(bad, 128));
  });
});
