// contracts §5.12: SVG -> PNG with @resvg/resvg-wasm and the bundled fonts only. No network, no system fonts.
// Errors carry fixed messages (no paths, no resvg text). A size refusal carries `code: "E_OUTPUT_TOO_LARGE"`, which the
// render stage maps (raster may import core types only, so it cannot throw MiravizError itself).
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import type { RasterizeFn } from "@miraviz/core";
import { fitZoom } from "./fit.js";

const FONT_FILES = ["Inter-Regular.ttf", "Inter-Bold.ttf", "JetBrainsMono-Regular.ttf"] as const;
const SCALE_MAX = 8;

const HERE = dirname(fileURLToPath(import.meta.url));

function hasFonts(dir: string): boolean {
  return FONT_FILES.every((f) => existsSync(join(dir, "fonts", f)));
}

/** The CLI bundle keeps its assets in `./assets` next to the .mjs (wasm included). From source, the package's own
 *  `../assets` is used and the wasm comes from the installed package. The source fallback never applies to a bundle. */
function defaultAssetsDir(): string {
  const bundled = join(HERE, "assets");
  if (hasFonts(bundled) && existsSync(join(bundled, "resvg.wasm"))) return bundled;
  if (basename(HERE) === "src") return join(HERE, "..", "assets");
  return bundled;
}

function wasmBytes(dir: string): Uint8Array {
  const bundled = join(dir, "resvg.wasm");
  const path = existsSync(bundled)
    ? bundled
    : createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm");
  return readFileSync(path);
}

let wasm: Promise<void> | undefined;
/** Initialised once per process; a failure is not cached. initWasm is never called again after it succeeded. */
function initOnce(dir: string): Promise<void> {
  if (wasm === undefined) {
    const p: Promise<void> = Promise.resolve()
      .then(() => initWasm(wasmBytes(dir)))
      .catch((e: unknown) => {
        if (wasm === p) wasm = undefined;
        throw e;
      });
    wasm = p;
  }
  return wasm;
}

/** Only embedded images render: an `<image>` / `<feImage>` (any namespace prefix, e.g. `<svg:image>`) is removed unless
 *  it has an href and EVERY `href` / `xlink:href` attribute on it is a `data:image/` URI (C2-Q08, C3c Q05, D-151).
 *  The attribute must follow whitespace, so `data-href` does not count as the image's href. */
const HREF = /(?:^|\s)(?:[\w-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi;
function stripExternalImages(svg: string): string {
  return svg.replace(
    /<(?:[\w-]+:)?(?:image|feImage)\b(?:[^>"']|"[^"]*"|'[^']*')*?(?:\/>|>[\s\S]*?<\/(?:[\w-]+:)?(?:image|feImage)\s*>)/gi,
    (el) => {
      const open = /^<[^\s/>]+((?:[^>"']|"[^"]*"|'[^']*')*)/.exec(el)?.[1] ?? "";
      const hrefs = [...open.matchAll(HREF)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim());
      return hrefs.length > 0 && hrefs.every((h) => /^data:image\//i.test(h)) ? el : "";
    },
  );
}

/** A `<style>` block that references `url(`, `@import` or a character reference (`&#`, decoded before CSS parsing,
 *  so `@&#x69;mport` is `@import`) could load external resources: refused (D-151). An unterminated `<style>` is
 *  checked to the end of the input. */
const STYLE_BLOCK = /<(?:[\w-]+:)?style\b[^>]*>([\s\S]*?)(?:<\/(?:[\w-]+:)?style\s*>|$)/gi;
function hasExternalStyle(svg: string): boolean {
  for (const m of svg.matchAll(STYLE_BLOCK)) {
    if (/url\s*\(|@import|&#|\\/i.test(m[1] ?? "")) return true;
  }
  return false;
}

const fail = (message: string, code?: string): Error =>
  Object.assign(new Error(message), code === undefined ? {} : { code });

export function createRasterizer(assetsDir: string = defaultAssetsDir()): RasterizeFn {
  let fonts: Promise<Uint8Array[]> | undefined;
  const loadFonts = (): Promise<Uint8Array[]> => {
    if (fonts === undefined) {
      const p: Promise<Uint8Array[]> = Promise.resolve()
        .then(() =>
          FONT_FILES.map((f) => new Uint8Array(readFileSync(join(assetsDir, "fonts", f)))),
        )
        .catch((e: unknown) => {
          if (fonts === p) fonts = undefined;
          throw e;
        });
      fonts = p;
    }
    return fonts;
  };

  return async (svg, opts) => {
    const scale = opts?.scale ?? 2;
    if (!Number.isFinite(scale) || scale <= 0 || scale > SCALE_MAX) {
      throw fail(`raster: scale must be in (0, ${SCALE_MAX}]`);
    }
    let fontBuffers: Uint8Array[];
    try {
      await initOnce(assetsDir);
      fontBuffers = await loadFonts();
    } catch {
      throw fail("raster: cannot initialise resvg");
    }
    if (hasExternalStyle(svg)) throw fail("raster: cannot render the SVG");
    const source = stripExternalImages(svg);
    const make = (zoom: number): InstanceType<typeof Resvg> =>
      new Resvg(source, {
        fitTo: { mode: "zoom", value: zoom },
        font: {
          loadSystemFonts: false,
          fontBuffers,
          defaultFontFamily: "Inter",
          sansSerifFamily: "Inter",
          monospaceFamily: "JetBrains Mono",
        },
      });
    let resvg: InstanceType<typeof Resvg> | undefined;
    try {
      resvg = make(scale);
      // D-81/D-150: an image over the caps even at scale 1 is refused; otherwise the scale is lowered (never below
      // what fits) so a tall waterfall still renders. Deterministic: pure arithmetic on the intrinsic size (fit.ts).
      const zoom = fitZoom(resvg.width, resvg.height, scale);
      if (zoom === null) throw fail("raster: image too large", "E_OUTPUT_TOO_LARGE");
      if (zoom !== scale) {
        resvg.free();
        resvg = undefined;
        resvg = make(zoom);
      }
      const img = resvg.render();
      try {
        return img.asPng();
      } finally {
        img.free();
      }
    } catch (e) {
      if ((e as { code?: string }).code === "E_OUTPUT_TOO_LARGE") throw e;
      throw fail("raster: cannot render the SVG");
    } finally {
      resvg?.free();
    }
  };
}

export const rasterize: RasterizeFn = createRasterizer();
