// P9 e2e: the built bundle runs `serve --live`, prints one JSON line, serves the page on 127.0.0.1 only, and exits 0
// on SIGINT / SIGTERM.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const bundle = resolve(__dirname, "../../plugin/bin/miraviz.mjs");
let cwd: string;

beforeAll(() => {
  if (!existsSync(bundle))
    throw new Error(`bundle missing at ${bundle}: run 'scripts/dev.sh build' first`);
});
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p9-e2e-"));
  writeFileSync(
    join(cwd, "s.miraviz.json"),
    JSON.stringify({
      version: "1",
      title: "File only",
      ask: "A",
      data: { a: { file: "a.json" } },
      panels: [{ id: "p", title: "P", intent: "trend", data: "a", chart: "line", rationale: "r" }],
    }),
  );
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function get(url: string, host?: string): Promise<number> {
  return new Promise((res, rej) => {
    const u = new URL(url);
    const r = request(
      {
        host: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        headers: host ? { host } : {},
      },
      (resp) => {
        resp.resume();
        resp.on("end", () => res(resp.statusCode ?? 0));
      },
    );
    r.on("error", rej);
    r.end();
  });
}

describe("serve --live (built bundle)", () => {
  it.each(["SIGTERM", "SIGINT"] as const)(
    "prints { ok, url, port }, serves the page, exits 0 on %s",
    async (sig) => {
      const child = spawn(
        process.execPath,
        [bundle, "serve", "--live", "s.miraviz.json", "--no-open", "--json"],
        {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
      child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
      const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
      try {
        for (let i = 0; i < 300 && !out.includes("\n"); i++)
          await new Promise((r) => setTimeout(r, 20));
        const line = out.slice(0, out.indexOf("\n"));
        const j = JSON.parse(line) as { ok: boolean; url: string; port: number };
        expect(j.ok).toBe(true);
        expect(j.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}$/);
        expect(await get(j.url)).toBe(200);
        expect(await get(j.url, `attacker.test:${j.port}`)).toBe(403);
        expect(await get(`http://127.0.0.1:${j.port}/`)).toBe(401);
        child.kill(sig);
        expect(await exited).toBe(0);
        expect(out).toBe(`${line}\n`);
        expect(err).toBe("");
      } finally {
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    },
  );
});
