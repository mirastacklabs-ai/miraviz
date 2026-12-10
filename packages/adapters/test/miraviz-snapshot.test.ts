import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES, canonicalJson } from "@miraviz/core";
import type { SnapshotFile } from "@miraviz/core";
import { detectFormat, parseFile, parseStream } from "../src/index.js";
import { SNAPSHOT_VERSION_SUGGESTION } from "@miraviz/snapshot";
import { head, opts, rejects, stream } from "./util.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p8-ad-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const NONE = { truncated: false, hits: [] };
const PROV_OF: Record<string, object> = {
  metric: {},
  log: { connector: "loki", format: "loki-streams", query: { expr: '{a="b"}' } },
  trace: {
    connector: "tempo",
    format: "otlp-traces",
    query: { traceId: "0af7651916cd43dd8448eb211c80319c" },
  },
};
const snap = (data: unknown): SnapshotFile => ({
  miravizSnapshot: 1,
  miravizVersion: "0.0.0",
  spec: { file: "s.miraviz.json", dataId: "latency" },
  provenance: {
    type: "source",
    source: "prom",
    connector: "prometheus",
    query: { expr: "up" },
    range: { from: "now-1h", to: "now", fromMs: 1, toMs: 2, stepMs: 1000 },
    fetchedAt: "2026-12-06T00:00:00.000Z",
    format: "prometheus-matrix",
    ...PROV_OF[(data as { kind: string }).kind],
  },
  data: data as SnapshotFile["data"],
});
const metric = {
  kind: "metric",
  series: [{ labels: { a: "b" }, points: [[1, 2]] }],
  meta: { type: "gauge" },
  truncation: NONE,
};
const fileOpts = () => ({ limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES, cwd });

describe("miraviz-snapshot adapter (slot 1)", () => {
  it("detects by the top-level key, in either position", () => {
    expect(detectFormat(head('{"miravizSnapshot":1,"data":{}}'))).toBe("miraviz-snapshot");
    expect(detectFormat(head('{\n "data": {"x":[1,2]},\n "miravizSnapshot": 1}'))).toBe(
      "miraviz-snapshot",
    );
    expect(detectFormat(head('{"data":{"miravizSnapshot":1}}'))).not.toBe("miraviz-snapshot"); // nested only
  });
  it("detects a canonical snapshot whose key lies past the 64 KiB head", () => {
    const big = snap({
      kind: "log",
      entries: Array.from({ length: 3000 }, (_, i) => ({
        ts: i,
        labels: {},
        message: "x".repeat(40),
      })),
      truncation: NONE,
    });
    const text = canonicalJson(big);
    expect(text.length).toBeGreaterThan(65536);
    expect(text.indexOf("miravizSnapshot")).toBeGreaterThan(65536);
    expect(detectFormat({ head: new TextEncoder().encode(text.slice(0, 65536)) })).toBe(
      "miraviz-snapshot",
    );
    const m = canonicalJson(
      snap({
        ...metric,
        series: Array.from({ length: 4000 }, (_, i) => ({
          labels: { i: String(i) },
          points: [[1, 2]],
        })),
      }),
    );
    expect(detectFormat({ head: new TextEncoder().encode(m.slice(0, 65536)) })).toBe(
      "miraviz-snapshot",
    );
  });
  it("does not claim a prometheus matrix or a complete foreign document", () => {
    expect(
      detectFormat(head('{"status":"success","data":{"resultType":"matrix","result":[]}}')),
    ).toBe("prometheus-matrix");
    expect(detectFormat(head('{"data":{"kind":"metric"}}'))).not.toBe("miraviz-snapshot");
  });
  it("D-33: a cut-off head whose first key is data with a kind marker is a snapshot guess; a wrong guess is E_PARSE", async () => {
    const foreign = `{"data":{"kind":"metric","pad":[${"1,".repeat(40000)}1]},"other":true}`;
    expect(foreign.length).toBeGreaterThan(65536);
    expect(detectFormat({ head: new TextEncoder().encode(foreign.slice(0, 65536)) })).toBe(
      "miraviz-snapshot",
    );
    expect((await rejects(parseStream("miraviz-snapshot", stream(foreign), opts()))).code).toBe(
      "E_PARSE",
    );
    // a large prometheus response also starts with `data` but holds no kind marker
    const prom = `{"data":{"result":[${"{},".repeat(30000)}{}],"resultType":"matrix"},"status":"success"}`;
    expect(detectFormat({ head: new TextEncoder().encode(prom.slice(0, 65536)) })).not.toBe(
      "miraviz-snapshot",
    );
  });
  it("parseStream returns the dataset with format miraviz-snapshot", async () => {
    const r = await parseStream("miraviz-snapshot", stream(canonicalJson(snap(metric))), opts());
    expect(r.format).toBe("miraviz-snapshot");
    expect(r.dataset.kind).toBe("metric");
  });
  it("parseStream: E_PARSE for a bad snapshot, E_FILE_TOO_LARGE over maxBytes", async () => {
    expect(
      (await rejects(parseStream("miraviz-snapshot", stream('{"miravizSnapshot":2}'), opts())))
        .code,
    ).toBe("E_PARSE");
    expect(
      (
        await rejects(
          parseStream(
            "miraviz-snapshot",
            stream(canonicalJson(snap(metric))),
            opts({ maxBytes: 0 }),
          ),
        )
      ).code,
    ).toBe("E_FILE_TOO_LARGE");
  });
  it("parseFile returns the dataset and the snapshot's SourceProvenance (traces: bigint spans)", async () => {
    const trace = snap({
      kind: "trace",
      spans: [
        {
          traceId: "aa",
          spanId: "bb",
          name: "n",
          service: "s",
          startNs: "1700000000123456789",
          endNs: "1700000000223456789",
          status: "ok",
          attrs: {},
        },
      ],
      truncation: NONE,
    });
    writeFileSync(join(cwd, "t.json"), canonicalJson(trace));
    const r = await parseFile("t.json", fileOpts());
    expect(r.provenance).toEqual(trace.provenance);
    expect(r.dataset.kind === "trace" && r.dataset.spans[0]?.startNs).toBe(1700000000123456789n);
  });
  it("metricType on a snapshot file fills an unknown type and may not contradict a recorded one (D-135)", async () => {
    const withType = (type: string) => snap({ ...metric, meta: { type } });
    writeFileSync(join(cwd, "u.json"), canonicalJson(withType("unknown")));
    const r = await parseFile("u.json", { ...fileOpts(), metricTypeOverride: "counter" });
    expect(r.dataset.kind === "metric" && r.dataset.meta.type).toBe("counter");
    writeFileSync(join(cwd, "g.json"), canonicalJson(withType("gauge")));
    const same = await parseFile("g.json", { ...fileOpts(), metricTypeOverride: "gauge" });
    expect(same.dataset.kind === "metric" && same.dataset.meta.type).toBe("gauge");
    const none = await parseFile("g.json", fileOpts());
    expect(none.dataset.kind === "metric" && none.dataset.meta.type).toBe("gauge");
    const d = await rejects(parseFile("g.json", { ...fileOpts(), metricTypeOverride: "counter" }));
    expect(d.code).toBe("E_SCHEMA");
    expect(d.pointer).toBe("/metricType");
    expect(d.message).toContain('records the type "gauge"');
  });
  it("D-189: a file entry with a newer snapshot version suggests upgrading miraviz", async () => {
    writeFileSync(join(cwd, "new.json"), JSON.stringify({ ...snap(metric), miravizSnapshot: 3 }));
    const d = await rejects(parseFile("new.json", fileOpts()));
    expect(d.code).toBe("E_PARSE");
    expect(d.pointer).toBe("/miravizSnapshot");
    expect(d.suggestion).toBe("upgrade miraviz, or re-fetch the snapshot with this version");
    expect(d.suggestion).toBe(SNAPSHOT_VERSION_SUGGESTION);
  });
  it("D-189: the upgrade hint only for an integer version above the newest; shape errors keep the old advice", async () => {
    const OLD = "check the export; re-export from the source";
    for (const v of ["2", 2.5, 0, -1, null, true]) {
      writeFileSync(join(cwd, "s.json"), JSON.stringify({ ...snap(metric), miravizSnapshot: v }));
      const d = await rejects(parseFile("s.json", fileOpts()));
      expect([v, d.pointer, d.suggestion]).toEqual([v, "/miravizSnapshot", OLD]);
    }
    // version 2 on non-profile data is a content error, not a newer version
    writeFileSync(join(cwd, "s.json"), JSON.stringify({ ...snap(metric), miravizSnapshot: 2 }));
    expect((await rejects(parseFile("s.json", fileOpts()))).suggestion).toBe(OLD);
    writeFileSync(join(cwd, "s.json"), JSON.stringify({ ...snap(metric), miravizSnapshot: 99 }));
    expect((await rejects(parseFile("s.json", fileOpts()))).suggestion).toBe(
      SNAPSHOT_VERSION_SUGGESTION,
    );
  });
  it("parseFile maps a bad snapshot to E_PARSE with the path, and enforces maxBytes", async () => {
    writeFileSync(join(cwd, "bad.json"), '{"miravizSnapshot":1,"data":{}}');
    const d = await rejects(parseFile("bad.json", fileOpts()));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain('"bad.json" is not valid miraviz-snapshot');
    expect(d.suggestion).toBe("check the export; re-export from the source");
    writeFileSync(join(cwd, "ok.json"), canonicalJson(snap(metric)));
    expect((await rejects(parseFile("ok.json", { ...fileOpts(), maxBytes: 10 }))).code).toBe(
      "E_FILE_TOO_LARGE",
    );
  });
});
