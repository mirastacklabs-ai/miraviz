import { describe, expect, it } from "vitest";
import { collapsedAdapter } from "../src/formats/collapsed.js";
import { OPTS, chunks, one } from "./helpers.js";

const parse = (t: string, opts = OPTS) => collapsedAdapter.parse(chunks(t, 5), opts);
const enc = (t: string) => ({ head: new TextEncoder().encode(t) });
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string }> }) => e.diagnostics[0]?.code,
  );

describe("collapsed adapter", () => {
  it("parses stacks, sums duplicates in first-seen order, handles CRLF, BOM, blank lines", async () => {
    const r = await parse("﻿a;b;c 3\r\n\nd 5\na;b;c 4\nsp ace;x 1\n");
    expect(r).toEqual({
      format: "collapsed",
      dataset: {
        kind: "profile",
        unit: "count",
        truncation: { truncated: false, hits: [] },
        samples: [
          { stack: ["a", "b", "c"], value: 7 },
          { stack: ["d"], value: 5 },
          { stack: ["sp ace", "x"], value: 1 },
        ],
      },
    });
  });
  it("handles a final line without newline and drops zero counts", async () => {
    const r = await parse("a 0\nb 2");
    expect((r.dataset as { samples: unknown[] }).samples).toEqual([{ stack: ["b"], value: 2 }]);
  });
  it("is deterministic across chunking", async () => {
    const t = "a;b 1\nc 2\na;b 3\n";
    expect(JSON.stringify(await parse(t))).toBe(
      JSON.stringify(await collapsedAdapter.parse(chunks(t, 1), OPTS)),
    );
  });
  it.each([
    ["a;b notanumber\n"],
    ["a;b 1\njust text\n"],
    ["a;;b 1\n"],
    ["a 99999999999999999999\n"],
    ["a 1.5\n"],
    [""],
    ["\n\n"],
  ])("E_PARSE on malformed input %j", async (t) => {
    expect(await code(parse(t))).toBe("E_PARSE");
  });
  it("E_PARSE on invalid UTF-8 and on an overlong line", async () => {
    expect(
      await code(collapsedAdapter.parse(chunks(Uint8Array.of(0x61, 0xff, 0x20, 0x31), 2), OPTS)),
    ).toBe("E_PARSE");
    expect(await code(parse("a".repeat(1024 * 1024 + 10)))).toBe("E_PARSE");
  });
  it("enforces the 1 MiB line cap on every line, whatever the chunking", async () => {
    const long = `${"a".repeat(1024 * 1024 + 1)} 1\n`;
    const text = `ok 1\n${long}`;
    expect(await code(collapsedAdapter.parse(one(text), OPTS))).toBe("E_PARSE");
    expect(await code(collapsedAdapter.parse(chunks(text, 1), OPTS))).toBe("E_PARSE");
    expect(await code(collapsedAdapter.parse(chunks(text, 4096), OPTS))).toBe("E_PARSE");
    const fine = `${"a".repeat(1000)} 1\n`;
    expect(await code(collapsedAdapter.parse(chunks(fine, 1), OPTS))).toBe("ok");
  });
  it("E_PARSE when counts sum past 2^53", async () => {
    expect(await code(parse("a 9007199254740991\na 1\n"))).toBe("E_PARSE");
  });
  it("E_FILE_TOO_LARGE over the byte cap", async () => {
    expect(await code(parse("a;b 1\nc;d 2\n", { ...OPTS, maxBytes: 5 }))).toBe("E_FILE_TOO_LARGE");
  });
  it("detects per §5.1.1 row 16", () => {
    expect(collapsedAdapter.detect(enc("\nmain;foo 12\n"))).toBe(true);
    expect(collapsedAdapter.detect(enc("main;foo 12\r\n"))).toBe(true);
    expect(collapsedAdapter.detect(enc("a;b c\n"))).toBe(false);
    expect(collapsedAdapter.detect(enc(" a 1\n"))).toBe(false);
    expect(collapsedAdapter.detect(enc('{"a": 1}\n'))).toBe(false);
    expect(collapsedAdapter.detect(enc(""))).toBe(false);
  });

  it("frame names over 1024 code points are cut (with …) and flagged only when a kept line has one (Q03)", async () => {
    const long = "y".repeat(1_000_000); // ~1 MB frame, within the 1 MiB line cap
    const r = await parse(`root;${long} 2\nroot;${long}z 3\nroot;ok 1\n`);
    const cut = `${"y".repeat(1024)}…`;
    expect(r.dataset).toEqual({
      kind: "profile",
      unit: "count",
      truncation: { truncated: true, hits: [{ limit: "maxFrameNameLength", max: 1024 }] },
      samples: [
        { stack: ["root", cut], value: 5 }, // both long names cut to the same frame: they merge
        { stack: ["root", "ok"], value: 1 },
      ],
    });
    const quiet = await parse(`root;${long} 0\nroot;ok 1\n`); // zero count: not kept, no flag
    expect(quiet.dataset.truncation).toEqual({ truncated: false, hits: [] });
  });
});
