// Owning task: P3 (render: validate, load, transforms, downsample, payload, outputs). Contracts §5.10 "render".
// Never touches the network and never calls the clock.
import { lstat, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  Diagnostic,
  PageConfig,
  PageData,
  PanelDataset,
  PanelPayload,
  PipelineDeps,
  RenderOptions,
  RenderResult,
} from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { sanitizeText } from "../helpers/text.js";
import { sortDiagnostics } from "../validator/run.js";
import { composeSvg, serializeSvg } from "../svg/index.js";
import { buildPanel, type PanelInput } from "./panel-payload.js";
import { checkWriteTarget, inside, relPosix } from "./paths.js";
import { headerRange, headerSources, metaLine } from "./render-load.js";
import { validateDetailed } from "./validate.js";

/** Output cap per file (contracts §5.10). */
const OUTPUT_MAX_BYTES = 25 * 1024 * 1024;
const FORMAT_ORDER = ["html", "svg", "png"] as const;

/** `<specName>`: basename without `.miraviz.json`, else without `.json`. */
function specNameOf(specPath: string): string {
  const base = basename(specPath);
  if (base.endsWith(".miraviz.json") && base.length > ".miraviz.json".length) {
    return base.slice(0, -".miraviz.json".length);
  }
  return base.endsWith(".json") && base.length > ".json".length
    ? base.slice(0, -".json".length)
    : base;
}

function pathError(shown: string, detail: string): MiravizError {
  return new MiravizError("E_PATH", `output path "${sanitizeText(shown, 200)}" ${detail}`, {
    suggestion: "pick a directory with --out",
  });
}

let tempCounter = 0;
/** A unique temp name next to the target (never a predictable one that could be planted as a symlink). */
const tempName = (abs: string): string =>
  join(dirname(abs), `.${basename(abs)}.${process.pid}-${tempCounter++}.tmp`);

const internal = (): MiravizError =>
  new MiravizError("E_INTERNAL", "internal error", {
    suggestion: "please report this with the spec",
  });

export async function render(
  deps: PipelineDeps,
  specPath: string,
  opts: RenderOptions,
): Promise<RenderResult> {
  const { cwd } = deps;

  // 1. validate (all phases, shared loader); any error aborts with no output.
  const validated = await validateDetailed(deps, specPath);
  const errors = validated.all.filter((d) => d.severity === "error");
  if (errors.length > 0) throw new MiravizError(errors);
  const { spec, loaded, panels, specFile } = validated;
  if (spec === undefined || loaded === undefined || panels === undefined) throw internal();
  const warnings: Diagnostic[] = validated.all.filter((d) => d.severity === "warning");
  const specAbs = resolve(cwd, specPath);

  // 2. output location.
  const formats = FORMAT_ORDER.filter((f) =>
    opts.formats.length === 0 ? f === "html" : opts.formats.includes(f),
  );
  const outDir = opts.outDir !== undefined ? resolve(cwd, opts.outDir) : dirname(specAbs);
  if (opts.outDir !== undefined) {
    if (opts.outDir.includes("\0")) throw pathError("", "contains a NUL byte");
    try {
      if (!(await stat(outDir)).isDirectory()) throw pathError(opts.outDir, "is not a directory");
    } catch (e) {
      if (e instanceof MiravizError) throw e;
      // does not exist yet (created at write time) or is unreadable; mkdir reports the latter.
    }
  }
  const name = specNameOf(specAbs);
  const targets = formats.map((format) => ({ format, abs: join(outDir, `${name}.${format}`) }));
  if (opts.outDir === undefined) for (const t of targets) await checkWriteTarget(cwd, t.abs);

  // 3. downsample (the transforms ran in validate).
  const themeName = opts.theme ?? spec.theme ?? "light";
  const theme = deps.themes[themeName];
  const panelInputs: PanelInput[][] = spec.panels.map((panel, pi) => {
    const inputs = panels[pi]?.inputs ?? [];
    return inputs.map((input) => {
      const outcome = input.outcome;
      if (outcome === null) throw internal();
      if (!outcome.ok) {
        // validate reports E_TRANSFORM_KIND; any other transform failure still aborts, with the full pointer.
        throw new MiravizError([
          { ...outcome.error, pointer: `/panels/${pi}/transform${outcome.error.pointer}` },
        ]);
      }
      const data: PanelDataset = deps.transform.downsample(outcome.output, panel.chart);
      return {
        dataId: input.dataId,
        data,
        range: loaded.ranges[input.dataId] ?? null,
        ...(outcome.notices !== undefined ? { notices: outcome.notices } : {}),
      };
    });
  });

  // 4. page-level pieces.
  const columns = spec.layout?.columns ?? 1;
  const sources = headerSources(spec, loaded);
  const { range, rangeText } = headerRange(loaded);
  const gap = theme.space.gap;
  const pad = theme.space.panelPadding;
  const width = theme.size.pageWidth;
  const bodyWidth = (width - (columns + 1) * gap) / columns - 2 * pad;

  // 5. build outputs in memory (nothing is written unless all succeed and fit the cap).
  const files: Array<{ format: "html" | "svg" | "png"; abs: string; bytes: Uint8Array }> = [];
  const enc = new TextEncoder();
  const panelWarnings = new Map<string, Diagnostic>();
  const collect = (p: PanelPayload): void => {
    for (const w of p.data.warnings)
      if (!panelWarnings.has(w.pointer)) panelWarnings.set(w.pointer, w);
  };
  const tooLarge = (format: string): MiravizError =>
    new MiravizError("E_OUTPUT_TOO_LARGE", `${format} output is larger than 25 MiB`, {
      suggestion: "aggregate in the query, narrow the range or drop panels",
    });
  /** C2-Q05: each output is size-checked as soon as it is built; the SVG text before it is rasterized too. */
  const push = (format: "html" | "svg" | "png", abs: string, bytes: Uint8Array): void => {
    if (bytes.length > OUTPUT_MAX_BYTES) throw tooLarge(format);
    files.push({ format, abs, bytes });
  };
  let svg: string | undefined;
  const svgText = (): string => {
    if (svg === undefined) {
      const built = spec.panels.map((panel, i) =>
        buildPanel(deps, theme, panel, panelInputs[i] as PanelInput[], {
          target: "svg",
          panelIndex: i,
          bodyWidth,
        }),
      );
      for (const b of built) collect(b.payload);
      svg = serializeSvg(
        composeSvg({
          width,
          columns,
          theme,
          header: { title: spec.title, ask: spec.ask, meta: metaLine(sources, rangeText) },
          panels: spec.panels.map((panel, i) => {
            const b = built[i] as NonNullable<(typeof built)[number]>;
            return {
              title: panel.title,
              rationale: panel.rationale,
              body: b.body as NonNullable<typeof b.body>,
              height: b.payload.config.height,
            };
          }),
        }),
      );
      if (enc.encode(svg).length > OUTPUT_MAX_BYTES) throw tooLarge("svg"); // UTF-8 bytes (C3c Q07)
    }
    return svg;
  };

  for (const t of targets) {
    if (t.format === "html") {
      const payloads: PanelPayload[] = spec.panels.map(
        (panel, i) =>
          buildPanel(deps, theme, panel, panelInputs[i] as PanelInput[], {
            target: "html",
            panelIndex: i,
            bodyWidth,
          }).payload,
      );
      for (const p of payloads) collect(p);
      const config: PageConfig = {
        v: 1,
        mode: "snapshot",
        version: deps.version,
        title: spec.title,
        ask: spec.ask,
        theme: themeName,
        tokens: theme,
        columns,
        header: { sources, range, rangeText },
        panels: payloads.map((p) => p.config),
      };
      const data: PageData = { v: 1, panels: Object.create(null) as PageData["panels"] };
      for (const p of payloads) data.panels[p.config.id] = p.data;
      push(
        "html",
        t.abs,
        enc.encode(deps.html.renderPage({ mode: "snapshot", config, data, version: deps.version })),
      );
    } else if (t.format === "svg") {
      push("svg", t.abs, enc.encode(svgText()));
    } else {
      push(
        "png",
        t.abs,
        await deps.raster.rasterize(svgText(), { scale: 2 }).catch((e: unknown) => {
          // @miraviz/raster marks its size refusal with a code (it may not import MiravizError, §1.2).
          if ((e as { code?: unknown } | null)?.code === "E_OUTPUT_TOO_LARGE") {
            throw new MiravizError(
              "E_OUTPUT_TOO_LARGE",
              "png output would be too large to render",
              {
                suggestion: "aggregate in the query, narrow the range or drop panels",
              },
            );
          }
          throw e;
        }),
      );
    }
  }

  // 6. write (D-63): every output to an exclusive temp file first, then rename them together. Any failure removes
  //    the temps; an existing output is replaced only once all temps exist (a symlink at a target is replaced,
  //    never followed).
  if (opts.outDir !== undefined) {
    try {
      await mkdir(outDir, { recursive: true });
    } catch {
      throw pathError(opts.outDir, "cannot be created");
    }
  }
  for (const f of files) {
    // A directory at a target would fail the rename after other outputs were replaced: refuse it up front.
    const st = await lstat(f.abs).catch(() => undefined);
    if (st?.isDirectory()) throw pathError(relPosixOrAbs(cwd, f.abs), "is a directory");
  }
  const temps: Array<{ tmp: string; abs: string }> = [];
  try {
    for (const f of files) {
      const tmp = tempName(f.abs);
      temps.push({ tmp, abs: f.abs });
      try {
        if (opts.outDir === undefined) await checkWriteTarget(cwd, tmp);
        await rm(tmp, { force: true });
        await writeFile(tmp, f.bytes, { flag: "wx" });
      } catch (e) {
        if (e instanceof MiravizError) throw e;
        throw pathError(relPosixOrAbs(cwd, f.abs), "cannot be written");
      }
    }
    for (const t of temps) {
      try {
        await rename(t.tmp, t.abs);
      } catch {
        throw pathError(relPosixOrAbs(cwd, t.abs), "cannot be written");
      }
    }
  } catch (e) {
    await Promise.all(temps.map((t) => rm(t.tmp, { force: true }).catch(() => undefined)));
    throw e;
  }
  const outputs: RenderResult["outputs"] = files.map((f) => ({
    format: f.format,
    file: relPosixOrAbs(cwd, f.abs),
    bytes: f.bytes.length,
  }));

  // D-64: panel W_TRUNCATED warnings join the result (one per dataId; entries validate already reported are kept once).
  const have = new Set(warnings.map((w) => `${w.code}\0${w.pointer}`));
  for (const w of panelWarnings.values()) {
    if (!have.has(`${w.code}\0${w.pointer}`)) warnings.push({ ...w, file: specFile });
  }
  return { outputs, diagnostics: sortDiagnostics(warnings) };
}

/** Relative inside cwd, else absolute (POSIX separators). */
function relPosixOrAbs(cwd: string, abs: string): string {
  return inside(resolve(cwd), abs) ? relPosix(cwd, abs) : abs.split("\\").join("/");
}
