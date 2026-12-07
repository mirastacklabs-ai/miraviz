import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectGolden } from "../../../tests/support/golden.js";
import { createRasterizer, rasterize } from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const golden = (f: string): string => readFileSync(join(ROOT, "tests", "golden", f), "utf8");
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const dims = (b: Uint8Array): [number, number] => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
};
const chunks = (b: Uint8Array): string[] => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: string[] = [];
  for (let o = 8; o < b.length;) {
    out.push(Buffer.from(b.subarray(o + 4, o + 8)).toString("latin1"));
    o += 12 + v.getUint32(o);
  }
  return out;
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
    expect(chunks(a)).not.toEqual(expect.arrayContaining(["tIME"]));
    for (const c of chunks(a))
      expect([
        "IHDR",
        "PLTE",
        "IDAT",
        "IEND",
        "pHYs",
        "sRGB",
        "gAMA",
        "cHRM",
        "bKGD",
        "tRNS",
      ]).toContain(c);
  });

  it.each(["light", "dark"])(
    "matches the golden PNG hash (%s, bundled fonts only)",
    async (theme) => {
      const png = await rasterize(golden(`render/multipanel-${theme}.svg`), { scale: 2 });
      expectGolden(`raster/multipanel-${theme}.png.sha256`, `${sha(png)}\n`);
    },
  );

  it.each(["light", "dark"])(
    "matches the golden hash of the narrow 3-column PNG (%s)",
    async (theme) => {
      const png = await rasterize(golden(`render/multipanel3-${theme}.svg`), { scale: 2 });
      expectGolden(`raster/multipanel3-${theme}.png.sha256`, `${sha(png)}\n`);
    },
  );

  it("the dark PNG differs from the light one and is byte-identical across runs", async () => {
    const dark = await rasterize(golden("render/multipanel-dark.svg"), { scale: 2 });
    const light = await rasterize(golden("render/multipanel-light.svg"), { scale: 2 });
    expect(sha(dark)).not.toBe(sha(light));
    expect(sha(await rasterize(golden("render/multipanel-dark.svg"), { scale: 2 }))).toBe(
      sha(dark),
    );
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

  it("refuses an oversize image before rendering (E_OUTPUT_TOO_LARGE marker)", async () => {
    const mk = (w: number, h: number): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`;
    for (const [w, h, scale] of [
      [40000, 40000, 2],
      [17000, 10, 1],
      [9000, 9000, 1],
    ] as const) {
      await expect(rasterize(mk(w, h), { scale }), `${w}x${h}@${scale}`).rejects.toMatchObject({
        code: "E_OUTPUT_TOO_LARGE",
      });
    }
    // exactly at the per-side cap and under the pixel cap is fine
    expect(dims(await rasterize(mk(8192, 4), { scale: 2 }))).toEqual([16384, 8]);
  });

  it("lowers the scale to fit instead of refusing (C2-Q01, D-150)", async () => {
    const [w, h] = dims(
      await rasterize(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10186"><rect width="5" height="5"/></svg>',
        { scale: 2 },
      ),
    );
    expect(h).toBeLessThanOrEqual(16384);
    expect(h).toBeGreaterThan(10186); // still above scale 1
    expect(w).toBeGreaterThan(1000);
    const again = await rasterize(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="10186"><rect width="5" height="5"/></svg>',
      { scale: 2 },
    );
    expect(dims(again)).toEqual([w, h]);
  });

  it("removes svg:image, feImage and refuses style blocks with url() or @import (C2-Q08)", async () => {
    const base = (inner: string): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><rect width="20" height="20" fill="#fff"/>${inner}</svg>`;
    const plain = sha(await rasterize(base("")));
    for (const inner of [
      '<svg:image href="file:///etc/passwd" width="20" height="20"/>',
      '<filter id="f"><feImage href="http://127.0.0.1:1/x.png"/></filter>',
    ]) {
      expect(sha(await rasterize(base(inner))), inner).toBe(plain);
    }
    for (const inner of [
      "<style>@import url(http://127.0.0.1:1/x.css);</style>",
      "<style>rect{fill:url(http://127.0.0.1:1/x)}</style>",
      "<style>@import 'http://127.0.0.1:1/x.css';</style>",
    ]) {
      await expect(rasterize(base(inner)), inner).rejects.toThrow(/cannot render/);
    }
    await rasterize(base("<style>rect{fill:#fff}</style>"));
  });

  it("every href of an image must be data:image/; style entity escapes are refused (C3c Q05)", async () => {
    const base = (inner: string): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><rect width="20" height="20" fill="#fff"/>${inner}</svg>`;
    const plain = sha(await rasterize(base("")));
    const px =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    for (const inner of [
      `<image data-href="${px}" href="http://127.0.0.1:1/a.png" width="20" height="20"/>`,
      `<image href="${px}" xlink:href="http://127.0.0.1:1/a.png" width="20" height="20"/>`,
      `<image xlink:href="${px}" href="file:///etc/passwd" width="20" height="20"/>`,
    ]) {
      expect(sha(await rasterize(base(inner))), inner).toBe(plain);
    }
    for (const inner of [
      "<style>@&#x69;mport 'http://127.0.0.1:1/x.css';</style>",
      "<style>rect{fill:u&#114;l(http://127.0.0.1:1/x)}</style>",
    ]) {
      await expect(rasterize(base(inner)), inner).rejects.toThrow(/cannot render/);
    }
  });

  // resvg rounds the scaled size to the nearest pixel (3.3 -> 3, 7.7 -> 8); fit.ts bounds it by the ceiling.
  it("the pixmap is at most ceil(w x zoom) by ceil(h x zoom), as fit.ts assumes (C3c Q06)", async () => {
    for (const [w, h, s] of [
      [3, 7, 1.1],
      [5, 9, 1.5],
      [1000, 10186, 1.6083],
    ] as const) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`;
      const [pw, ph] = dims(await rasterize(svg, { scale: s }));
      expect(pw).toBeLessThanOrEqual(Math.ceil(w * s));
      expect(ph).toBeLessThanOrEqual(Math.ceil(h * s));
      expect(pw).toBeGreaterThanOrEqual(Math.floor(w * s));
      expect(ph).toBeGreaterThanOrEqual(Math.floor(h * s));
    }
  });

  it("errors have fixed messages (no paths, no raw resvg text)", async () => {
    const e = (await rasterize("not svg").catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("raster: cannot render the SVG");
    expect((e as { code?: string }).code).toBeUndefined();
  });

  it("file and network images are inert; data images still render", async () => {
    const base = (inner: string): string =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><rect width="20" height="20" fill="#fff"/>${inner}</svg>`;
    const plain = sha(await rasterize(base("")));
    for (const inner of [
      '<image href="file:///etc/passwd" width="20" height="20"/>',
      '<image xlink:href="http://127.0.0.1:1/x.png" width="20" height="20"></image>',
      "<image href='/etc/passwd' width='20' height='20'/>",
    ]) {
      expect(sha(await rasterize(base(inner))), inner).toBe(plain);
    }
    const px =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect(sha(await rasterize(base(`<image href="${px}" width="20" height="20"/>`)))).not.toBe(
      plain,
    );
  });

  it("missing fonts fail with a fixed error and recover once restored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "miraviz-assets-"));
    try {
      const r = createRasterizer(dir);
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
      const e = (await r(svg).catch((x: unknown) => x)) as Error;
      expect(e.message).toBe("raster: cannot initialise resvg");
      expect(e.message).not.toContain(dir);
      mkdirSync(join(dir, "fonts"));
      cpSync(join(ROOT, "packages", "raster", "assets", "fonts"), join(dir, "fonts"), {
        recursive: true,
      });
      expect(dims(await r(svg))).toEqual([8, 8]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
