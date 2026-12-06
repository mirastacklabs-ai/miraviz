// contracts §5.12: SVG -> PNG with @resvg/resvg-wasm and the bundled fonts only. No network, no system fonts.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import type { RasterizeFn } from "@miraviz/core";

const FONT_FILES = ["Inter-Regular.ttf", "Inter-Bold.ttf", "JetBrainsMono-Regular.ttf"] as const;
const SCALE_MAX = 8;

/** Where the assets live: next to the CLI bundle (`plugin/bin/assets`, copied by the cli build) or, when running
 *  from source, in `packages/raster/assets`. */
function assetsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const d of [join(here, "assets"), join(here, "..", "assets")]) {
    if (existsSync(join(d, "fonts", FONT_FILES[0]))) return d;
  }
  throw new Error("raster: bundled fonts not found");
}

/** The wasm sits next to the fonts in the bundle; from source it is taken from the installed package. */
function wasmPath(dir: string): string {
  const bundled = join(dir, "resvg.wasm");
  if (existsSync(bundled)) return bundled;
  return createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm");
}

interface Loaded {
  fonts: Uint8Array[];
}
let loading: Promise<Loaded> | undefined;

function load(): Promise<Loaded> {
  loading ??= (async () => {
    const dir = assetsDir();
    await initWasm(readFileSync(wasmPath(dir)));
    return { fonts: FONT_FILES.map((f) => new Uint8Array(readFileSync(join(dir, "fonts", f)))) };
  })();
  // A failed init is not cached: the next call retries.
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

export const rasterize: RasterizeFn = async (svg, opts) => {
  const scale = opts?.scale ?? 2;
  if (!Number.isFinite(scale) || scale <= 0 || scale > SCALE_MAX) {
    throw new Error(`raster: scale must be in (0, ${SCALE_MAX}]`);
  }
  let fonts: Uint8Array[];
  try {
    ({ fonts } = await load());
  } catch (e) {
    throw new Error(
      `raster: cannot initialise resvg (${e instanceof Error ? e.message : "unknown"})`,
    );
  }
  const resvg = new Resvg(svg, {
    fitTo: { mode: "zoom", value: scale },
    font: {
      loadSystemFonts: false,
      fontBuffers: fonts,
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      monospaceFamily: "JetBrains Mono",
    },
  });
  try {
    const img = resvg.render();
    try {
      return img.asPng();
    } finally {
      img.free();
    }
  } finally {
    resvg.free();
  }
};
