// C3b: U1 (secret env allowlist, no credentials over plain http), U2 (.env.local symlink/FIFO checks),
// U3 (headersEnv) and A2-Q05 (limit maxima) at resolve time.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isFetchError,
  isMiravizError,
  type FetchError,
  type MiravizError,
  type SourceDef,
} from "@miraviz/core";
import { loadEnv, resolveSource } from "../src/index.js";
import { sourceInternals } from "../src/source.js";
import { fetchError } from "../src/errors.js";

const dirs: string[] = [];
const touched: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const k of touched.splice(0)) delete process.env[k];
});
const tmp = (envLocal?: string): string => {
  const d = mkdtempSync(join(tmpdir(), "miraviz-c3b-"));
  dirs.push(d);
  if (envLocal !== undefined) writeFileSync(join(d, ".env.local"), envLocal);
  return d;
};
const setProc = (k: string, v: string): void => {
  process.env[k] = v;
  touched.push(k);
};
function thrown(f: () => unknown): unknown {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("expected a throw");
}
const configError = (f: () => unknown): MiravizError => {
  const e = thrown(f);
  expect(isMiravizError(e), String(e)).toBe(true);
  const m = e as MiravizError;
  expect(m.diagnostics[0]?.code).toBe("E_SOURCES_CONFIG");
  expect(m.diagnostics[0]?.file).toBe("miraviz.sources.json");
  return m;
};
const fetchErr = (f: () => unknown): FetchError => {
  const e = thrown(f);
  expect(isFetchError(e), String(e)).toBe(true);
  return e as FetchError;
};

const HTTPS = "https://backend.test";
const bearer = (tokenEnv: string, url = HTTPS): SourceDef => ({
  type: "loki",
  url,
  auth: { type: "bearer", tokenEnv },
});

describe("U1 loadEnv: secret env allowlist", () => {
  it("a process env var without the MIRAVIZ_ prefix is not visible", () => {
    setProc("C3B_GITHUB_TOKEN", "ghp_real_secret");
    expect(loadEnv(tmp())["C3B_GITHUB_TOKEN"]).toBeUndefined();
  });

  it("MIRAVIZ_ process env vars are visible, and win over .env.local", () => {
    setProc("MIRAVIZ_C3B_A", "proc");
    expect(loadEnv(tmp("MIRAVIZ_C3B_A=file\n"))["MIRAVIZ_C3B_A"]).toBe("proc");
  });

  it("any name defined in .env.local is visible, with the file's value", () => {
    setProc("C3B_PLAIN", "proc-value-never-read");
    const env = loadEnv(tmp("C3B_PLAIN=file\nOTHER_TOKEN=x\n"));
    expect(env["C3B_PLAIN"]).toBe("file");
    expect(env["OTHER_TOKEN"]).toBe("x");
  });

  it("PATH, HOME and friends are never in the env", () => {
    const env = loadEnv(tmp());
    for (const k of Object.keys(env)) expect(k.startsWith("MIRAVIZ_"), k).toBe(true);
  });
});

describe("U1 resolveSource: the rule names the variable", () => {
  it("a name outside the allowlist is E_SOURCES_CONFIG naming it and the rule", () => {
    setProc("C3B_GITHUB_TOKEN", "ghp_real_secret");
    const env = loadEnv(tmp());
    const e = configError(() => resolveSource("s", bearer("C3B_GITHUB_TOKEN"), env));
    const d = e.diagnostics[0]!;
    expect(d.message).toContain("C3B_GITHUB_TOKEN");
    expect(d.message).toContain(".env.local");
    expect(d.message).toContain("MIRAVIZ_");
    expect(d.pointer).toBe("/sources/s/auth/tokenEnv");
    expect(JSON.stringify(e.diagnostics)).not.toContain("ghp_real_secret");
  });

  it("each auth field and headersEnv is checked", () => {
    const cases: Array<[SourceDef, string]> = [
      [
        {
          type: "loki",
          url: HTTPS,
          auth: { type: "basic", userEnv: "U", passwordEnv: "MIRAVIZ_P" },
        },
        "/sources/s/auth/userEnv",
      ],
      [
        { type: "elasticsearch", url: HTTPS, auth: { type: "apikey", keyEnv: "K" } },
        "/sources/s/auth/keyEnv",
      ],
      [{ type: "loki", url: HTTPS, headersEnv: { "X-T": "HDR" } }, "/sources/s/headersEnv/X-T"],
    ];
    for (const [def, pointer] of cases) {
      const e = configError(() => resolveSource("s", def, { MIRAVIZ_P: "p" }));
      expect(e.diagnostics[0]?.pointer).toBe(pointer);
    }
  });

  it("a missing MIRAVIZ_ name, or an empty value, stays F_AUTH 'is not set'", () => {
    expect(fetchErr(() => resolveSource("s", bearer("MIRAVIZ_NOPE"), {})).message).toBe(
      "env var MIRAVIZ_NOPE is not set",
    );
    const e = fetchErr(() => resolveSource("s", bearer("FROM_FILE"), { FROM_FILE: "" }));
    expect([e.code, e.message]).toEqual(["F_AUTH", "env var FROM_FILE is not set"]);
  });

  it("a .env.local name resolves", () => {
    const env = loadEnv(tmp("PROM_PROD_TOKEN=abc\n"));
    expect(() => resolveSource("s", bearer("PROM_PROD_TOKEN"), env)).not.toThrow();
  });
});

describe("U1 resolveSource: no credentials over plain http", () => {
  it.each(["http://backend.test", "http://10.0.0.1:9090", "http://127.0.0.2"])(
    "auth to %s is E_SOURCES_CONFIG",
    (url) => {
      const e = configError(() => resolveSource("s", bearer("MIRAVIZ_T", url), { MIRAVIZ_T: "t" }));
      expect(e.diagnostics[0]?.pointer).toBe("/sources/s/url");
    },
  );
  it("headersEnv over plain http is refused too", () => {
    configError(() =>
      resolveSource(
        "s",
        { type: "loki", url: "http://backend.test", headersEnv: { "X-T": "MIRAVIZ_T" } },
        { MIRAVIZ_T: "t" },
      ),
    );
  });
  it.each(["http://127.0.0.1:9", "http://[::1]:9", "http://localhost:9"])(
    "loopback %s is fine",
    (url) => {
      expect(() => resolveSource("s", bearer("MIRAVIZ_T", url), { MIRAVIZ_T: "t" })).not.toThrow();
    },
  );
  it("plain http without credentials is fine", () => {
    expect(() =>
      resolveSource("s", { type: "loki", url: "http://backend.test" }, {}),
    ).not.toThrow();
  });
});

describe("U3 headersEnv", () => {
  it("adds the secret header and scrubs its value from errors", () => {
    const s = resolveSource(
      "s",
      {
        type: "loki",
        url: HTTPS,
        headers: { "X-Scope-OrgID": "team-a" },
        headersEnv: { "X-Grafana-Token": "MIRAVIZ_GT" },
      },
      { MIRAVIZ_GT: "gt-secret-123" },
    );
    expect(sourceInternals(s).headers["x-grafana-token"]).toBe("gt-secret-123");
    expect(sourceInternals(s).headers["x-scope-orgid"]).toBe("team-a");
    expect(fetchError(s, "F_QUERY", "echo gt-secret-123").message).toBe("echo ***");
    expect(JSON.stringify(s)).not.toContain("gt-secret-123");
  });

  it("a missing value is F_AUTH; a value with control characters is F_AUTH naming only the var", () => {
    const def: SourceDef = { type: "loki", url: HTTPS, headersEnv: { "X-T": "MIRAVIZ_T" } };
    expect(fetchErr(() => resolveSource("s", def, {})).code).toBe("F_AUTH");
    const e = fetchErr(() => resolveSource("s", def, { MIRAVIZ_T: "a\r\nX-Evil: 1" }));
    expect(e.code).toBe("F_AUTH");
    expect(e.message).toContain("MIRAVIZ_T");
    expect(e.message).not.toContain("Evil");
  });

  it("denied names, and a name in both maps, are refused", () => {
    const maps: Array<Record<string, string>> = [
      { Authorization: "MIRAVIZ_T" },
      { "Accept-Encoding": "MIRAVIZ_T" },
    ];
    for (const headersEnv of maps) {
      expect(
        fetchErr(() =>
          resolveSource("s", { type: "loki", url: HTTPS, headersEnv }, { MIRAVIZ_T: "t" }),
        ).code,
      ).toBe("F_QUERY");
    }
    expect(
      fetchErr(() =>
        resolveSource(
          "s",
          { type: "loki", url: HTTPS, headers: { "X-T": "a" }, headersEnv: { "x-t": "MIRAVIZ_T" } },
          { MIRAVIZ_T: "t" },
        ),
      ).code,
    ).toBe("F_QUERY");
  });
});

describe("A2-Q04/Q05 at resolve time", () => {
  it("static header values must be printable ASCII", () => {
    expect(
      fetchErr(() =>
        resolveSource("s", { type: "loki", url: HTTPS, headers: { "X-A": "a\u007fb" } }, {}),
      ).code,
    ).toBe("F_QUERY");
  });
  it("limits above the maxima are E_SOURCES_CONFIG", () => {
    const e = configError(() =>
      resolveSource("s", { type: "loki", url: HTTPS, limits: { maxResponseBytes: 2 ** 31 } }, {}),
    );
    expect(e.diagnostics[0]?.pointer).toBe("/sources/s/limits/maxResponseBytes");
    configError(() =>
      resolveSource("s", { type: "loki", url: HTTPS, limits: { timeoutMs: 0 } }, {}),
    );
  });
});

describe("U2 .env.local symlink and special files", () => {
  it("a symlink to a file outside the working directory is refused", () => {
    const outside = tmp("MIRAVIZ_C3B_X=outside\n");
    const cwd = tmp();
    symlinkSync(join(outside, ".env.local"), join(cwd, ".env.local"));
    const e = thrown(() => loadEnv(cwd));
    expect(isMiravizError(e)).toBe(true);
    expect((e as MiravizError).diagnostics[0]?.code).toBe("E_PATH");
    expect((e as Error).message).toContain("outside the working directory");
  });

  it("a symlink to a file inside the working directory is followed", () => {
    const cwd = tmp();
    writeFileSync(join(cwd, "env.real"), "MIRAVIZ_C3B_Y=inside\n");
    symlinkSync(join(cwd, "env.real"), join(cwd, ".env.local"));
    expect(loadEnv(cwd)["MIRAVIZ_C3B_Y"]).toBe("inside");
  });

  it("a FIFO is refused at once, without blocking", () => {
    const cwd = tmp();
    const r = spawnSync("mkfifo", [join(cwd, ".env.local")]);
    if (r.status !== 0) return; // no mkfifo on this platform
    expect(() => loadEnv(cwd)).toThrow(/\.env\.local is not a regular file/);
  });
});

describe("C3b review Q04: bearer and apikey values must be valid header values", () => {
  it.each<[string, SourceDef]>([
    ["bearer", bearer("MIRAVIZ_TOK")],
    [
      "apikey",
      {
        type: "elasticsearch",
        url: HTTPS,
        auth: { type: "apikey", keyEnv: "MIRAVIZ_TOK" },
      } as SourceDef,
    ],
  ])("%s: CR/LF or non-ASCII is F_AUTH naming only the variable", (_n, def) => {
    for (const bad of ["tok\r\nX-Evil: 1", "tök-secret"]) {
      const e = fetchErr(() => resolveSource("s", def, { MIRAVIZ_TOK: bad }));
      expect(e.code).toBe("F_AUTH");
      expect(e.message).toContain("MIRAVIZ_TOK");
      expect(e.message).not.toContain("Evil");
      expect(e.message).not.toContain("tök");
    }
    expect(() => resolveSource("s", def, { MIRAVIZ_TOK: "ok-token_1.2~/+=" })).not.toThrow();
  });
});
