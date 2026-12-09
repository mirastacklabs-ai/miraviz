// PR5 / M4: fetch -> render against containerised Pyroscope and the Go pprof-app (the `profiles` compose profile).
import { readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILE_LIMITS, deserializeDataset, protoReader } from "../../../packages/core/src/index.js";
import type { ProfileData } from "../../../packages/core/src/index.js";
import { pprofAdapter } from "../../../packages/adapters/src/index.js";
import { parseSnapshotBytes } from "../../../packages/snapshot/src/index.js";
import { buildFlameTree } from "../../../packages/render-flame/src/index.js";
import {
  FULL,
  PROFILE_COUNT,
  PYRO_QUERY,
  SECRET,
  appSpec,
  cleanup,
  cli,
  enabled,
  endpoints,
  fetchComplete,
  flameOf,
  put,
  pyroSpec,
  seededStacks,
  seededTotal,
  settleGoHeap,
  sourcesFile,
  stacksOf,
  tempDir,
} from "./support.js";

interface Snap {
  miravizSnapshot: number;
  provenance: { source: string; connector: string; format: string };
  data: { kind: string; unit: string; samples: Array<{ stack: string[]; value: number }> };
}
let cwd: string;
const snapPath = (spec: string, id: string): string =>
  join(cwd, ".miraviz/snapshots", spec, `${id}.json`);
/** Reads a snapshot as the product does (validated, version 2 profiles expanded). */
const snap = (spec: string, id: string): Snap => {
  const f = parseSnapshotBytes(readFileSync(snapPath(spec, id)));
  const d = deserializeDataset(f.data) as ProfileData;
  return {
    miravizSnapshot: f.miravizSnapshot,
    provenance: f.provenance,
    data: { kind: d.kind, unit: d.unit, samples: d.samples },
  } as unknown as Snap;
};
const sum = (s: Snap): number => s.data.samples.reduce((a, x) => a + x.value, 0);

beforeAll(async () => {
  if (!enabled) return;
  cwd = tempDir("profiles");
  put(cwd, ".gitignore", ".miraviz/\n");
  put(cwd, "miraviz.sources.json", sourcesFile());
  put(cwd, "pyro.miraviz.json", pyroSpec());
  put(cwd, "app.miraviz.json", appSpec());
  put(
    cwd,
    "empty.miraviz.json",
    pyroSpec(FULL, `${PYRO_QUERY.split("{")[0]}{service_name="no-such-app"}`),
  );
  await fetchComplete(cwd, "pyro.miraviz.json", seededTotal(PROFILE_COUNT), () =>
    sum(snap("pyro", "cpu")),
  );
}, 120_000);
afterAll(() => {
  if (enabled) cleanup(cwd);
});

const d = describe.skipIf(!enabled);

/** Renders with the sources file moved away: render must work from the snapshots alone (D-06). */
function renderOffline(spec: string, out: string): void {
  renameSync(join(cwd, "miraviz.sources.json"), join(cwd, "sources.off"));
  try {
    const r = cli(cwd, ["render", spec, "--html", "--svg", "--out", out]);
    expect(r.code, r.out + r.err).toBe(0);
  } finally {
    renameSync(join(cwd, "sources.off"), join(cwd, "miraviz.sources.json"));
  }
}

d("Pyroscope fetch -> render (needs scripts/it.sh test profiles)", () => {
  it("the snapshot holds exactly the seeded stacks merged over every profile", () => {
    const s = snap("pyro", "cpu");
    expect(s.miravizSnapshot).toBe(2);
    expect(s.provenance).toMatchObject({ source: "pyro", connector: "pyroscope", format: "pprof" });
    expect(s.data.kind).toBe("profile");
    expect(s.data.unit).toBe("cpu-ns");
    const merged: Record<string, number> = {};
    for (const x of s.data.samples) {
      const k = x.stack.join(";");
      merged[k] = (merged[k] ?? 0) + x.value;
    }
    expect(merged).toEqual(seededStacks(PROFILE_COUNT));
    expect(sum(s)).toBe(seededTotal(PROFILE_COUNT));
  });

  it("D-184: the file stores each name and stack once and holds no secret or endpoint", () => {
    const text = readFileSync(snapPath("pyro", "cpu"), "utf8");
    const raw = JSON.parse(text) as { data: { names: string[]; stacks: number[][] } };
    expect(new Set(raw.data.names).size).toBe(raw.data.names.length);
    expect(new Set(raw.data.stacks.map((x) => x.join(","))).size).toBe(raw.data.stacks.length);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(endpoints()["pyroscope"] as string);
  });

  it("render needs no network: HTML and SVG carry the seeded frames and totals", () => {
    const out = join(cwd, "out-pyro");
    renderOffline("pyro.miraviz.json", out);
    expect(readdirSync(out).sort()).toEqual(["pyro.html", "pyro.svg"]);
    const html = readFileSync(join(out, "pyro.html"), "utf8");
    const flame = flameOf(html, "flame");
    expect(flame.unit).toBe("cpu-ns");
    expect(flame.totals.value).toBe(seededTotal(PROFILE_COUNT));
    expect(stacksOf(flame)).toEqual(seededStacks(PROFILE_COUNT));
    const svg = readFileSync(join(out, "pyro.svg"), "utf8");
    for (const name of ["main.main", "main.handleRequest", "main.fib", "crypto/sha256.block"])
      expect(svg).toContain(name);
    for (const f of [html, svg]) {
      expect(f).not.toContain(SECRET);
      expect(f).not.toContain(endpoints()["pyroscope"] as string);
    }
  });

  it("an empty match yields an empty dataset (D-115), and render says so instead of failing", () => {
    const f = cli(cwd, ["fetch", "empty.miraviz.json"]);
    expect(f.code, f.out + f.err).toBe(0);
    const s = snap("empty", "cpu");
    expect(s.data.kind).toBe("profile");
    expect(s.data.samples).toEqual([]);
    expect(s.data.unit).toBe("cpu-ns");
    const out = join(cwd, "out-empty");
    renderOffline("empty.miraviz.json", out);
    const flame = flameOf(readFileSync(join(out, "empty.html"), "utf8"), "flame");
    expect(flame.totals.value).toBe(0);
    expect(flame.unit).toBe("cpu-ns");
  });

  it("sources test reports ok for Pyroscope and the pprof-app", () => {
    for (const s of ["pyro", "app"]) {
      const r = cli(cwd, ["sources", "test", s]);
      expect(r.code, r.out + r.err).toBe(0);
      expect(r.json["ok"]).toBe(true);
      expect(r.out).not.toContain(SECRET);
    }
  });
});

d("pprof-http (Go net/http/pprof) fetch -> render (needs scripts/it.sh test profiles)", () => {
  it("heap and a short cpu capture hold real Go function names", async () => {
    await settleGoHeap();
    const f = cli(cwd, ["fetch", "app.miraviz.json"]);
    expect(f.code, f.out + f.err).toBe(0);
    const heap = snap("app", "heap");
    const cpu = snap("app", "cpu");
    // In-use heap (the default inuse_space) can be empty: the app retains almost nothing and Go samples one allocation
    // per ~512 KB. Its names are checked when present; real memory-profile content is checked on `allocs` (Q01 test).
    expect(heap.data.unit).toBe("bytes");
    expect(cpu.data.unit).toBe("cpu-ns");
    const cpuFrames = new Set(cpu.data.samples.flatMap((x) => x.stack));
    // A 2 s capture holds only ~10-14 ticks of the app's workload: main.fib (~1 ms of each 25 ms cycle) is absent from
    // some captures, while main.work roots every workload tick.
    expect(cpuFrames.has("main.work")).toBe(true);
    const heapFrames = [...new Set(heap.data.samples.flatMap((x) => x.stack))];
    if (heapFrames.length > 0) {
      expect(heapFrames.some((n) => /^(runtime|main|net\/http|compress|bufio)\./.test(n))).toBe(
        true,
      );
    }
    for (const s of [heap, cpu]) {
      const text = JSON.stringify(s);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(endpoints()["pprof-app"] as string);
      expect(s.provenance).toMatchObject({
        source: "app",
        connector: "pprof-http",
        format: "pprof",
      });
    }
  });

  it("real Go allocs and cpu profiles: merged adapter samples keep the totals and the flame graph of every raw sample (Q01)", async () => {
    // allocs (cumulative alloc_space) is Go's memory profile with content even when in-use heap is empty, and the one
    // where Go writes several samples per stack (one per allocation-size bucket).
    await settleGoHeap();
    for (const [path, unit] of [
      ["allocs", "bytes"],
      ["profile?seconds=1", "cpu-ns"],
    ] as const) {
      const r = await fetch(`${endpoints()["pprof-app"] as string}/debug/pprof/${path}`, {
        headers: { authorization: `Bearer ${SECRET}` },
      });
      expect(r.status).toBe(200);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const parsed = await pprofAdapter.parse(
        (async function* () {
          yield bytes;
        })(),
        { limits: FILE_LIMITS, maxBytes: 64 * 1024 * 1024 },
      );
      const merged = parsed.dataset as ProfileData;
      const raw = naivePprof(bytes, unit);
      expect(merged.unit).toBe(unit);
      expect(raw.samples.length).toBeGreaterThan(0);
      expect(merged.samples.length).toBeLessThanOrEqual(raw.samples.length);
      const total = (d: ProfileData) => d.samples.reduce((a, x) => a + x.value, 0);
      expect(total(merged)).toBe(total(raw));
      const perStack = (d: ProfileData) => {
        const m = new Map<string, number>();
        for (const x of d.samples) {
          const k = JSON.stringify(x.stack);
          m.set(k, (m.get(k) ?? 0) + x.value);
        }
        return Object.fromEntries([...m].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
      };
      expect(perStack(merged)).toEqual(perStack(raw));
      expect(buildFlameTree(merged)).toEqual(buildFlameTree(raw));
      console.log(`${path}: ${raw.samples.length} raw samples -> ${merged.samples.length} merged`);
    }
  });

  it("render from the snapshots (sources file removed) shows the Go frames in HTML and SVG", () => {
    const out = join(cwd, "out-app");
    renderOffline("app.miraviz.json", out);
    const html = readFileSync(join(out, "app.html"), "utf8");
    const cpu = flameOf(html, "cpu");
    expect(cpu.totals.value).toBeGreaterThan(0);
    expect(cpu.names).toContain("main.work");
    const heap = flameOf(html, "heap");
    expect(heap.unit).toBe("bytes");
    expect(heap.totals.value).toBeGreaterThanOrEqual(0); // in-use heap may be empty (see above)
    const svg = readFileSync(join(out, "app.svg"), "utf8");
    expect(svg).toContain("main.work");
    expect(html + svg).not.toContain(SECRET);
  });
});

/** Reference pprof decode with no merging (one sample per raw sample), the same naming and sample-type rules as the
 *  adapter: default_sample_type else the last type, line 0 innermost, hex address when unnamed, values > 0 only. */
function naivePprof(input: Uint8Array, unit: ProfileData["unit"]): ProfileData {
  const buf = input[0] === 0x1f && input[1] === 0x8b ? new Uint8Array(gunzipSync(input)) : input;
  const dec = new TextDecoder();
  const strings: string[] = [];
  const types: Array<[number, number]> = [];
  const fns = new Map<bigint, number>();
  const locs = new Map<bigint, { addr: bigint; fids: bigint[] }>();
  const samples: Array<{ locs: bigint[]; vals: bigint[] }> = [];
  let defType = 0;
  const each = (b: Uint8Array, f: (field: number, v: bigint | Uint8Array) => void): void => {
    const r = protoReader(b);
    for (let x = r.next(); x !== null; x = r.next()) f(x.field, x.value);
  };
  const ints = (v: bigint | Uint8Array): bigint[] => {
    if (typeof v === "bigint") return [v];
    const out: bigint[] = [];
    let acc = 0n;
    let sh = 0n;
    for (const byte of v) {
      acc |= BigInt(byte & 0x7f) << sh;
      sh += 7n;
      if ((byte & 0x80) === 0) {
        out.push(acc);
        acc = 0n;
        sh = 0n;
      }
    }
    return out;
  };
  each(buf, (field, v) => {
    if (field === 6 && v instanceof Uint8Array) strings.push(dec.decode(v));
    else if (field === 14 && typeof v === "bigint") defType = Number(v);
    else if (field === 1 && v instanceof Uint8Array) {
      const t: [number, number] = [0, 0];
      each(v, (f, x) => {
        if (typeof x === "bigint" && (f === 1 || f === 2)) t[f - 1] = Number(x);
      });
      types.push(t);
    } else if (field === 5 && v instanceof Uint8Array) {
      let id = 0n;
      let name = 0;
      each(v, (f, x) => {
        if (f === 1 && typeof x === "bigint") id = x;
        if (f === 2 && typeof x === "bigint") name = Number(x);
      });
      fns.set(id, name);
    } else if (field === 4 && v instanceof Uint8Array) {
      let id = 0n;
      let addr = 0n;
      const fids: bigint[] = [];
      each(v, (f, x) => {
        if (f === 1 && typeof x === "bigint") id = x;
        if (f === 3 && typeof x === "bigint") addr = x;
        if (f === 4 && x instanceof Uint8Array) {
          let fid = 0n;
          each(x, (g, y) => {
            if (g === 1 && typeof y === "bigint") fid = y;
          });
          fids.push(fid);
        }
      });
      locs.set(id, { addr, fids });
    } else if (field === 2 && v instanceof Uint8Array) {
      const sm = { locs: [] as bigint[], vals: [] as bigint[] };
      each(v, (f, x) => {
        if (f === 1) sm.locs.push(...ints(x));
        if (f === 2) sm.vals.push(...ints(x));
      });
      samples.push(sm);
    }
  });
  let idx = types.length - 1;
  const hit = types.findIndex((t) => t[0] === defType);
  if (defType !== 0 && hit >= 0) idx = hit;
  const out: ProfileData = {
    kind: "profile",
    unit,
    samples: [],
    truncation: { truncated: false, hits: [] },
  };
  for (const sm of samples) {
    const value = Number(sm.vals[idx] ?? 0n);
    if (value <= 0 || sm.locs.length === 0) continue;
    const stack: string[] = [];
    for (let i = sm.locs.length - 1; i >= 0; i--) {
      const loc = locs.get(sm.locs[i] as bigint);
      if (!loc) throw new Error("unknown location");
      const hex = `0x${loc.addr.toString(16)}`;
      for (let j = loc.fids.length - 1; j >= 0; j--) {
        const n = fns.get(loc.fids[j] as bigint);
        const name = n === undefined ? "" : (strings[n] ?? "");
        stack.push(name !== "" ? name : hex);
      }
      if (loc.fids.length === 0) stack.push(hex);
    }
    out.samples.push({ stack, value });
  }
  return out;
}
