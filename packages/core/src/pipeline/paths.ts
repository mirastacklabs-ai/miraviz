// contracts §5.10 "Paths": spec and data paths resolve under cwd (E_PATH); write targets are checked after
// `realpath` of their nearest existing ancestor.
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { MiravizError } from "../errors.js";

const O_NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;
const O_NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

export function inside(root: string, p: string): boolean {
  const r = relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/** Path relative to cwd with POSIX separators, as shown in messages and stored in snapshots. */
export function relPosix(cwd: string, abs: string): string {
  return relative(resolve(cwd), abs).split(sep).join("/");
}

function outside(shown: string, cwd: string): MiravizError {
  return new MiravizError("E_PATH", `path "${shown}" is outside the working directory`, {
    suggestion: `move the file under ${cwd} or use --out for outputs`,
  });
}

async function rootReal(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch {
    return resolve(cwd);
  }
}

/** A write target (a directory or file that may not exist yet). One whose nearest existing ancestor resolves
 *  outside cwd (e.g. a `.miraviz` symlink, also a dangling one) → E_PATH. */
export async function checkWriteTarget(cwd: string, target: string): Promise<void> {
  const shown = relPosix(cwd, resolve(cwd, target));
  const root = await rootReal(cwd);
  let p = resolve(cwd, target);
  if (!inside(resolve(cwd), p) && !inside(root, p)) throw outside(shown, cwd);
  for (;;) {
    let exists = true;
    try {
      await lstat(p);
    } catch {
      exists = false;
    }
    if (exists) {
      let real: string;
      try {
        real = await realpath(p);
      } catch {
        throw outside(shown, cwd);
      }
      if (!inside(root, real)) throw outside(shown, cwd);
      return;
    }
    const parent = dirname(p);
    if (parent === p) throw outside(shown, cwd);
    p = parent;
  }
}

/** Reads an existing file under cwd (realpath-checked), at most `maxBytes` + 8 bytes. */
export async function readUnderCwd(
  cwd: string,
  rawPath: string,
  maxBytes: number,
): Promise<{ text: string; rel: string }> {
  if (rawPath.includes("\0")) {
    throw new MiravizError("E_PATH", "path contains a NUL byte", { suggestion: "check the path" });
  }
  const abs = resolve(cwd, rawPath);
  const rel = relPosix(cwd, abs);
  const root = await rootReal(cwd);
  if (!inside(resolve(cwd), abs) && !inside(root, abs)) throw outside(rel, cwd);
  const notFound = (): MiravizError =>
    new MiravizError("E_FILE_NOT_FOUND", `file "${rel}" not found`, { file: rel });
  let real: string;
  try {
    real = await realpath(abs);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "ELOOP") throw outside(rel, cwd);
    throw notFound();
  }
  if (!inside(root, real)) throw outside(rel, cwd);
  let text: string;
  try {
    const fh = await open(real, constants.O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw notFound();
      const buf = Buffer.alloc(Math.min(st.size, maxBytes + 8));
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (bytesRead === 0) break;
        n += bytesRead;
      }
      text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(buf.subarray(0, n));
    } finally {
      await fh.close().catch(() => undefined);
    }
  } catch (e) {
    if (e instanceof MiravizError) throw e;
    throw notFound();
  }
  return { text, rel };
}
