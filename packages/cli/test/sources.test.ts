import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, ConnectorType, ProbeResult } from "@miraviz/core";
import { run } from "../src/index.js";
import { loadSourcesConfig } from "../src/sources-config.js";

const SECRET = "s3cr3t-value-xyz";
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-p6-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const CONFIG = {
  sources: {
    "prom-prod": {
      type: "prometheus",
      flavor: "mimir",
      url: "https://prom.test/api",
      auth: { type: "bearer", tokenEnv: "MIRAVIZ_PROM_TOKEN" },
      headers: { "X-Scope-OrgID": "t1", "Accept-Language": "en" },
    },
    logs: { type: "loki", url: "http://loki.test:3100" },
    "a-first": { type: "tempo", url: "http://tempo.test" },
  },
};

function write(cfg: unknown = CONFIG): void {
  writeFileSync(
    join(cwd, "miraviz.sources.json"),
    typeof cfg === "string" ? cfg : JSON.stringify(cfg),
  );
}

function fake(
  type: ConnectorType,
  probe: Connector["probe"] = async (s) => ({ name: s.name, type: s.type, ok: true, latencyMs: 7 }),
): Connector {
  return {
    type,
    timeless: false,
    fetch: async () => {
      throw new Error("fetch must not be called");
    },
    probe,
  };
}

async function exec(
  argv: string[],
  opts: {
    env?: Record<string, string>;
    connectors?: Partial<Record<ConnectorType, Connector>>;
  } = {},
) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    {
      cwd,
      env: opts.env ?? {},
      runtime: { connectors: opts.connectors ?? { prometheus: fake("prometheus") } },
    },
  );
  return { code, out, err };
}

describe("loadSourcesConfig", () => {
  it("missing file: required -> E_SOURCES_CONFIG; optional -> null", () => {
    const req = loadSourcesConfig(cwd, { required: true });
    expect(req.config).toBeNull();
    expect(req.diagnostics[0]).toMatchObject({
      code: "E_SOURCES_CONFIG",
      file: "miraviz.sources.json",
    });
    expect(loadSourcesConfig(cwd, { required: false })).toEqual({ config: null, diagnostics: [] });
  });

  it("reads only <cwd>, never a parent directory", () => {
    write();
    const sub = join(cwd, "sub");
    mkdirSync(sub);
    expect(loadSourcesConfig(sub, { required: true }).diagnostics).toHaveLength(1);
  });

  it("a file over 256 KiB is E_SOURCES_CONFIG", () => {
    write(`{"sources":{},"pad":"${"x".repeat(262144)}"}`);
    const r = loadSourcesConfig(cwd, { required: true });
    expect(r.diagnostics[0]?.code).toBe("E_SOURCES_CONFIG");
    expect(r.diagnostics[0]?.message).toContain("256 KiB");
  });

  it("a symlink to a file inside cwd is read; one pointing outside is E_SOURCES_CONFIG", () => {
    writeFileSync(join(cwd, "real.json"), JSON.stringify(CONFIG));
    symlinkSync(join(cwd, "real.json"), join(cwd, "miraviz.sources.json"));
    expect(loadSourcesConfig(cwd, { required: true }).config).not.toBeNull();
    rmSync(join(cwd, "miraviz.sources.json"));
    const outside = mkdtempSync(join(tmpdir(), "miraviz-p6-out-"));
    try {
      writeFileSync(join(outside, "x.json"), JSON.stringify(CONFIG));
      symlinkSync(join(outside, "x.json"), join(cwd, "miraviz.sources.json"));
      const r = loadSourcesConfig(cwd, { required: true });
      expect(r.config).toBeNull();
      expect(r.diagnostics[0]?.code).toBe("E_SOURCES_CONFIG");
      expect(r.diagnostics[0]?.message).toContain("outside");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("a directory is E_SOURCES_CONFIG", () => {
    mkdirSync(join(cwd, "miraviz.sources.json"));
    expect(loadSourcesConfig(cwd, { required: true }).diagnostics[0]?.code).toBe(
      "E_SOURCES_CONFIG",
    );
  });
});

describe("sources list", () => {
  it("--json: exact shape, sorted by name, header names only, no secrets", async () => {
    write();
    const r = await exec(["sources", "list", "--json"], { env: { MIRAVIZ_PROM_TOKEN: SECRET } });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      file: "miraviz.sources.json",
      sources: [
        { name: "a-first", type: "tempo", url: "http://tempo.test", auth: "none", headers: [] },
        { name: "logs", type: "loki", url: "http://loki.test:3100", auth: "none", headers: [] },
        {
          name: "prom-prod",
          type: "prometheus",
          flavor: "mimir",
          url: "https://prom.test/api",
          auth: "bearer",
          headers: ["Accept-Language", "X-Scope-OrgID"],
        },
      ],
    });
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain("MIRAVIZ_PROM_TOKEN");
    expect(r.out).not.toContain("t1");
    expect(r.out.endsWith("\n")).toBe(true);
    expect(r.out.trim().split("\n")).toHaveLength(1);
  });

  it("--json is deterministic and canonical", async () => {
    write();
    const a = await exec(["sources", "list", "--json"]);
    const b = await exec(["--json", "sources", "list"]);
    expect(a.out).toBe(b.out);
    expect(a.out).not.toMatch(/\s{2}|: /);
  });

  it("human output: one line per source, never secrets", async () => {
    write();
    const r = await exec(["sources", "list"], { env: { MIRAVIZ_PROM_TOKEN: SECRET } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("prom-prod  prometheus/mimir  https://prom.test/api  auth=bearer");
    expect(r.out).toContain("headers=Accept-Language,X-Scope-OrgID");
    expect(r.out).not.toContain(SECRET);
    expect(r.out.indexOf("a-first")).toBeLessThan(r.out.indexOf("logs"));
  });

  it("missing file: exit 2 with the failure envelope", async () => {
    const r = await exec(["sources", "list", "--json"]);
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics[0]).toMatchObject({
      code: "E_SOURCES_CONFIG",
      file: "miraviz.sources.json",
    });
    expect(r.err).toBe("");
  });

  it("invalid config: exit 2, diagnostics on stderr in human mode, pointer into the file", async () => {
    write({ sources: { logs: { type: "loki", url: "ftp://x", flavor: "mimir" } } });
    const r = await exec(["sources", "list"]);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toMatch(
      /^error E_SOURCES_CONFIG miraviz\.sources\.json#\/sources\/logs\/flavor: /m,
    );
    expect(r.err).toContain("#/sources/logs/url:");
  });

  it("a source name or url with escape sequences is sanitized in human output", async () => {
    write({ sources: { logs: { type: "loki", url: "http://x.test/\u001b[31mred" } } });
    // The URL pattern rejects control characters? ESC is not whitespace, so the config is valid.
    const r = await exec(["sources", "list"]);
    expect(r.out).not.toContain("\u001b");
  });

  it("caps stdout at 16 KiB and marks truncated", async () => {
    const sources: Record<string, unknown> = {};
    for (let i = 0; i < 64; i++) {
      const headers: Record<string, string> = {};
      for (let h = 0; h < 20; h++)
        headers[`X-${"H".repeat(55)}-${String(h).padStart(3, "0")}`] = "v";
      sources[`s-${String(i).padStart(2, "0")}`] = {
        type: "loki",
        url: `http://host${i}.test/${"p".repeat(1500)}`,
        headers,
      };
    }
    write({ sources });
    const j = await exec(["sources", "list", "--json"]);
    expect(Buffer.byteLength(j.out)).toBeLessThanOrEqual(16384);
    const doc = JSON.parse(j.out);
    expect(doc.truncated).toBe(true);
    expect(doc.sources.length).toBeGreaterThan(0);
    expect(doc.sources.length).toBeLessThan(64);
    const h = await exec(["sources", "list"]);
    expect(Buffer.byteLength(h.out)).toBeLessThanOrEqual(16384);
    expect(h.out).toContain("truncated: true");
  });

  it("usage errors exit 2", async () => {
    write();
    expect((await exec(["sources"])).code).toBe(2);
    expect((await exec(["sources", "bogus"])).code).toBe(2);
    expect((await exec(["sources", "list", "extra"])).code).toBe(2);
    const r = await exec(["sources", "list", "--nope", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_USAGE");
    expect((await exec(["sources", "test"])).code).toBe(2);
    expect((await exec(["sources", "--help"])).code).toBe(0);
  });
});

describe("sources test", () => {
  it("ok probe: exit 0, { ok, result }", async () => {
    write();
    const r = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      ok: true,
      result: { name: "prom-prod", type: "prometheus", ok: true, latencyMs: 7 },
    });
    expect(r.out).not.toContain(SECRET);
    const h = await exec(["sources", "test", "prom-prod"], { env: { MIRAVIZ_PROM_TOKEN: SECRET } });
    expect(h.code).toBe(0);
    expect(h.out).toBe("ok prom-prod (prometheus) 7ms\n");
  });

  it("failed probe: exit 4, error scrubbed of the secret", async () => {
    write();
    const failing = fake("prometheus", async (s): Promise<ProbeResult> => ({
      name: s.name,
      type: s.type,
      ok: false,
      latencyMs: 3,
      error: { code: "F_AUTH", message: `rejected token ${SECRET}` },
    }));
    const r = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
      connectors: { prometheus: failing },
    });
    expect(r.code).toBe(4);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.result.ok).toBe(false);
    expect(doc.result.error.code).toBe("F_AUTH");
    expect(r.out).not.toContain(SECRET);
    const h = await exec(["sources", "test", "prom-prod"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
      connectors: { prometheus: failing },
    });
    expect(h.code).toBe(4);
    expect(h.out).toContain("failed prom-prod (prometheus): F_AUTH");
    expect(h.out + h.err).not.toContain(SECRET);
  });

  it("a connector that throws is reported as a failed probe, exit 4", async () => {
    write();
    const throwing = fake("prometheus", async () => {
      throw new Error(`boom ${SECRET}`);
    });
    const r = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
      connectors: { prometheus: throwing },
    });
    expect(r.code).toBe(4);
    expect(r.out).not.toContain(SECRET);
  });

  it("missing env var: F_AUTH `env var X is not set`, exit 4", async () => {
    write();
    const r = await exec(["sources", "test", "prom-prod", "--json"], { env: {} });
    expect(r.code).toBe(4);
    const doc = JSON.parse(r.out);
    expect(doc.result.error).toEqual({
      code: "F_AUTH",
      message: "env var MIRAVIZ_PROM_TOKEN is not set",
    });
    expect(doc.result.type).toBe("prometheus");
  });

  it("empty env var counts as missing", async () => {
    write();
    const r = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: "" },
    });
    expect(r.code).toBe(4);
    expect(JSON.parse(r.out).result.error.message).toBe("env var MIRAVIZ_PROM_TOKEN is not set");
  });

  it("unknown source: exit 1, E_SOURCE_UNKNOWN with did-you-mean", async () => {
    write();
    const r = await exec(["sources", "test", "prom-prd", "--json"]);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out);
    expect(doc.ok).toBe(false);
    expect(doc.diagnostics[0]).toMatchObject({
      code: "E_SOURCE_UNKNOWN",
      message: 'source "prom-prd" is not in miraviz.sources.json',
      suggestion: 'did you mean "prom-prod"?',
    });
    const h = await exec(["sources", "test", "zzz"]);
    expect(h.code).toBe(1);
    expect(h.err).toContain("run miraviz sources list");
  });

  it("prototype-ish names are unknown, not resolved", async () => {
    write();
    expect((await exec(["sources", "test", "constructor"])).code).toBe(1);
    expect((await exec(["sources", "test", "__proto__"])).code).toBe(1);
  });

  it("no connector registered for the type: failed probe (F_QUERY), exit 4", async () => {
    write();
    const r = await exec(["sources", "test", "logs", "--json"], { connectors: {} });
    expect(r.code).toBe(4);
    expect(JSON.parse(r.out).result.error.code).toBe("F_QUERY");
  });

  it("a missing env var of an unused source never fails another source's test", async () => {
    write();
    const r = await exec(["sources", "test", "logs", "--json"], {
      connectors: { loki: fake("loki") },
    });
    expect(r.code).toBe(0);
  });

  it("config errors: exit 2 (missing file and invalid file)", async () => {
    expect((await exec(["sources", "test", "x", "--json"])).code).toBe(2);
    write("{ nope");
    const r = await exec(["sources", "test", "x", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0].code).toBe("E_SOURCES_CONFIG");
  });

  it("reads .env.local from cwd when no env override is given", async () => {
    write();
    writeFileSync(join(cwd, ".env.local"), `MIRAVIZ_PROM_TOKEN=${SECRET}\n`);
    let seen = "";
    const probeFake = fake("prometheus", async (s) => {
      seen = "probed";
      return { name: s.name, type: s.type, ok: true, latencyMs: 1 };
    });
    let out = "";
    const code = await run(
      ["sources", "test", "prom-prod", "--json"],
      { out: (s) => (out += s), err: () => {} },
      {
        cwd,
        runtime: { connectors: { prometheus: probeFake } },
      },
    );
    expect(code).toBe(0);
    expect(seen).toBe("probed");
    expect(out).not.toContain(SECRET);
  });

  it("--json output is deterministic", async () => {
    write();
    const a = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
    });
    const b = await exec(["sources", "test", "prom-prod", "--json"], {
      env: { MIRAVIZ_PROM_TOKEN: SECRET },
    });
    expect(a.out).toBe(b.out);
  });
});

describe("sources: review fixes", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("human diagnostics never carry raw control or bidi characters", async () => {
    const evil = "\u001b]0;x\u0007\u202e";
    write(
      JSON.stringify({
        sources: {
          [`bad${evil}`]: { type: "loki", url: "http://x.test", headers: { [`H${evil}`]: "v" } },
          logs: { type: "loki", url: "http://x.test", [`unk${evil}`]: 1 },
        },
      }),
    );
    for (const sub of [["list"], ["test", "logs"]]) {
      const r = await exec(["sources", ...sub]);
      expect(r.code).toBe(2);
      const all = r.out + r.err;
      const bad = [...all].filter((ch) => {
        const c = ch.charCodeAt(0);
        return (c < 0x20 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f) || (c >= 0x202a && c <= 0x202e);
      });
      expect(bad).toEqual([]);
      expect(all).toContain("E_SOURCES_CONFIG");
    }
  });

  it("a hung backend gives F_TIMEOUT from the client, exit 4; the largest timeoutMs is not E_INTERNAL", async () => {
    for (const timeoutMs of [50, 600000]) {
      write({
        sources: { logs: { type: "loki", url: "http://loki.test", limits: { timeoutMs } } },
      });
      // A fake connector over the real HTTP client; only the global fetch is faked (never a real endpoint).
      vi.stubGlobal(
        "fetch",
        (_u: string, init: RequestInit) =>
          new Promise<Response>((_res, rej) => {
            init.signal?.addEventListener("abort", () => rej(new Error("aborted")));
            if (timeoutMs > 1000) setTimeout(() => rej(new Error("boom")), 100);
          }),
      );
      let out = "";
      const code = await run(
        ["sources", "test", "logs", "--json"],
        { out: (s) => (out += s), err: () => undefined },
        {
          cwd,
          env: {},
          runtime: {
            connectors: {
              loki: fake("loki", async (src, http, signal) => {
                await http.request({ method: "GET", path: ["ready"] }, signal);
                return { name: src.name, type: src.type, ok: true, latencyMs: 0 };
              }),
            },
          },
        },
      );
      const doc = JSON.parse(out);
      expect(code).toBe(4);
      expect(doc.result.error.code).not.toBe("E_INTERNAL");
      if (timeoutMs === 50) {
        expect(doc.result.error.code).toBe("F_TIMEOUT");
        expect(doc.result.error.message).toContain("no response within 50 ms");
      }
    }
  });
});

describe("sources: C3b", () => {
  it("U1: an env name outside the allowlist is E_SOURCES_CONFIG naming it, exit 2", async () => {
    write({
      sources: {
        gh: {
          type: "loki",
          url: "https://l.test",
          auth: { type: "bearer", tokenEnv: "GITHUB_TOKEN" },
        },
      },
    });
    const r = await exec(["sources", "test", "gh", "--json"], { env: {} });
    expect(r.code).toBe(2);
    const d = JSON.parse(r.out).diagnostics[0];
    expect(d.code).toBe("E_SOURCES_CONFIG");
    expect(d.pointer).toBe("/sources/gh/auth/tokenEnv");
    expect(d.message).toContain("GITHUB_TOKEN");
    expect(d.message).toContain(".env.local");
    expect(d.message).toContain("MIRAVIZ_");
  });

  it("U1: credentials over plain http to a remote host: every command refuses the file", async () => {
    write({
      sources: {
        p: { type: "loki", url: "http://l.test", auth: { type: "bearer", tokenEnv: "MIRAVIZ_T" } },
      },
    });
    const r = await exec(["sources", "list", "--json"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).diagnostics[0]).toMatchObject({
      code: "E_SOURCES_CONFIG",
      pointer: "/sources/p/url",
    });
  });

  it("U3: list shows the names of literal and env headers, never values or env names", async () => {
    write({
      sources: {
        p: {
          type: "loki",
          url: "https://l.test",
          headers: { "X-Scope-OrgID": "tenant-value" },
          headersEnv: { "X-Grafana-Token": "MIRAVIZ_GRAFANA_ENVNAME" },
        },
      },
    });
    const r = await exec(["sources", "list", "--json"], {
      env: { MIRAVIZ_GRAFANA_ENVNAME: SECRET },
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).sources[0].headers).toEqual(["X-Grafana-Token", "X-Scope-OrgID"]);
    expect(r.out).not.toContain("tenant-value");
    expect(r.out).not.toContain("MIRAVIZ_GRAFANA_ENVNAME");
    expect(r.out).not.toContain(SECRET);
    const h = await exec(["sources", "list"]);
    expect(h.out).toContain("headers=X-Grafana-Token,X-Scope-OrgID");
    expect(h.out).not.toContain("MIRAVIZ_GRAFANA_ENVNAME");
  });

  it("A2-Q06: a FIFO in place of the sources file is refused at once (no blocking open)", () => {
    const r = spawnSync("mkfifo", [join(cwd, "miraviz.sources.json")]);
    if (r.status !== 0) return; // no mkfifo here
    const l = loadSourcesConfig(cwd, { required: true });
    expect(l.config).toBeNull();
    expect(l.diagnostics[0]?.message).toContain("is not a regular file");
  });
});
