import {
  JsonReader,
  MAX_ELEMENT_BYTES,
  MAX_MEMBER_BYTES,
  MiravizError,
  isValueCapError,
  streamJsonArray,
} from "@miraviz/core";
import type {
  Adapter,
  JsonValue,
  ParseOptions,
  ParsedDataset,
  ProfileSample,
  ProfileUnit,
} from "@miraviz/core";
import {
  FNV_SEED,
  IntList,
  MAX_EVENTED_ENTRIES,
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

const changed = (): MiravizError => bad("the input changed while it was read");

/** The frame table. Frame names over MAX_FRAME_NAME code points are cut when read; `cut[i]` marks them, and
 *  `maxFrameNameLength` is flagged only when a kept stack holds one (D-115). `canon[i]` is the first frame with the
 *  same (cut) name, so stacks equal by name merge and a close matches an open by name, as before (D-130). */
class FrameTable {
  readonly names: string[] = [];
  readonly cut: boolean[] = [];
  readonly canon: number[] = [];
  private readonly firstByName = new Map<string, number>();
  get length(): number {
    return this.names.length;
  }
  add(f: JsonValue, idx: number): void {
    if (!isObj(f) || typeof f.name !== "string") throw bad(`frame ${idx} has no name`);
    if (this.names.length >= MAX_PROFILE_ENTRIES)
      throw bad(`more than ${MAX_PROFILE_ENTRIES} frames`);
    const c = cutFrameName(f.name);
    const i = this.names.length;
    this.names.push(c);
    this.cut.push(c !== f.name);
    const first = this.firstByName.get(c);
    if (first === undefined) this.firstByName.set(c, i);
    this.canon.push(first ?? i);
  }
}

/** The canonical frame of a frame reference. */
function frameOf(ft: FrameTable, i: JsonValue | undefined, where: string): number {
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= ft.length) {
    throw bad(`${where} references an unknown frame`);
  }
  return ft.canon[i] as number;
}
function num(v: JsonValue | undefined, where: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(`${where} is not a finite number`);
  return v;
}

/** The kept samples and the D-115 bounds, as pprof (D-130): a kept stack holds its root-most MAX_STACK_DEPTH frames;
 *  every kept distinct sample costs its length + SAMPLE_FRAME_COST against MAX_TOTAL_FRAMES before its stack is built;
 *  once a new sample does not fit, later samples only merge into kept ones. */
class Collector {
  readonly samples: ProfileSample[] = [];
  total = 0;
  depthCut = false;
  nameCut = false;
  private spent = false;
  private budget = MAX_TOTAL_FRAMES;
  constructor(private readonly ft: FrameTable) {}
  /** Charges a new sample of `len` frames; false (and flagged) when the budget refuses it. */
  charge(len: number): boolean {
    if (this.spent) return false;
    if (len + SAMPLE_FRAME_COST > this.budget) {
      this.spent = true;
      this.depthCut = true;
      return false;
    }
    this.budget -= len + SAMPLE_FRAME_COST;
    return true;
  }
  named(ids: ArrayLike<number>, len: number): string[] {
    const stack = new Array<string>(len);
    for (let j = 0; j < len; j++) {
      const f = ids[j] as number;
      stack[j] = this.ft.names[f] as string;
      if (this.ft.cut[f]) this.nameCut = true;
    }
    return stack;
  }
  result(unit: ProfileUnit): ParsedDataset {
    return {
      format: "speedscope",
      dataset: {
        kind: "profile",
        samples: this.samples,
        unit,
        truncation: profileTruncation(this.depthCut, this.nameCut),
      },
    };
  }
}

/** One sample step. Samples with the same kept frame sequence merge (values summed, first-seen order), keyed by a hash
 *  of the sequence and confirmed against the stored sequence (D-130). */
function sampledStep(
  ft: FrameTable,
  col: Collector,
  unit: ProfileUnit,
  scale: number,
  weighted: boolean,
): (i: number, st: JsonValue, w: JsonValue | undefined) => void {
  const table = new ProbeTable();
  const walks: Int32Array[] = [];
  const walk = new Int32Array(MAX_STACK_DEPTH);
  return (i, st, w) => {
    if (!Array.isArray(st)) throw bad(`sample ${i} is not an array`);
    const value = scaled(weighted ? num(w, `weight ${i}`) : 1, scale, unit, "speedscope");
    if (value <= 0 || st.length === 0) return;
    const len = Math.min(st.length, MAX_STACK_DEPTH);
    let h = FNV_SEED;
    for (let j = 0; j < st.length; j++) {
      const f = frameOf(ft, st[j], `sample ${i}`);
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
      col.total = addSafe(col.total, value, "speedscope");
      (col.samples[hit] as ProfileSample).value += value;
      if (st.length > MAX_STACK_DEPTH) col.depthCut = true;
      return;
    }
    if (!col.charge(len)) return;
    if (st.length > MAX_STACK_DEPTH) col.depthCut = true;
    col.total = addSafe(col.total, value, "speedscope");
    const at = col.samples.length;
    col.samples.push({ stack: col.named(walk, len), value });
    walks.push(walk.slice(0, len));
    table.add(h, at);
  };
}

/** Evented profile: self time, the interval between two events belongs to the stack open during it. Open stacks are
 *  nodes of a trie over canonical frames (parent, frame → child through a ProbeTable); a node's stack is built only
 *  when it first gets a value. Frames opened past MAX_STACK_DEPTH get no node: their time goes to the depth-cap node.
 *  Open frames and nodes are each bounded by MAX_EVENTED_ENTRIES (D-185). */
function eventedStep(
  ft: FrameTable,
  col: Collector,
  unit: ProfileUnit,
  scale: number,
): { step: (i: number, e: JsonValue) => void; end: (endValue: number | undefined) => void } {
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
    return col.named(ids, len);
  };
  const flush = (at: number): void => {
    const value = scaled(at - prev, scale, unit, "speedscope");
    prev = at;
    if (cur < 0 || value <= 0) return;
    let k = nodeSample.at(cur);
    if (k < 0) {
      if (!col.charge(nodeDepth.at(cur))) return;
      k = col.samples.length;
      col.samples.push({ stack: stackOf(cur), value: 0 });
      nodeSample.set(cur, k);
    }
    col.total = addSafe(col.total, value, "speedscope");
    (col.samples[k] as ProfileSample).value += value;
    if (open.length > MAX_STACK_DEPTH) col.depthCut = true;
  };
  return {
    step(i, ev) {
      if (!isObj(ev)) throw bad(`event ${i} is not an object`);
      const at = num(ev.at, `event ${i} at`);
      if (started && at < prev) throw bad(`event ${i} is out of time order`);
      if (started) flush(at);
      else {
        prev = at;
        started = true;
      }
      const f = frameOf(ft, ev.frame, `event ${i}`);
      if (ev.type === "O") {
        if (open.length >= MAX_EVENTED_ENTRIES) {
          throw bad(`more than ${MAX_EVENTED_ENTRIES} open frames`);
        }
        open.push(f);
        if (open.length > MAX_STACK_DEPTH) return;
        const parent = cur;
        const h = fnvStep(fnvStep(FNV_SEED, parent), f);
        let child = table.find(h, (c) => nodeParent.at(c) === parent && nodeFrame.at(c) === f);
        if (child < 0) {
          if (nodeParent.length >= MAX_EVENTED_ENTRIES) {
            throw bad(`more than ${MAX_EVENTED_ENTRIES} distinct open stacks`);
          }
          child = nodeParent.length;
          nodeParent.push(parent);
          nodeFrame.push(f);
          nodeDepth.push(open.length);
          nodeSample.push(-1);
          table.add(h, child);
        }
        cur = child;
      } else if (ev.type === "C") {
        if (open.length === 0 || open.at(open.length - 1) !== f) {
          throw bad(`event ${i} closes a frame that is not open`);
        }
        if (open.length <= MAX_STACK_DEPTH) cur = nodeParent.at(cur);
        open.pop();
      } else throw bad(`event ${i} has an unknown type`);
    },
    end(endValue) {
      if (started && endValue !== undefined && Number.isFinite(endValue)) {
        if (endValue > prev) flush(endValue);
      }
    },
  };
}

/** How an unsupported profile `type` is shown in the message: a string cut to 100 UTF-16 units, else its kind. */
function showType(t: JsonValue | undefined): string {
  return typeof t === "string"
    ? JSON.stringify(t.length > 100 ? `${t.slice(0, 100)}…` : t)
    : t === null || t === undefined
      ? String(t ?? null)
      : typeof t;
}

/** The whole path (the one every input takes first): profile 0 is read as one value, at most `wholeBytes`. */
async function parseWhole(
  input: AsyncIterable<Uint8Array>,
  opts: ParseOptions,
  wholeBytes: number | undefined,
): Promise<ParsedDataset> {
  const ft = new FrameTable();
  let profile: Obj | undefined;
  for await (const ev of streamJsonArray(input, [["shared", "frames"], ["profiles"]], {
    maxBytes: opts.maxBytes,
    maxElementBytes: wholeBytes,
  })) {
    const [k0, k1, idx] = ev.path;
    if (k0 === "shared" && k1 === "frames" && typeof idx === "number") {
      ft.add(ev.value, idx);
    } else if (k0 === "profiles" && typeof k1 === "number" && profile === undefined) {
      if (!isObj(ev.value)) throw bad("profile is not an object");
      profile = ev.value;
      // Only the first profile is used. When the frame table already precedes it, stop reading here.
      if (ft.length > 0) break;
    }
  }
  if (profile === undefined) throw bad("no profiles");
  if (ft.length === 0) throw bad("no shared.frames");

  const { unit, scale } = unitInfo(typeof profile.unit === "string" ? profile.unit : "none");
  const col = new Collector(ft);
  if (profile.type === "sampled") {
    const s = profile.samples;
    const w = profile.weights;
    if (!Array.isArray(s)) throw bad("sampled profile has no samples");
    if (w !== undefined && (!Array.isArray(w) || w.length !== s.length)) {
      throw bad("weights do not match samples");
    }
    const step = sampledStep(ft, col, unit, scale, w !== undefined);
    for (let i = 0; i < s.length; i++) {
      step(i, s[i] as JsonValue, w === undefined ? undefined : (w as JsonValue[])[i]);
    }
  } else if (profile.type === "evented") {
    const evs = profile.events;
    if (!Array.isArray(evs)) throw bad("evented profile has no events");
    const ev = eventedStep(ft, col, unit, scale);
    for (let i = 0; i < evs.length; i++) ev.step(i, evs[i] as JsonValue);
    ev.end(typeof profile.endValue === "number" ? profile.endValue : undefined);
  } else {
    throw bad(`unsupported profile type ${showType(profile.type)}`);
  }
  return col.result(unit);
}

// ---- streamed mode (D-185) ----

/** Where an array member of profile 0 sits: its ordinal among the profile's members, and its element count. */
interface ArrayAt {
  ord: number;
  count: number;
}
type ArrayRec = ArrayAt | "other" | undefined;
interface Head {
  ft: FrameTable;
  /** Ordinal, among the root's members, of the `profiles` array whose element 0 is profile 0; -1 when none. */
  profilesAt: number;
  profile?: {
    type: { kind: "sampled" | "evented" | "other"; shown: string };
    unit: string | undefined;
    endValue: number | undefined;
    samples: ArrayRec;
    weights: ArrayRec;
    events: ArrayRec;
  };
}

/** Reads the elements of the array at the reader's position, counting them (each is parsed, as in the whole path). */
async function countElements(r: JsonReader): Promise<number> {
  await r.enter();
  let n = 0;
  while (await r.nextItem()) {
    await r.value(MAX_ELEMENT_BYTES);
    n++;
  }
  return n;
}

/** Pass 1: the frame table, then profile 0's scalar members and the position and length of its arrays. Walks like
 *  the whole path (same members, same early stop after profile 0 when the frames came first). A duplicate key: the
 *  last one wins, as JSON.parse. */
async function scanHead(r: JsonReader): Promise<Head> {
  const head: Head = { ft: new FrameTable(), profilesAt: -1 };
  if ((await r.peek()) !== "{") {
    await r.value(MAX_MEMBER_BYTES);
    await r.end();
    return head;
  }
  await r.enter();
  for (let ord = 0; ; ord++) {
    const key = await r.nextKey(MAX_MEMBER_BYTES);
    if (key === undefined) break;
    const c = await r.peek();
    if (key === "shared" && c === "{") {
      await r.enter();
      for (
        let k = await r.nextKey(MAX_MEMBER_BYTES);
        k !== undefined;
        k = await r.nextKey(MAX_MEMBER_BYTES)
      ) {
        if (k === "frames" && (await r.peek()) === "[") {
          await r.enter();
          for (let idx = 0; await r.nextItem(); idx++) {
            head.ft.add(await r.value(MAX_ELEMENT_BYTES), idx);
          }
        } else await r.value(MAX_MEMBER_BYTES);
      }
    } else if (key === "profiles" && c === "[") {
      await r.enter();
      while (await r.nextItem()) {
        if (head.profile !== undefined) {
          await r.value(MAX_ELEMENT_BYTES); // profiles after the first are read and dropped
          continue;
        }
        if ((await r.peek()) !== "{") {
          await r.value(MAX_ELEMENT_BYTES);
          throw bad("profile is not an object");
        }
        head.profilesAt = ord;
        head.profile = await scanProfile(r);
        // Only the first profile is used. When the frame table already precedes it, stop reading here.
        if (head.ft.length > 0) return head;
      }
    } else await r.value(MAX_MEMBER_BYTES);
  }
  await r.end();
  return head;
}

async function scanProfile(r: JsonReader): Promise<NonNullable<Head["profile"]>> {
  const p: NonNullable<Head["profile"]> = {
    type: { kind: "other", shown: showType(undefined) },
    unit: undefined,
    endValue: undefined,
    samples: undefined,
    weights: undefined,
    events: undefined,
  };
  await r.enter();
  for (let ord = 0; ; ord++) {
    const key = await r.nextKey(MAX_MEMBER_BYTES);
    if (key === undefined) break;
    if (key === "samples" || key === "weights" || key === "events") {
      if ((await r.peek()) === "[") p[key] = { ord, count: await countElements(r) };
      else {
        await r.value(MAX_ELEMENT_BYTES);
        p[key] = "other";
      }
      continue;
    }
    const v = await r.value(MAX_ELEMENT_BYTES);
    if (key === "type") {
      p.type = {
        kind: v === "sampled" ? "sampled" : v === "evented" ? "evented" : "other",
        shown: showType(v),
      };
    } else if (key === "unit") p.unit = typeof v === "string" ? v : undefined;
    else if (key === "endValue") p.endValue = typeof v === "number" ? v : undefined;
  }
  return p;
}

/** Consumes `c` at the reader's position, else the input changed between passes. */
async function expect(r: JsonReader, c: "{" | "["): Promise<void> {
  if ((await r.peek()) !== c) throw changed();
  await r.enter();
}

/** Pass 2: a fresh reader, moved to just inside the array at member `ord` of profile 0 (skipping what precedes). */
async function seek(r: JsonReader, profilesAt: number, ord: number, name: string): Promise<void> {
  await expect(r, "{");
  for (let i = 0; ; i++) {
    const key = await r.nextKey(MAX_MEMBER_BYTES);
    if (key === undefined) throw changed();
    if (i < profilesAt) {
      await r.skip();
      continue;
    }
    if (key !== "profiles") throw changed();
    await expect(r, "[");
    if (!(await r.nextItem())) throw changed();
    await expect(r, "{");
    for (let j = 0; ; j++) {
      const k = await r.nextKey(MAX_MEMBER_BYTES);
      if (k === undefined) throw changed();
      if (j === ord) {
        if (k !== name) throw changed();
        await expect(r, "[");
        return;
      }
      await r.skip();
    }
  }
}

/** The next element of a pass-2 array, or `changed` when it ends early. */
async function nextOf(r: JsonReader): Promise<JsonValue> {
  if (!(await r.nextItem())) throw changed();
  return r.value(MAX_ELEMENT_BYTES);
}

async function parseStreamed(opts: ParseOptions): Promise<ParsedDataset> {
  const reread = opts.reread as () => AsyncIterable<Uint8Array>;
  const open = async (at: ArrayAt, profilesAt: number, name: string): Promise<JsonReader> => {
    const r = new JsonReader(reread(), { maxBytes: opts.maxBytes });
    try {
      await seek(r, profilesAt, at.ord, name);
    } catch (e) {
      await r.close();
      throw e;
    }
    return r;
  };
  const first = new JsonReader(reread(), { maxBytes: opts.maxBytes });
  let head: Head;
  try {
    head = await scanHead(first);
  } finally {
    await first.close();
  }
  const profile = head.profile;
  if (profile === undefined) throw bad("no profiles");
  const ft = head.ft;
  if (ft.length === 0) throw bad("no shared.frames");

  const { unit, scale } = unitInfo(profile.unit ?? "none");
  const col = new Collector(ft);
  if (profile.type.kind === "sampled") {
    const s = profile.samples;
    const w = profile.weights;
    if (s === undefined || s === "other") throw bad("sampled profile has no samples");
    if (w !== undefined && (w === "other" || w.count !== s.count)) {
      throw bad("weights do not match samples");
    }
    const step = sampledStep(ft, col, unit, scale, w !== undefined);
    if (s.count > 0) {
      const rs = await open(s, head.profilesAt, "samples");
      let rw: JsonReader | undefined;
      try {
        if (w !== undefined) rw = await open(w, head.profilesAt, "weights");
        for (let i = 0; i < s.count; i++) {
          const st = await nextOf(rs);
          step(i, st, rw === undefined ? undefined : await nextOf(rw));
        }
        if (await rs.nextItem()) throw changed();
        if (rw !== undefined && (await rw.nextItem())) throw changed();
      } finally {
        await rs.close();
        await rw?.close();
      }
    }
  } else if (profile.type.kind === "evented") {
    const evs = profile.events;
    if (evs === undefined || evs === "other") throw bad("evented profile has no events");
    const ev = eventedStep(ft, col, unit, scale);
    if (evs.count > 0) {
      const re = await open(evs, head.profilesAt, "events");
      try {
        for (let i = 0; i < evs.count; i++) ev.step(i, await nextOf(re));
        if (await re.nextItem()) throw changed();
      } finally {
        await re.close();
      }
    }
    ev.end(profile.endValue);
  } else {
    throw bad(`unsupported profile type ${profile.type.shown}`);
  }
  return col.result(unit);
}

/** The speedscope adapter. `wholeProfileBytes` lowers the whole path's per-value cap (tests only, D-185). */
export function createSpeedscopeAdapter(o: { wholeProfileBytes?: number } = {}): Adapter {
  return {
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
      // Every input is read whole first. Only a D-129 value cap, with a way to read the file again, makes the
      // streamed mode run (D-185): no input that parses today takes another path.
      try {
        return await parseWhole(input, opts, o.wholeProfileBytes);
      } catch (e) {
        if (opts.reread === undefined || !isValueCapError(e)) throw e;
        return parseStreamed(opts);
      }
    },
  };
}

export const speedscopeAdapter: Adapter = createSpeedscopeAdapter();
