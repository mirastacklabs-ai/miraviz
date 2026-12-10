/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalJson } from "@miraviz/core";
import type { Dataset, SerializedDataset, SnapshotFile } from "@miraviz/core";
import {
  deserializeDataset,
  parseSnapshotBytes,
  readSnapshot,
  serializeDataset,
  snapshotFormatOf,
  snapshotPath,
  writeSnapshot,
} from "../src/index.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p8-snap-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const NONE = { truncated: false, hits: [] };
const prov = {
  type: "source" as const,
  source: "prom",
  connector: "prometheus" as const,
  query: { expr: "up" },
  range: { from: "now-1h", to: "now", fromMs: 1000, toMs: 4600000, stepMs: 15000 },
  fetchedAt: "2026-12-06T00:00:00.000Z",
  format: "prometheus-matrix" as const,
};
const PROV_OF: Record<string, object> = {
  metric: {},
  log: { connector: "loki", format: "loki-streams", query: { expr: '{a="b"}' } },
  trace: {
    connector: "tempo",
    format: "otlp-traces",
    query: { traceId: "0af7651916cd43dd8448eb211c80319c" },
  },
  profile: { connector: "pyroscope", format: "pprof", query: { query: "x" } },
};
const wrap = (data: unknown): SnapshotFile =>
  ({
    miravizSnapshot: snapshotFormatOf(data as SerializedDataset),
    miravizVersion: "0.0.0",
    spec: { file: "a/x.miraviz.json", dataId: "latency" },
    provenance: { ...prov, ...PROV_OF[(data as { kind: string }).kind] },
    data,
  }) as SnapshotFile;

const trace: Dataset = {
  kind: "trace",
  spans: [
    {
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      name: "GET /",
      service: "web",
      startNs: 1700000000123456789n,
      endNs: 1700000000223456789n,
      status: "ok",
      attrs: { "http.status": 200, ok: true, route: "/" },
    },
  ],
  truncation: NONE,
};
const metric: Dataset = {
  kind: "metric",
  series: [
    {
      labels: { job: "api" },
      points: [
        [1000, 1],
        [2000, null],
      ],
    },
  ],
  meta: { type: "gauge", unit: "seconds", step: 1000 },
  truncation: NONE,
};
const log: Dataset = {
  kind: "log",
  entries: [{ ts: 5, level: "info", labels: { app: "x" }, message: "hi" }],
  truncation: { truncated: true, hits: [{ limit: "maxLogLines", max: 1 }] },
};
const profile: Dataset = {
  kind: "profile",
  samples: [{ stack: ["main", "f"], value: 3 }],
  unit: "cpu-ns",
  truncation: NONE,
};

const bytes = (s: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(s));
async function code(
  p: Promise<unknown> | (() => unknown),
): Promise<{ code: string; message: string }> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    const d = (e as { diagnostics?: Array<{ code: string; message: string }> }).diagnostics?.[0];
    if (d) return d;
    throw e;
  }
  throw new Error("expected a rejection");
}

describe("snapshotPath", () => {
  it("strips only a trailing .miraviz.json", () => {
    expect(snapshotPath(cwd, "a/x.miraviz.json", "latency")).toBe(
      join(cwd, ".miraviz/snapshots/a/x/latency.json"),
    );
    expect(snapshotPath(cwd, "a/x.json", "latency")).toBe(
      join(cwd, ".miraviz/snapshots/a/x.json/latency.json"),
    );
    expect(snapshotPath(cwd, "b/x.miraviz.json", "latency")).not.toBe(
      snapshotPath(cwd, "a/x.miraviz.json", "latency"),
    );
    expect(snapshotPath(cwd, "x.miraviz.json.bak", "a")).toBe(
      join(cwd, ".miraviz/snapshots/x.miraviz.json.bak/a.json"),
    );
  });
  it("accepts absolute specs under cwd and rejects outside, bad ids", async () => {
    expect(snapshotPath(cwd, join(cwd, "s.miraviz.json"), "d")).toBe(
      join(cwd, ".miraviz/snapshots/s/d.json"),
    );
    expect((await code(() => snapshotPath(cwd, "../s.json", "d"))).code).toBe("E_PATH");
    expect((await code(() => snapshotPath(cwd, "/etc/s.json", "d"))).code).toBe("E_PATH");
    expect((await code(() => snapshotPath(cwd, "s.json", "../d"))).code).toBe("E_PATH");
  });
});

describe("serialize / deserialize", () => {
  it("round-trips every kind; span ns become decimal strings", () => {
    for (const d of [metric, log, profile, trace]) {
      expect(deserializeDataset(serializeDataset(d))).toEqual(d);
    }
    const s = serializeDataset(trace);
    expect(s.kind === "trace" && s.spans[0]?.startNs).toBe("1700000000123456789");
    expect(() => canonicalJson(s)).not.toThrow();
  });
  it("D-189: a trace with spansWithoutTimestamp round-trips; max 0 is rejected", async () => {
    const t: Dataset = {
      ...(trace as Extract<Dataset, { kind: "trace" }>),
      truncation: { truncated: true, hits: [{ limit: "spansWithoutTimestamp", max: 4 }] },
    };
    expect(deserializeDataset(serializeDataset(t))).toEqual(t);
    expect(() => parseSnapshotBytes(bytes(wrap(serializeDataset(t))))).not.toThrow();
    const z = JSON.parse(JSON.stringify(wrap(serializeDataset(t))));
    z["data"].truncation.hits[0].max = 0;
    const d = await code(() => parseSnapshotBytes(bytes(z)));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain("/data/truncation/hits/0/max");
  });
  it("deserialize rejects a non-decimal ns string", async () => {
    const bad = serializeDataset(trace);
    if (bad.kind === "trace") (bad.spans[0] as { startNs: string }).startNs = "1e9";
    expect((await code(() => deserializeDataset(bad))).code).toBe("E_PARSE");
  });
});

describe("structural validation (E_PARSE)", () => {
  const ok = wrap(serializeDataset(metric));
  const mut = (f: (s: Record<string, any>) => void): Uint8Array => {
    const s = JSON.parse(JSON.stringify(ok));
    f(s);
    return bytes(s);
  };

  it("accepts each kind", () => {
    for (const d of [metric, log, profile, trace]) {
      expect(parseSnapshotBytes(bytes(wrap(serializeDataset(d)))).data.kind).toBe(d.kind);
    }
  });
  it.each<[string, (s: Record<string, any>) => void, string]>([
    ["version != 1", (s) => (s["miravizSnapshot"] = 2), "/miravizSnapshot"],
    ["missing key", (s) => delete s["spec"], ""],
    ["unknown top key", (s) => (s["extra"] = 1), ""],
    ["spec.dataId not an id", (s) => (s["spec"].dataId = "Bad Id"), "/spec/dataId"],
    ["provenance.type", (s) => (s["provenance"].type = "file"), "/provenance/type"],
    ["connector enum", (s) => (s["provenance"].connector = "mysql"), "/provenance/connector"],
    ["format enum", (s) => (s["provenance"].format = "xml"), "/provenance/format"],
    ["fetchedAt shape", (s) => (s["provenance"].fetchedAt = "yesterday"), "/provenance/fetchedAt"],
    ["range not number", (s) => (s["provenance"].range.fromMs = "1"), "/provenance/range/fromMs"],
    ["kind enum", (s) => (s["data"].kind = "other"), "/data/kind"],
    ["profile-diff is not a snapshot kind", (s) => (s["data"].kind = "profile-diff"), "/data/kind"],
    ["meta.type enum", (s) => (s["data"].meta.type = "x"), "/data/meta/type"],
    ["label value type", (s) => (s["data"].series[0].labels.job = 1), "/data/series/0/labels/job"],
    ["point shape", (s) => (s["data"].series[0].points[0] = [1]), "/data/series/0/points/0"],
    [
      "point ts not int",
      (s) => (s["data"].series[0].points[0][0] = 1.5),
      "/data/series/0/points/0/0",
    ],
    ["truncated vs hits", (s) => (s["data"].truncation.truncated = true), "/data/truncation"],
    [
      "limit enum",
      (s) => (s["data"].truncation = { truncated: true, hits: [{ limit: "x", max: 1 }] }),
      "/data/truncation/hits/0/limit",
    ],
    ["unknown data key", (s) => (s["data"].zzz = 1), "/data"],
  ])("rejects: %s", async (_n, f, pointer) => {
    const d = await code(() => parseSnapshotBytes(mut(f)));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain(pointer === "" ? "(root)" : pointer);
  });
  it("rejects bad log, trace and profile fields", async () => {
    const lg = (f: (d: any) => void) => {
      const s = JSON.parse(JSON.stringify(wrap(serializeDataset(log))));
      f(s["data"]);
      return bytes(s);
    };
    expect((await code(() => parseSnapshotBytes(lg((d) => (d.entries[0].ts = "5"))))).code).toBe(
      "E_PARSE",
    );
    expect((await code(() => parseSnapshotBytes(lg((d) => (d.entries[0].message = 5))))).code).toBe(
      "E_PARSE",
    );
    const tr = (f: (d: any) => void) => {
      const s = JSON.parse(JSON.stringify(wrap(serializeDataset(trace))));
      f(s["data"].spans[0]);
      return bytes(s);
    };
    expect((await code(() => parseSnapshotBytes(tr((s) => (s.startNs = 5))))).code).toBe("E_PARSE");
    expect((await code(() => parseSnapshotBytes(tr((s) => (s.endNs = "-1"))))).code).toBe(
      "E_PARSE",
    );
    expect((await code(() => parseSnapshotBytes(tr((s) => (s.traceId = "XYZ"))))).code).toBe(
      "E_PARSE",
    );
    expect((await code(() => parseSnapshotBytes(tr((s) => (s.status = "bad"))))).code).toBe(
      "E_PARSE",
    );
    expect((await code(() => parseSnapshotBytes(tr((s) => (s.attrs.x = [1]))))).code).toBe(
      "E_PARSE",
    );
    const pr = (f: (d: any) => void) => {
      const s = JSON.parse(JSON.stringify(wrap(serializeDataset(profile))));
      f(s["data"]);
      return bytes(s);
    };
    expect((await code(() => parseSnapshotBytes(pr((d) => (d.unit = "ms"))))).code).toBe("E_PARSE");
    expect((await code(() => parseSnapshotBytes(pr((d) => (d.samples[0].stack = "a"))))).code).toBe(
      "E_PARSE",
    );
  });
  it.each<[string, (s: Record<string, any>) => void, string]>([
    ["query shape", (s) => (s["provenance"].query = { expr: 5 }), "/provenance/query/expr"],
    ["query unknown field", (s) => (s["provenance"].query.zzz = 1), "/provenance/query/zzz"],
    [
      "query > 64 KiB",
      (s) => {
        s["provenance"].connector = "elasticsearch";
        s["provenance"].query = { index: "i", query: { q: "x".repeat(70000) } };
      },
      "/provenance/query",
    ],
    ["fromMs not int", (s) => (s["provenance"].range.fromMs = 1.5), "/provenance/range/fromMs"],
    ["fromMs >= toMs", (s) => (s["provenance"].range.toMs = 1000), "/provenance/range"],
    ["stepMs 0", (s) => (s["provenance"].range.stepMs = 0), "/provenance/range/stepMs"],
    [
      "point ts out of range",
      (s) => (s["data"].series[0].points[0][0] = 9e15),
      "/data/series/0/points/0/0",
    ],
    [
      "connector vs kind",
      (s) => {
        s["provenance"].connector = "pyroscope";
        s["provenance"].query = { query: "x" };
      },
      "/provenance/connector",
    ],
    ["format vs kind", (s) => (s["provenance"].format = "pprof"), "/provenance/format"],
    [
      "format miraviz-snapshot",
      (s) => (s["provenance"].format = "miraviz-snapshot"),
      "/provenance/format",
    ],
  ])("rejects (review): %s", async (_n, f, pointer) => {
    const d = await code(() => parseSnapshotBytes(mut(f)));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain(pointer);
  });
  it("rebuilds the query with null prototypes", () => {
    const text = JSON.stringify(wrap(serializeDataset(metric))).replace(
      '"query":{"expr":"up"}',
      '"query":{"expr":"up"}',
    );
    const s = parseSnapshotBytes(new TextEncoder().encode(text));
    expect(Object.getPrototypeOf(s.provenance.query)).toBeNull();
  });
  it("rejects bad JSON, duplicate keys and invalid UTF-8", async () => {
    expect((await code(() => parseSnapshotBytes(new TextEncoder().encode("{")))).message).toMatch(
      /at 1:/,
    );
    expect(
      (await code(() => parseSnapshotBytes(new TextEncoder().encode('{"a":1,"a":2}')))).message,
    ).toContain('duplicate key "a"');
    expect((await code(() => parseSnapshotBytes(new Uint8Array([0xff, 0xfe])))).code).toBe(
      "E_PARSE",
    );
  });
  it("builds label and attr records with a null prototype (a __proto__ label is data)", () => {
    const text = JSON.stringify(wrap(serializeDataset(metric))).replace(
      '"labels":{"job":"api"}',
      '"labels":{"__proto__":"x","job":"api"}',
    );
    const s = parseSnapshotBytes(new TextEncoder().encode(text));
    const labels = (s.data as { series: Array<{ labels: Record<string, string> }> }).series[0]!
      .labels;
    expect(Object.getPrototypeOf(labels)).toBeNull();
    expect(Object.keys(labels)).toEqual(["__proto__", "job"]);
    expect(({} as Record<string, unknown>)["job"]).toBeUndefined();
  });
});

describe("readSnapshot / writeSnapshot", () => {
  const target = (): string => snapshotPath(cwd, "a/x.miraviz.json", "latency");

  it("writes canonical JSON atomically (mkdir -p, no temp left) and reads it back", async () => {
    const file = wrap(serializeDataset(trace));
    await writeSnapshot(target(), file, cwd);
    expect(readFileSync(target(), "utf8")).toBe(canonicalJson(file));
    expect(readdirSync(join(target(), ".."))).toEqual(["latency.json"]);
    const back = await readSnapshot(target(), cwd);
    expect(deserializeDataset(back.data)).toEqual(trace);
    expect(back.provenance).toEqual(file.provenance);
  });
  it("is byte-deterministic and overwrites", async () => {
    await writeSnapshot(target(), wrap(serializeDataset(metric)), cwd);
    const a = readFileSync(target());
    await writeSnapshot(target(), wrap(serializeDataset(log)), cwd);
    await writeSnapshot(target(), wrap(serializeDataset(metric)), cwd);
    expect(Buffer.compare(a, readFileSync(target()))).toBe(0);
  });
  it("a failed write leaves the old file and no temp file", async () => {
    await writeSnapshot(target(), wrap(serializeDataset(metric)), cwd);
    const before = readFileSync(target());
    const bad = wrap({
      kind: "metric",
      series: [],
      meta: { type: "gauge" },
      truncation: NONE,
      x: 1n,
    });
    expect((await code(writeSnapshot(target(), bad, cwd))).code).toBe("E_INTERNAL");
    expect(Buffer.compare(before, readFileSync(target()))).toBe(0);
    expect(readdirSync(join(target(), ".."))).toEqual(["latency.json"]);
  });
  it("rejects a symlinked .miraviz that leaves cwd (E_PATH), writing nothing", async () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-p8-out-"));
    try {
      symlinkSync(outside, join(cwd, ".miraviz"));
      expect((await code(writeSnapshot(target(), wrap(serializeDataset(metric)), cwd))).code).toBe(
        "E_PATH",
      );
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("rejects a dangling symlink and a path outside any .miraviz/snapshots", async () => {
    symlinkSync(join(cwd, "nowhere"), join(cwd, ".miraviz"));
    expect((await code(writeSnapshot(target(), wrap(serializeDataset(metric)), cwd))).code).toBe(
      "E_PATH",
    );
    expect(
      (await code(writeSnapshot(join(tmpdir(), "x.json"), wrap(serializeDataset(metric)), cwd)))
        .code,
    ).toBe("E_PATH");
  });
  it("accepts a symlink that stays inside cwd", async () => {
    mkdirSync(join(cwd, "real"));
    symlinkSync(join(cwd, "real"), join(cwd, ".miraviz"));
    await writeSnapshot(target(), wrap(serializeDataset(metric)), cwd);
    expect(existsSync(join(cwd, "real/snapshots/a/x/latency.json"))).toBe(true);
  });
  it("writes files with mode 0600 and no temp left", async () => {
    await writeSnapshot(target(), wrap(serializeDataset(metric)), cwd);
    expect(statSync(target()).mode & 0o777).toBe(0o600);
  });
  it("writes under cwd, not under the first .miraviz/snapshots pair", async () => {
    await writeSnapshot("a/b.json", wrap(serializeDataset(metric)), cwd);
    expect(existsSync(join(cwd, "a/b.json"))).toBe(true);
  });
  it("maps fs failures to E_PATH with a relative path", async () => {
    mkdirSync(join(cwd, "dir"));
    const d = await code(writeSnapshot("dir", wrap(serializeDataset(metric)), cwd));
    expect(d.code).toBe("E_PATH");
    expect(d.message).not.toContain(cwd);
    writeFileSync(join(cwd, "file"), "x");
    const e = await code(writeSnapshot("file/sub.json", wrap(serializeDataset(metric)), cwd));
    expect(e.code).toBe("E_PATH");
    expect(e.message).not.toContain(cwd);
    expect(readdirSync(cwd).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
  it("readSnapshot rejects a symlinked .miraviz pointing outside cwd (E_PATH)", async () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-p8-out-"));
    try {
      await writeSnapshot(join(outside, "s.json"), wrap(serializeDataset(metric)), outside);
      symlinkSync(outside, join(cwd, ".miraviz"));
      const d = await code(readSnapshot(".miraviz/s.json", cwd));
      expect(d.code).toBe("E_PATH");
      expect(d.message).not.toContain(outside);
      expect((await code(readSnapshot(join(outside, "s.json"), cwd))).code).toBe("E_PATH");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("readSnapshot: a symlink loop is E_PATH; a FIFO is not read", async () => {
    symlinkSync(join(cwd, "loop"), join(cwd, "loop"));
    expect((await code(readSnapshot("loop", cwd))).code).toBe("E_PATH");
    execFileSync("mkfifo", [join(cwd, "fifo")]);
    expect((await code(readSnapshot("fifo", cwd))).code).toBe("E_FILE_NOT_FOUND");
  });
  it("shows cwd-relative paths and the limit derived from MAX_FILE_BYTES", async () => {
    const big = join(cwd, "big.json");
    writeFileSync(big, "");
    truncateSync(big, 500 * 1048576 + 1);
    const d = await code(readSnapshot("big.json", cwd));
    expect(d.message).toContain('"big.json"');
    expect(d.message).toContain("limit is 500 MiB");
    const bad = join(cwd, "bad.json");
    writeFileSync(bad, "{");
    expect((await code(readSnapshot(bad, cwd))).message).toContain('"bad.json"');
  });
  it("D-189: readSnapshot gives the upgrade hint only for a newer integer version", async () => {
    const sug = async (v: unknown): Promise<string | undefined> => {
      const f = join(cwd, "v.json");
      writeFileSync(f, JSON.stringify({ ...wrap(serializeDataset(metric)), miravizSnapshot: v }));
      return (await readSnapshot(f, cwd).catch((e: unknown) => e)) instanceof Error
        ? (
            (await readSnapshot(f, cwd).catch((e: unknown) => e)) as {
              diagnostics: Array<{ suggestion?: string }>;
            }
          ).diagnostics[0]?.suggestion
        : undefined;
    };
    expect(await sug("2")).toBe("check the export; re-export from the source");
    expect(await sug(1.5)).toBe("check the export; re-export from the source");
    expect(await sug(3)).toBe("upgrade miraviz, or re-fetch the snapshot with this version");
  });
  it("D-189: a newer version with new top-level keys still gets the upgrade hint", async () => {
    const f = join(cwd, "n.json");
    writeFileSync(
      f,
      JSON.stringify({ ...wrap(serializeDataset(metric)), miravizSnapshot: 3, futureKey: 1 }),
    );
    const e = (await readSnapshot(f, cwd).catch((x: unknown) => x)) as {
      diagnostics: Array<{ suggestion?: string; pointer: string }>;
    };
    expect(e.diagnostics[0]?.pointer).toBe("/miravizSnapshot");
    expect(e.diagnostics[0]?.suggestion).toBe(
      "upgrade miraviz, or re-fetch the snapshot with this version",
    );
    // other errors unchanged: an unknown key with a good version is still an unknown key
    writeFileSync(f, JSON.stringify({ ...wrap(serializeDataset(metric)), futureKey: 1 }));
    const u = (await readSnapshot(f, cwd).catch((x: unknown) => x)) as {
      diagnostics: Array<{ message: string }>;
    };
    expect(u.diagnostics[0]?.message).toContain('unknown key "futureKey"');
  });
  it("read errors: not found, too large, bad parse", async () => {
    expect((await code(readSnapshot(join(cwd, "nope.json"), cwd))).code).toBe("E_FILE_NOT_FOUND");
    const big = join(cwd, "big.json");
    writeFileSync(big, "");
    truncateSync(big, 500 * 1048576 + 1);
    expect((await code(readSnapshot(big, cwd))).code).toBe("E_FILE_TOO_LARGE");
    const bad = join(cwd, "bad.json");
    writeFileSync(bad, '{"miravizSnapshot":2}');
    const d = await code(readSnapshot(bad, cwd));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain("is not valid miraviz-snapshot");
    writeFileSync(bad, "{");
    expect((await code(readSnapshot(bad, cwd))).code).toBe("E_PARSE");
    expect((await code(readSnapshot(cwd, cwd))).code).toBe("E_FILE_NOT_FOUND");
  });
});

describe("loki / victorialogs metric snapshots (D-50, D-86)", () => {
  const snapOf = (connector: string, format: string, data: unknown): Uint8Array =>
    bytes({
      ...wrap(serializeDataset(data as Dataset)),
      provenance: { ...prov, connector, format, query: { expr: 'count_over_time({a="b"}[1m])' } },
    });
  it.each(["loki", "victorialogs"])("%s may hold metric data (prometheus-matrix)", (c) => {
    const f = parseSnapshotBytes(snapOf(c, "prometheus-matrix", metric));
    expect(f.data.kind).toBe("metric");
  });
  it.each(["loki", "victorialogs"])("%s may still hold log data", (c) => {
    const fmt = c === "loki" ? "loki-streams" : "ndjson-logs";
    expect(parseSnapshotBytes(snapOf(c, fmt, log)).data.kind).toBe("log");
  });
  it.each(["loki", "victorialogs"])(
    "%s: trace/profile kinds and format/kind mismatches fail",
    async (c) => {
      expect(
        (await code(() => parseSnapshotBytes(snapOf(c, "otlp-traces", trace)))).message,
      ).toContain("/provenance/connector");
      expect((await code(() => parseSnapshotBytes(snapOf(c, "pprof", profile)))).message).toContain(
        "/provenance/connector",
      );
      expect(
        (await code(() => parseSnapshotBytes(snapOf(c, "loki-streams", metric)))).message,
      ).toContain("/provenance/format");
      expect(
        (await code(() => parseSnapshotBytes(snapOf(c, "prometheus-matrix", log)))).message,
      ).toContain("/provenance/format");
    },
  );
  it("round trip: write then read a loki metric snapshot", async () => {
    const f = parseSnapshotBytes(snapOf("loki", "prometheus-matrix", metric));
    const target = join(cwd, "m.json");
    await writeSnapshot(target, f, cwd);
    expect(deserializeDataset((await readSnapshot(target, cwd)).data)).toEqual(metric);
  });
});

describe("C3b A2-Q09: value checks (E_PARSE)", () => {
  const edit = (d: Dataset, f: (data: any) => void): Uint8Array => {
    const s = JSON.parse(JSON.stringify(wrap(serializeDataset(d))));
    f(s["data"]);
    return bytes(s);
  };
  it.each<[string, Dataset, (data: any) => void, string]>([
    ["hits[].max 0", log, (d) => (d.truncation.hits[0].max = 0), "/data/truncation/hits/0/max"],
    ["hits[].max 1.5", log, (d) => (d.truncation.hits[0].max = 1.5), "/data/truncation/hits/0/max"],
    ["meta.step 0", metric, (d) => (d.meta.step = 0), "/data/meta/step"],
    ["meta.step negative", metric, (d) => (d.meta.step = -5), "/data/meta/step"],
    [
      "span endNs < startNs",
      trace,
      (d) => (d.spans[0].endNs = "1700000000123456788"),
      "/data/spans/0/endNs",
    ],
    ["profile value < 0", profile, (d) => (d.samples[0].value = -1), "/data/samples/0/value"],
  ])("rejects %s", async (_n, ds, f, pointer) => {
    const d = await code(() => parseSnapshotBytes(edit(ds, f)));
    expect(d.code).toBe("E_PARSE");
    expect(d.message).toContain(pointer);
  });
  it("accepts the edges: max 1, endNs = startNs, value 0", () => {
    expect(() =>
      parseSnapshotBytes(edit(log, (d) => (d.truncation.hits[0].max = 1))),
    ).not.toThrow();
    expect(() =>
      parseSnapshotBytes(edit(trace, (d) => (d.spans[0].endNs = d.spans[0].startNs))),
    ).not.toThrow();
    expect(() => parseSnapshotBytes(edit(profile, (d) => (d.samples[0].value = 0)))).not.toThrow();
  });
});
