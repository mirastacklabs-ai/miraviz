import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rasterize } from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const golden = (f: string): string => readFileSync(join(ROOT, "tests", "golden", f), "utf8");
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const dims = (b: Uint8Array): [number, number] => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
};
const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("rasterize", () => {
  it("renders the multi-panel SVG at scale 2 (PNG header and dimensions)", async () => {
    const svg = golden("render/multipanel-light.svg");
    const png = await rasterize(svg, { scale: 2 });
    expect([...png.slice(0, 8)]).toEqual(SIG);
    expect(dims(png)).toEqual([2400, 1768]);
  });

  it("defaults to scale 2 and honours other scales", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"><rect width="10" height="5"/></svg>';
    expect(dims(await rasterize(svg))).toEqual([20, 10]);
    expect(dims(await rasterize(svg, { scale: 1 }))).toEqual([10, 5]);
  });

  it("is byte-identical across runs and has no time metadata", async () => {
    const svg = golden("render/multipanel-dark.svg");
    const a = await rasterize(svg, { scale: 2 });
    const b = await rasterize(svg, { scale: 2 });
    expect(sha(a)).toBe(sha(b));
    const text = Buffer.from(a).toString("latin1");
    expect(text).not.toMatch(/tIME|tEXt|zTXt|iTXt/);
  });

  it("matches the golden PNG hash (bundled fonts only)", async () => {
    const png = await rasterize(golden("render/multipanel-light.svg"), { scale: 2 });
    const expected = readFileSync(
      join(ROOT, "tests/golden/raster/multipanel-light.png.sha256"),
      "utf8",
    ).trim();
    expect(sha(png)).toBe(expected);
  });

  it("renders text with the bundled fonts, independent of the font stack tail", async () => {
    const mk = (family: string, w = 400): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><text x="4" y="28" font-size="24" font-weight="${w}" font-family="${family}">Hamburgefonts</text></svg>`;
    const inter = sha(await rasterize(mk("Inter, system-ui, sans-serif")));
    const bold = sha(await rasterize(mk("Inter, system-ui, sans-serif", 700)));
    const mono = sha(await rasterize(mk("JetBrains Mono, monospace")));
    const none = sha(
      await rasterize('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"/>'),
    );
    expect(new Set([inter, bold, mono, none]).size).toBe(4);
    // an unknown first family falls back to the bundled default (Inter), not to a system font
    expect(sha(await rasterize(mk("Nonexistent, sans-serif")))).toBe(inter);
  });

  it("rejects an invalid scale and an invalid SVG", async () => {
    await expect(rasterize("<svg/>", { scale: 0 })).rejects.toThrow(/scale/);
    await expect(rasterize("not svg")).rejects.toThrow();
  });

  it("does not use the network", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error("network used");
    }) as typeof fetch;
    try {
      await rasterize('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
    } finally {
      globalThis.fetch = real;
    }
  });
});
