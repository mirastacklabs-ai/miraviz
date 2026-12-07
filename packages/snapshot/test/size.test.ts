// C3 review Q03 (D-131): writeSnapshot counts the canonical JSON size before building it.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotFile } from "@miraviz/core";

const spy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@miraviz/core", async (orig) => {
  const real = await orig<typeof import("@miraviz/core")>();
  return {
    ...real,
    canonicalJson: (v: unknown) => {
      spy.calls++;
      return real.canonicalJson(v);
    },
  };
});

const { MAX_FILE_BYTES, canonicalJson } = await import("@miraviz/core");
const { canonicalJsonBytes, jsonStringBytes } = await import("../src/size.js");
const { writeSnapshot, snapshotPath } = await import("../src/index.js");

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-c3a-snap-"));
  spy.calls = 0;
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const NONE = { truncated: false, hits: [] };
const wrap = (data: unknown): SnapshotFile =>
  ({
    miravizSnapshot: 1,
    miravizVersion: "0.0.0",
    spec: { file: "a/x.miraviz.json", dataId: "p" },
    provenance: {
      type: "source",
      source: "pyro",
      connector: "pyroscope",
      query: { query: "x" },
      range: { from: "now-1h", to: "now", fromMs: 1000, toMs: 4600000, stepMs: 15000 },
      fetchedAt: "2026-12-06T00:00:00.000Z",
      format: "pprof",
    },
    data,
  }) as SnapshotFile;

describe("canonicalJsonBytes", () => {
  const exact = (v: unknown) => Buffer.byteLength(canonicalJson(v));
  it.each([
    ["plain", { b: 1, a: "x", c: [1, "two", null, true, false] }],
    ["escapes", { s: 'q"\\\b\t\n\f\r\u0001\u001f\u007f' }],
    ["unicode", { s: "é€😀", k: "\ud800", l: "\udc00x", m: "a\ud83d" }],
    ["numbers", { a: -0, b: 1e21, c: 1.5e-7, d: -12.25, e: 0.1 }],
    ["omitted", { a: undefined, b: () => 1, c: [undefined, () => 1], d: 1 }],
    ["only omitted", { a: undefined }],
    ["toJSON", { d: { toJSON: () => ({ z: 1 }) }, u: { toJSON: () => undefined } }],
    ["nested", { x: [[[]], {}, [{}, { "é\n": [1] }]] }],
    ["string", "top"],
  ])("equals the UTF-8 length of canonicalJson (%s)", (_n, v) => {
    expect(canonicalJsonBytes(v, Infinity)).toBe(exact(v));
  });
  it("string escapes match JSON.stringify for every code unit below 0x100 and the surrogates", () => {
    for (let c = 0; c < 0x100; c++) {
      const s = String.fromCharCode(c);
      expect(jsonStringBytes(s)).toBe(Buffer.byteLength(JSON.stringify(s)));
    }
    for (const s of ["\ud800", "\udfff", "😀", "\ud83d", "x\ude00"]) {
      expect(jsonStringBytes(s)).toBe(Buffer.byteLength(JSON.stringify(s)));
    }
  });
  it("throws TypeError like canonicalJson", () => {
    expect(() => canonicalJsonBytes({ a: 1n }, Infinity)).toThrow(TypeError);
    expect(() => canonicalJsonBytes({ a: NaN }, Infinity)).toThrow(TypeError);
    expect(() => canonicalJsonBytes(undefined, Infinity)).toThrow(TypeError);
  });
  it("stops early once past the limit, counting shared values per occurrence", () => {
    const name = "x".repeat(1000);
    const stack = new Array<string>(1000).fill(name);
    const v = { samples: Array.from({ length: 1000 }, () => ({ stack, value: 1 })) };
    const n = canonicalJsonBytes(v, 50_000);
    expect(n).toBeGreaterThan(50_000);
    expect(n).toBeLessThan(60_000);
  });
});

describe("canonicalJsonBytes re-review fixes", () => {
  it("Q05a: a self-returning toJSON ends in a RangeError, as canonicalJson does (no endless loop)", () => {
    const loop = {
      a: {
        toJSON() {
          return this;
        },
      },
    };
    expect(() => canonicalJson(loop)).toThrow(RangeError);
    expect(() => canonicalJsonBytes(loop, Infinity)).toThrow(RangeError);
  });
  it("Q05a: a toJSON chain is followed one step at a time", () => {
    const v = { a: { toJSON: () => ({ toJSON: () => [1, { toJSON: () => undefined }] }) } };
    expect(canonicalJsonBytes(v, Infinity)).toBe(Buffer.byteLength(canonicalJson(v)));
  });
  it("Q05b: omitted members still cost work, so the walk stops past the limit", () => {
    const rec: Record<string, undefined> = {};
    for (let i = 0; i < 1000; i++) rec[`k${i}`] = undefined;
    expect(canonicalJson(rec)).toBe("{}");
    expect(canonicalJsonBytes(rec, Infinity)).toBe(2);
    expect(canonicalJsonBytes(rec, 100)).toBeGreaterThan(100);
  });
  it("Q06: sparse arrays count their holes as null", () => {
    // eslint-disable-next-line no-sparse-arrays
    const v = { a: [, 1, , "x"] };
    expect(canonicalJson(v)).toBe('{"a":[null,1,null,"x"]}');
    expect(canonicalJsonBytes(v, Infinity)).toBe(Buffer.byteLength(canonicalJson(v)));
  });
});

describe("writeSnapshot size pre-check (Q03)", () => {
  it("a budget-sized profile that would serialize to GBs is E_FILE_TOO_LARGE before any string is built", async () => {
    // D-115 allows ~2M kept frames: 20 samples sharing one 100k-frame stack of a 1024-code-point (4 KB) name is
    // ~8 GB of JSON. The count stops at MAX_FILE_BYTES; canonicalJson is never called.
    const name = "😀".repeat(1024);
    const stack = new Array<string>(100_000).fill(name);
    const samples = Array.from({ length: 20 }, (_, i) => ({ stack, value: i + 1 }));
    const file = wrap({ kind: "profile", samples, unit: "cpu-ns", truncation: NONE });
    const target = snapshotPath(cwd, "a/x.miraviz.json", "p");
    const e = await writeSnapshot(target, file, cwd).then(
      () => undefined,
      (x: { diagnostics: Array<{ code: string; message: string }> }) => x.diagnostics[0],
    );
    expect(e?.code).toBe("E_FILE_TOO_LARGE");
    expect(e?.message).toMatch(/is over 500\.0 MiB; the limit is 500 MiB/);
    expect(spy.calls).toBe(0);
    expect(readdirSync(cwd)).toEqual([]); // nothing written, not even the directory
    expect(MAX_FILE_BYTES).toBe(524288000);
  }, 60_000);
  it("an ordinary snapshot is still written as canonical JSON", async () => {
    const file = wrap({
      kind: "profile",
      samples: [{ stack: ["a"], value: 1 }],
      unit: "cpu-ns",
      truncation: NONE,
    });
    const target = snapshotPath(cwd, "a/x.miraviz.json", "p");
    await writeSnapshot(target, file, cwd);
    expect(spy.calls).toBe(1);
  });
});
