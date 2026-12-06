// Shared by tests/docs-site.test.ts: validates a spec example with the real CLI pipeline in a temp dir holding the
// skill-visualize fixtures. Source entries get the snapshot `miraviz fetch` would have written (no network).
// Mirrors the harness in tests/skill-visualize.test.ts (kept separate so that test stays untouched).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFile } from "../../packages/adapters/src/index.js";
import { FILE_LIMITS, MAX_FILE_BYTES, serializeDataset } from "../../packages/core/src/index.js";
import type { ConnectorType, LogFieldMap, QueryObject } from "../../packages/core/src/index.js";
import { run } from "../../packages/cli/src/index.js";
import { snapshotPath, writeSnapshot } from "../../packages/snapshot/src/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const FIXTURES = join(ROOT, "tests/fixtures/skill-visualize");

/**
 * Fixture data behind the source names of `fixtures/miraviz.sources.json`. A `source` data entry in an example has no
 * live backend here: the harness parses this file with the real adapters and writes the snapshot `miraviz fetch`
 * would have written. Key `<source>:<dataId>` wins over `<source>`.
 */
const SOURCE_DATA: Record<string, string> = {
  "prom-prod": "error-rate.json",
  "prom-prod:raw": "errors.json",
  "prom-prod:latency": "latency.json",
  "prom-prod:p95": "p95-by-service.json",
  "vm-prod": "error-rate.json",
  "loki-prod": "app-logs.json",
  "loki-prod:volume": "log-volume.json",
  "vlogs-prod": "vl-logs.ndjson",
  "vlogs-prod:volume": "log-volume.json",
  "es-prod": "es-logs.json",
  "jaeger-prod": "traces-checkout.json",
  "tempo-prod": "traces-checkout.json",
  "zipkin-prod": "traces-zipkin.json",
  "pyroscope-prod": "cpu-after.pprof",
  "pyroscope-prod:before": "cpu-before.pprof",
  "app-pprof": "cpu-after.pprof",
};

interface SourceEntry {
  source: string;
  query: QueryObject;
}

/** Writes `.miraviz/snapshots/...` for every source entry of the spec, as `fetch` would (no network). */
async function writeSnapshots(dir: string, specFile: string, body: string): Promise<void> {
  let spec: { data?: Record<string, unknown> };
  try {
    spec = JSON.parse(body) as typeof spec;
  } catch {
    return;
  }
  const sources = (
    JSON.parse(readFileSync(join(dir, "miraviz.sources.json"), "utf8")) as {
      sources: Record<string, { type: ConnectorType; flavor?: string }>;
    }
  ).sources;
  for (const [id, raw] of Object.entries(spec.data ?? {})) {
    const entry = raw as Partial<SourceEntry>;
    if (typeof entry.source !== "string") continue;
    const def = sources[entry.source];
    if (def === undefined) continue; // E_SOURCE_UNKNOWN is the validator's to report
    const file = SOURCE_DATA[`${entry.source}:${id}`] ?? SOURCE_DATA[entry.source];
    if (file === undefined)
      throw new Error(`no fixture data for source "${entry.source}" (entry "${id}")`);
    const es =
      def.type === "elasticsearch"
        ? (entry.query as unknown as Record<string, unknown>)
        : undefined;
    const f = es?.["fields"] as { message: string; level?: string; labels?: string[] } | undefined;
    const fieldMap: LogFieldMap | undefined =
      es && f
        ? {
            time: es["timeField"] as string,
            message: f.message,
            ...(f.level !== undefined ? { level: f.level } : {}),
            ...(f.labels !== undefined ? { labels: f.labels } : {}),
          }
        : undefined;
    const loaded = await parseFile(file, {
      cwd: dir,
      limits: FILE_LIMITS,
      maxBytes: MAX_FILE_BYTES,
      ...(fieldMap ? { fieldMap } : {}),
    });
    if (loaded.provenance.type !== "file") throw new Error("expected a file provenance");
    const path = snapshotPath(dir, join(dir, specFile), id);
    await writeSnapshot(
      path,
      {
        miravizSnapshot: 1,
        miravizVersion: "0.0.0",
        spec: { file: specFile, dataId: id },
        provenance: {
          type: "source",
          source: entry.source,
          connector: def.type,
          ...(def.flavor !== undefined ? { flavor: def.flavor } : {}),
          query: entry.query as QueryObject,
          range: {
            from: "2023-11-14T22:13:20.000Z",
            to: "2023-11-14T22:14:20.000Z",
            fromMs: 1700000000000,
            toMs: 1700000060000,
            stepMs: 15000,
          },
          fetchedAt: "2023-11-14T22:15:00.000Z",
          format: loaded.provenance.format,
        },
        data: serializeDataset(loaded.dataset),
      },
      dir,
    );
  }
}

/** Runs the real `validate` pipeline (real adapters/transforms, no network) on a spec in a temp dir with the fixtures. */
export async function validateExample(body: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "miraviz-skill-"));
  try {
    cpSync(FIXTURES, dir, { recursive: true });
    writeFileSync(join(dir, "example.miraviz.json"), body);
    await writeSnapshots(dir, "example.miraviz.json", body);
    let out = "";
    await run(
      ["validate", "example.miraviz.json", "--json"],
      { out: (s) => (out += s), err: () => undefined },
      { cwd: dir },
    );
    const doc = JSON.parse(out) as {
      diagnostics: Array<{ code: string; severity: string; message: string }>;
    };
    // Q07: a valid example is also free of warnings (an invalid one is judged on its errors alone).
    const errs = doc.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning");
    return errs.map((d) => d.code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
