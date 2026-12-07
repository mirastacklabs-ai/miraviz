import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, JsonValue, ProfileSample } from "@miraviz/core";
import {
  FNV_SEED,
  IntList,
  MAX_PROFILE_ENTRIES,
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  ProbeTable,
  SAMPLE_FRAME_COST,
  addSafe,
  cutFrameName,
  fnvStep,
  headText,
  profileTruncation,
  scaled,
  unitInfo,
} from "./profile-common.js";

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid speedscope: ${detail}`);
}
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const SCHEMA = /"\$schema"\s*:\s*"[^"]*speedscope[^"]*"/;

export const speedscopeAdapter: Adapter = {
  format: "speedscope",
  kind: "profile",
  detect({ head }) {
    try {
      return SCHEMA.test(headText(head));
    } catch {
      return false;
    }
  },
  async parse(input, opts) {
    const frames: string[] = [];
    // Frame names over MAX_FRAME_NAME code points are cut when read; `cut[i]` marks them, and `maxFrameNameLength` is
    // flagged only when a kept stack holds one (D-115). `canon[i]` is the first frame with the same (cut) name, so
    // stacks equal by name merge and a close matches an open by name, as before (D-130).
    const cut: boolean[] = [];
    const canon: number[] = [];
    const firstByName = new Map<string, number>();
    let haveFrames = false;
    let profile: Obj | undefined;
    for await (const ev of streamJsonArray(input, [["shared", "frames"], ["profiles"]], {
      maxBytes: opts.maxBytes,
    })) {
      const [k0, k1, idx] = ev.path;
      if (k0 === "shared" && k1 === "frames" && typeof idx === "number") {
        const f = ev.value;
        if (!isObj(f) || typeof f.name !== "string") throw bad(`frame ${idx} has no name`);
        if (frames.length >= MAX_PROFILE_ENTRIES)
          throw bad(`more than ${MAX_PROFILE_ENTRIES} frames`);
        const c = cutFrameName(f.name);
        const i = frames.length;
        frames.push(c);
        cut.push(c !== f.name);
        const first = firstByName.get(c);
        if (first === undefined) firstByName.set(c, i);
        canon.push(first ?? i);
        haveFrames = true;
      } else if (k0 === "profiles" && typeof k1 === "number" && profile === undefined) {
        if (!isObj(ev.value)) throw bad("profile is not an object");
        profile = ev.value;
        // Only the first profile is used. When the frame table already precedes it, stop reading here.
        if (haveFrames) break;
      }
    }
    if (profile === undefined) throw bad("no profiles");
    if (!haveFrames) throw bad("no shared.frames");

    const { unit, scale } = unitInfo(typeof profile.unit === "string" ? profile.unit : "none");
    /** The canonical frame of a frame reference. */
    const frameOf = (i: JsonValue | undefined, where: string): number => {
      if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= frames.length) {
        throw bad(`${where} references an unknown frame`);
      }
      return canon[i] as number;
    };
    const num = (v: JsonValue | undefined, where: string): number => {
      if (typeof v !== "number" || !Number.isFinite(v))
        throw bad(`${where} is not a finite number`);
      return v;
    };

    // D-115 bounds, as pprof (D-130): a kept stack holds its root-most MAX_STACK_DEPTH frames; every kept distinct
    // sample costs its length + SAMPLE_FRAME_COST against MAX_TOTAL_FRAMES before its stack is built; once a new
    // sample does not fit, later samples only merge into kept ones.
    const samples: ProfileSample[] = [];
    let total = 0;
    let depthCut = false;
    let nameCut = false;
    let spent = false;
    let frameBudget = MAX_TOTAL_FRAMES;
    /** Charges a new sample of `len` frames; false (and flagged) when the budget refuses it. */
    const charge = (len: number): boolean => {
      if (spent) return false;
      if (len + SAMPLE_FRAME_COST > frameBudget) {
        spent = true;
        depthCut = true;
        return false;
      }
      frameBudget -= len + SAMPLE_FRAME_COST;
      return true;
    };
    const named = (ids: ArrayLike<number>, len: number): string[] => {
      const stack = new Array<string>(len);
      for (let j = 0; j < len; j++) {
        const f = ids[j] as number;
        stack[j] = frames[f] as string;
        if (cut[f]) nameCut = true;
      }
      return stack;
    };

    if (profile.type === "sampled") {
      const s = profile.samples;
      const w = profile.weights;
      if (!Array.isArray(s)) throw bad("sampled profile has no samples");
      if (w !== undefined && (!Array.isArray(w) || w.length !== s.length)) {
        throw bad("weights do not match samples");
      }
      // Samples with the same kept frame sequence merge (values summed, first-seen order), keyed by a hash of the
      // sequence and confirmed against the stored sequence (D-130).
      const table = new ProbeTable();
      const walks: Int32Array[] = [];
      const walk = new Int32Array(MAX_STACK_DEPTH);
      for (let i = 0; i < s.length; i++) {
        const st = s[i];
        if (!Array.isArray(st)) throw bad(`sample ${i} is not an array`);
        const value = scaled(
          w === undefined ? 1 : num((w as JsonValue[])[i], `weight ${i}`),
          scale,
          unit,
          "speedscope",
        );
        if (value <= 0 || st.length === 0) continue;
        const len = Math.min(st.length, MAX_STACK_DEPTH);
        let h = FNV_SEED;
        for (let j = 0; j < st.length; j++) {
          const f = frameOf(st[j], `sample ${i}`);
          if (j < len) {
            walk[j] = f;
            h = fnvStep(h, f);
          }
        }
        h = fnvStep(h, len);
        const hit = table.find(h, (k) => {
          const kw = walks[k] as Int32Array;
          if (kw.length !== len) return false;
          for (let j = 0; j < len; j++) if (kw[j] !== walk[j]) return false;
          return true;
        });
        if (hit >= 0) {
          total = addSafe(total, value, "speedscope");
          (samples[hit] as ProfileSample).value += value;
          if (st.length > MAX_STACK_DEPTH) depthCut = true;
          continue;
        }
        if (!charge(len)) continue;
        if (st.length > MAX_STACK_DEPTH) depthCut = true;
        total = addSafe(total, value, "speedscope");
        const at = samples.length;
        samples.push({ stack: named(walk, len), value });
        walks.push(walk.slice(0, len));
        table.add(h, at);
      }
    } else if (profile.type === "evented") {
      // Self time: the interval between two events belongs to the stack open during it. Open stacks are nodes of a
      // trie over canonical frames (parent, frame → child through a ProbeTable); a node's stack is built only when it
      // first gets a value. Frames opened past MAX_STACK_DEPTH get no node: their time goes to the depth-cap node.
      const evs = profile.events;
      if (!Array.isArray(evs)) throw bad("evented profile has no events");
      const nodeParent = new IntList();
      const nodeFrame = new IntList();
      const nodeDepth = new IntList();
      const nodeSample = new IntList(); // kept sample index, -1 none
      const table = new ProbeTable();
      const open = new IntList(); // canonical frames of every open frame (validates closes)
      let cur = -1; // trie node of the open stack (capped), -1 when nothing is open
      let prev = 0;
      let started = false;
      const stackOf = (node: number): string[] => {
        const len = nodeDepth.at(node);
        const ids = new Int32Array(len);
        for (let c = node, j = len - 1; c >= 0; c = nodeParent.at(c), j--) ids[j] = nodeFrame.at(c);
        return named(ids, len);
      };
      const flush = (at: number): void => {
        const value = scaled(at - prev, scale, unit, "speedscope");
        prev = at;
        if (cur < 0 || value <= 0) return;
        let k = nodeSample.at(cur);
        if (k < 0) {
          if (!charge(nodeDepth.at(cur))) return;
          k = samples.length;
          samples.push({ stack: stackOf(cur), value: 0 });
          nodeSample.set(cur, k);
        }
        total = addSafe(total, value, "speedscope");
        (samples[k] as ProfileSample).value += value;
        if (open.length > MAX_STACK_DEPTH) depthCut = true;
      };
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if (!isObj(e)) throw bad(`event ${i} is not an object`);
        const at = num(e.at, `event ${i} at`);
        if (started && at < prev) throw bad(`event ${i} is out of time order`);
        if (started) flush(at);
        else {
          prev = at;
          started = true;
        }
        const f = frameOf(e.frame, `event ${i}`);
        if (e.type === "O") {
          open.push(f);
          if (open.length > MAX_STACK_DEPTH) continue;
          const parent = cur;
          const h = fnvStep(fnvStep(FNV_SEED, parent), f);
          let child = table.find(h, (c) => nodeParent.at(c) === parent && nodeFrame.at(c) === f);
          if (child < 0) {
            child = nodeParent.length;
            nodeParent.push(parent);
            nodeFrame.push(f);
            nodeDepth.push(open.length);
            nodeSample.push(-1);
            table.add(h, child);
          }
          cur = child;
        } else if (e.type === "C") {
          if (open.length === 0 || open.at(open.length - 1) !== f) {
            throw bad(`event ${i} closes a frame that is not open`);
          }
          if (open.length <= MAX_STACK_DEPTH) cur = nodeParent.at(cur);
          open.pop();
        } else throw bad(`event ${i} has an unknown type`);
      }
      if (started && typeof profile.endValue === "number" && Number.isFinite(profile.endValue)) {
        if (profile.endValue > prev) flush(profile.endValue);
      }
    } else {
      const t = profile.type;
      const shown =
        typeof t === "string"
          ? JSON.stringify(t.length > 100 ? `${t.slice(0, 100)}…` : t)
          : t === null || t === undefined
            ? String(t ?? null)
            : typeof t;
      throw bad(`unsupported profile type ${shown}`);
    }
    return {
      format: "speedscope",
      dataset: {
        kind: "profile",
        samples,
        unit,
        truncation: profileTruncation(depthCut, nameCut),
      },
    };
  },
};
