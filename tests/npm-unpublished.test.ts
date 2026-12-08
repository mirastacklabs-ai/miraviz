// C5 review Q01 (D-164, D-166): the release guard `scripts/npm-unpublished.sh` refuses a version that is already on npm, treats
// E404 as "not published" and fails on any other registry error. `npm` is a stub on PATH; nothing contacts the registry.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/npm-unpublished.sh");
// D-166: the published package is scoped.
const PKG = "@mirastacklabs/miraviz";
const bin = mkdtempSync(join(tmpdir(), "miraviz-npm-stub-"));
afterAll(() => rmSync(bin, { recursive: true, force: true }));

// The stub prints NPM_STUB_OUT to stdout and NPM_STUB_ERR to stderr, then exits NPM_STUB_STATUS; it records its argv.
writeFileSync(
  join(bin, "npm"),
  [
    "#!/bin/sh",
    'printf "%s\\n" "$*" >"$NPM_STUB_ARGS"',
    '[ -n "${NPM_STUB_OUT:-}" ] && printf "%s\\n" "$NPM_STUB_OUT"',
    '[ -n "${NPM_STUB_ERR:-}" ] && printf "%s\\n" "$NPM_STUB_ERR" >&2',
    'exit "${NPM_STUB_STATUS:-0}"',
    "",
  ].join("\n"),
);
chmodSync(join(bin, "npm"), 0o755);

function guard(stub: { out?: string; err?: string; status?: number }, ...args: string[]) {
  const argsFile = join(bin, "args");
  const r = spawnSync("sh", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      NPM_STUB_ARGS: argsFile,
      NPM_STUB_OUT: stub.out ?? "",
      NPM_STUB_ERR: stub.err ?? "",
      NPM_STUB_STATUS: String(stub.status ?? 0),
    },
  });
  return { ...r, out: `${r.stdout}${r.stderr}` };
}

describe("npm-unpublished guard", () => {
  it("passes when the package exists but this version does not (npm view: exit 0, empty output)", () => {
    const r = guard({ out: "" }, PKG, "0.2.0");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("@mirastacklabs/miraviz@0.2.0 is not on npm");
  });

  it("fails when the version is already published (non-empty output)", () => {
    const r = guard({ out: "0.1.0" }, PKG, "0.1.0");
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAIL @mirastacklabs/miraviz@0.1.0 is already published");
  });

  it("passes when the package does not exist (E404)", () => {
    const r = guard(
      {
        status: 1,
        err: "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@mirastacklabs%2fmiraviz - Not found",
      },
      PKG,
      "0.1.0",
    );
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("@mirastacklabs/miraviz@0.1.0 is not on npm");
  });

  it("fails on any other error and prints it (a network error is not 'not published')", () => {
    const r = guard(
      {
        status: 1,
        err: "npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/@mirastacklabs%2fmiraviz failed",
      },
      PKG,
      "0.1.0",
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAIL npm view @mirastacklabs/miraviz@0.1.0 failed");
    expect(r.out).toContain("ENOTFOUND");
  });

  it("asks npm for exactly that version and rejects bad arguments", () => {
    guard({ out: "" }, PKG, "0.2.0");
    expect(readFileSync(join(bin, "args"), "utf8").trim()).toBe(
      "view @mirastacklabs/miraviz@0.2.0 version",
    );
    expect(guard({}).status).toBe(2);
    expect(guard({}, PKG).status).toBe(2);
  });
});
