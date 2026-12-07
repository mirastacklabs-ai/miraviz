// contracts §10.2 checks 7–11 (the server runs 1–7 on the HTTP request; the session repeats 7 defensively), the range
// resolution (§5.10 "Live panel") and loading of the entries a live request needs.
import { dirname, resolve } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type {
  ConnectorRuntime,
  LoadedData,
  Dataset,
  Panel,
  PipelineDeps,
  QueryObject,
  ResolvedRange,
  ResolvedRangeJson,
  SourceDef,
  SourcesConfig,
  Spec,
} from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { SOURCES_FILE } from "../sources/index.js";
import { autoStep, parseDuration, parseTimeExpr } from "../time.js";
import type { Loaded } from "./load-entries.js";

export const asArray = (d: string | string[]): string[] => (typeof d === "string" ? [d] : d);

/** The panel's data ids plus every `diff` baseline, without duplicates, in that order. */
export function panelInputIds(panel: Panel): string[] {
  const ids = [...asArray(panel.data)];
  for (const t of panel.transform ?? []) {
    if (t.op === "diff" && !ids.includes(t.baseline)) ids.push(t.baseline);
  }
  return ids;
}

export interface LiveContext {
  deps: PipelineDeps;
  spec: Spec;
  /** Spec path relative to cwd (POSIX), as stored in snapshots and diagnostics. */
  specFile: string;
  specAbs: string;
  sources: SourcesConfig;
  /** One connector runtime per session, so per-source concurrency limits hold across requests. */
  runtime(): ConnectorRuntime;
}

export interface CheckedRequest {
  /** The resolved range (request, else spec.time), or null when neither gives one. */
  range: ResolvedRangeJson | null;
  /** dataId → source name, for the entries the request overrides. */
  overrides: Readonly<Record<string, string>>;
}

const ALLOWED_KEYS = new Set(["from", "to", "source"]);
const SOURCE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** Longest TimeExpr: an IsoTime with nanoseconds and an offset is 35 chars. */
const TIME_EXPR_MAX = 64;

const request = (detail: string): MiravizError => new MiravizError("E_REQUEST", detail);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Source-backed data ids a request may override: those of the panel, or of the whole spec (`scope` null). */
function overridableIds(spec: Spec, scope: Panel | null): Set<string> {
  const ids = scope === null ? Object.keys(spec.data) : panelInputIds(scope);
  return new Set(
    ids.filter((id) => {
      const e = Object.hasOwn(spec.data, id) ? spec.data[id] : undefined;
      return e !== undefined && "source" in e;
    }),
  );
}

function specSourceDef(ctx: LiveContext, id: string): SourceDef {
  const e = ctx.spec.data[id] as { source: string };
  return ctx.sources.sources[e.source] as SourceDef;
}

/** Checks 7–11 of §10.2, in order (first failure answers), then resolves the range against `nowMs`. */
export function checkRequest(
  ctx: LiveContext,
  req: unknown,
  scope: Panel | null,
  nowMs: number,
): CheckedRequest {
  // 7
  if (!isPlainObject(req)) throw request("request body must be a JSON object");
  for (const k of Object.keys(req)) {
    if (!ALLOWED_KEYS.has(k)) throw request("request body may only contain from, to and source");
  }
  // 8
  const hasFrom = Object.hasOwn(req, "from");
  const hasTo = Object.hasOwn(req, "to");
  if (hasFrom !== hasTo) throw request("from and to must be given together");
  let given: { from: string; to: string; fromMs: number; toMs: number } | null = null;
  if (hasFrom && hasTo) {
    const at = (name: "from" | "to"): number => {
      const v = req[name];
      if (typeof v !== "string" || v.length === 0 || v.length > TIME_EXPR_MAX) {
        throw request(`${name} must be a time expression`);
      }
      try {
        return parseTimeExpr(v, nowMs);
      } catch {
        throw request(
          `${name} is not a valid time (now, now-<duration> or an ISO time, 1970..2100)`,
        );
      }
    };
    const fromMs = at("from");
    const toMs = at("to");
    if (fromMs >= toMs) throw request("time range is empty: from ≥ to");
    given = { from: req.from as string, to: req.to as string, fromMs, toMs };
  }
  // 9
  const overrides: Record<string, string> = Object.create(null) as Record<string, string>;
  if (Object.hasOwn(req, "source")) {
    const src = req.source;
    if (!isPlainObject(src)) throw request("source must be an object of data id to source name");
    const allowed = overridableIds(ctx.spec, scope);
    const keys = Object.keys(src).sort();
    for (const k of keys) {
      if (!allowed.has(k)) {
        throw request(
          scope === null
            ? "source keys must be source-backed data ids of the spec"
            : "source keys must be source-backed data ids of this panel",
        );
      }
      const v = src[k];
      if (typeof v !== "string" || v.length > 48 || !SOURCE_NAME.test(v)) {
        throw request("source values must be source names");
      }
      overrides[k] = v;
    }
    // 10
    for (const k of keys) {
      const name = overrides[k] as string;
      if (!Object.hasOwn(ctx.sources.sources, name)) {
        throw new MiravizError("E_SOURCE_UNKNOWN", `source is not in ${SOURCES_FILE}`, {
          suggestion: "run miraviz sources list",
        });
      }
    }
    // 11
    for (const k of keys) {
      const name = overrides[k] as string;
      const def = ctx.sources.sources[name] as SourceDef;
      const want = specSourceDef(ctx, k).type;
      if (def.type !== want) {
        const same = Object.keys(ctx.sources.sources)
          .filter((n) => (ctx.sources.sources[n] as SourceDef).type === want)
          .sort();
        throw new MiravizError("E_SOURCE_TYPE", "source has a different connector type", {
          suggestion: `pick a source of type ${want}: ${same.join(", ")}`,
        });
      }
    }
  }
  return { range: resolveRange(ctx.spec, given, nowMs), overrides };
}

function resolveRange(
  spec: Spec,
  given: { from: string; to: string; fromMs: number; toMs: number } | null,
  nowMs: number,
): ResolvedRangeJson | null {
  let r = given;
  if (r === null) {
    if (spec.time === undefined) return null;
    const { from, to } = spec.time;
    let fromMs: number;
    let toMs: number;
    try {
      fromMs = parseTimeExpr(from, nowMs);
      toMs = parseTimeExpr(to, nowMs);
    } catch (e) {
      throw e instanceof MiravizError ? e : new MiravizError("E_TIME", "invalid time");
    }
    if (fromMs >= toMs) {
      throw new MiravizError("E_TIME", "time range is empty: from ≥ to", {
        pointer: "/time",
        suggestion: "swap from and to",
      });
    }
    r = { from, to, fromMs, toMs };
  }
  const step = spec.time?.step;
  const stepMs = step !== undefined ? parseDuration(step) : autoStep(r.toMs - r.fromMs, 1000);
  return { ...r, stepMs };
}

export const toResolved = (r: ResolvedRangeJson): ResolvedRange => ({
  fromMs: r.fromMs,
  toMs: r.toMs,
  stepMs: r.stepMs,
});

export interface LoadedEntry {
  dataset: Dataset;
  /** Source entries only. */
  source?: { name: string; def: SourceDef; format: string; timeless: boolean };
}

/** Loads the given entries: files through the adapters, sources through the session's connector runtime. */
export async function loadEntries(
  ctx: LiveContext,
  ids: string[],
  req: CheckedRequest,
  signal: AbortSignal,
): Promise<Map<string, LoadedEntry>> {
  const { deps, spec } = ctx;
  // A-Q01: one child controller for the siblings. The first entry that fails aborts it, so the other in-flight fetches
  // stop instead of running on after Promise.all has already rejected (the pattern of tempo.ts).
  const child = new AbortController();
  const onAbort = (): void => child.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) child.abort();
  const loadOne = async (id: string): Promise<[string, LoadedEntry]> => {
    const e = spec.data[id];
    if (e === undefined) throw new MiravizError("E_INTERNAL", `data entry "${id}" is missing`);
    if (!("source" in e)) {
      const file = await deps.adapters.parseFile(resolve(dirname(ctx.specAbs), e.file), {
        cwd: deps.cwd,
        limits: FILE_LIMITS,
        maxBytes: MAX_FILE_BYTES,
        ...(e.metricType !== undefined ? { metricTypeOverride: e.metricType } : {}),
      });
      return [id, { dataset: file.dataset }];
    }
    const name = Object.hasOwn(req.overrides, id) ? (req.overrides[id] as string) : e.source;
    const def = ctx.sources.sources[name] as SourceDef;
    const timeless = def.type === "pprof-http";
    if (!timeless && req.range === null) {
      throw new MiravizError(
        "E_TIME",
        `time is required: data entry "${id}" uses a time-ranged source`,
        {
          suggestion: 'add "time": {"from": "now-1h", "to": "now"}',
        },
      );
    }
    const result = await ctx
      .runtime()
      .fetch(
        name,
        e.query as unknown as QueryObject,
        timeless ? null : toResolved(req.range as ResolvedRangeJson),
        {
          ...(e.metricType !== undefined ? { metricTypeOverride: e.metricType } : {}),
          signal: child.signal,
        },
      );
    return [
      id,
      { dataset: result.dataset, source: { name, def, format: result.format, timeless } },
    ];
  };
  const loading = Promise.all(
    ids.map(async (id): Promise<[string, LoadedEntry]> => {
      try {
        return await loadOne(id);
      } catch (e) {
        child.abort();
        throw e;
      }
    }),
  );
  try {
    return new Map(await loading);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** True when every data entry of the panel is a file or a pprof-http entry (§6 LiveConfig.panels). */
export function panelTimeless(ctx: LiveContext, panel: Panel): boolean {
  return asArray(panel.data).every((id) => {
    const e = ctx.spec.data[id];
    if (e === undefined || !("source" in e)) return true;
    return (ctx.sources.sources[e.source] as SourceDef | undefined)?.type === "pprof-http";
  });
}

/**
 * What `headerSources` (P3, render-load.ts) needs for the live page and "Save snapshot": per data entry, a file or
 * the source it is read from (the request's override, else the spec's), so the header reads like a snapshot's.
 */
export function headerView(
  ctx: LiveContext,
  overrides: Readonly<Record<string, string>> = {},
): Pick<Loaded, "loaded"> {
  const loaded: Record<string, LoadedData> = {};
  for (const id of Object.keys(ctx.spec.data)) {
    const e = ctx.spec.data[id];
    if (e === undefined) continue;
    if (!("source" in e)) {
      loaded[id] = { provenance: { type: "file", file: e.file } } as unknown as LoadedData;
      continue;
    }
    const name = Object.hasOwn(overrides, id) ? (overrides[id] as string) : e.source;
    const def = ctx.sources.sources[name] as SourceDef;
    loaded[id] = {
      provenance: { type: "source", source: name, connector: def.type },
    } as unknown as LoadedData;
  }
  return { loaded };
}
