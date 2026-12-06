import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, JsonValue, ProfileSample } from "@miraviz/core";
import { MAX_STACK_DEPTH, NO_TRUNCATION, addSafe, headText, scaled } from "./profile-common.js";

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid cpuprofile: ${detail}`);
}
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const cpuprofileAdapter: Adapter = {
  format: "cpuprofile",
  kind: "profile",
  detect({ head }) {
    try {
      const t = headText(head);
      if (!/^\s*\{/.test(t) || !t.includes('"nodes"')) return false;
      if (t.includes('"samples"') && t.includes('"timeDeltas"')) return true;
      // The sample arrays follow a long node list; a full head may end before them.
      return head.byteLength >= 65536 && t.includes('"callFrame"');
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const names = new Map<number, string>();
    const parent = new Map<number, number>();
    const children: Array<[number, number]> = [];
    let haveNodes = false;
    const samples: number[] = [];
    const deltas: number[] = [];

    for await (const ev of streamJsonArray(input, [["nodes"], ["samples"], ["timeDeltas"]], {
      maxBytes: opts.maxBytes,
    })) {
      const [key, idx] = ev.path;
      if (typeof idx !== "number") {
        continue;
      }
      if (key === "nodes") {
        haveNodes = true;
        const n = ev.value;
        if (!isObj(n) || typeof n.id !== "number" || !Number.isInteger(n.id)) {
          throw bad(`node ${idx} has no integer id`);
        }
        const cf = n.callFrame;
        const fn = isObj(cf) && typeof cf.functionName === "string" ? cf.functionName : "";
        names.set(n.id, fn === "" ? "(anonymous)" : fn);
        if (typeof n.parent === "number") parent.set(n.id, n.parent);
        if (Array.isArray(n.children)) {
          for (const c of n.children) {
            if (typeof c !== "number") throw bad(`node ${idx} has a non-numeric child`);
            children.push([c, n.id]);
          }
        }
      } else if (key === "samples") {
        if (typeof ev.value !== "number") throw bad(`sample ${idx} is not a node id`);
        samples.push(ev.value);
      } else if (key === "timeDeltas") {
        if (typeof ev.value !== "number" || !Number.isFinite(ev.value)) {
          throw bad(`timeDeltas ${idx} is not a number`);
        }
        deltas.push(ev.value);
      }
    }
    if (!haveNodes) throw bad("no nodes");
    if (samples.length !== deltas.length) throw bad("samples and timeDeltas differ in length");
    for (const [c, p] of children) if (!parent.has(c)) parent.set(c, p);

    // Walks up from the node until a cached ancestor stack (or the root); builds the stack from it.
    const stacks = new Map<number, string[]>();
    const stackOf = (id: number): string[] => {
      const cached = stacks.get(id);
      if (cached) return cached;
      const chain: number[] = [];
      let base: string[] = [];
      const seen = new Set<number>();
      for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
        const hit = stacks.get(cur);
        if (hit) {
          base = hit;
          break;
        }
        if (!names.has(cur)) throw bad(`unknown node id ${cur}`);
        if (seen.has(cur)) throw bad(`node ${cur} is its own ancestor`);
        seen.add(cur);
        chain.push(cur);
        if (chain.length + base.length > MAX_STACK_DEPTH) {
          throw bad(`stack deeper than ${MAX_STACK_DEPTH} frames`);
        }
      }
      if (chain.length + base.length > MAX_STACK_DEPTH) {
        throw bad(`stack deeper than ${MAX_STACK_DEPTH} frames`);
      }
      const out = base.slice();
      for (let k = chain.length - 1; k >= 0; k--) out.push(names.get(chain[k] as number) as string);
      stacks.set(id, out);
      return out;
    };

    // Samples of one node share a stack; their values are summed in first-seen node order. The sample and
    // timeDeltas arrays arrive as separate arrays (either order, possibly before nodes), so both are held;
    // each is a flat array of numbers.
    const byNode = new Map<number, ProfileSample>();
    let total = 0;
    samples.forEach((id, i) => {
      const ns = scaled(deltas[i] as number, 1000, "cpu-ns", "cpuprofile");
      const hit = byNode.get(id);
      if (ns <= 0) {
        stackOf(id); // still validates the node
        return;
      }
      total = addSafe(total, ns, "cpuprofile");
      if (hit) hit.value += ns;
      else byNode.set(id, { stack: stackOf(id), value: ns });
    });
    return {
      format: "cpuprofile",
      dataset: {
        kind: "profile",
        samples: [...byNode.values()],
        unit: "cpu-ns",
        truncation: NO_TRUNCATION,
      },
    };
  },
};
