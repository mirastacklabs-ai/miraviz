// contracts §9: `miraviz init <spec> [--from <data-file|source>] [--json]`. Offline: writes one starter spec.
import {
  MiravizError,
  canonicalJson,
  createPipeline,
  sanitizeText,
  type InitResult,
} from "@miraviz/core";
import { createDeps } from "./pipeline-deps.js";
import { failFrom, usage, type Deps, type Io } from "./sources-cmd.js";

export const INIT_USAGE = "init <spec> [--from <data-file|source>] [--json]";

function parseArgs(args: string[]): { spec: string; from?: string } {
  let spec: string | undefined;
  let from: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--from" || a.startsWith("--from=")) {
      if (from !== undefined) throw usageError("--from given twice");
      const v = a === "--from" ? args[++i] : a.slice("--from=".length);
      if (v === undefined || v === "" || (a === "--from" && v.startsWith("--"))) {
        throw usageError("--from needs a data file or source name");
      }
      from = v;
      continue;
    }
    if (a.startsWith("-")) throw usageError(`unknown flag '${sanitizeText(a, 64)}'`);
    if (spec !== undefined) throw usageError("init takes exactly one spec path");
    spec = a;
  }
  if (spec === undefined) throw usageError("init needs a spec path");
  return { spec, ...(from !== undefined ? { from } : {}) };
}

const usageError = (detail: string): MiravizError =>
  new MiravizError("E_USAGE", detail, { suggestion: "run miraviz init --help" });

/** `args` are the arguments after `init`, without `--json`. */
export async function initCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${INIT_USAGE}\n`);
      return 0;
    }
    let parsed;
    try {
      parsed = parseArgs(args);
    } catch (e) {
      if (e instanceof MiravizError) return usage(io, json, e.message, "init");
      throw e;
    }
    const cwd = deps.cwd ?? process.cwd();
    const r: InitResult = await createPipeline(createDeps(cwd, deps)).init(
      parsed.spec,
      parsed.from,
    );
    if (json) io.out(`${canonicalJson({ ok: true, ...r })}\n`);
    else {
      const via = r.from
        ? "file" in r.from
          ? ` from ${sanitizeText(r.from.file, 300)}`
          : ` for source ${sanitizeText(r.from.source, 48)}`
        : "";
      io.out(`wrote ${sanitizeText(r.file, 300)}${via}\n`);
    }
    return 0;
  } catch (e) {
    return failFrom(e, io, json);
  }
}
