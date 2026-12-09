// Owning task: P8 (fetch command: connectors to snapshots). Contracts §5.10 "fetch", §7, §9.
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ConnectorType,
  Dataset,
  Diagnostic,
  DiagnosticCode,
  FetchEntryResult,
  FetchOptions,
  FetchResult,
  PipelineDeps,
  QueryObject,
  ResolvedRange,
  ResolvedRangeJson,
  SnapshotFile,
  SourceDef,
  SourceEntry,
  Spec,
  SourcesConfig,
} from "../contracts/index.js";
import { MiravizError, isFetchError, isMiravizError } from "../errors.js";
import { ERROR_CODES } from "../registry.js";
import { sanitizeText } from "../helpers/text.js";
import { serializeDataset, snapshotFormatOf } from "../serialize.js";
import { SOURCES_FILE } from "../sources/index.js";
import { didYouMean, didYouMeanText } from "../spec/did-you-mean.js";
import { parseSpec } from "../spec/parse-spec.js";
import { autoStep, parseDuration, parseTimeExpr } from "../time.js";
import { makeDiagnostic } from "../validator/diag.js";
import { runRules } from "../validator/run.js";
import { checkWriteTarget, readUnderCwd, relPosix } from "./paths.js";

const SPEC_MAX_BYTES = 262144;
/** Lexical fallback (A2-Q03): `.gitignore` lines that ignore `<cwd>/.miraviz` (after trailing whitespace is removed). */
const GITIGNORE_LINES = new Set([
  ".miraviz",
  ".miraviz/",
  "/.miraviz",
  "/.miraviz/",
  ".miraviz/**",
  "/.miraviz/**",
  "**/.miraviz",
  "**/.miraviz/",
]);
/** A path under the snapshot directory that `git check-ignore` is asked about (it need not exist). */
const GIT_PROBE_PATH = ".miraviz/snapshots/probe";
const GIT_TIMEOUT_MS = 2000;

const FETCH_SUGGESTION: Record<string, string> = {
  F_AUTH: "check auth in miraviz.sources.json and the env var in .env.local",
  F_TIMEOUT: "narrow the time range or raise limits.timeoutMs",
  F_QUERY: "fix the query (see the query guide for the connector type)",
  F_UNREACHABLE: "check the url and that the backend is running; run miraviz sources test <source>",
  F_LIMIT: "aggregate in the query (sum by, rate), narrow the range, or pin a larger step",
};

function countOf(d: Dataset): number {
  switch (d.kind) {
    case "metric":
      return d.series.length;
    case "log":
      return d.entries.length;
    case "trace":
      return d.spans.length;
    case "profile":
      return d.samples.length;
  }
}

const GITIGNORE_MAX_BYTES = 1_048_576;

const realOr = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const insideOrEqual = (root: string, p: string): boolean => {
  const r = relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r));
};

/** C3b review Q01 (D-146): the git binary for the ignore probe, as an absolute path, so a `git` planted in a cloned
 *  repository never runs. Only absolute PATH entries outside cwd count (empty, relative, cwd-equal and inside-cwd
 *  entries are skipped); the first regular, executable `git` file wins. null on win32 (where the OS may search cwd
 *  first) and when none is found: the lexical check decides then. */
export function resolveGitPath(
  cwd: string,
  pathEnv: string | undefined,
  platform: string,
): string | null {
  if (platform === "win32") return null;
  const root = realOr(cwd);
  const lexRoot = resolve(cwd);
  for (const dir of (pathEnv ?? "").split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    if (insideOrEqual(lexRoot, resolve(dir)) || insideOrEqual(root, realOr(dir))) continue;
    const bin = join(dir, "git");
    try {
      if (!statSync(bin).isFile()) continue;
      accessSync(bin, constants.X_OK);
      return bin;
    } catch {
      continue;
    }
  }
  return null;
}

/** A2-Q03 (D-146): asks git whether a snapshot path is ignored. Fixed arguments, no shell, a short timeout, and the
 *  repository's fsmonitor hook disabled; local only (no network). true/false from exit 0/1; null when git is missing,
 *  cwd is not a work tree, or git fails or times out: the lexical check decides then. */
function gitIgnored(cwd: string): Promise<boolean | null> {
  // fetch is not on the render path; PATH only locates the git binary (Q01), it never reaches output.
  // eslint-disable-next-line no-restricted-syntax
  const git = resolveGitPath(cwd, process.env["PATH"], process.platform);
  if (git === null) return Promise.resolve(null);
  return new Promise((done) => {
    try {
      execFile(
        git,
        ["-c", "core.fsmonitor=false", "check-ignore", "-q", "--", GIT_PROBE_PATH],
        { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 65536 },
        (err) => {
          if (err === null) done(true);
          else done((err as { code?: unknown }).code === 1 ? false : null);
        },
      );
    } catch {
      done(null);
    }
  });
}

/** Lexical fallback: the last line that mentions `.miraviz` decides; an ignore line from GITIGNORE_LINES sets it, a
 *  later `!` line mentioning `.miraviz` clears it. Only trailing whitespace is removed (leading spaces are part of a
 *  gitignore pattern). Conservative: anything else (e.g. `.miraviz/*`) counts as not ignored, so the warning shows. */
export function lexicallyIgnored(text: string): boolean {
  let ignored = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line.startsWith("!")) {
      if (line.includes(".miraviz")) ignored = false;
    } else if (GITIGNORE_LINES.has(line)) {
      ignored = true;
    }
  }
  return ignored;
}

/** True when `.miraviz/` is ignored: by `git check-ignore` in a work tree, else when `.gitignore` is a regular file
 *  that ignores it lexically. Bounded read; a FIFO, device, directory or unreadable file counts as "not ignored" (the
 *  warning is still emitted). */
async function gitignored(cwd: string): Promise<boolean> {
  const git = await gitIgnored(cwd);
  if (git !== null) return git;
  try {
    const fh = await open(
      join(cwd, ".gitignore"),
      constants.O_RDONLY | ((constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0),
    );
    try {
      const st = await fh.stat();
      if (!st.isFile()) return false;
      const buf = Buffer.alloc(Math.min(st.size, GITIGNORE_MAX_BYTES));
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (bytesRead === 0) break;
        n += bytesRead;
      }
      return lexicallyIgnored(new TextDecoder("utf-8").decode(buf.subarray(0, n)));
    } finally {
      await fh.close().catch(() => undefined);
    }
  } catch {
    return false;
  }
}

interface Planned {
  id: string;
  entry: SourceEntry;
  sourceName: string;
  def: SourceDef;
}

/** A diagnostic with the registry severity, sanitized, naming the spec file. */
function diag(
  code: DiagnosticCode,
  pointer: string,
  message: string,
  suggestion: string | undefined,
  file: string,
): Diagnostic {
  return makeDiagnostic({ specFile: file }, code, pointer, message, suggestion);
}

/** Placeholder range that satisfies the `time` rule when `--from`/`--to` define the range (D-37). */
const FLAG_TIME = { from: "now-1h", to: "now" } as const;

function usage(detail: string): MiravizError {
  return new MiravizError("E_USAGE", detail, { suggestion: "run miraviz fetch --help" });
}

/** The `--from/--to` flags (E_USAGE on a bad value) or `spec.time`, resolved once. */
function resolveRange(
  spec: Spec,
  opts: FetchOptions,
  nowMs: number,
  specFile: string,
): { range: ResolvedRange; json: ResolvedRangeJson } | null {
  let from: string;
  let to: string;
  const flags = opts.from !== undefined || opts.to !== undefined;
  if (flags) {
    if (opts.from === undefined || opts.to === undefined) {
      throw usage("--from and --to must be given together");
    }
    from = opts.from;
    to = opts.to;
  } else if (spec.time !== undefined) {
    from = spec.time.from;
    to = spec.time.to;
  } else {
    return null;
  }
  const at = (t: string, name: string): number => {
    try {
      return parseTimeExpr(t, nowMs);
    } catch (e) {
      const m = e instanceof MiravizError ? e.message : "invalid time";
      throw flags
        ? usage(`--${name} ${sanitizeText(t, 64)}: ${m}`)
        : new MiravizError([
            diag("E_TIME", `/time/${name}`, `time.${name}: ${m}`, undefined, specFile),
          ]);
    }
  };
  const fromMs = at(from, "from");
  const toMs = at(to, "to");
  if (fromMs >= toMs) {
    throw new MiravizError([
      diag(
        "E_TIME",
        flags ? "" : "/time",
        "time range is empty: from ≥ to",
        "swap from and to",
        specFile,
      ),
    ]);
  }
  const step = spec.time?.step;
  const stepMs = step !== undefined ? parseDuration(step) : autoStep(toMs - fromMs, 1000);
  return { range: { fromMs, toMs, stepMs }, json: { from, to, fromMs, toMs, stepMs } };
}

function plan(spec: Spec, sources: SourcesConfig, opts: FetchOptions, specFile: string): Planned[] {
  const dataIds = [...new Set(opts.dataIds ?? [])];
  for (const id of dataIds) {
    const e = Object.hasOwn(spec.data, id) ? spec.data[id] : undefined;
    if (e === undefined) {
      const near = didYouMean(id, Object.keys(spec.data));
      throw new MiravizError([
        diag(
          "E_UNKNOWN_DATA_REF",
          "/data",
          `data entry "${id}" does not exist`,
          near.length > 0 ? didYouMeanText(near) : `defined: ${Object.keys(spec.data).join(", ")}`,
          specFile,
        ),
      ]);
    }
    if (!("source" in e))
      throw usage(
        `data entry "${sanitizeText(id, 48)}" is a file entry; only source entries can be fetched`,
      );
  }
  const overrides = opts.sourceOverrides ?? {};
  for (const id of Object.keys(overrides).sort()) {
    const e = Object.hasOwn(spec.data, id) ? spec.data[id] : undefined;
    if (e === undefined || !("source" in e)) {
      throw usage(`--source ${sanitizeText(id, 48)}: no source data entry with that id`);
    }
  }
  const out: Planned[] = [];
  for (const id of Object.keys(spec.data)) {
    const entry = spec.data[id];
    if (entry === undefined || !("source" in entry)) continue;
    // Types and names were checked by referenceIssues / the override check below.
    const specDef = sources.sources[entry.source] as SourceDef;
    const override = Object.hasOwn(overrides, id) ? (overrides[id] as string) : undefined;
    let sourceName = entry.source;
    let def = specDef;
    if (override !== undefined) {
      const o = Object.hasOwn(sources.sources, override) ? sources.sources[override] : undefined;
      if (o === undefined) {
        const near = didYouMean(override, Object.keys(sources.sources));
        throw new MiravizError([
          diag(
            "E_SOURCE_UNKNOWN",
            "",
            `source "${override}" is not in ${SOURCES_FILE}`,
            near.length > 0 ? didYouMeanText(near) : "run miraviz sources list",
            specFile,
          ),
        ]);
      }
      if (o.type !== specDef.type) {
        const same = Object.keys(sources.sources)
          .filter((n) => (sources.sources[n] as SourceDef).type === specDef.type)
          .sort();
        throw new MiravizError([
          diag(
            "E_SOURCE_TYPE",
            "",
            `source "${override}" is ${o.type}, but data entry "${id}" was written for ${specDef.type}`,
            `pick a source of type ${specDef.type}: ${same.join(", ")}`,
            specFile,
          ),
        ]);
      }
      sourceName = override;
      def = o;
    }
    if (dataIds.length === 0 || dataIds.includes(id)) out.push({ id, entry, sourceName, def });
  }
  return out;
}

export async function fetch(
  deps: PipelineDeps,
  specPath: string,
  opts: FetchOptions,
): Promise<FetchResult> {
  const { cwd } = deps;
  const { text, rel: specFile } = await readUnderCwd(cwd, specPath, SPEC_MAX_BYTES);

  // 1. parse + schema, then the reference checks fetch depends on.
  const parsed = parseSpec(text, specFile);
  if (parsed.spec === undefined) throw new MiravizError(parsed.diagnostics);
  const spec = parsed.spec;
  const sources = deps.loadSources();
  if (sources === null) {
    throw new MiravizError(
      "E_SOURCES_CONFIG",
      `${SOURCES_FILE}: not found in the working directory`,
      {
        suggestion: "create miraviz.sources.json (see the sources reference)",
        file: SOURCES_FILE,
      },
    );
  }
  if ((opts.from === undefined) !== (opts.to === undefined)) {
    throw usage("--from and --to must be given together");
  }
  // D-37: --from and --to together define the range, so the spec needs no `time`.
  const flagRange = opts.from !== undefined && opts.to !== undefined;
  const issues = runRules(
    {
      spec: flagRange && spec.time === undefined ? { ...spec, time: FLAG_TIME } : spec,
      specFile,
      sources,
      entries: {},
      panels: [],
    },
    "reference",
  );
  if (issues.some((d) => d.severity === "error")) throw new MiravizError(issues);

  // 2. selection and overrides (nothing is fetched if any of it is wrong).
  const planned = plan(spec, sources, opts, specFile);

  // 3. range, resolved once (pprof-http entries take none).
  const nowMs = deps.clock.nowMs();
  const fetchedAt = new Date(nowMs).toISOString();
  const resolved = planned.some((p) => p.def.type !== "pprof-http")
    ? resolveRange(spec, opts, nowMs, specFile)
    : null;
  // 4. write target check before any network access.
  const first = planned[0];
  if (first !== undefined) {
    const target = deps.snapshots.path(cwd, resolve(cwd, specPath), first.id);
    await checkWriteTarget(cwd, resolve(target, ".."));
  }

  const runtime = planned.length > 0 ? deps.connectors(sources) : undefined;
  const signal = new AbortController().signal;

  const entries = await Promise.all(
    planned.map(async (p): Promise<FetchEntryResult> => {
      const base = { dataId: p.id, source: p.sourceName, connector: p.def.type as ConnectorType };
      const pointer = `/data/${p.id}`;
      try {
        const timeless = p.def.type === "pprof-http";
        const result = await (runtime as NonNullable<typeof runtime>).fetch(
          p.sourceName,
          p.entry.query as unknown as QueryObject,
          timeless ? null : (resolved as NonNullable<typeof resolved>).range,
          {
            ...(p.entry.metricType !== undefined ? { metricTypeOverride: p.entry.metricType } : {}),
            signal,
          },
        );
        const flavor = (p.def as { flavor?: string }).flavor;
        const data = serializeDataset(result.dataset);
        const file: SnapshotFile = {
          miravizSnapshot: snapshotFormatOf(data),
          miravizVersion: deps.version,
          spec: { file: specFile, dataId: p.id },
          provenance: {
            type: "source",
            source: p.sourceName,
            connector: p.def.type,
            ...(flavor !== undefined ? { flavor } : {}),
            query: p.entry.query as unknown as QueryObject,
            range: timeless ? null : (resolved as NonNullable<typeof resolved>).json,
            fetchedAt,
            format: result.format,
          },
          data,
        };
        const target = deps.snapshots.path(cwd, resolve(cwd, specPath), p.id);
        await checkWriteTarget(cwd, target);
        await deps.snapshots.write(target, file, cwd);
        return {
          ...base,
          ok: true,
          file: relPosix(cwd, target),
          kind: result.dataset.kind,
          count: countOf(result.dataset),
          truncation: result.dataset.truncation,
        };
      } catch (e) {
        return { ...base, ok: false, error: entryError(e, pointer, specFile) };
      }
    }),
  );

  const diagnostics: Diagnostic[] = [];
  // D-36: only when something was written.
  if (entries.some((e) => e.ok) && !(await gitignored(cwd))) {
    const info = ERROR_CODES.W_SNAPSHOTS_NOT_IGNORED;
    diagnostics.push({
      code: "W_SNAPSHOTS_NOT_IGNORED",
      severity: "warning",
      pointer: "",
      message: info.message,
      ...(info.suggestion !== undefined ? { suggestion: info.suggestion } : {}),
      file: ".gitignore",
    });
  }
  return { entries, diagnostics };
}

function entryError(e: unknown, pointer: string, file: string): Diagnostic {
  if (isFetchError(e)) {
    return diag(e.code, pointer, e.message, FETCH_SUGGESTION[e.code], file);
  }
  if (isMiravizError(e) && e.diagnostics[0] !== undefined) {
    const d = e.diagnostics[0];
    return { ...d, pointer: d.pointer === "" ? pointer : d.pointer };
  }
  return diag("E_INTERNAL", pointer, "internal error", "please report this with the spec", file);
}
