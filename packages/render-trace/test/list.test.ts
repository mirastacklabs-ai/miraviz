import { describe, expect, it } from "vitest";
import { canonicalJson, hydrateOption, serializeSvg } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import { traceList, traceListScatterOption, traceListTable } from "../src/index.js";
import { HOSTILE, span, trace } from "./helpers.js";

const theme = getTheme("light");
interface Ser {
  id: string;
  name: string;
  type: string;
  data: unknown;
  itemStyle: { color: string };
}
interface Opt {
  animation: boolean;
  xAxis: { type: string };
  series: Ser[];
  tooltip?: { trigger: string };
  dataZoom?: unknown;
  toolbox?: { feature: { dataZoom: unknown } };
}
const data = trace([
  span({ id: "01", trace: "t2", name: "GET /a", svc: "web", startUs: 2_000_000, durUs: 3000 }),
  span({
    id: "02",
    trace: "t2",
    parent: "01",
    svc: "db",
    startUs: 2_000_500,
    durUs: 1000,
    status: "error",
  }),
  span({ id: "03", trace: "t1", name: "POST /b", svc: "api", startUs: 1_000_000, durUs: 8000 }),
  span({ id: "04", trace: "t3", name: "tie", svc: "api", startUs: 2_000_000, durUs: 10 }),
]);

describe("trace list (§5.7)", () => {
  it("one row per trace, startMs desc then traceId", () => {
    const rows = traceList(data);
    expect(rows).toEqual([
      {
        traceId: "t2",
        startMs: 1_700_000_002_000,
        durationMs: 3,
        rootService: "web",
        rootName: "GET /a",
        spanCount: 2,
        errorCount: 1,
      },
      {
        traceId: "t3",
        startMs: 1_700_000_002_000,
        durationMs: 0.01,
        rootService: "api",
        rootName: "tie",
        spanCount: 1,
        errorCount: 0,
      },
      {
        traceId: "t1",
        startMs: 1_700_000_001_000,
        durationMs: 8,
        rootService: "api",
        rootName: "POST /b",
        spanCount: 1,
        errorCount: 0,
      },
    ]);
  });
  it("table columns and rows match §6", () => {
    const t = traceListTable(traceList(data));
    expect(t.columns.map((c) => [c.key, c.type])).toEqual([
      ["start", "time"],
      ["traceId", "text"],
      ["service", "text"],
      ["root", "text"],
      ["duration", "duration"],
      ["spans", "number"],
      ["errors", "number"],
    ]);
    expect(t.rows[0]).toEqual([1_700_000_002_000, "t2", "web", "GET /a", 3, 2, 1]);
    expect(t.totalRows).toBe(3);
    expect(t.truncated).toBe(false);
  });
  it("empty data gives empty rows", () => {
    expect(traceList(trace([]))).toEqual([]);
    expect(traceListTable([]).rows).toEqual([]);
  });
});

describe("trace list scatter option (§3.6, §5.5)", () => {
  const rows = traceList(data);
  it("one series per root service, [startMs, durationMs] points, palette by index", () => {
    const o = traceListScatterOption(rows, theme, "svg") as unknown as Opt;
    expect(o.animation).toBe(false);
    expect(o.xAxis.type).toBe("time");
    expect(o.series.map((s: Ser) => [s.id, s.name, s.type])).toEqual([
      ["s0", "api", "scatter"],
      ["s1", "web", "scatter"],
    ]);
    expect(o.series[0]!.data).toEqual([
      [1_700_000_002_000, 0.01],
      [1_700_000_001_000, 8],
    ]);
    expect(o.series[0]!.itemStyle.color).toBe(theme.palette[0]);
    expect(o.tooltip).toBeUndefined();
    expect(o.dataZoom).toBeUndefined();
    expect(o.toolbox).toBeUndefined();
  });
  it("html target adds axis tooltip, inside dataZoom and a zoom toolbox", () => {
    const o = traceListScatterOption(rows, theme, "html") as unknown as Opt;
    expect(o.tooltip?.trigger).toBe("axis");
    expect(o.dataZoom).toEqual([{ type: "inside", xAxisIndex: 0, filterMode: "none" }]);
    expect(o.toolbox?.feature.dataZoom).toBeDefined();
  });
  it("is plain JSON, hydrates, and is deterministic", () => {
    const a = canonicalJson(traceListScatterOption(rows, theme, "html"));
    expect(a).toBe(canonicalJson(traceListScatterOption(rows, theme, "html")));
    expect(() => hydrateOption(JSON.parse(a))).not.toThrow();
  });
  it("hostile service names stay data (series name), never placeholders or markup", () => {
    const h = traceList(trace([span({ id: "01", svc: HOSTILE, startUs: 0, durUs: 1 })]));
    const o = traceListScatterOption(h, theme, "html") as unknown as Opt;
    expect(o.series[0]!.name).toBe(HOSTILE);
    void serializeSvg;
  });
});
