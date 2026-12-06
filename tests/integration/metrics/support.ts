// MT7 integration helpers: run the built CLI bundle against the P11 `metrics` stack and drive the live server API.
// Runs only through `scripts/it.sh test metrics` (MIRAVIZ_IT=1, IT_ANCHOR, IT_ENDPOINTS from the script).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ANCHOR_S, STEP_S, N_STEPS, buildMetrics, sampleTs } from "../seed/common.mjs";

export const BUNDLE = resolve(__dirname, "../../../plugin/bin/miraviz.mjs");
export const enabled = process.env["MIRAVIZ_IT"] === "1";
export const endpoints = (): { prometheus: string; victoriametrics: string } => {
  const raw = process.env["IT_ENDPOINTS"];
  if (!raw) throw new Error("IT_ENDPOINTS is not set: run 'scripts/it.sh test metrics'");
  return JSON.parse(raw) as { prometheus: string; victoriametrics: string };
};

/** A dummy credential: the stack has no auth, so it is only sent as a bearer token and must never be echoed back. */
export const SECRET = "it-dummy-secret-7f3a9c1e5b2d";

if (enabled && !process.env["IT_ANCHOR"])
  throw new Error("IT_ANCHOR is not set: run 'scripts/it.sh test metrics'");
export const anchorS = ANCHOR_S;
export const iso = (s: number): string => new Date(s * 1000).toISOString();

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `miraviz-mt7-${prefix}-`));
}
export function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
export function put(dir: string, rel: string, content: unknown): void {
  const full = join(dir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
}

export function sourcesFile(): unknown {
  const e = endpoints();
  return {
    sources: {
      prom: {
        type: "prometheus",
        url: e.prometheus,
        auth: { type: "bearer", tokenEnv: "MIRAVIZ_IT_PROM_TOKEN" },
      },
      vm: { type: "prometheus", flavor: "victoriametrics", url: e.victoriametrics },
      "vm-two": { type: "prometheus", flavor: "victoriametrics", url: e.victoriametrics },
      // Nothing listens on port 1: a source that fails to connect, with the dummy credential attached.
      dead: {
        type: "prometheus",
        url: "http://127.0.0.1:1",
        auth: { type: "bearer", tokenEnv: "MIRAVIZ_IT_PROM_TOKEN" },
      },
    },
  };
}

export function cliEnv(): NodeJS.ProcessEnv {
  return { ...process.env, MIRAVIZ_IT_PROM_TOKEN: SECRET };
}

export interface CliResult {
  code: number | null;
  out: string;
  err: string;
  json: Record<string, unknown>;
}
export function cli(cwd: string, args: string[]): CliResult {
  const r = spawnSync(process.execPath, [BUNDLE, ...args, "--json"], {
    cwd,
    env: cliEnv(),
    encoding: "utf8",
  });
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    /* leave empty: the assertions print stdout/stderr */
  }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}

export interface Live {
  port: number;
  token: string;
  url: string;
  child: ChildProcess;
  stop: () => Promise<void>;
  /** Everything the process wrote (stdout + stderr). */
  output: () => string;
}
export async function startLive(cwd: string, spec: string): Promise<Live> {
  const child = spawn(process.execPath, [BUNDLE, "serve", "--live", spec, "--no-open", "--json"], {
    cwd,
    env: cliEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  const exited = new Promise<void>((r) => child.on("exit", () => r()));
  for (let i = 0; i < 500 && !out.includes("\n") && child.exitCode === null; i++)
    await new Promise((r) => setTimeout(r, 20));
  if (!out.includes("\n")) {
    child.kill("SIGKILL");
    throw new Error(`serve --live did not start: ${out}${err}`);
  }
  const j = JSON.parse(out.slice(0, out.indexOf("\n"))) as { url: string; port: number };
  const token = new URL(j.url).searchParams.get("token") ?? "";
  return {
    port: j.port,
    token,
    url: j.url,
    child,
    output: () => out + err,
    stop: async () => {
      if (child.exitCode === null) child.kill("SIGTERM");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

export interface Res {
  status: number;
  text: string;
  json: Record<string, unknown> | null;
}
export function http(
  port: number,
  o: {
    method?: string;
    path: string;
    token?: string | null;
    host?: string;
    body?: unknown;
    /** Sent as is (JSON text), for duplicate keys. */
    raw?: string;
    headers?: Record<string, string>;
  },
): Promise<Res> {
  return new Promise((res, rej) => {
    const body = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.host) headers["host"] = o.host;
    if (o.token) headers["x-miraviz-token"] = o.token;
    if (body !== undefined) {
      headers["content-type"] ??= "application/json";
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const r = request(
      { host: "127.0.0.1", port, path: o.path, method: o.method ?? "POST", headers },
      (resp) => {
        const chunks: Buffer[] = [];
        resp.on("data", (c: Buffer) => chunks.push(c));
        resp.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> | null = null;
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            /* HTML */
          }
          res({ status: resp.statusCode ?? 0, text, json });
        });
      },
    );
    r.on("error", rej);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

// ---- seeded values
const all = buildMetrics();
export function seeded(name: string, labels: Record<string, string>): number[] {
  const hit = all.find(
    (s) =>
      s.labels["__name__"] === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v),
  );
  if (!hit) throw new Error(`no seeded series ${name}`);
  return hit.values;
}
/** The sample a PromQL instant lookup (last sample <= t) returns at unix-ms `tMs`. */
export function seededAt(values: number[], tMs: number): number | undefined {
  const i = Math.floor((tMs - sampleTs(0)) / (STEP_S * 1000));
  if (i < 0) return undefined;
  return values[Math.min(i, N_STEPS - 1)];
}

export function metricSpec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1",
    title: "Queue depth",
    ask: "How deep is svc-07's queue?",
    time: { from: iso(anchorS - 3600), to: iso(anchorS) },
    data: {
      depth: { source: "prom", query: { expr: 'app_queue_depth{service="svc-07"}' } },
    },
    panels: [
      {
        id: "p1",
        title: "Queue depth",
        intent: "trend",
        data: "depth",
        chart: "line",
        rationale: "Gauge over time.",
      },
    ],
    ...over,
  };
}
