import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv, resolveSource } from "../src/index.js";
import { parseEnvFile } from "../src/env.js";

describe("parseEnvFile", () => {
  it("handles comments, blanks, quotes, no expansion, last wins", () => {
    const env = parseEnvFile(
      [
        "# comment",
        "",
        "A=plain",
        "B='single quoted'",
        'C="double quoted"',
        "D=has=equals",
        "E=$A and ${A}",
        "F=\"mismatched'",
        "  G  =  spaced  ",
        "A=second",
        "H=",
        "bad line",
        "1X=no",
        "I=a # not a comment",
        "",
      ].join("\r\n"),
    );
    expect({ ...env }).toEqual({
      A: "second",
      B: "single quoted",
      C: "double quoted",
      D: "has=equals",
      E: "$A and ${A}",
      F: "\"mismatched'",
      G: "spaced",
      H: "",
      I: "a # not a comment",
    });
  });
  it("is safe for __proto__", () => {
    const env = parseEnvFile("__proto__=x\nA=1");
    expect(Object.getPrototypeOf(env)).toBeNull();
  });
});

describe("loadEnv", () => {
  const dirs: string[] = [];
  const touched: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    for (const k of touched.splice(0)) delete process.env[k];
  });
  const tmp = (envLocal?: string): string => {
    const d = mkdtempSync(join(tmpdir(), "miraviz-env-"));
    dirs.push(d);
    if (envLocal !== undefined) writeFileSync(join(d, ".env.local"), envLocal);
    return d;
  };
  const setProc = (k: string, v: string): void => {
    process.env[k] = v;
    touched.push(k);
  };

  it("reads .env.local", () => {
    expect(loadEnv(tmp("MIRAVIZ_T1=file\n"))["MIRAVIZ_T1"]).toBe("file");
  });
  it("process.env wins over .env.local", () => {
    setProc("MIRAVIZ_T2", "proc");
    expect(loadEnv(tmp("MIRAVIZ_T2=file\n"))["MIRAVIZ_T2"]).toBe("proc");
  });
  it("process.env alone works and a missing file is fine", () => {
    setProc("MIRAVIZ_T3", "proc");
    expect(loadEnv(tmp())["MIRAVIZ_T3"]).toBe("proc");
  });
  it("an empty process.env value still wins, so the source fails with F_AUTH env var X is not set", () => {
    setProc("MIRAVIZ_T4", "");
    const env = loadEnv(tmp("MIRAVIZ_T4=secret\n"));
    expect(env["MIRAVIZ_T4"]).toBe("");
    expect(() =>
      resolveSource(
        "s",
        {
          type: "loki",
          url: "https://backend.test:9000",
          auth: { type: "bearer", tokenEnv: "MIRAVIZ_T4" },
        },
        env,
      ),
    ).toThrow("env var MIRAVIZ_T4 is not set");
  });
  it("a directory, an oversized file or an unreadable file is a clear error naming the file", () => {
    const dir = tmp();
    mkdirSync(join(dir, ".env.local"));
    expect(() => loadEnv(dir)).toThrow(/\.env\.local is not a regular file/);
    const big = tmp("X=" + "a".repeat(256 * 1024 + 1));
    expect(() => loadEnv(big)).toThrow(/\.env\.local.*limit/);
    const locked = tmp("SECRET_VALUE_XYZ=1\n");
    chmodSync(join(locked, ".env.local"), 0o000);
    if (process.getuid?.() !== 0) {
      let msg = "";
      try {
        loadEnv(locked);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toContain(".env.local");
      expect(msg).toContain("EACCES");
      expect(msg).not.toContain("SECRET_VALUE_XYZ");
    }
  });
  it("does not look in parent directories", () => {
    const parent = tmp("MIRAVIZ_T5=file\n");
    expect(loadEnv(join(parent, "sub"))["MIRAVIZ_T5"]).toBeUndefined();
  });
});
