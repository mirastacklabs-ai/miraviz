// Pipeline-level fetch tests with fake stages (core imports no stage package). End-to-end tests: cli/test/fetch.test.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPipeline,
  type ConnectorRuntime,
  type PipelineDeps,
  type SnapshotFile,
  type SourcesConfig,
} from "../src/index.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p8-core-"));
  writeFileSync(
    join(cwd, "s.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: "T",
      ask: "A",
      time: { from: "now-1h", to: "now" },
      data: { latency: { source: "prom", query: { expr: "up" } } },
      panels: [
        { id: "p1", title: "P", intent: "trend", data: "latency", chart: "line", rationale: "r" },
      ],
    }),
  );
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const sources: SourcesConfig = {
  sources: { prom: { type: "prometheus", url: "http://prom.test" } },
};
const NONE = { truncated: false, hits: [] };

function deps(over: Partial<PipelineDeps> = {}, written: SnapshotFile[] = []): PipelineDeps {
  const runtime: ConnectorRuntime = {
    sources,
    fetch: async () => ({
      dataset: { kind: "log", entries: [], truncation: NONE },
      format: "loki-streams",
      truncation: NONE,
    }),
    probe: async () => {
      throw new Error("unused");
    },
  };
  return {
    version: "9.9.9",
    cwd,
    clock: { nowMs: () => Date.parse("2026-01-02T03:04:05.678Z") },
    loadSources: () => sources,
    connectors: () => runtime,
    snapshots: {
      path: (c: string, _spec: string, id: string) =>
        join(c, ".miraviz", "snapshots", "x", `${id}.json`),
      read: async () => {
        throw new Error("unused");
      },
      write: async (_p: string, s: SnapshotFile) => {
        written.push(s);
      },
    },
    ...over,
  } as unknown as PipelineDeps;
}

describe("pipeline fetch", () => {
  it("builds the SnapshotFile from the injected clock and version", async () => {
    mkdirSync(join(cwd, ".miraviz"));
    const written: SnapshotFile[] = [];
    const r = await createPipeline(deps({}, written)).fetch("s.miraviz.json", {});
    expect(r.entries).toEqual([
      {
        dataId: "latency",
        source: "prom",
        connector: "prometheus",
        ok: true,
        file: ".miraviz/snapshots/x/latency.json",
        kind: "log",
        count: 0,
        truncation: NONE,
      },
    ]);
    expect(written[0]).toMatchObject({
      miravizSnapshot: 1,
      miravizVersion: "9.9.9",
      spec: { file: "s.miraviz.json", dataId: "latency" },
      provenance: { fetchedAt: "2026-01-02T03:04:05.678Z", format: "loki-streams" },
    });
  });

  it("E_INTERNAL when a stage throws something unexpected (entry-level, no details leaked)", async () => {
    const d = deps();
    d.snapshots.write = async () => {
      throw new Error("disk exploded with /secret/path");
    };
    const r = await createPipeline(d).fetch("s.miraviz.json", {});
    expect(r.entries[0]?.error).toMatchObject({ code: "E_INTERNAL", message: "internal error" });
  });

  it("a write-stage MiravizError (E_PATH) is reported on the entry", async () => {
    const d = deps();
    const { MiravizError } = await import("../src/index.js");
    d.snapshots.write = async () => {
      throw new MiravizError("E_PATH", "path is outside");
    };
    const r = await createPipeline(d).fetch("s.miraviz.json", {});
    expect(r.entries[0]?.error?.code).toBe("E_PATH");
  });

  it("calls the connectors factory only when something is fetched", async () => {
    let called = 0;
    const d = deps({
      connectors: () => {
        called++;
        throw new Error("no");
      },
    });
    await expect(
      createPipeline(d).fetch("s.miraviz.json", { dataIds: ["nope"] }),
    ).rejects.toMatchObject({
      diagnostics: [{ code: "E_UNKNOWN_DATA_REF" }],
    });
    expect(called).toBe(0);
  });
});
