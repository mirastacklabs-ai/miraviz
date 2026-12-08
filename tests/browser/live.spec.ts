// C1 / D-120: the live page against `miraviz serve --live` and an in-process stub Prometheus on 127.0.0.1 (no Docker).
// A range change from the time picker (preset and absolute) and from "query this range" after a zoom brush issues
// POST /api/panels/:id/data with the new from/to and re-renders; the page only ever talks to its own origin.
import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { watch, type Watch } from "./watch.js";

const BUNDLE = resolve("plugin/bin/miraviz.mjs");

interface QueryRange {
  query: string;
  start: number;
  end: number;
  step: number;
}
const stubQueries: QueryRange[] = [];
let stub: Server;
let stubPort = 0;
let dir = "";
let child: ChildProcess | undefined;
let liveUrl = "";
let liveOrigin = "";

/** Recorded-style Prometheus `query_range` answer: a deterministic gauge per requested window. */
function matrix(q: QueryRange): unknown {
  const n = Math.min(200, Math.max(2, Math.floor((q.end - q.start) / q.step) + 1));
  const stepS = (q.end - q.start) / (n - 1);
  const seed = q.query === "load_a" ? 1 : 2;
  const values = Array.from({ length: n }, (_, i) => [
    q.start + i * stepS,
    String(Math.round((50 + 30 * Math.sin(i / 7 + seed) + seed * 5) * 100) / 100),
  ]);
  return {
    status: "success",
    data: {
      resultType: "matrix",
      result: [{ metric: { __name__: q.query, host: `h${seed}` }, values }],
    },
  };
}

const redact = (s: string): string => s.replace(/token=[^\s"&]+/g, "token=<redacted>");

test.beforeAll(async () => {
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const url = new URL(req.url ?? "/", "http://stub");
      const p = req.method === "POST" ? body : url.searchParams;
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/api/v1/query_range") {
        const q: QueryRange = {
          query: p.get("query") ?? "",
          start: Number(p.get("start")),
          end: Number(p.get("end")),
          step: Number(p.get("step")),
        };
        stubQueries.push(q);
        res.end(JSON.stringify(matrix(q)));
      } else {
        res.end(JSON.stringify({ status: "success", data: {} }));
      }
    });
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  stubPort = (stub.address() as AddressInfo).port;

  dir = mkdtempSync(join(tmpdir(), "miraviz-c1-live-"));
  writeFileSync(
    join(dir, "miraviz.sources.json"),
    JSON.stringify({
      sources: { stub: { type: "prometheus", url: `http://127.0.0.1:${stubPort}` } },
    }),
  );
  const panel = (id: string, title: string) => ({
    id,
    title,
    intent: "trend",
    data: id,
    chart: "line",
    rationale: "A gauge over time.",
  });
  writeFileSync(
    join(dir, "live.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: "Live test",
      ask: "Does the page re-query on a range change?",
      time: { from: "2026-12-06T00:00:00Z", to: "2026-12-06T02:00:00Z" },
      layout: { columns: 2 },
      data: {
        "load-a": { source: "stub", query: { expr: "load_a" } },
        "load-b": { source: "stub", query: { expr: "load_b" } },
      },
      panels: [panel("load-a", "Load A"), panel("load-b", "Load B")],
    }),
  );
  child = spawn(
    process.execPath,
    [BUNDLE, "serve", "--live", "live.miraviz.json", "--no-open", "--json"],
    {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  let err = "";
  child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  for (let i = 0; i < 500 && !out.includes("\n") && child.exitCode === null; i++)
    await new Promise((r) => setTimeout(r, 20));
  if (!out.includes("\n")) throw new Error(`serve --live did not start: ${redact(out + err)}`);
  const started = JSON.parse(out.slice(0, out.indexOf("\n"))) as { url?: string };
  if (started.url === undefined)
    throw new Error(`serve --live did not start: ${redact(out + err)}`);
  liveUrl = started.url;
  liveOrigin = new URL(liveUrl).origin;
});

test.afterAll(async () => {
  if (child !== undefined && child.exitCode === null) {
    const exited = new Promise<void>((r) => child?.once("exit", () => r()));
    child.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  stub.closeAllConnections?.();
  await new Promise<void>((r) => stub.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const posts = (w: Watch) =>
  w.requests
    .filter((r) => r.method === "POST" && r.url.includes("/api/panels/"))
    .map((r) => ({
      panel: /\/api\/panels\/([^/]+)\/data/.exec(r.url)?.[1] ?? "",
      body: JSON.parse(r.body ?? "{}") as { from?: string; to?: string },
    }));

async function loaded(page: Page): Promise<void> {
  for (const id of ["load-a", "load-b"])
    await expect(page.locator(`#mv-panel-${id} .mv-body canvas`).first()).toBeVisible();
  await expect(page.locator(".mv-loading")).toHaveCount(0);
}
/** First timestamp (ms) of the first series of a panel's chart. */
const firstPoint = (page: Page, id: string) =>
  page.locator(`#mv-panel-${id} .mv-body`).evaluate((el) => {
    const w = window as unknown as {
      echarts: {
        getInstanceByDom(e: Element): {
          getOption(): { series: Array<{ data: Array<[number, number]> }> };
        };
      };
    };
    return w.echarts.getInstanceByDom(el).getOption().series[0]?.data[0]?.[0] ?? null;
  });

test("range changes from the picker and from a zoom brush re-fetch and re-render; only same-origin requests", async ({
  page,
}) => {
  const w = await watch(page);
  await page.goto(liveUrl);
  await loaded(page);

  // The live page's CSP: the snapshot CSP plus connect-src 'self' and nothing else (D-158).
  const csp =
    (await page.locator("meta[http-equiv='Content-Security-Policy']").getAttribute("content")) ??
    "";
  expect(csp).toBe(
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'self'",
  );
  expect(csp).not.toMatch(/https?:|\*/);

  // Initial load: one POST per panel, no range in the body (the server uses spec.time).
  expect(
    posts(w)
      .map((p) => p.panel)
      .sort(),
  ).toEqual(["load-a", "load-b"]);
  const initial = stubQueries.slice();
  expect(initial).toHaveLength(2);
  expect(initial[0]?.end).toBe(Date.parse("2026-12-06T02:00:00Z") / 1000);
  const firstBefore = await firstPoint(page, "load-a");

  // 1. A preset: from "now-<d>" to "now", resolved by the server.
  const presets = page.locator("button.mv-preset");
  expect(await presets.count()).toBeGreaterThan(1);
  const presetLabel = (await presets.nth(1).textContent()) ?? "";
  const mark = w.requests.length;
  stubQueries.length = 0;
  await presets.nth(1).click();
  await expect.poll(() => stubQueries.length).toBe(2);
  const sent = posts({ ...w, requests: w.requests.slice(mark) });
  expect(sent.map((p) => p.panel).sort()).toEqual(["load-a", "load-b"]);
  const dur = presetLabel.replace("Last ", "");
  for (const p of sent) {
    expect(p.body.from).toBe(`now-${dur}`);
    expect(p.body.to).toBe("now");
  }
  await loaded(page);
  expect(stubQueries[0]?.end).toBeGreaterThan(initial[0]?.end ?? 0); // "now" is after the fixed 2026-12-06 window
  expect(await firstPoint(page, "load-a")).not.toBe(firstBefore);

  // 2. An absolute range from the from/to inputs.
  const from = "2026-12-06T10:00:00Z";
  const to = "2026-12-06T11:00:00Z";
  const mark2 = w.requests.length;
  stubQueries.length = 0;
  await page.locator("input.mv-from").fill(from);
  await page.locator("input.mv-to").fill(to);
  await page.locator("button.mv-apply").click();
  await expect.poll(() => stubQueries.length).toBe(2);
  for (const p of posts({ ...w, requests: w.requests.slice(mark2) })) {
    expect(p.body).toEqual({ from, to });
  }
  expect(stubQueries.map((q) => [q.start, q.end])).toEqual([
    [Date.parse(from) / 1000, Date.parse(to) / 1000],
    [Date.parse(from) / 1000, Date.parse(to) / 1000],
  ]);
  await loaded(page);
  expect(await firstPoint(page, "load-a")).toBeGreaterThanOrEqual(Date.parse(from));

  // 3. "Query this range" after a zoom brush (a wheel zoom on one time panel; zoom is synced across panels).
  const queryBtn = page.locator("button.mv-query-range");
  await expect(queryBtn).toBeDisabled();
  const box = await page.locator("#mv-panel-load-a .mv-body").boundingBox();
  await page.mouse.move(
    (box?.x ?? 0) + (box?.width ?? 0) * 0.5,
    (box?.y ?? 0) + (box?.height ?? 0) / 2,
  );
  await page.mouse.wheel(0, -800);
  await expect(queryBtn).toBeEnabled();
  const label = (await queryBtn.textContent()) ?? "";
  const m = /Query this range: (\S+) – (\S+)/.exec(label);
  expect(m, label).not.toBeNull();
  const [, bFrom, bTo] = m as RegExpExecArray;
  expect(Date.parse(bFrom as string)).toBeGreaterThanOrEqual(Date.parse(from));
  expect(Date.parse(bTo as string)).toBeLessThanOrEqual(Date.parse(to));
  expect(Date.parse(bFrom as string)).toBeLessThan(Date.parse(bTo as string));
  const mark3 = w.requests.length;
  stubQueries.length = 0;
  await queryBtn.click();
  await expect.poll(() => stubQueries.length).toBe(2);
  for (const p of posts({ ...w, requests: w.requests.slice(mark3) })) {
    expect(p.body).toEqual({ from: bFrom, to: bTo });
  }
  expect(stubQueries[0]?.start).toBe(Date.parse(bFrom as string) / 1000);
  expect(stubQueries[0]?.end).toBe(Date.parse(bTo as string) / 1000);
  await loaded(page);
  expect(await firstPoint(page, "load-a")).toBeGreaterThanOrEqual(Date.parse(bFrom as string));

  // Same origin only: nothing for the stub Prometheus, nothing external; no errors, no CSP violations.
  for (const r of w.requests) expect(new URL(r.url).origin, r.url).toBe(liveOrigin);
  expect(w.requests.some((r) => r.url.includes(`:${stubPort}`))).toBe(false);
  expect(w.requests.every((r) => r.method === "POST" || r.url.startsWith(liveOrigin))).toBe(true);
  expect(w.errors).toEqual([]);
  expect(await w.csp()).toEqual([]);
});
