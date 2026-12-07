// Owning task: X1 (init command: starter spec). contracts §5.10 "init". Offline: reads at most the `--from` data file
// (or the sources config for a source name) and writes one new spec file.
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { FILE_LIMITS, MAX_FILE_BYTES } from "../constants.js";
import type {
  ConnectorType,
  DataEntry,
  InitResult,
  Panel,
  PipelineDeps,
  ShapeSummary,
  Spec,
} from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { checkWriteTarget, inside, relPosix } from "./paths.js";
import { summarizeLoaded } from "./profile.js";

const PLACEHOLDER = {
  title: "Starter chart (edit me)",
  ask: "Describe what you want to see here.",
  rationale: "Explain why this chart answers the ask.",
};

type Starter = Pick<Panel, "intent" | "chart" | "transform">;

const LINE: Starter = { intent: "trend", chart: "line" };
const LOG_VOLUME: Starter = {
  intent: "log-volume",
  chart: "bar",
  transform: [{ op: "group_by_level" }],
};
const TRACE_LIST: Starter = { intent: "trace-list", chart: "scatter" };
const FLAME: Starter = { intent: "flame", chart: "flamegraph" };

function starterFor(s: ShapeSummary): Starter {
  switch (s.kind) {
    case "metric":
      switch (s.metric.inferredType) {
        case "counter":
          return { ...LINE, transform: [{ op: "rate" }] };
        case "histogram":
          return { ...LINE, transform: [{ op: "histogram_quantile", q: 0.95 }] };
        default:
          return LINE;
      }
    case "log":
      return LOG_VOLUME;
    case "trace":
      return TRACE_LIST;
    case "profile":
      return FLAME;
  }
}

/** Per connector type: the panel and a query with every required key set to "" / 0 (intentionally incomplete). */
const SOURCE_STARTERS: Record<ConnectorType, { panel: Starter; query: Record<string, unknown> }> = {
  prometheus: { panel: LINE, query: { expr: "" } },
  loki: { panel: LOG_VOLUME, query: { expr: "" } },
  victorialogs: { panel: LOG_VOLUME, query: { expr: "" } },
  elasticsearch: {
    panel: LOG_VOLUME,
    query: { index: "", query: {}, timeField: "", fields: { message: "" } },
  },
  jaeger: { panel: TRACE_LIST, query: { service: "", limit: 0 } },
  tempo: { panel: TRACE_LIST, query: { traceql: "", limit: 0 } },
  zipkin: { panel: TRACE_LIST, query: { serviceName: "", limit: 0 } },
  pyroscope: { panel: FLAME, query: { query: "" } },
  "pprof-http": { panel: FLAME, query: { profile: "cpu" } },
};

/** A data id (`Id`: kebab-case, starts with a letter, ≤ 48) from a file name, else "data". */
function idFromFile(file: string): string {
  const stem = basename(file).replace(/\.[^.]*$/, "");
  const id = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return /^[a-z]/.test(id) ? id : "data";
}

function spec(dataId: string, entry: DataEntry, starter: Starter, withTime: boolean): Spec {
  const panel: Panel = {
    id: dataId,
    title: PLACEHOLDER.title,
    intent: starter.intent,
    data: dataId,
    ...(starter.transform !== undefined ? { transform: starter.transform } : {}),
    chart: starter.chart,
    rationale: PLACEHOLDER.rationale,
  };
  return {
    version: "1",
    title: PLACEHOLDER.title,
    ask: PLACEHOLDER.ask,
    ...(withTime ? { time: { from: "now-1h", to: "now" } } : {}),
    data: { [dataId]: entry },
    panels: [panel],
  };
}

export async function init(
  deps: PipelineDeps,
  specPath: string,
  from?: string,
): Promise<InitResult> {
  const { cwd } = deps;
  if (specPath.includes("\0")) {
    throw new MiravizError("E_PATH", "path contains a NUL byte", { suggestion: "check the path" });
  }
  const abs = resolve(cwd, specPath);
  const rel = relPosix(cwd, abs);
  const exists = (): MiravizError =>
    new MiravizError("E_FILE_EXISTS", `"${rel}" already exists`, {
      file: rel,
      suggestion: "choose another name or delete it first",
    });
  // A path outside cwd is E_PATH before any lstat, so it never reveals whether it exists (no existence oracle).
  if (!inside(resolve(cwd), abs)) await checkWriteTarget(cwd, abs);
  // lstat: any entry at the path, including a dangling symlink, counts as existing.
  if ((await lstat(abs).catch(() => null)) !== null) throw exists();
  await checkWriteTarget(cwd, abs);
  const specDir = dirname(abs);

  let doc: Spec;
  let result: InitResult;
  if (from === undefined) {
    doc = spec("data", { file: "data.json" }, LINE, false);
    result = { file: rel };
  } else {
    let loaded;
    try {
      loaded = await deps.adapters.parseFile(from, {
        cwd,
        limits: FILE_LIMITS,
        maxBytes: MAX_FILE_BYTES,
      });
    } catch (e) {
      if (!(e instanceof MiravizError) || e.diagnostics[0]?.code !== "E_FILE_NOT_FOUND") throw e;
      loaded = undefined;
    }
    if (loaded !== undefined) {
      const fromRel = relPosix(cwd, resolve(cwd, from));
      const summary = summarizeLoaded(deps, loaded, from);
      const file = relative(specDir, resolve(cwd, from)).split(sep).join("/");
      doc = spec(idFromFile(from), { file }, starterFor(summary), false);
      result = { file: rel, from: { file: fromRel } };
    } else {
      const sources = deps.loadSources()?.sources;
      const def = sources !== undefined && Object.hasOwn(sources, from) ? sources[from] : undefined;
      if (def === undefined) {
        throw new MiravizError("E_FILE_NOT_FOUND", `file or source "${from}" not found`, {
          file: from,
          suggestion:
            "pass a data file under the working directory or a source from miraviz.sources.json",
        });
      }
      const s = SOURCE_STARTERS[def.type];
      doc = spec(
        from,
        { source: from, query: structuredClone(s.query) },
        s.panel,
        def.type !== "pprof-http",
      );
      result = { file: rel, from: { source: from } };
    }
  }

  await mkdir(specDir, { recursive: true });
  await checkWriteTarget(cwd, abs);
  let fh;
  try {
    fh = await open(abs, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "EEXIST") {
      throw exists();
    }
    throw new MiravizError("E_PATH", `cannot write "${rel}"`, { file: rel });
  }
  try {
    await fh.writeFile(`${JSON.stringify(doc, null, 2)}\n`);
  } finally {
    await fh.close();
  }
  return result;
}
