// D-117: the pprof adapter leaks no stream when it stops early or throws. The caller's input iterator is closed (its
// finally runs) and the internal gunzip pipeline is destroyed in a `finally`.
import { describe, expect, it, vi } from "vitest";
import type { Gunzip } from "node:zlib";
import { pprofAdapter } from "../src/formats/pprof.js";
import { cpuPprof, gz } from "./helpers.js";

const gunzips: Gunzip[] = [];
vi.mock("node:zlib", async (importOriginal) => {
  const z = await importOriginal<typeof import("node:zlib")>();
  return {
    ...z,
    createGunzip: (...a: Parameters<typeof z.createGunzip>) => {
      const g = z.createGunzip(...a);
      gunzips.push(g);
      return g;
    },
  };
});

/** Yields `data` in 1 KiB chunks and records whether its finally ran (the iterator was closed or finished). */
function tracked(data: Uint8Array, failAfter?: number) {
  const state = { closed: false, pulled: 0 };
  async function* gen(): AsyncGenerator<Uint8Array> {
    try {
      for (let o = 0; o < data.byteLength; o += 1024) {
        if (failAfter !== undefined && state.pulled >= failAfter) throw new Error("source failed");
        state.pulled++;
        yield data.subarray(o, o + 1024);
      }
    } finally {
      state.closed = true;
    }
  }
  return { input: gen(), state };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { diagnostics?: Array<{ code: string }>; message?: string }) =>
      e.diagnostics?.[0]?.code ?? e.message,
  );
const opts = (maxBytes: number) => ({ limits: {} as never, maxBytes });

describe("pprof stream cleanup (D-117)", () => {
  it("early exit on the byte cap closes the input iterator before the rest is read", async () => {
    const { input, state } = tracked(new Uint8Array(64 * 1024));
    expect(await code(pprofAdapter.parse(input, opts(4096)))).toBe("E_FILE_TOO_LARGE");
    expect(state.closed).toBe(true);
    expect(state.pulled).toBe(5); // stopped at the first chunk past 4 KiB
  });

  it("a throwing input rejects parse and leaves no open iterator", async () => {
    const { input, state } = tracked(new Uint8Array(8 * 1024), 3);
    expect(await code(pprofAdapter.parse(input, opts(1 << 20)))).toBe("source failed");
    expect(state.closed).toBe(true);
  });

  it("a gzip bomb past the cap destroys the gunzip stream", async () => {
    gunzips.length = 0;
    const { input, state } = tracked(gz(new Uint8Array(4 << 20)));
    expect(await code(pprofAdapter.parse(input, opts(1 << 20)))).toBe("E_FILE_TOO_LARGE");
    expect(state.closed).toBe(true);
    expect(gunzips).toHaveLength(1);
    expect(gunzips[0]?.destroyed).toBe(true);
  });

  it("corrupt gzip is E_PARSE and destroys the gunzip stream", async () => {
    gunzips.length = 0;
    const bad = gz(cpuPprof()).slice(0, 40);
    bad[30] = (bad[30] as number) ^ 0xff;
    const { input } = tracked(bad);
    expect(await code(pprofAdapter.parse(input, opts(1 << 20)))).toBe("E_PARSE");
    expect(gunzips[0]?.destroyed).toBe(true);
  });

  it("a successful gzip parse leaves the gunzip stream destroyed too", async () => {
    gunzips.length = 0;
    const { input, state } = tracked(gz(cpuPprof()));
    expect(await code(pprofAdapter.parse(input, opts(1 << 20)))).toBe("ok");
    expect(state.closed).toBe(true);
    expect(gunzips[0]?.destroyed).toBe(true);
  });
});
