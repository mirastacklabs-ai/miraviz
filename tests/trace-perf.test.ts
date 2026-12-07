// TR5 / M5: a deterministic 1000-span trace renders to HTML in well under 1 s and the page stays under 2 MB.
// The fixture is generated in code from a fixed LCG (no randomness, no clock), as a Jaeger JSON document.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../packages/cli/src/index.js";

const N = 1000;
const TRACE_ID = "0123456789abcdef0123456789abcdef";
const SERVICES = ["svc-00", "svc-01", "svc-02", "svc-03", "svc-04", "svc-05"];
const BASE_US = 1_700_000_000_000_000;
const ROOT_US = 900_000;
// Wall-clock bound for parse + profile + transform + render + write of the whole CLI path (measured about 0.2 s in the
// dev container). 1 s is the plan's M5 bound; it leaves slack for a slow CI runner and still catches a quadratic regression.
// One untimed warm-up render comes first, so module loading and JIT are not counted.
const BOUND_MS = 1000;
const MAX_BYTES = 2 * 1024 * 1024;

function fixture(): string {
  let seed = 20260101;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const spans: Array<{ id: string; start: number; dur: number; depth: number; kids: number }> = [];
  const out: unknown[] = [];
  for (let k = 0; k < N; k++) {
    let parent = -1;
    let start = BASE_US;
    let dur = ROOT_US;
    let depth = 0;
    if (k > 0) {
      do parent = Math.floor(rnd() * k);
      while ((spans[parent]?.depth ?? 0) >= 6 || (spans[parent]?.kids ?? 0) >= 12);
      const p = spans[parent]!;
      dur = Math.max(10, Math.floor(p.dur * (0.1 + rnd() * 0.5)));
      start = p.start + Math.floor(rnd() * (p.dur - dur));
      depth = p.depth + 1;
      p.kids++;
    }
    const id = (k + 1).toString(16).padStart(16, "0");
    spans.push({ id, start, dur, depth, kids: 0 });
    out.push({
      traceID: TRACE_ID,
      spanID: id,
      operationName: k === 0 ? "GET /checkout" : `op-${k % 17}`,
      references:
        parent < 0 ? [] : [{ refType: "CHILD_OF", traceID: TRACE_ID, spanID: spans[parent]!.id }],
      startTime: start,
      duration: dur,
      tags: k % 50 === 7 ? [{ key: "error", type: "bool", value: true }] : [],
      logs: [],
      processID: `p${k === 0 ? 0 : 1 + Math.floor(rnd() * 5)}`,
    });
  }
  const processes: Record<string, unknown> = {};
  SERVICES.forEach((s, i) => (processes[`p${i}`] = { serviceName: s, tags: [] }));
  return JSON.stringify({ data: [{ traceID: TRACE_ID, spans: out, processes }] });
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "miraviz-tr5-"));
  writeFileSync(join(dir, "trace-1k.json"), fixture());
  writeFileSync(
    join(dir, "s.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: "1k-span trace",
      ask: "where does the checkout spend its time?",
      data: { t: { file: "trace-1k.json" } },
      panels: [
        {
          id: "p",
          title: "Waterfall",
          rationale: "r",
          data: "t",
          intent: "trace-waterfall",
          chart: "waterfall",
        },
      ],
    }),
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: string[]) {
  let out = "";
  const code = await run(args, { out: (s) => (out += s), err: () => undefined }, { cwd: dir });
  return { code, out };
}

function pageOf(out: string): string {
  const o = (JSON.parse(out) as { outputs: Array<{ format: string; file: string; bytes: number }> })
    .outputs;
  const page = o.find((x) => x.format === "html");
  if (page === undefined) throw new Error(`no html output: ${out}`);
  return readFileSync(resolve(dir, page.file), "utf8");
}

describe("M5 perf: 1k-span trace", () => {
  it("renders HTML in < 1 s and the page is < 2 MB", async () => {
    const warm = await cli(["render", "s.miraviz.json", "--html", "--out", "warm", "--json"]);
    expect(warm.code, warm.out).toBe(0);
    const t0 = performance.now();
    const r = await cli(["render", "s.miraviz.json", "--html", "--out", "out", "--json"]);
    const ms = performance.now() - t0;
    expect(r.code, r.out).toBe(0);
    const html = pageOf(r.out);
    expect(Buffer.byteLength(html)).toBeLessThan(MAX_BYTES);
    // not an empty chart: the root span and the span count reach the page
    expect(html).toContain("GET /checkout");
    const m = /<script type="application\/json" id="miraviz-data">([\s\S]*?)<\/script>/.exec(html);
    expect(m).not.toBeNull();
    const page = JSON.parse(m![1]!) as { panels: Record<string, { widget: { spans: unknown[] } }> };
    expect(page.panels["p"]?.widget.spans).toHaveLength(N);
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it("is byte-identical on a second render (determinism)", async () => {
    const a = await cli(["render", "s.miraviz.json", "--html", "--out", "o1", "--json"]);
    const b = await cli(["render", "s.miraviz.json", "--html", "--out", "o2", "--json"]);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(pageOf(a.out) === pageOf(b.out)).toBe(true);
  });
});
