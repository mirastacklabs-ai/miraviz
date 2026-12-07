// C3b review Q02: `.env.local` is opened O_NOFOLLOW, so a symlink swapped in after the realpath check (simulated here by
// a realpath that does not resolve the last component) is refused instead of followed outside cwd.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMiravizError } from "@miraviz/core";

vi.mock("node:fs", async (orig) => {
  const fs = await orig<typeof import("node:fs")>();
  return {
    ...fs,
    // The race: at realpath time `.env.local` was a regular file; by open time it is a symlink.
    realpathSync: (p: string) =>
      String(p).endsWith(".env.local") ? String(p) : fs.realpathSync(p),
  };
});
const { loadEnv } = await import("../src/env.js");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("C3b review Q02: .env.local swapped for a symlink after realpath", () => {
  it.skipIf(process.platform === "win32")("is not followed outside cwd", () => {
    const outside = mkdtempSync(join(tmpdir(), "miraviz-c3b-out-"));
    const cwd = mkdtempSync(join(tmpdir(), "miraviz-c3b-cwd-"));
    dirs.push(outside, cwd);
    writeFileSync(join(outside, "secrets"), "STOLEN=outside-value\n");
    symlinkSync(join(outside, "secrets"), join(cwd, ".env.local"));
    let env: Record<string, string> | undefined;
    let err: unknown;
    try {
      env = loadEnv(cwd);
    } catch (e) {
      err = e;
    }
    expect(env?.["STOLEN"]).toBeUndefined();
    expect(isMiravizError(err), String(err)).toBe(true);
  });
});
