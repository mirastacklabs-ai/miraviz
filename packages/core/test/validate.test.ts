// contracts §5.6 / §5.10: the `validate` pipeline stage with fake stages and a real spec file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MiravizError,
  createPipeline,
  type Dataset,
  type PipelineDeps,
  type SnapshotFile,
} from "../src/index.js";
import { sourcesConfig, spec, type Json } from "./validator/helpers.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p2-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const metric = (truncated = false): Dataset => ({
  kind: "metric",
  series: [],
  meta: { type: "gauge" },
  truncation: truncated
    ? { truncated: true, hits: [{ limit: "maxSeries", max: 3 }] }
    : { truncated: false, hits: [] },
});

interface Opts {
  snapshot?: "missing" | "ok" | "other-spec" | "truncated" | "broken";
  config?: boolean;
  fileMissing?: boolean;
}

function deps(o: Opts = {}): PipelineDeps {
  const snap = (): SnapshotFile =>
    ({
      miravizSnapshot: 1,
      miravizVersion: "0",
      spec: {
        file: o.snapshot === "other-spec" ? "other.json" : "spec.miraviz.json",
        dataId: "latency",
      },
      provenance: {
        type: "source",
        source: "prom",
        connector: "prometheus",
        query: { expr: "up" },
        range: { from: "now-1h", to: "now", fromMs: 1000, toMs: 2000, stepMs: 15 },
        fetchedAt: "2026-01-01T00:00:00.000Z",
        format: "prometheus-json",
      },
      data: metric(o.snapshot === "truncated"),
    }) as unknown as SnapshotFile;
  return {
    version: "0",
    cwd,
    clock: { nowMs: () => 0 },
    loadSources: () => (o.config === false ? null : sourcesConfig()),
    adapters: {
      parseFile: async (path: string) => {
        if (o.fileMissing)
          throw new MiravizError("E_FILE_NOT_FOUND", `file "${path}" not found`, { file: path });
        return {
          dataset: metric(),
          provenance: { type: "file", file: path, format: "prometheus-json" },
        };
      },
    },
    snapshots: {
      path: (_c: string, _s: string, id: string) => join(cwd, ".snap", `${id}.json`),
      read: async () => {
        if (o.snapshot === undefined || o.snapshot === "missing") {
          throw new MiravizError("E_FILE_NOT_FOUND", "file not found");
        }
        if (o.snapshot === "broken") throw new MiravizError("E_PARSE", "bad snapshot");
        return snap();
      },
    },
    transform: {
      apply: (d: Dataset) => ({
        ok: true,
        output: d,
        steps: [{ kind: "metric", labels: [], seriesCount: 0, truncation: d.truncation }],
      }),
    },
    profile: { summarize: (d: Dataset) => ({ truncated: d.truncation.truncated }) },
  } as unknown as PipelineDeps;
}

function write(s: Json): void {
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "spec.miraviz.json"), JSON.stringify(s));
}
const run = (o?: Opts) => createPipeline(deps(o)).validate("spec.miraviz.json");

describe("validate", () => {
  it("a valid spec with a fresh snapshot is valid", async () => {
    write(spec());
    const r = await run({ snapshot: "ok" });
    expect(r).toEqual({
      valid: true,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      truncated: false,
    });
  });

  it("reports parse errors and stops", async () => {
    writeFileSync(join(cwd, "spec.miraviz.json"), "{ nope");
    const r = await run();
    expect(r.valid).toBe(false);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["E_SPEC_PARSE"]);
  });

  it("stops after reference errors (no data phase)", async () => {
    const s = spec();
    s.panels[0].data = "latensy";
    s.panels[0].chart = "bar-horizontal";
    write(s);
    const r = await run({ snapshot: "missing" });
    expect(r.diagnostics.map((d) => d.code)).toEqual([
      "E_INTENT_CHART_MISMATCH",
      "E_UNKNOWN_DATA_REF",
    ]);
    expect(r.errorCount).toBe(2);
  });

  it("a source entry without a snapshot is E_NO_SNAPSHOT; a snapshot of another spec counts as missing", async () => {
    write(spec());
    for (const snapshot of ["missing", "other-spec"] as const) {
      const r = await run({ snapshot });
      expect(r.valid).toBe(false);
      expect(r.diagnostics[0]).toMatchObject({
        code: "E_NO_SNAPSHOT",
        pointer: "/data/latency",
        suggestion: "run miraviz fetch spec.miraviz.json --data latency",
      });
    }
  });

  it("a truncated snapshot is a warning and the spec stays valid", async () => {
    write(spec());
    const r = await run({ snapshot: "truncated" });
    expect(r.valid).toBe(true);
    expect(r.warningCount).toBe(1);
    expect(r.diagnostics[0]).toMatchObject({
      code: "W_TRUNCATED",
      message: "data was truncated at maxSeries=3",
    });
  });

  it("a failed snapshot load surfaces its diagnostic", async () => {
    write(spec());
    const r = await run({ snapshot: "broken" });
    expect(r.diagnostics.map((d) => d.code)).toEqual(["E_PARSE"]);
  });

  it("a missing data file is a load diagnostic", async () => {
    const s = spec();
    s.panels[0].data = "archive";
    write(s);
    const r = await run({ snapshot: "ok", fileMissing: true });
    expect(r.diagnostics.map((d) => d.code)).toEqual(["E_FILE_NOT_FOUND"]);
  });

  it("without a sources config the post-data pass checks the query shape from the snapshot provenance", async () => {
    const s = spec();
    s.data.latency.query = { expr: "up", bogus: 1 };
    write(s);
    const r = await run({ snapshot: "ok", config: false });
    expect(r.diagnostics.map((d) => d.code)).toEqual(["E_QUERY_SHAPE", "W_STALE_SNAPSHOT"]);
  });

  it("caps diagnostics at 50, sorted, and sets truncated", async () => {
    const s = spec();
    s.panels = Array.from({ length: 12 }, (_v, i) => ({
      ...s.panels[0],
      id: `p${i}`,
      data: "no1",
      chart: "bar-horizontal",
      transform: [
        { op: "diff", baseline: "no3" },
        { op: "diff", baseline: "no4" },
        { op: "diff", baseline: "no5" },
        { op: "diff", baseline: "no6" },
      ],
    }));
    write(s);
    const r = await run();
    expect(r.diagnostics).toHaveLength(50);
    expect(r.errorCount).toBe(72);
    expect(r.truncated).toBe(true);
    expect(r.diagnostics[0]?.pointer).toBe("/panels/0/chart");
    expect(r.diagnostics[6]?.pointer).toBe("/panels/1/chart");
  });

  it("a spec outside cwd is E_PATH", async () => {
    await expect(createPipeline(deps()).validate("../x.json")).rejects.toMatchObject({
      diagnostics: [{ code: "E_PATH" }],
    });
  });
});
