// contracts §7: readSnapshot / writeSnapshot.
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_FILE_BYTES, MiravizError, canonicalJson, isMiravizError } from "@miraviz/core";
import type { ReadSnapshotFn, SnapshotFile, WriteSnapshotFn } from "@miraviz/core";
import { parseSnapshotBytes } from "./validate.js";

const inside = (root: string, p: string): boolean => {
  const r = relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

/** Adds the file and format to a bare E_PARSE (the §8 template for E_PARSE). */
export function withFile(e: unknown, path: string): unknown {
  if (!isMiravizError(e)) return e;
  const d = e.diagnostics[0];
  if (e.diagnostics.length !== 1 || d === undefined || d.code !== "E_PARSE") return e;
  return new MiravizError("E_PARSE", `"${path}" is not valid miraviz-snapshot: ${d.message}`, {
    suggestion: "check the export; re-export from the source",
    file: path,
    ...(d.pointer !== "" ? { pointer: d.pointer } : {}),
  });
}

export const readSnapshot: ReadSnapshotFn = async (path) => {
  const notFound = (): MiravizError =>
    new MiravizError("E_FILE_NOT_FOUND", `file "${path}" not found`, { file: path });
  let bytes: Uint8Array;
  try {
    const fh = await open(
      path,
      constants.O_RDONLY | ((constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0),
    );
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw notFound();
      if (st.size > MAX_FILE_BYTES) throw tooLarge(path, st.size);
      const buf = await fh.readFile();
      if (buf.byteLength > MAX_FILE_BYTES) throw tooLarge(path, buf.byteLength);
      bytes = buf;
    } finally {
      await fh.close().catch(() => undefined);
    }
  } catch (e) {
    if (isMiravizError(e)) throw e;
    throw notFound();
  }
  try {
    return parseSnapshotBytes(bytes);
  } catch (e) {
    throw withFile(e, path);
  }
};

function tooLarge(path: string, size: number): MiravizError {
  return new MiravizError(
    "E_FILE_TOO_LARGE",
    `"${path}" is ${(size / 1048576).toFixed(1)} MiB; the limit is 500 MiB`,
    { suggestion: "export a shorter range or aggregate before exporting", file: path },
  );
}

function outside(path: string): MiravizError {
  return new MiravizError("E_PATH", `path "${path}" is outside the working directory`, {
    suggestion: "remove the symlink or move the target under the working directory",
    file: path,
  });
}

/** The working directory is the parent of the first `.miraviz/snapshots` pair in the absolute path. */
function snapshotRoot(abs: string): string | null {
  const segs = abs.split(sep);
  for (let i = 0; i + 1 < segs.length; i++) {
    if (segs[i] === ".miraviz" && segs[i + 1] === "snapshots") {
      return segs.slice(0, i).join(sep) || sep;
    }
  }
  return null;
}

/** realpath of the nearest existing ancestor (a dangling symlink counts as outside). */
async function realAncestor(dir: string, shown: string): Promise<string> {
  let p = dir;
  for (;;) {
    try {
      await lstat(p);
      try {
        return await realpath(p);
      } catch {
        throw outside(shown);
      }
    } catch (e) {
      if (isMiravizError(e)) throw e;
      const parent = dirname(p);
      if (parent === p) throw outside(shown);
      p = parent;
    }
  }
}

let counter = 0;

export const writeSnapshot: WriteSnapshotFn = async (path: string, s: SnapshotFile) => {
  const abs = resolve(path);
  const rootDir = snapshotRoot(abs);
  if (rootDir === null) throw outside(path);
  let json: string;
  try {
    json = canonicalJson(s);
  } catch {
    throw new MiravizError("E_INTERNAL", "snapshot holds a value that cannot be serialized");
  }
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > MAX_FILE_BYTES) throw tooLarge(path, bytes.byteLength);

  const rootReal = await realpath(rootDir).catch(() => {
    throw outside(path);
  });
  const dir = dirname(abs);
  if (!inside(rootReal, await realAncestor(dir, path))) throw outside(path);
  await mkdir(dir, { recursive: true });
  // Checked again after mkdir: a symlink planted in between must not redirect the write.
  if (!inside(rootReal, await realpath(dir))) throw outside(path);

  const tmp = join(dir, `.${basename(abs)}.${process.pid}.${counter++}.tmp`);
  try {
    const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    try {
      await fh.writeFile(bytes);
    } finally {
      await fh.close();
    }
    await rename(tmp, abs);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
};
