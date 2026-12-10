import { describe, expect, it } from "vitest";
import {
  checkEntryStates,
  didYouMean,
  RULES,
  runRules,
  sortDiagnostics,
  type Diagnostic,
  type Rule,
} from "../../src/index.js";
import { ctx, has, loadedMetric, spec } from "./helpers.js";

const d = (
  code: string,
  severity: "error" | "warning",
  pointer: string,
  message = "",
): Diagnostic => ({ code, severity, pointer, message }) as Diagnostic;

describe("RULES", () => {
  it("has unique kebab-case ids and covers the contract's P2 rules", () => {
    const ids = RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(ids).toEqual(
      expect.arrayContaining([
        "duplicate-id",
        "data-ref",
        "time",
        "source-unknown",
        "query-shape",
        "path",
        "intent-chart",
        "transform-kind",
        "unknown-label",
        "signal-chart",
      ]),
    );
  });
  it("registers needsConnectorType only on time and query-shape", () => {
    expect(
      RULES.filter((r) => r.needsConnectorType)
        .map((r) => r.id)
        .sort(),
    ).toEqual(["query-shape", "time"]);
  });
});

describe("sortDiagnostics", () => {
  it("orders errors first, then pointer segments (numeric), then code; does not mutate", () => {
    const input = [
      d("W_GAPS", "warning", "/a"),
      d("E_B", "error", "/panels/10/x"),
      d("E_B", "error", "/panels/2/x"),
      d("E_A", "error", "/panels/2/x"),
      d("E_C", "error", "/panels/2"),
      d("E_D", "error", ""),
    ];
    const copy = [...input];
    expect(sortDiagnostics(input).map((x) => `${x.code}${x.pointer}`)).toEqual([
      "E_D",
      "E_C/panels/2",
      "E_A/panels/2/x",
      "E_B/panels/2/x",
      "E_B/panels/10/x",
      "W_GAPS/a",
    ]);
    expect(input).toEqual(copy);
  });
});

describe("runRules", () => {
  const fake = (id: string, phase: Rule["phase"], needs?: boolean): Rule => ({
    id,
    codes: ["E_INTERNAL"],
    phase,
    ...(needs ? { needsConnectorType: true } : {}),
    check: () => [d("E_INTERNAL", "error", `/${id}`)],
  });
  const rules = [fake("r", "reference"), fake("n", "reference", true), fake("s", "semantic")];
  const run = (c: ReturnType<typeof ctx>, p: Parameters<typeof runRules>[1]) =>
    runRules(c, p, rules).map((x) => x.pointer);
  it("selects by phase and the sources config", () => {
    expect(run(ctx(spec()), "reference")).toEqual(["/n", "/r"]);
    expect(run(ctx(spec(), { sources: null }), "reference")).toEqual(["/r"]);
    expect(run(ctx(spec(), { sources: null }), "post-data")).toEqual(["/n"]);
    expect(run(ctx(spec()), "post-data")).toEqual([]);
    expect(run(ctx(spec()), "semantic")).toEqual(["/s"]);
  });
  it("is deterministic and byte-identical across runs", () => {
    const s = spec();
    s.panels.push({ ...s.panels[0] }, { ...s.panels[0], chart: "bar" });
    const a = JSON.stringify(runRules(ctx(s), "reference"));
    expect(JSON.stringify(runRules(ctx(s), "reference"))).toBe(a);
  });
});

describe("didYouMean", () => {
  it("is shared with the spec parser (one implementation)", () => {
    expect(didYouMean("latensy", ["latency", "archive"])).toEqual(["latency"]);
  });
});

const prov = (): object => (loadedMetric() as unknown as { provenance: object }).provenance;

describe("checkEntryStates", () => {
  it("E_NO_SNAPSHOT for a not-fetched source entry only", () => {
    const c = ctx(spec(), {
      entries: { latency: { status: "not-fetched" }, archive: { status: "not-fetched" } },
    });
    const out = checkEntryStates(c);
    expect(out).toHaveLength(1);
    expect(has(out, "E_NO_SNAPSHOT", "/data/latency")?.suggestion).toBe(
      "run miraviz fetch specs/x.miraviz.json --data latency",
    );
  });
  it("passes failed-load diagnostics through", () => {
    const f = {
      code: "E_PARSE",
      severity: "error",
      pointer: "/data/archive/file",
      message: "bad",
    } as Diagnostic;
    const c = ctx(spec(), { entries: { archive: { status: "failed", diagnostics: [f] } } });
    expect(checkEntryStates(c)).toEqual([f]);
  });
  it("W_STALE_SNAPSHOT when the source or the canonical query differs; key order does not matter", () => {
    const s = spec();
    s.data.latency.query = { a: 1, b: 2 };
    const same = loadedMetric();
    Object.assign((same as { provenance: object }).provenance, { query: { b: 2, a: 1 } });
    expect(checkEntryStates(ctx(s, { entries: { latency: same } }))).toEqual([]);
    const q = ctx(spec(), {
      entries: {
        latency: loadedMetric({
          provenance: { ...prov(), query: { expr: "down" } },
        }),
      },
    });
    expect(has(checkEntryStates(q), "W_STALE_SNAPSHOT", "/data/latency/query")?.message).toBe(
      'snapshot for "latency" was fetched with a different query',
    );
    const src = ctx(spec(), {
      entries: {
        latency: loadedMetric({
          provenance: { ...prov(), source: "other" },
        }),
      },
    });
    expect(checkEntryStates(src)[0]?.message).toMatch(/different source$/);
    expect(checkEntryStates(src)[0]?.severity).toBe("warning");
  });
  it("W_TRUNCATED with the limit when known", () => {
    const e = { latency: loadedMetric({ summary: { truncated: true } }) };
    expect(
      has(checkEntryStates(ctx(spec(), { entries: e })), "W_TRUNCATED", "/data/latency")?.message,
    ).toBe("data was truncated at a fetch limit");
    const t = { latency: { truncated: true, hits: [{ limit: "maxSeries" as const, max: 500 }] } };
    expect(checkEntryStates(ctx(spec(), { entries: e }), t)[0]?.message).toBe(
      "data was truncated at maxSeries=500",
    );
    const z = {
      latency: { truncated: true, hits: [{ limit: "spansWithoutTimestamp" as const, max: 3 }] },
    };
    const w = checkEntryStates(ctx(spec(), { entries: e }), z)[0];
    expect(w?.message).toBe("skipped 3 spans without a timestamp");
    expect(w?.suggestion).toBe("the source emitted spans without a timestamp; they were skipped");
  });
});
