// Owning task: P3 (render: validate, load, transforms, downsample, payload, outputs). Contracts §5.10 "render".
// Never touches the network and never calls the clock.
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  Dataset,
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
import { parseSpec } from "../spec/parse-spec.js";
import { composeSvg, serializeSvg } from "../svg/index.js";
import { buildPanel, type PanelInput } from "./panel-payload.js";
import { checkWriteTarget, inside, readUnderCwd, relPosix } from "./paths.js";
import { headerRange, headerSources, loadEntries, metaLine } from "./render-load.js";
import { validate } from "./validate.js";

const SPEC_MAX_BYTES = 262144;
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
  return new MiravizError("E_PATH", `output path "${shown}" ${detail}`, {
    suggestion: "pick a directory with --out",
  });
}

export async function render(
  deps: PipelineDeps,
  specPath: string,
  opts: RenderOptions,
): Promise<RenderResult> {
  const { cwd } = deps;

  // 1. validate (all phases); any error aborts with no output.
  const validated = await validate(deps, specPath);
  const errors = validated.diagnostics.filter((d) => d.severity === "error");
  if (!validated.valid || errors.length > 0)
    throw new MiravizError(errors.length > 0 ? errors : validated.diagnostics);
  const warnings: Diagnostic[] = validated.diagnostics.filter((d) => d.severity === "warning");

  // 2. spec and output location.
  const { text, rel: specFile } = await readUnderCwd(cwd, specPath, SPEC_MAX_BYTES);
  const parsed = parseSpec(text, specFile);
  if (parsed.spec === undefined) throw new MiravizError(parsed.diagnostics);
  const spec = parsed.spec;
  const specAbs = resolve(cwd, specPath);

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

  // 3. load, transform, downsample.
  const themeName = opts.theme ?? spec.theme ?? "light";
  const theme = deps.themes[themeName];
  const entries = await loadEntries(deps, spec, specAbs, specFile);
  const datasets: Record<string, Dataset> = Object.create(null) as Record<string, Dataset>;
  for (const e of entries) datasets[e.id] = e.loaded.dataset;
  const byId = new Map(entries.map((e) => [e.id, e]));

  const panelInputs: PanelInput[][] = spec.panels.map((panel, pi) => {
    const ids = typeof panel.data === "string" ? [panel.data] : panel.data;
    return ids.map((id) => {
      const entry = byId.get(id) as NonNullable<ReturnType<typeof byId.get>>;
      const ctx = {
        entries: datasets,
        ...(entry.range !== null ? { range: entry.range } : {}),
      };
      const outcome = deps.transform.apply(entry.loaded.dataset, panel.transform ?? [], ctx);
      if (!outcome.ok) {
        throw new MiravizError([
          { ...outcome.error, pointer: `/panels/${pi}/transform${outcome.error.pointer}` },
        ]);
      }
      const data: PanelDataset = deps.transform.downsample(outcome.output, panel.chart);
      return { dataId: id, data, range: entry.range };
    });
  });

  // 4. page-level pieces.
  const columns = spec.layout?.columns ?? 1;
  const sources = headerSources(spec, entries);
  const { range, rangeText } = headerRange(entries);
  const gap = theme.space.gap;
  const pad = theme.space.panelPadding;
  const width = theme.size.pageWidth;
  const bodyWidth = (width - (columns + 1) * gap) / columns - 2 * pad;

  // 5. build outputs in memory (nothing is written unless all succeed and fit the cap).
  const files: Array<{ format: "html" | "svg" | "png"; abs: string; bytes: Uint8Array }> = [];
  const enc = new TextEncoder();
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
      files.push({
        format: "html",
        abs: t.abs,
        bytes: enc.encode(
          deps.html.renderPage({ mode: "snapshot", config, data, version: deps.version }),
        ),
      });
    } else if (t.format === "svg") {
      files.push({ format: "svg", abs: t.abs, bytes: enc.encode(svgText()) });
    } else {
      files.push({
        format: "png",
        abs: t.abs,
        bytes: await deps.raster.rasterize(svgText(), { scale: 2 }),
      });
    }
  }
  for (const f of files) {
    if (f.bytes.length > OUTPUT_MAX_BYTES) {
      throw new MiravizError("E_OUTPUT_TOO_LARGE", `${f.format} output is larger than 25 MiB`, {
        suggestion: "aggregate in the query, narrow the range or drop panels",
      });
    }
  }

  // 6. write (temp file + rename, so a symlink at the target is replaced, never followed).
  if (opts.outDir !== undefined) {
    try {
      await mkdir(outDir, { recursive: true });
    } catch {
      throw pathError(opts.outDir, "cannot be created");
    }
  }
  const outputs: RenderResult["outputs"] = [];
  for (const f of files) {
    const tmp = join(dirname(f.abs), `.${basename(f.abs)}.tmp`);
    try {
      await writeFile(tmp, f.bytes);
      await rename(tmp, f.abs);
    } catch {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw pathError(relPosix(cwd, f.abs), "cannot be written");
    }
    const shown = inside(resolve(cwd), f.abs) ? relPosix(cwd, f.abs) : f.abs.split("\\").join("/");
    outputs.push({ format: f.format, file: shown, bytes: f.bytes.length });
  }
  return { outputs, diagnostics: warnings };
}
