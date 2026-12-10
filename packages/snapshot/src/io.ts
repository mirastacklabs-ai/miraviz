// contracts §7: readSnapshot / writeSnapshot. Both resolve `path` against `cwd` and keep it under cwd (D-32).
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_FILE_BYTES, MiravizError, canonicalJson, isMiravizError } from "@miraviz/core";
import type { ReadSnapshotFn, WriteSnapshotFn } from "@miraviz/core";
import { canonicalJsonBytes } from "./size.js";
import { NEWER_VERSION_MESSAGE, parseSnapshotBytes } from "./validate.js";

const inside = (root: string, p: string): boolean => {
  const r = relative(root, p);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

/** cwd-relative POSIX path, as shown in messages (never an absolute host path). */
const shownPath = (cwd: string, abs: string): string =>
  relative(resolve(cwd), abs).split(sep).join("/");

const O_NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;
const O_NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

/** D-189 (d): the advice for a snapshot version error (E_PARSE at `/miravizSnapshot`), shared with the file adapter. */
export const SNAPSHOT_VERSION_SUGGESTION =
  "upgrade miraviz, or re-fetch the snapshot with this version";

/** The suggestion for a snapshot E_PARSE: upgrade only when the version is a newer integer; else check the export. */
export function snapshotSuggestion(d: { pointer: string; message: string }): string {
  return d.pointer === "/miravizSnapshot" && d.message.endsWith(`: ${NEWER_VERSION_MESSAGE}`)
    ? SNAPSHOT_VERSION_SUGGESTION
    : "check the export; re-export from the source";
}

/** Adds the file and format to a bare E_PARSE (the §8 template for E_PARSE). */
export function withFile(e: unknown, path: string): unknown {
  if (!isMiravizError(e)) return e;
  const d = e.diagnostics[0];
  if (e.diagnostics.length !== 1 || d === undefined || d.code !== "E_PARSE") return e;
  return new MiravizError("E_PARSE", `"${path}" is not valid miraviz-snapshot: ${d.message}`, {
    suggestion: snapshotSuggestion(d),
    file: path,
    ...(d.pointer !== "" ? { pointer: d.pointer } : {}),
  });
}

function tooLarge(shown: string, size: number, atLeast = false): MiravizError {
  const is = atLeast ? "is over" : "is";
  return new MiravizError(
    "E_FILE_TOO_LARGE",
    `"${shown}" ${is} ${(size / 1048576).toFixed(1)} MiB; the limit is ${MAX_FILE_BYTES / 1048576} MiB`,
    { suggestion: "export a shorter range or aggregate before exporting", file: shown },
  );
}

function outside(shown: string): MiravizError {
  return new MiravizError("E_PATH", `path "${shown}" is outside the working directory`, {
    suggestion: "remove the symlink or move the target under the working directory",
    file: shown,
  });
}

/** realpath(cwd), or cwd itself when it cannot be resolved. */
async function rootReal(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch {
    return resolve(cwd);
  }
}

function checkPath(path: string): void {
  if (path.includes("\0")) {
    throw new MiravizError("E_PATH", "path contains a NUL byte", { suggestion: "check the path" });
  }
}

export const readSnapshot: ReadSnapshotFn = async (path, cwd) => {
  checkPath(path);
  const abs = resolve(cwd, path);
  const shown = shownPath(cwd, abs);
  const root = await rootReal(cwd);
  if (!inside(resolve(cwd), abs) && !inside(root, abs)) throw outside(shown);
  const notFound = (): MiravizError =>
    new MiravizError("E_FILE_NOT_FOUND", `file "${shown}" not found`, { file: shown });
  let real: string;
  try {
    real = await realpath(abs);
  } catch (e) {
    if (codeOf(e) === "ELOOP") throw outside(shown);
    throw notFound();
  }
  if (!inside(root, real)) throw outside(shown);
  let bytes: Uint8Array;
  try {
    // O_NONBLOCK: opening a FIFO must not hang; only regular files are read.
    const fh = await open(real, constants.O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
      const st = await fh.stat();
      if (!st.isFile()) throw notFound();
      if (st.size > MAX_FILE_BYTES) throw tooLarge(shown, st.size);
      bytes = await readBounded(fh, st.size, shown);
    } finally {
      await fh.close().catch(() => undefined);
    }
  } catch (e) {
    if (isMiravizError(e)) throw e;
    if (codeOf(e) === "ELOOP") throw outside(shown);
    throw notFound();
  }
  try {
    return parseSnapshotBytes(bytes);
  } catch (e) {
    throw withFile(e, shown);
  }
};

/** C3b review Q03: reads the descriptor to EOF into one buffer, never past MAX_FILE_BYTES + 1 bytes (a file that grew
 *  after its fstat is refused, not read whole). Starts at the fstat size + 1 and grows only if the file did. */
async function readBounded(
  fh: { read(b: Buffer, o: number, l: number, p: null): Promise<{ bytesRead: number }> },
  size: number,
  shown: string,
): Promise<Uint8Array> {
  const cap = MAX_FILE_BYTES + 1;
  let buf = Buffer.alloc(Math.min(size + 1, cap));
  let n = 0;
  for (;;) {
    if (n === buf.length) {
      if (n >= cap) break;
      const next = Buffer.alloc(Math.min(cap, Math.max(buf.length * 2, 65536)));
      buf.copy(next, 0, 0, n);
      buf = next;
    }
    const { bytesRead } = await fh.read(buf, n, buf.length - n, null);
    if (bytesRead === 0) break;
    n += bytesRead;
  }
  if (n > MAX_FILE_BYTES) throw tooLarge(shown, n, true);
  return buf.subarray(0, n);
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

const FS_PATH_CODES = new Set([
  "ENOSPC",
  "EACCES",
  "EPERM",
  "EISDIR",
  "ENOTDIR",
  "EROFS",
  "EEXIST",
  "ELOOP",
  "ENAMETOOLONG",
  "EDQUOT",
]);

/** A filesystem failure on the target becomes E_PATH with the relative path and the errno name only. */
function mapFs(e: unknown, shown: string): unknown {
  if (isMiravizError(e)) return e;
  const c = codeOf(e);
  if (c !== undefined && FS_PATH_CODES.has(c)) {
    return new MiravizError("E_PATH", `cannot write "${shown}": ${c}`, {
      suggestion:
        "check permissions, free disk space and that the path is not a file or directory clash",
      file: shown,
    });
  }
  return e;
}

let counter = 0;

export const writeSnapshot: WriteSnapshotFn = async (path, s, cwd) => {
  checkPath(path);
  const abs = resolve(cwd, path);
  const shown = shownPath(cwd, abs);
  const root = await rootReal(cwd);
  if (!inside(resolve(cwd), abs) && !inside(root, abs)) throw outside(shown);
  // D-131: the serialized size is counted first, without building any string, and the walk stops once it passes
  // MAX_FILE_BYTES; a profile within the frame budget can still serialize to GBs (shared stacks repeat their names).
  let json: string;
  try {
    const size = canonicalJsonBytes(s, MAX_FILE_BYTES);
    if (size > MAX_FILE_BYTES) throw tooLarge(shown, MAX_FILE_BYTES, true);
    json = canonicalJson(s);
  } catch (e) {
    if (isMiravizError(e)) throw e;
    throw new MiravizError("E_INTERNAL", "snapshot holds a value that cannot be serialized");
  }
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > MAX_FILE_BYTES) throw tooLarge(shown, bytes.byteLength);

  const dir = dirname(abs);
  if (!inside(root, await realAncestor(dir, shown))) throw outside(shown);
  try {
    await mkdir(dir, { recursive: true });
  } catch (e) {
    throw mapFs(e, shown);
  }
  // Checked again after mkdir: a symlink planted in between must not redirect the write.
  if (!inside(root, await realpath(dir))) throw outside(shown);

  const tmp = join(dir, `.${basename(abs)}.${process.pid}.${counter++}.tmp`);
  try {
    // 0600 (D-34): snapshots may hold sensitive log data.
    const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      await fh.writeFile(bytes);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, abs);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw mapFs(e, shown);
  }
};
