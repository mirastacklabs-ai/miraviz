// contracts §9: `miraviz render <spec>`.
import {
  MiravizError,
  canonicalJson,
  createPipeline,
  exitCodeFor,
  sanitizeText,
  type Diagnostic,
  type RenderOptions,
  type RenderResult,
} from "@miraviz/core";
import { createDeps } from "./pipeline-deps.js";
import {
  MAX_DIAGNOSTICS,
  OUT_CAP,
  bytes,
  diagLine,
  fail,
  type Deps,
  type Io,
} from "./sources-cmd.js";

export const RENDER_USAGE =
  "render <spec> [--html] [--svg] [--png] [--theme light|dark] [--out <dir>] [--json]";

const usageError = (detail: string): MiravizError =>
  new MiravizError("E_USAGE", detail, { suggestion: "run miraviz render --help" });

interface Parsed {
  help: boolean;
  spec: string;
  opts: RenderOptions;
}

function parseArgs(args: string[]): Parsed {
  let spec: string | undefined;
  const formats = new Set<"html" | "svg" | "png">();
  let theme: "light" | "dark" | undefined;
  let outDir: string | undefined;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--help" || a === "-h") {
      help = true;
      continue;
    }
    if (!a.startsWith("-")) {
      if (spec !== undefined) throw usageError("render takes exactly one spec path");
      spec = a;
      continue;
    }
    if (!a.startsWith("--")) throw usageError(`unknown flag '${sanitizeText(a, 64)}'`);
    const eq = a.indexOf("=");
    const name = eq === -1 ? a : a.slice(0, eq);
    if (name === "--html" || name === "--svg" || name === "--png") {
      if (eq !== -1) throw usageError(`${name} takes no value`);
      formats.add(name.slice(2) as "html" | "svg" | "png");
      continue;
    }
    if (name !== "--theme" && name !== "--out") {
      throw usageError(`unknown flag '${sanitizeText(name, 64)}'`);
    }
    let value: string | undefined;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      value = args[i + 1];
      i++;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw usageError(`${name} needs a value`);
    }
    if (name === "--theme") {
      if (value !== "light" && value !== "dark") {
        throw usageError(`--theme must be light or dark, not '${sanitizeText(value, 32)}'`);
      }
      if (theme !== undefined) throw usageError("--theme given twice");
      theme = value;
    } else {
      if (outDir !== undefined) throw usageError("--out given twice");
      outDir = value;
    }
  }
  if (help) return { help, spec: "", opts: { formats: [] } };
  if (spec === undefined) throw usageError("render needs a spec path");
  return {
    help,
    spec,
    opts: {
      // D-03: no format flag means HTML only.
      formats:
        formats.size === 0
          ? ["html"]
          : (["html", "svg", "png"] as const).filter((f) => formats.has(f)),
      ...(theme !== undefined ? { theme } : {}),
      ...(outDir !== undefined ? { outDir } : {}),
    },
  };
}

function jsonDoc(r: RenderResult, diagnostics: Diagnostic[], cut: boolean): string {
  return `${canonicalJson({ ok: true, outputs: r.outputs, diagnostics, ...(cut ? { truncated: true } : {}) })}\n`;
}

/** `args` are the arguments after `render`, without `--json`. */
export async function renderCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    const { help, spec, opts } = parseArgs(args);
    if (help) {
      io.out(`Usage: miraviz ${RENDER_USAGE}\n`);
      return 0;
    }
    const cwd = deps.cwd ?? process.cwd();
    const result = await createPipeline(createDeps(cwd, deps)).render(spec, opts);
    let diagnostics = result.diagnostics.slice(0, MAX_DIAGNOSTICS);
    let cut = diagnostics.length < result.diagnostics.length;
    while (bytes(jsonDoc(result, diagnostics, cut)) > OUT_CAP && diagnostics.length > 0) {
      cut = true;
      diagnostics = diagnostics.slice(0, -1);
    }
    if (json) io.out(jsonDoc(result, diagnostics, cut));
    else {
      for (const o of result.outputs) {
        io.out(`wrote ${o.format} ${sanitizeText(o.file, 512)} (${o.bytes} bytes)\n`);
      }
      for (const d of diagnostics) io.err(diagLine(d));
    }
    return exitCodeFor(result.diagnostics);
  } catch (e) {
    if (e instanceof MiravizError) return fail(io, json, e.diagnostics);
    return fail(io, json, [
      { code: "E_INTERNAL", severity: "error", pointer: "", message: "internal error" },
    ]);
  }
}
