import { MiravizError, streamJsonArray } from "@miraviz/core";
import type { Adapter, JsonValue, ProfileSample } from "@miraviz/core";
import {
  addSafe,
  cutFrameName,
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
    // flagged only when a kept stack holds one (D-115).
    const cut: boolean[] = [];
    let nameCut = false;
    let haveFrames = false;
    let profile: Obj | undefined;
    for await (const ev of streamJsonArray(input, [["shared", "frames"], ["profiles"]], {
      maxBytes: opts.maxBytes,
    })) {
      const [k0, k1, idx] = ev.path;
      if (k0 === "shared" && k1 === "frames" && typeof idx === "number") {
        const f = ev.value;
        if (!isObj(f) || typeof f.name !== "string") throw bad(`frame ${idx} has no name`);
        const c = cutFrameName(f.name);
        frames.push(c);
        cut.push(c !== f.name);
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
    const name = (i: JsonValue | undefined, where: string): string => {
      if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= frames.length) {
        throw bad(`${where} references an unknown frame`);
      }
      return frames[i] as string;
    };
    const num = (v: JsonValue | undefined, where: string): number => {
      if (typeof v !== "number" || !Number.isFinite(v))
        throw bad(`${where} is not a finite number`);
      return v;
    };

    const samples: ProfileSample[] = [];
    let total = 0;
    if (profile.type === "sampled") {
      const s = profile.samples;
      const w = profile.weights;
      if (!Array.isArray(s)) throw bad("sampled profile has no samples");
      if (w !== undefined && (!Array.isArray(w) || w.length !== s.length)) {
        throw bad("weights do not match samples");
      }
      s.forEach((st, i) => {
        if (!Array.isArray(st)) throw bad(`sample ${i} is not an array`);
        const value = scaled(
          w === undefined ? 1 : num((w as JsonValue[])[i], `weight ${i}`),
          scale,
          unit,
          "speedscope",
        );
        if (value <= 0 || st.length === 0) return;
        total = addSafe(total, value, "speedscope");
        samples.push({ stack: st.map((f) => name(f, `sample ${i}`)), value });
        if (!nameCut) for (const f of st) if (cut[f as number]) nameCut = true;
      });
    } else if (profile.type === "evented") {
      // Self time: the interval between two events belongs to the stack open during it.
      const evs = profile.events;
      if (!Array.isArray(evs)) throw bad("evented profile has no events");
      const byStack = new Map<string, ProfileSample>();
      const open: string[] = [];
      let openCut = 0; // open frames whose names were cut
      let prev = 0;
      let started = false;
      const flush = (at: number): void => {
        const value = scaled(at - prev, scale, unit, "speedscope");
        if (open.length > 0 && value > 0) {
          total = addSafe(total, value, "speedscope");
          if (openCut > 0) nameCut = true;
          const key = JSON.stringify(open);
          const hit = byStack.get(key);
          if (hit) hit.value += value;
          else byStack.set(key, { stack: [...open], value });
        }
        prev = at;
      };
      evs.forEach((e, i) => {
        if (!isObj(e)) throw bad(`event ${i} is not an object`);
        const at = num(e.at, `event ${i} at`);
        if (started && at < prev) throw bad(`event ${i} is out of time order`);
        if (started) flush(at);
        else {
          prev = at;
          started = true;
        }
        const fname = name(e.frame, `event ${i}`);
        if (e.type === "O") {
          open.push(fname);
          if (cut[e.frame as number]) openCut++;
        } else if (e.type === "C") {
          if (open.pop() !== fname) throw bad(`event ${i} closes a frame that is not open`);
          if (cut[e.frame as number]) openCut--;
        } else throw bad(`event ${i} has an unknown type`);
      });
      if (started && typeof profile.endValue === "number" && Number.isFinite(profile.endValue)) {
        if (profile.endValue > prev) flush(profile.endValue);
      }
      samples.push(...byStack.values());
    } else {
      throw bad(`unsupported profile type ${JSON.stringify(profile.type ?? null)}`);
    }
    return {
      format: "speedscope",
      dataset: { kind: "profile", samples, unit, truncation: profileTruncation(false, nameCut) },
    };
  },
};
