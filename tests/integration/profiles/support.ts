// PR5 helpers specific to the `profiles` profile (Pyroscope + the Go pprof-app); the shared harness is ../support.ts.
export * from "../support.js";
import { SECRET, cli, anchorS, endpoints, iso } from "../support.js";
import { PROFILE_APP, PROFILE_COUNT, PROFILE_STACKS } from "../seed/common.mjs";

export { PROFILE_APP, PROFILE_COUNT, PROFILE_STACKS };
/** Every sample is one 100 Hz tick (10 ms) in the seeded cpu profile type. */
export const TICK_NS = 10_000_000;
export const CPU_TYPE = "process_cpu:cpu:nanoseconds:cpu:nanoseconds";
export const PYRO_QUERY = `${CPU_TYPE}{service_name="${PROFILE_APP}"}`;
/** Pyroscope's merged total over `profiles` seeded profiles. */
export const seededTotal = (profiles: number): number =>
  profiles * PROFILE_STACKS.reduce((a, [, v]) => a + v, 0) * TICK_NS;
/** Seeded stacks merged over `profiles` profiles: "a;b;c" -> value. */
export function seededStacks(profiles: number): Record<string, number> {
  return Object.fromEntries(PROFILE_STACKS.map(([f, v]) => [f.join(";"), v * TICK_NS * profiles]));
}
/** Profile k (0 = oldest) covers [until-10 s, until] with until = anchor - (COUNT-1-k) x 60 s. */
export const FULL = { from: anchorS - 1800, to: anchorS + 60 };
/** Exactly the five newest profiles (until = anchor - 0..240 s). */
export const LAST5 = { from: anchorS - 270, to: anchorS + 60 };

export function sourcesFile(): unknown {
  const e = endpoints<{ pyroscope: string; "pprof-app": string }>();
  const auth = { type: "bearer", tokenEnv: "MIRAVIZ_IT_TOKEN" };
  return {
    sources: {
      pyro: { type: "pyroscope", url: e.pyroscope, auth },
      app: { type: "pprof-http", url: e["pprof-app"], auth },
      "dead-pyro": { type: "pyroscope", url: "http://127.0.0.1:1", auth },
    },
  };
}

const panel = (id: string, data: string): Record<string, unknown> => ({
  id,
  title: id,
  intent: "flame",
  data,
  chart: "flamegraph",
  rationale: "Share of samples per call path.",
});

export function pyroSpec(
  range: { from: number; to: number } = FULL,
  query: string = PYRO_QUERY,
): Record<string, unknown> {
  return {
    version: "1",
    title: "Pyroscope CPU",
    ask: "Where does the seeded app spend CPU?",
    time: { from: iso(range.from), to: iso(range.to) },
    data: { cpu: { source: "pyro", query: { query } } },
    panels: [panel("flame", "cpu")],
  };
}

export function appSpec(): Record<string, unknown> {
  return {
    version: "1",
    title: "Go pprof",
    ask: "What does the Go app run and hold?",
    data: {
      heap: { source: "app", query: { profile: "heap" } },
      cpu: { source: "app", query: { profile: "cpu", seconds: 2 } },
    },
    panels: [panel("heap", "heap"), panel("cpu", "cpu")],
  };
}

export interface Flame {
  unit: string;
  totals: { value: number };
  names: string[];
  /** [name index, depth, total, self] in pre-order. */
  nodes: Array<[number, number, number, number]>;
  omitted?: number;
}
/** The flame widget data of a panel inside a rendered HTML page. */
export function flameOf(html: string, id: string): Flame {
  const m = /<script type="application\/json" id="miraviz-data">([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("no miraviz-data block");
  const page = JSON.parse(m[1] as string) as { panels: Record<string, { widget?: Flame }> };
  const w = page.panels[id]?.widget;
  if (!w) throw new Error(`panel ${id} has no widget data`);
  return w;
}
/** Merged "a;b;c" -> self value from flame widget nodes (leaf-only stacks: nodes with self > 0). */
export function stacksOf(f: Flame): Record<string, number> {
  const out: Record<string, number> = {};
  const path: string[] = [];
  for (const [n, depth, , self] of f.nodes) {
    path.length = depth;
    path[depth] = f.names[n] as string;
    // Depth 0 is the synthetic "all" root: stacks are reported without it.
    if (depth > 0 && self > 0) out[path.slice(1).join(";")] = self;
  }
  return out;
}

/** Runs `fetch` for a spec until the snapshot holds `total` ns (Pyroscope ingests asynchronously), max ~60 s. */
export async function fetchComplete(
  cwd: string,
  spec: string,
  total: number,
  read: () => number,
): Promise<void> {
  let last = 0;
  let lastOut = "";
  for (let i = 0; i < 30; i++) {
    const f = cli(cwd, ["fetch", spec]);
    lastOut = `exit ${String(f.code)}\n${f.out}${f.err}`;
    // Ingestion lag shows as a short total only; any fetch error is a real failure, not something to wait out.
    if (f.code !== 0) throw new Error(`fetch failed: ${lastOut}`);
    last = read();
    if (last === total) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Pyroscope never reached ${total} (last ${last}); last CLI output: ${lastOut}`);
}

/** Go publishes memory-profile records only after a completed GC, and the pprof-app barely allocates: `?gc=1` runs a
 *  GC first, so later heap/allocs fetches see the allocations sampled so far. */
export async function settleGoHeap(): Promise<void> {
  const base = endpoints<{ "pprof-app": string }>()["pprof-app"];
  const r = await fetch(`${base}/debug/pprof/heap?gc=1`, {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  await r.arrayBuffer();
  if (r.status !== 200) throw new Error(`heap?gc=1 answered ${r.status}`);
}
