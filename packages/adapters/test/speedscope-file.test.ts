// E3 (D-185) through parseFile: the real file handle, concurrent positional readers and cleanup. The registry's
// speedscope adapter is swapped for one with a 200-byte whole-profile cap so a small file takes the streamed path.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_LIMITS, MAX_FILE_BYTES } from "@miraviz/core";
import type { Adapter } from "@miraviz/core";
import { parseFile } from "../src/index.js";
import { speedscopeAdapter } from "../src/formats/speedscope.js";
import { OPTS, chunks } from "./helpers.js";

/** Runs before the nth call of `reread` (1 = the first pass), when set. */
const hook = vi.hoisted(() => ({ beforeReread: undefined as undefined | ((n: number) => void) }));

vi.mock("../src/registry.js", async (orig) => {
  const real = await orig<typeof import("../src/registry.js")>();
  const sp = await import("../src/formats/speedscope.js");
  const small = sp.createSpeedscopeAdapter({ wholeProfileBytes: 200 });
  const wrapped: Adapter = {
    ...small,
    parse(input, opts) {
      let n = 0;
      const reread = opts.reread;
      return small.parse(input, {
        ...opts,
        ...(reread === undefined
          ? {}
          : {
              reread: () => {
                hook.beforeReread?.(++n);
                return reread();
              },
            }),
      });
    },
  };
  return { ...real, ADAPTERS: real.ADAPTERS.map((a) => (a.format === "speedscope" ? wrapped : a)) };
});

const SCHEMA = "https://www.speedscope.app/file-format-schema.json";
const frames = [{ name: "main" }, { name: "work" }, { name: "leaf" }];
const doc = (n: number, extra: object = {}) =>
  JSON.stringify({
    $schema: SCHEMA,
    shared: { frames },
    profiles: [
      {
        type: "sampled",
        unit: "milliseconds",
        samples: Array.from({ length: n }, (_, i) => [0, i % 3]),
        weights: Array.from({ length: n }, (_, i) => (i % 4) + 1),
        ...extra,
      },
    ],
  });
const fds = (): number | undefined => {
  try {
    return readdirSync("/proc/self/fd").length;
  } catch {
    return undefined;
  }
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics: Array<{ code: string; message: string }> }) =>
      `${e.diagnostics[0]?.code}: ${e.diagnostics[0]?.message}`,
  );

describe("speedscope streamed mode through parseFile", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "miraviz-e3-file-"));
    hook.beforeReread = undefined;
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  const load = () => parseFile("p.json", { cwd, limits: FILE_LIMITS, maxBytes: MAX_FILE_BYTES });

  it("samples and weights are read by two concurrent readers on one handle, as the whole path would", async () => {
    const t = doc(300);
    writeFileSync(join(cwd, "p.json"), t);
    const r = await load();
    const whole = await speedscopeAdapter.parse(chunks(t, 1 << 20), OPTS);
    expect(JSON.stringify(r.dataset)).toBe(JSON.stringify(whole.dataset));
  });

  it("closes the handle after an error in pass 2", async () => {
    // A sample naming an unknown frame is only seen when pass 2 steps it.
    const t = doc(300, { samples: Array.from({ length: 300 }, (_, i) => (i === 250 ? [9] : [0])) });
    writeFileSync(join(cwd, "p.json"), t);
    const before = fds();
    const msg = await code(load());
    expect(msg).toMatch(/^E_PARSE: .*references an unknown frame/);
    if (before !== undefined) expect(fds()).toBe(before);
  });

  it("a file rewritten between the passes is E_PARSE changed", async () => {
    writeFileSync(join(cwd, "p.json"), doc(300));
    hook.beforeReread = (n) => {
      if (n === 2) writeFileSync(join(cwd, "p.json"), doc(200)); // before the samples reader opens
    };
    expect(await code(load())).toMatch(/^E_PARSE: .*changed while it was read/);
  });
});
