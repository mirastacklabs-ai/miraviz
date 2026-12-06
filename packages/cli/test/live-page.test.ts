// P10 e2e (M3 server criteria, end to end): `serve --live` on 127.0.0.1 port 0 with the real html, themes, server and
// connector runtime, and a fake prometheus connector. GET the page, POST a new range, and check the rejections.
import { request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CSP_LIVE } from "@miraviz/core";
import type { Connector, ConnectorType, Dataset, PipelineDeps } from "@miraviz/core";
import { run } from "../src/index.js";

const NONE = { truncated: false, hits: [] };
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p10-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function put(rel: string, content: unknown): void {
  const full = join(cwd, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, JSON.stringify(content));
}

const seen: Array<{ fromMs: number; toMs: number } | null> = [];
const sourcesSeen: string[] = [];
const metric: Dataset = {
  kind: "metric",
  series: [{ labels: { job: "api" }, points: [[1000, 1]] }],
  meta: { type: "gauge" },
  truncation: NONE,
};
const promConnector: Connector = {
  type: "prometheus",
  timeless: false,
  fetch: async (req) => {
    sourcesSeen.push(req.source.name);
    seen.push(req.range === null ? null : { fromMs: req.range.fromMs, toMs: req.range.toMs });
    return { dataset: metric, format: "prometheus-matrix", truncation: NONE };
  },
  probe: async () => {
    throw new Error("unused");
  },
};
const fakeStages: Partial<PipelineDeps> = {
  transform: {
    apply: (input) => ({ ok: true, output: input, steps: [] }),
    shapeOf: () => {
      throw new Error("unused");
    },
    downsample: (x) => x,
  },
  echarts: {
    buildOption: (i) => ({
      animation: false,
      series: i.inputs.map((x, k) => ({ id: `s${k}`, name: x.dataId })),
    }),
    renderSvg: () => "",
  },
};

function http(
  url: string,
  o: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(url, { method: o.method ?? "GET", headers: o.headers }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => (text += c.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    r.on("error", reject);
    if (o.body !== undefined) r.write(o.body);
    r.end();
  });
}

describe("live page e2e (M3 server criteria)", () => {
  it("serves the page, re-queries on a new range, and rejects bad tokens, hosts and query text", async () => {
    put("s.miraviz.json", {
      version: "1",
      title: "T",
      ask: "A",
      time: { from: "now-1h", to: "now" },
      data: { latency: { source: "prom", query: { expr: "up" } } },
      panels: [
        { id: "p1", title: "P", intent: "trend", data: "latency", chart: "line", rationale: "r" },
      ],
    });
    put("miraviz.sources.json", {
      sources: {
        prom: { type: "prometheus", url: "http://prom.test" },
        "prom-two": { type: "prometheus", url: "http://prom2.test" },
      },
    });
    let stop: () => void = () => undefined;
    const shutdown = new Promise<void>((r) => (stop = r));
    let out = "";
    const code = run(
      ["serve", "--live", "s.miraviz.json", "--no-open", "--json"],
      { out: (s) => (out += s), err: () => undefined },
      {
        cwd,
        env: {},
        runtime: {
          connectors: { prometheus: promConnector } as Partial<Record<ConnectorType, Connector>>,
        },
        clock: { nowMs: () => NOW },
        openUrl: () => undefined,
        untilShutdown: () => shutdown,
        stages: fakeStages,
      },
    );
    try {
      for (let i = 0; i < 500 && !out.includes("\n"); i++)
        await new Promise((r) => setTimeout(r, 10));
      const j = JSON.parse(out.split("\n")[0] as string) as { url: string; port: number };
      expect(j.url.startsWith("http://127.0.0.1:")).toBe(true);
      const token = new URL(j.url).searchParams.get("token") as string;
      const base = `http://127.0.0.1:${j.port}`;
      const good = { "content-type": "application/json", "x-miraviz-token": token };

      // the page: live CSP, the live client, the live config, no secrets or source urls
      const page = await http(j.url);
      expect(page.status).toBe(200);
      expect(page.text).toContain(`content="${CSP_LIVE}"`);
      expect(page.text).toContain('"timePresets":["now-5m"');
      expect(page.text).toContain("X-Miraviz-Token");
      expect(page.text).not.toContain("prom.test");
      expect(page.text).toContain('"options":["prom","prom-two"]');

      // new range -> the connector sees it, the payload reflects it
      const from = "2026-12-01T00:00:00Z";
      const to = "2026-12-01T06:00:00Z";
      seen.length = 0;
      const ok = await http(`${base}/api/panels/p1/data`, {
        method: "POST",
        headers: good,
        body: JSON.stringify({ from, to, source: { latency: "prom-two" } }),
      });
      expect(ok.status).toBe(200);
      expect(seen).toEqual([{ fromMs: Date.parse(from), toMs: Date.parse(to) }]);
      expect(sourcesSeen).toEqual(["prom-two"]);
      expect(JSON.parse(ok.text).data.range).toMatchObject({
        fromMs: Date.parse(from),
        toMs: Date.parse(to),
      });
      seen.length = 0;
      await http(`${base}/api/panels/p1/data`, { method: "POST", headers: good, body: "{}" });
      expect(seen).toEqual([{ fromMs: NOW - 3_600_000, toMs: NOW }]);

      // rejections
      seen.length = 0;
      const url = `${base}/api/panels/p1/data`;
      expect(
        (
          await http(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await http(url, {
            method: "POST",
            headers: { ...good, "x-miraviz-token": "x".repeat(43) },
            body: "{}",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await http(url, {
            method: "POST",
            headers: { ...good, host: `evil.test:${j.port}` },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      for (const bad of [{ query: "up" }, { expr: "up" }, { url: "http://x" }, { headers: {} }]) {
        const r = await http(url, { method: "POST", headers: good, body: JSON.stringify(bad) });
        expect(r.status).toBe(400);
        expect(r.text).not.toContain('up"');
      }
      expect(seen).toEqual([]); // nothing reached a connector
    } finally {
      stop();
      expect(await code).toBe(0);
    }
  });
});
