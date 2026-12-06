// contracts §9: `miraviz fetch <spec>`.
import {
  MiravizError,
  canonicalJson,
  createPipeline,
  exitCodeFor,
  parseTimeExpr,
  sanitizeText,
  type Diagnostic,
  type FetchEntryResult,
  type FetchOptions,
  type FetchResult,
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

export const FETCH_USAGE =
  "fetch <spec> [--data <id>]... [--from <t> --to <t>] [--source <dataId>=<name>]... [--json]";

/** Any `now` far from the 1970 and 2100 bounds: it only checks the flag's syntax. */
const SYNTAX_NOW = 2_000_000_000_000;

const usageError = (detail: string): MiravizError =>
  new MiravizError("E_USAGE", detail, { suggestion: "run miraviz fetch --help" });

interface Parsed {
  spec: string;
  opts: FetchOptions;
}

function parseArgs(args: string[]): Parsed {
  let spec: string | undefined;
  const dataIds: string[] = [];
  // Null prototype: a user-supplied id such as `__proto__` is plain data (then rejected as an unknown data id).
  const overrides: Record<string, string> = Object.create(null) as Record<string, string>;
  let from: string | undefined;
  let to: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      if (spec !== undefined) throw usageError("fetch takes exactly one spec path");
      spec = a;
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a : a.slice(0, eq);
    if (!["--data", "--from", "--to", "--source"].includes(name)) {
      throw usageError(`unknown flag '${sanitizeText(name, 64)}'`);
    }
    let value: string | undefined;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      value = args[i + 1];
      i++;
    }
    if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) {
      throw usageError(`${sanitizeText(name, 16)} needs a value`);
    }
    if (name === "--data") dataIds.push(value);
    else if (name === "--from" || name === "--to") {
      if ((name === "--from" ? from : to) !== undefined)
        throw usageError(`${sanitizeText(name, 16)} given twice`);
      try {
        parseTimeExpr(value, SYNTAX_NOW);
      } catch (e) {
        const m = e instanceof MiravizError ? e.message : "invalid time";
        throw usageError(`${sanitizeText(name, 16)} ${sanitizeText(value, 64)}: ${m}`);
      }
      if (name === "--from") from = value;
      else to = value;
    } else {
      const at = value.indexOf("=");
      if (at < 1 || at === value.length - 1) {
        throw usageError("--source needs <dataId>=<name>");
      }
      const id = value.slice(0, at);
      if (Object.hasOwn(overrides, id))
        throw usageError(`--source given twice for "${sanitizeText(id, 48)}"`);
      overrides[id] = value.slice(at + 1);
    }
  }
  if (spec === undefined) throw usageError("fetch needs a spec path");
  if ((from === undefined) !== (to === undefined)) {
    throw usageError("--from and --to must be given together");
  }
  return {
    spec,
    opts: {
      ...(dataIds.length > 0 ? { dataIds } : {}),
      ...(from !== undefined && to !== undefined ? { from, to } : {}),
      ...(Object.keys(overrides).length > 0 ? { sourceOverrides: overrides } : {}),
    },
  };
}

const errorsOf = (r: FetchResult): Diagnostic[] => [
  ...r.diagnostics,
  ...r.entries.flatMap((e) => (e.error !== undefined ? [e.error] : [])),
];

function entryLine(e: FetchEntryResult): string {
  const id = sanitizeText(e.dataId, 48);
  if (!e.ok)
    return `failed ${id}: ${e.error?.code ?? ""} ${sanitizeText(e.error?.message ?? "", 300)}\n`;
  const t = e.truncation?.truncated ? " (truncated)" : "";
  return `ok ${id} ${e.kind ?? ""} ${e.count ?? 0}${t} -> ${sanitizeText(e.file ?? "", 512)}\n`;
}

/** `args` are the arguments after `fetch`, without `--json`. */
export async function fetchCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${FETCH_USAGE}\n`);
      return 0;
    }
    const { spec, opts } = parseArgs(args);
    const cwd = deps.cwd ?? process.cwd();
    const result = await createPipeline(createDeps(cwd, deps)).fetch(spec, opts);
    const errors = errorsOf(result);
    const ok = !errors.some((d) => d.severity === "error");
    if (json) {
      const doc = (entries: FetchEntryResult[], diagnostics: Diagnostic[], cut: boolean): string =>
        `${canonicalJson({ ok, entries, diagnostics, ...(cut ? { truncated: true } : {}) })}\n`;
      let entries = result.entries;
      let diagnostics = result.diagnostics.slice(0, MAX_DIAGNOSTICS);
      let cut = diagnostics.length < result.diagnostics.length;
      while (
        bytes(doc(entries, diagnostics, cut)) > OUT_CAP &&
        (diagnostics.length > 0 || entries.length > 0)
      ) {
        cut = true;
        if (diagnostics.length > 0) diagnostics = diagnostics.slice(0, -1);
        else entries = entries.slice(0, -1);
      }
      io.out(doc(entries, diagnostics, cut));
    } else {
      let text = "";
      for (const e of result.entries) {
        const line = entryLine(e);
        if (bytes(text) + bytes(line) > OUT_CAP - 32) {
          text += "truncated: true\n";
          break;
        }
        text += line;
      }
      io.out(text);
      for (const d of errors.slice(0, MAX_DIAGNOSTICS)) io.err(diagLine(d));
    }
    return exitCodeFor(errors);
  } catch (e) {
    if (e instanceof MiravizError) return fail(io, json, e.diagnostics);
    return fail(io, json, [
      { code: "E_INTERNAL", severity: "error", pointer: "", message: "internal error" },
    ]);
  }
}
