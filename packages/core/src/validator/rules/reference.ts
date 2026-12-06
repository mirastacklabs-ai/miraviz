// contracts §5.6 reference-phase rules (no data needed).
import type { Diagnostic, Rule, RuleContext } from "../../contracts/index.js";
import { isMiravizError } from "../../errors.js";
import { parseDuration, parseTimeExpr } from "../../time.js";
import { checkQueryShape } from "../../spec/query-shape.js";
import { connectorTypeOf } from "../context.js";
import { didYouMeanOr, makeDiagnostic, ptr, suggestFrom } from "../diag.js";
import { INTENT_CHARTS } from "../tables.js";

export const duplicateId: Rule = {
  id: "duplicate-id",
  codes: ["E_DUPLICATE_ID"],
  phase: "reference",
  check(ctx) {
    const seen = new Set<string>();
    const out: Diagnostic[] = [];
    ctx.spec.panels.forEach((p, i) => {
      if (seen.has(p.id)) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_DUPLICATE_ID",
            ptr("panels", i, "id"),
            `panel id "${p.id}" is used more than once`,
            "use a unique kebab-case id",
          ),
        );
      }
      seen.add(p.id);
    });
    return out;
  },
};

export const dataRef: Rule = {
  id: "data-ref",
  codes: ["E_UNKNOWN_DATA_REF"],
  phase: "reference",
  check(ctx) {
    const ids = Object.keys(ctx.spec.data).sort();
    const known = new Set(ids);
    const out: Diagnostic[] = [];
    const bad = (pointer: string, id: string): void => {
      out.push(
        makeDiagnostic(
          ctx,
          "E_UNKNOWN_DATA_REF",
          pointer,
          `data entry "${id}" does not exist`,
          suggestFrom(id, ids, "defined"),
        ),
      );
    };
    ctx.spec.panels.forEach((p, i) => {
      if (Array.isArray(p.data)) {
        p.data.forEach((id, k) => {
          if (!known.has(id)) bad(ptr("panels", i, "data", k), id);
        });
      } else if (!known.has(p.data)) {
        bad(ptr("panels", i, "data"), p.data);
      }
      (p.transform ?? []).forEach((t, j) => {
        if (t.op === "diff" && !known.has(t.baseline)) {
          bad(ptr("panels", i, "transform", j, "baseline"), t.baseline);
        }
      });
    });
    return out;
  },
};

const REL = /^now(?:-(.+))?$/;
const TIME_HINT = "use now, now-<duration> or an ISO time with a zone";
const STEP_HINT = "use a duration such as 30s, 1m or 5m";

type Parsed = { abs: number } | { rel: number };

/** Parses a TimeExpr without a clock. Returns a message on a semantic violation. */
function parseExpr(t: string): Parsed | string {
  try {
    const m = REL.exec(t);
    if (m) return { rel: m[1] === undefined ? 0 : parseDuration(m[1]) };
    return { abs: parseTimeExpr(t, null) };
  } catch (e) {
    return isMiravizError(e) ? (e.diagnostics[0]?.message ?? "invalid time") : "invalid time";
  }
}

export const time: Rule = {
  id: "time",
  codes: ["E_TIME"],
  phase: "reference",
  needsConnectorType: true,
  check(ctx) {
    const out: Diagnostic[] = [];
    const t = ctx.spec.time;
    if (t === undefined) {
      for (const id of Object.keys(ctx.spec.data)) {
        const type = connectorTypeOf(ctx, id);
        if (type !== undefined && type !== "pprof-http") {
          out.push(
            makeDiagnostic(
              ctx,
              "E_TIME",
              "/time",
              `time is required: data entry "${id}" uses a time-ranged source`,
              'add "time": {"from": "now-1h", "to": "now"}',
            ),
          );
          break;
        }
      }
    } else {
      const from = parseExpr(t.from);
      const to = parseExpr(t.to);
      if (typeof from === "string") {
        out.push(makeDiagnostic(ctx, "E_TIME", "/time/from", `from: ${from}`, TIME_HINT));
      }
      if (typeof to === "string") {
        out.push(makeDiagnostic(ctx, "E_TIME", "/time/to", `to: ${to}`, TIME_HINT));
      }
      if (typeof from !== "string" && typeof to !== "string") {
        // Relative offsets compare reversed: `now-2h` < `now-1h`. A mixed pair is resolved by fetch/live.
        const empty =
          "abs" in from && "abs" in to
            ? from.abs >= to.abs
            : "rel" in from && "rel" in to
              ? from.rel <= to.rel
              : false;
        if (empty) {
          out.push(
            makeDiagnostic(
              ctx,
              "E_TIME",
              "/time",
              "time range is empty: from ≥ to",
              "swap from and to",
            ),
          );
        }
      }
      if (t.step !== undefined) {
        try {
          parseDuration(t.step);
        } catch (e) {
          const m = isMiravizError(e) ? e.diagnostics[0]?.message : undefined;
          out.push(
            makeDiagnostic(
              ctx,
              "E_TIME",
              "/time/step",
              `step: ${m ?? "invalid duration"}`,
              STEP_HINT,
            ),
          );
        }
      }
    }
    ctx.spec.panels.forEach((p, i) => {
      (p.transform ?? []).forEach((op, j) => {
        if (op.op !== "window") return;
        const base = ptr("panels", i, "transform", j);
        const s = parseExpr(op.start);
        const e = parseExpr(op.end);
        if (typeof s === "string") {
          out.push(makeDiagnostic(ctx, "E_TIME", `${base}/start`, s, TIME_HINT));
        }
        if (typeof e === "string") {
          out.push(makeDiagnostic(ctx, "E_TIME", `${base}/end`, e, TIME_HINT));
        }
        if (typeof s !== "string" && typeof e !== "string" && "abs" in s && "abs" in e) {
          if (s.abs >= e.abs) {
            out.push(
              makeDiagnostic(
                ctx,
                "E_TIME",
                `${base}/end`,
                "window is empty: start ≥ end",
                "swap start and end",
              ),
            );
          }
        }
      });
    });
    return out;
  },
};

export const sourceUnknown: Rule = {
  id: "source-unknown",
  codes: ["E_SOURCE_UNKNOWN"],
  phase: "reference",
  check(ctx) {
    if (ctx.sources === null) return [];
    const names = Object.keys(ctx.sources.sources).sort();
    const out: Diagnostic[] = [];
    for (const id of Object.keys(ctx.spec.data).sort()) {
      const e = ctx.spec.data[id];
      if (e === undefined || !("source" in e) || names.includes(e.source)) continue;
      out.push(
        makeDiagnostic(
          ctx,
          "E_SOURCE_UNKNOWN",
          ptr("data", id, "source"),
          `source "${e.source}" is not in miraviz.sources.json`,
          didYouMeanOr(e.source, names, "run miraviz sources list"),
        ),
      );
    }
    return out;
  },
};

const SHAPES: Readonly<Record<string, string>> = {
  prometheus: '{"expr": string}',
  loki: '{"expr": string, "limit"?: number}',
  victorialogs: '{"expr": string, "limit"?: number}',
  elasticsearch:
    '{"index": string, "query": object, "timeField": string, "fields": {"message": string, "level"?: string, "labels"?: string[]}}',
  jaeger:
    '{"traceId": string} or {"service": string, "operation"?: string, "tags"?: object, "minDuration"?: string, "limit": number}',
  tempo: '{"traceId": string} or {"traceql": string, "limit": number}',
  zipkin: '{"traceId": string} or {"serviceName": string, "spanName"?: string, "limit": number}',
  pyroscope: '{"query": string}',
  "pprof-http":
    '{"profile": "cpu"|"heap"|"allocs"|"goroutine"|"mutex"|"block", "seconds"?: number (cpu only)}',
};

export const queryShape: Rule = {
  id: "query-shape",
  codes: ["E_QUERY_SHAPE"],
  phase: "reference",
  needsConnectorType: true,
  check(ctx) {
    const out: Diagnostic[] = [];
    for (const id of Object.keys(ctx.spec.data).sort()) {
      const e = ctx.spec.data[id];
      if (e === undefined || !("source" in e)) continue;
      const type = connectorTypeOf(ctx, id);
      if (type === undefined) continue;
      for (const issue of checkQueryShape(type, e.query)) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_QUERY_SHAPE",
            `${ptr("data", id, "query")}${issue.pointer}`,
            `query for ${type}: ${issue.message}`,
            `expected ${Object.hasOwn(SHAPES, type) ? SHAPES[type] : type}`,
          ),
        );
      }
    }
    return out;
  },
};

/** Lexical check (D-51): `file` is relative to the spec's directory, which is under cwd. Both are normalized
 *  (`.` skipped, `..` resolved); a spec directory or a file that climbs above cwd, or an absolute path, escapes.
 *  The loader repeats the check after `realpath` (symlinks). */
function escapesCwd(specFile: string, file: string): boolean {
  const abs = (p: string): boolean =>
    p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:/.test(p);
  if (file.includes("\0") || specFile.includes("\0") || abs(file) || abs(specFile)) return true;
  const parts: string[] = [];
  const walk = (path: string): boolean => {
    for (const seg of path.replaceAll("\\", "/").split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (parts.length === 0) return true;
        parts.pop();
      } else parts.push(seg);
    }
    return false;
  };
  return walk(specFile.replaceAll("\\", "/").split("/").slice(0, -1).join("/")) || walk(file);
}

export const path: Rule = {
  id: "path",
  codes: ["E_PATH"],
  phase: "reference",
  check(ctx) {
    const out: Diagnostic[] = [];
    for (const id of Object.keys(ctx.spec.data).sort()) {
      const e = ctx.spec.data[id];
      if (e === undefined || !("file" in e)) continue;
      if (escapesCwd(ctx.specFile, e.file)) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_PATH",
            ptr("data", id, "file"),
            `path "${e.file}" is outside the working directory`,
            "move the file under the working directory",
          ),
        );
      }
    }
    return out;
  },
};

export const intentChart: Rule = {
  id: "intent-chart",
  codes: ["E_INTENT_CHART_MISMATCH"],
  phase: "reference",
  check(ctx: RuleContext) {
    const out: Diagnostic[] = [];
    ctx.spec.panels.forEach((p, i) => {
      const allowed = INTENT_CHARTS[p.intent];
      if (!allowed.includes(p.chart)) {
        out.push(
          makeDiagnostic(
            ctx,
            "E_INTENT_CHART_MISMATCH",
            ptr("panels", i, "chart"),
            `chart "${p.chart}" is not allowed for intent "${p.intent}"`,
            `use one of: ${allowed.join(", ")}`,
          ),
        );
      }
    });
    return out;
  },
};
