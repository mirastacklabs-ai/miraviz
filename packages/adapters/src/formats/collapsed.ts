import { MiravizError } from "@miraviz/core";
import type { Adapter, ProfileSample } from "@miraviz/core";
import { NO_TRUNCATION, capBytes, headText } from "./profile-common.js";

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

    const handle = (raw: string): void => {
      lineNo++;
      let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (first) {
        first = false;
        if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      }
      if (line.trim() === "") return;
      const m = LINE.exec(line);
      if (!m) throw bad(`line ${lineNo} is not "<frame>;<frame> <count>"`);
      sawStack = true;
      const stack = (m[1] as string).split(";");
      if (stack.some((f) => f === "")) throw bad(`line ${lineNo} has an empty frame`);
      const value = Number(m[2]);
      if (!Number.isSafeInteger(value)) throw bad(`line ${lineNo} has a count that is too large`);
      if (value <= 0) return;
      const key = stack.join(";");
      const hit = byStack.get(key);
      if (hit) hit.value += value;
      else byStack.set(key, { stack, value });
    };
    const feed = (text: string): void => {
      const parts = (carry + text).split("\n");
      carry = parts.pop() as string;
      carryBytes = Buffer.byteLength(carry);
      if (carryBytes > MAX_LINE_BYTES)
        throw bad(`line ${lineNo + 1} is longer than ${MAX_LINE_BYTES} bytes`);
      for (const p of parts) handle(p);
    };

    try {
      for await (const chunk of capBytes(input, opts.maxBytes)) {
        feed(decoder.decode(chunk, { stream: true }));
      }
      feed(decoder.decode());
    } catch (e) {
      if (e instanceof TypeError) throw new MiravizError("E_PARSE", "invalid UTF-8 in input");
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
        truncation: NO_TRUNCATION,
      },
    };
  },
};
