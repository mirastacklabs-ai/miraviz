import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv, parseEnvFile } from "../src/index.js";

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
  it("an empty process.env value does not shadow the file", () => {
    setProc("MIRAVIZ_T4", "");
    expect(loadEnv(tmp("MIRAVIZ_T4=file\n"))["MIRAVIZ_T4"]).toBe("file");
  });
  it("does not look in parent directories", () => {
    const parent = tmp("MIRAVIZ_T5=file\n");
    expect(loadEnv(join(parent, "sub"))["MIRAVIZ_T5"]).toBeUndefined();
  });
});
