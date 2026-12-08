// contracts §9: `miraviz sources list` and `miraviz sources test <name>`.
import {
  MiravizError,
  SOURCES_FILE,
  canonicalJson,
  didYouMean,
  didYouMeanText,
  exitCodeFor,
  sanitizeText,
  type Diagnostic,
  type PipelineDeps,
  type ProbeResult,
  type SourceDef,
} from "@miraviz/core";
import { createConnectorRuntime, loadEnv, type RuntimeOptions } from "@miraviz/connectors";
import { loadSourcesConfig } from "./sources-config.js";

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
}

/** Test seams; production passes none. */
export interface Deps {
  cwd?: string;
  /** Replaces `loadEnv(cwd)`. */
  env?: Record<string, string>;
  runtime?: Pick<RuntimeOptions, "http" | "connectors">;
  /** Replaces the system clock (fetch and serve --live). */
  clock?: { nowMs(): number };
  /** Operating system name for the browser opener (default `process.platform`). */
  platform?: string;
  /** serve: replaces opening the default browser (gets the URL, or the absolute file path / file URL). */
  openUrl?: (url: string) => void;
  /** serve --live: resolves when the server should stop (default: SIGINT or SIGTERM). */
  untilShutdown?: () => Promise<void>;
  /** examples: replaces the bundled examples directory. */
  examplesDir?: string;
  /** skills (D3): replaces `process.env` (CLAUDE_CONFIG_DIR), the home directory, the skills source and the user id. */
  hostEnv?: Record<string, string | undefined>;
  home?: string;
  skillsSrc?: string;
  uid?: number | null;
  /** Replaces pipeline stages that have not landed in the CLI yet (tests inject fakes; production passes none). */
  stages?: Partial<PipelineDeps>;
}

export const OUT_CAP = 16384;
export const MAX_DIAGNOSTICS = 50;

export const SOURCES_USAGE =
  "sources list | test <name> | discover <source> [--kind metrics|labels|label-values|logs|services|operations|profile-types] [--label <name>] [--service <name>] [--match <selector>] [--from <t> --to <t>] [--limit <n>] [--json]";

export const bytes = (s: string): number => new TextEncoder().encode(s).length;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every untrusted field is sanitized (§11) before it reaches a terminal. */
export function diagLine(d: Diagnostic): string {
  const where = `${sanitizeText(d.file ?? "", 128)}#${sanitizeText(d.pointer, 300)}`;
  const hint = d.suggestion ? ` (${sanitizeText(d.suggestion, 300)})` : "";
  return `${d.severity} ${d.code} ${where}: ${sanitizeText(d.message, 300)}${hint}\n`;
}

/** Same sanitizing and caps on the json and human paths. */
export function cleanDiagnostic(d: Diagnostic): Diagnostic {
  const out: Diagnostic = {
    ...d,
    pointer: sanitizeText(d.pointer, 300),
    message: sanitizeText(d.message, 300),
  };
  if (d.suggestion !== undefined) out.suggestion = sanitizeText(d.suggestion, 300);
  if (d.file !== undefined) out.file = sanitizeText(d.file, 128);
  return out;
}

export function fail(io: Io, json: boolean, diagnostics: Diagnostic[]): number {
  const list = diagnostics.slice(0, MAX_DIAGNOSTICS).map(cleanDiagnostic);
  if (json) io.out(`${canonicalJson({ ok: false, diagnostics: list })}\n`);
  else for (const d of list) io.err(diagLine(d));
  return exitCodeFor(diagnostics);
}

export function usage(io: Io, json: boolean, detail: string, command = "sources"): number {
  return fail(io, json, [
    {
      code: "E_USAGE",
      severity: "error",
      pointer: "",
      message: sanitizeText(detail, 300),
      suggestion: `run miraviz ${command} --help`,
    },
  ]);
}

/** Maps anything thrown by a command to the failure envelope / stderr lines and an exit code. */
export function failFrom(e: unknown, io: Io, json: boolean): number {
  if (e instanceof MiravizError) return fail(io, json, e.diagnostics);
  return fail(io, json, [
    { code: "E_INTERNAL", severity: "error", pointer: "", message: "internal error" },
  ]);
}

export interface ListRow {
  name: string;
  type: string;
  flavor?: string;
  url: string;
  auth: string;
  headers: string[];
}

function rowOf(name: string, def: SourceDef): ListRow {
  const flavor = (def as { flavor?: string }).flavor;
  return {
    name,
    type: def.type,
    ...(flavor !== undefined ? { flavor } : {}),
    url: def.url,
    auth: def.auth?.type ?? "none",
    // U3: names of literal and env headers alike; never a value or an env-var name.
    headers: [
      ...new Set([...Object.keys(def.headers ?? {}), ...Object.keys(def.headersEnv ?? {})]),
    ].sort(cmp),
  };
}

function humanRow(r: ListRow): string {
  const t = sanitizeText(r.flavor ? `${r.type}/${r.flavor}` : r.type, 100);
  const h =
    r.headers.length > 0 ? `  headers=${r.headers.map((x) => sanitizeText(x, 64)).join(",")}` : "";
  return `${sanitizeText(r.name, 48)}  ${t}  ${sanitizeText(r.url, 2048)}  auth=${r.auth}${h}\n`;
}

function list(io: Io, json: boolean, cwd: string): number {
  const { config, diagnostics } = loadSourcesConfig(cwd, { required: true });
  if (config === null) return fail(io, json, diagnostics);
  const rows = Object.keys(config.sources)
    .sort(cmp)
    .map((n) => rowOf(n, config.sources[n] as SourceDef));
  if (json) {
    const doc = (rs: ListRow[], truncated: boolean): string =>
      `${canonicalJson({ ok: true, file: SOURCES_FILE, sources: rs, ...(truncated ? { truncated: true } : {}) })}\n`;
    let kept = rows;
    while (kept.length > 0 && bytes(doc(kept, kept.length < rows.length)) > OUT_CAP) {
      kept = kept.slice(0, -1);
    }
    io.out(doc(kept, kept.length < rows.length));
    return 0;
  }
  let text = "";
  let used = 0;
  for (const r of rows) {
    const line = humanRow(r);
    if (bytes(text) + bytes(line) > OUT_CAP - 32) break;
    text += line;
    used++;
  }
  if (used < rows.length) text += "truncated: true\n";
  io.out(text);
  return 0;
}

async function test(io: Io, json: boolean, cwd: string, name: string, deps: Deps): Promise<number> {
  const { config, diagnostics } = loadSourcesConfig(cwd, { required: true });
  if (config === null) return fail(io, json, diagnostics);
  if (!Object.hasOwn(config.sources, name)) {
    const near = didYouMean(name, Object.keys(config.sources));
    return fail(io, json, [
      {
        code: "E_SOURCE_UNKNOWN",
        severity: "error",
        pointer: "",
        message: sanitizeText(`source "${name}" is not in ${SOURCES_FILE}`, 300),
        suggestion: near.length > 0 ? didYouMeanText(near) : "run miraviz sources list",
      },
    ]);
  }
  const env = deps.env ?? loadEnv(cwd);
  const runtime = createConnectorRuntime({ config, env, ...deps.runtime });
  // The HTTP client owns the timeout (limits.timeoutMs, timer-capped): this signal never fires.
  const probed: ProbeResult = await runtime.probe(name, new AbortController().signal);
  const result: ProbeResult = {
    name: probed.name,
    type: probed.type,
    ok: probed.ok,
    latencyMs: probed.latencyMs,
    ...(probed.error
      ? { error: { code: probed.error.code, message: sanitizeText(probed.error.message, 300) } }
      : {}),
  };
  if (json) {
    io.out(`${canonicalJson({ ok: result.ok, result })}\n`);
  } else if (result.ok) {
    io.out(`ok ${sanitizeText(result.name, 48)} (${result.type}) ${result.latencyMs}ms\n`);
  } else {
    io.out(
      `failed ${sanitizeText(result.name, 48)} (${result.type}): ${result.error?.code ?? ""} ${result.error?.message ?? ""}\n`,
    );
  }
  return result.ok ? 0 : 4;
}

/** `args` are the arguments after `sources`, without `--json`. */
export async function sourcesCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${SOURCES_USAGE}\n`);
      return 0;
    }
    const flag = args.find((a) => a.startsWith("-"));
    if (flag !== undefined) return usage(io, json, `unknown flag '${sanitizeText(flag, 100)}'`);
    const cwd = deps.cwd ?? process.cwd();
    const [sub, ...rest] = args;
    if (sub === "list") {
      return rest.length === 0
        ? list(io, json, cwd)
        : usage(io, json, "sources list takes no arguments");
    }
    if (sub === "test") {
      return rest.length === 1
        ? await test(io, json, cwd, rest[0] as string, deps)
        : usage(io, json, "sources test needs exactly one source name");
    }
    return usage(
      io,
      json,
      sub === undefined
        ? "sources needs list, test or discover"
        : `unknown sources command '${sanitizeText(sub, 64)}'`,
    );
  } catch (e) {
    return failFrom(e, io, json);
  }
}
