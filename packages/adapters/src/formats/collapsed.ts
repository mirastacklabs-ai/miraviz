import { MiravizError } from "@miraviz/core";
import type { Adapter, ProfileSample } from "@miraviz/core";
import { countBytes } from "../util/bytes.js";
import {
  MAX_STACK_DEPTH,
  MAX_TOTAL_FRAMES,
  SAMPLE_FRAME_COST,
  addSafe,
  cutFrameName,
  headText,
  profileTruncation,
} from "./profile-common.js";

const MAX_LINE_BYTES = 1024 * 1024;
const LINE = /^(\S.*) (\d+)$/;

function bad(detail: string): MiravizError {
  return new MiravizError("E_PARSE", `invalid collapsed: ${detail}`);
}

export const collapsedAdapter: Adapter = {
  format: "collapsed",
  kind: "profile",
  detect({ head }) {
    try {
      for (const raw of headText(head).split("\n")) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line.trim() === "") continue;
        return LINE.test(line);
      }
    } catch {
      /* never throws */
    }
    return false;
  },
  async parse(input, opts) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const byStack = new Map<string, ProfileSample>();
    let lineNo = 0;
    let carry = "";
    let carryBytes = 0;
    let first = true;
    let sawStack = false;
    let total = 0;
    let nameCut = false;
    let depthCut = false;
    let spent = false; // the frame budget refused a new stack: later lines only merge into kept ones
    let frameBudget = MAX_TOTAL_FRAMES;

    const handle = (raw: string): void => {
      lineNo++;
      let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (first) {
        first = false;
        if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      }
      if (line.trim() === "") return;
      if (raw.length > MAX_LINE_BYTES || Buffer.byteLength(raw) > MAX_LINE_BYTES)
        throw bad(`line ${lineNo} is longer than ${MAX_LINE_BYTES} bytes`);
      const m = LINE.exec(line);
      if (!m) throw bad(`line ${lineNo} is not "<frame>;<frame> <count>"`);
      sawStack = true;
      let stack = (m[1] as string).split(";");
      if (stack.some((f) => f === "")) throw bad(`line ${lineNo} has an empty frame`);
      const value = Number(m[2]);
      if (!Number.isSafeInteger(value)) throw bad(`line ${lineNo} has a count that is too large`);
      if (value <= 0) return;
      // D-115 bounds (D-130): the root-most MAX_STACK_DEPTH frames are kept; frame names over MAX_FRAME_NAME code
      // points are cut; both before the merge key is built, so stacks equal after cutting merge.
      const deep = stack.length > MAX_STACK_DEPTH;
      if (deep) stack = stack.slice(0, MAX_STACK_DEPTH);
      let lineCut = false;
      for (let i = 0; i < stack.length; i++) {
        const f = stack[i] as string;
        const c = cutFrameName(f);
        if (c !== f) {
          stack[i] = c;
          lineCut = true;
        }
      }
      const key = stack.join(";");
      const hit = byStack.get(key);
      if (hit === undefined) {
        // A new stack costs its length + SAMPLE_FRAME_COST against MAX_TOTAL_FRAMES (D-115).
        if (spent) return;
        if (stack.length + SAMPLE_FRAME_COST > frameBudget) {
          spent = true;
          depthCut = true;
          return;
        }
        frameBudget -= stack.length + SAMPLE_FRAME_COST;
        byStack.set(key, { stack, value: 0 });
      }
      total = addSafe(total, value, "collapsed");
      (byStack.get(key) as ProfileSample).value += value;
      if (deep) depthCut = true;
      if (lineCut) nameCut = true;
    };
    const feed = (text: string): void => {
      if (!text.includes("\n")) {
        // No line break: just extend the partial line (no re-splitting, so 1-byte chunks stay linear).
        carry += text;
        carryBytes += Buffer.byteLength(text);
      } else {
        const parts = (carry + text).split("\n");
        carry = parts.pop() as string;
        carryBytes = Buffer.byteLength(carry);
        for (const p of parts) handle(p);
      }
      if (carryBytes > MAX_LINE_BYTES)
        throw bad(`line ${lineNo + 1} is longer than ${MAX_LINE_BYTES} bytes`);
    };

    try {
      for await (const chunk of countBytes(input, opts.maxBytes)) {
        feed(decoder.decode(chunk, { stream: true }));
      }
      feed(decoder.decode());
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_ENCODING_INVALID_ENCODED_DATA")
        throw new MiravizError("E_PARSE", "invalid UTF-8 in input");
      throw e;
    }
    if (carry !== "") handle(carry);
    if (!sawStack) throw bad("no stack lines");
    return {
      format: "collapsed",
      dataset: {
        kind: "profile",
        samples: [...byStack.values()],
        unit: "count",
        truncation: profileTruncation(depthCut, nameCut),
      },
    };
  },
};
