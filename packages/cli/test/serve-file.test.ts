// X1: `miraviz serve <file.html>` (contracts §9). The browser is never launched: the opener is injected.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/index.js";
import { openBrowser, openerArgv } from "../src/serve-cmd.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "miraviz-x1-serve-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

async function exec(argv: string[], platform = "linux") {
  let out = "";
  let err = "";
  const opened: string[] = [];
  const code = await run(
    argv,
    { out: (s) => (out += s), err: (s) => (err += s) },
    { cwd, platform, openUrl: (t) => opened.push(t) },
  );
  return { code, out, err, opened };
}
const put = (rel: string, text = "<html></html>"): string => {
  mkdirSync(join(cwd, rel, ".."), { recursive: true });
  writeFileSync(join(cwd, rel), text);
  return join(cwd, rel);
};
const errCode = (out: string): string => JSON.parse(out).diagnostics[0].code;

describe("serve <file.html>", () => {
  it("opens the absolute path and reports the relative file", async () => {
    const abs = put("out/report.html");
    const r = await exec(["serve", "out/report.html", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ ok: true, file: "out/report.html" });
    expect(r.opened).toEqual([abs]);
    expect(r.opened[0]?.startsWith("/")).toBe(true);
  });
  it("a relative path that looks like a flag is opened as an absolute path", async () => {
    const abs = put("-rf.html");
    const r = await exec(["serve", "./-rf.html"]);
    expect(r.code).toBe(0);
    expect(r.opened).toEqual([abs]);
    expect(r.out).toBe("opened -rf.html\n");
  });
  it("on Windows the target is a file:// URL", async () => {
    put("a.HTML");
    const r = await exec(["serve", "a.HTML"], "win32");
    expect(r.opened[0]).toMatch(/^file:\/\/\//);
  });
  it("a path with spaces and shell characters is passed through verbatim", async () => {
    const abs = put("a b;$(x).html");
    expect((await exec(["serve", "a b;$(x).html"])).opened).toEqual([abs]);
  });

  it("missing file: E_FILE_NOT_FOUND", async () => {
    const r = await exec(["serve", "nope.html", "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_FILE_NOT_FOUND");
    expect(r.opened).toEqual([]);
  });
  it("a directory is E_FILE_NOT_FOUND", async () => {
    mkdirSync(join(cwd, "d.html"));
    const r = await exec(["serve", "d.html", "--json"]);
    expect(errCode(r.out)).toBe("E_FILE_NOT_FOUND");
    expect(r.opened).toEqual([]);
  });
  it("not .html is E_USAGE", async () => {
    put("spec.miraviz.json", "{}");
    const r = await exec(["serve", "spec.miraviz.json", "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_USAGE");
    expect(r.opened).toEqual([]);
  });
  it("outside cwd is E_PATH", async () => {
    const r = await exec(["serve", "../x.html", "--json"]);
    expect(r.code).toBe(2);
    expect(errCode(r.out)).toBe("E_PATH");
    expect((await exec(["serve", "/etc/hosts.html", "--json"])).opened).toEqual([]);
  });
  it("a symlink that points outside cwd is E_PATH", async () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-x1-out-"));
    try {
      writeFileSync(join(outside, "o.html"), "x");
      symlinkSync(join(outside, "o.html"), join(cwd, "link.html"));
      const r = await exec(["serve", "link.html", "--json"]);
      expect(errCode(r.out)).toBe("E_PATH");
      expect(r.opened).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("x.html symlinked to a non-.html file is E_USAGE", async () => {
    put("real.txt", "x");
    symlinkSync(join(cwd, "real.txt"), join(cwd, "x.html"));
    const r = await exec(["serve", "x.html", "--json"]);
    expect(errCode(r.out)).toBe("E_USAGE");
    expect(r.opened).toEqual([]);
  });
  it("a symlinked directory inside cwd that leaves cwd is E_PATH", async () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-x1-out-"));
    try {
      writeFileSync(join(outside, "o.html"), "x");
      symlinkSync(outside, join(cwd, "dir"));
      const r = await exec(["serve", "dir/o.html", "--json"]);
      expect(errCode(r.out)).toBe("E_PATH");
      expect(r.opened).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it("a NUL byte is E_PATH", async () => {
    const r = await exec(["serve", "a\0.html", "--json"]);
    expect(errCode(r.out)).toBe("E_PATH");
  });
  it("--port / --no-open without --live are E_USAGE; missing path is E_USAGE", async () => {
    put("a.html");
    expect(errCode((await exec(["serve", "a.html", "--no-open", "--json"])).out)).toBe("E_USAGE");
    expect(errCode((await exec(["serve", "--json"])).out)).toBe("E_USAGE");
  });
});

describe("opener", () => {
  it("builds an argv array per platform", () => {
    expect(openerArgv("darwin", "/a/b.html")).toEqual(["/usr/bin/open", ["/a/b.html"]]);
    expect(openerArgv("linux", "/a/b.html")).toEqual(["xdg-open", ["/a/b.html"]]);
    expect(openerArgv("win32", "file:///C:/b.html")).toEqual([
      expect.stringMatching(/System32.rundll32\.exe$/),
      ["url.dll,FileProtocolHandler", "file:///C:/b.html"],
    ]);
  });
  it("spawns with no shell, detached and with ignored stdio", () => {
    const calls: unknown[][] = [];
    openBrowser("/a/b c.html", "darwin", (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      return { on: () => undefined, unref: () => undefined };
    });
    expect(calls).toEqual([
      ["/usr/bin/open", ["/a/b c.html"], { stdio: "ignore", detached: true, shell: false }],
    ]);
  });
  it("a spawn that throws is ignored", () => {
    expect(() =>
      openBrowser("/a.html", "linux", () => {
        throw new Error("ENOENT");
      }),
    ).not.toThrow();
  });
});
