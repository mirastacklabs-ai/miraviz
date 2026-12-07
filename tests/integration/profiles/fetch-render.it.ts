// PR5 / M4: fetch -> render against containerised Pyroscope and the Go pprof-app (the `profiles` compose profile).
import { readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
const snap = (spec: string, id: string): Snap =>
  JSON.parse(readFileSync(join(cwd, ".miraviz/snapshots", spec, `${id}.json`), "utf8")) as Snap;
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
    expect(s.miravizSnapshot).toBe(1);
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
  it("heap and a short cpu capture hold real Go function names", () => {
    const f = cli(cwd, ["fetch", "app.miraviz.json"]);
    expect(f.code, f.out + f.err).toBe(0);
    const heap = snap("app", "heap");
    const cpu = snap("app", "cpu");
    expect(heap.data.unit).toBe("bytes");
    expect(heap.data.samples.length).toBeGreaterThan(0);
    expect(cpu.data.unit).toBe("cpu-ns");
    const cpuFrames = new Set(cpu.data.samples.flatMap((x) => x.stack));
    expect(cpuFrames.has("main.fib")).toBe(true);
    expect(cpuFrames.has("main.work")).toBe(true);
    const heapFrames = [...new Set(heap.data.samples.flatMap((x) => x.stack))];
    expect(heapFrames.some((n) => /^(runtime|main|net\/http)\./.test(n))).toBe(true);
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

  it("render from the snapshots (sources file removed) shows the Go frames in HTML and SVG", () => {
    const out = join(cwd, "out-app");
    renderOffline("app.miraviz.json", out);
    const html = readFileSync(join(out, "app.html"), "utf8");
    const cpu = flameOf(html, "cpu");
    expect(cpu.totals.value).toBeGreaterThan(0);
    expect(cpu.names).toContain("main.fib");
    const heap = flameOf(html, "heap");
    expect(heap.unit).toBe("bytes");
    expect(heap.totals.value).toBeGreaterThan(0);
    const svg = readFileSync(join(out, "app.svg"), "utf8");
    expect(svg).toContain("main.fib");
    expect(html + svg).not.toContain(SECRET);
  });
});
