import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { MiravizError, isMiravizError } from "@miraviz/core";
import type {
  Dataset,
  Diagnostic,
  FormatId,
  MetricType,
  ParseFileFn,
  ParseStreamFn,
} from "@miraviz/core";
import { parseSnapshotStream } from "./formats/miraviz-snapshot.js";
import { SNAPSHOT_VERSION_SUGGESTION, deserializeDataset } from "@miraviz/snapshot";
import { detectFormat } from "./detect.js";
import { ADAPTERS } from "./registry.js";
import { countBytes, formatBytes } from "./util/bytes.js";

const HEAD_BYTES = 65536;
const READ_CHUNK = 256 * 1024;

function supportedFormats(): string {
  return ADAPTERS.map((a) => a.format).join(", ");
}

export const parseStream: ParseStreamFn = async (format, input, opts) => {
  const adapter = ADAPTERS.find((a) => a.format === format);
  if (adapter === undefined) {
    throw new MiravizError("E_FORMAT_UNKNOWN", `format "${format}" is not supported`, {
      suggestion: `supported: ${supportedFormats()}`,
    });
  }
  return adapter.parse(countBytes(input, opts.maxBytes), opts);
};

/** The file from byte 0 as chunks, by positional reads on one open handle, one read always in flight while the
 *  consumer works on the previous chunk. Unlike `fh.createReadStream`, stopping early (return/destroy) never closes the
 *  handle, so several streams over the file may come and go (D-185). */
async function* readFrom(fh: FileHandle): AsyncGenerator<Uint8Array> {
  const next = (at: number): Promise<{ buf: Buffer; n: number }> => {
    const buf = Buffer.allocUnsafe(READ_CHUNK);
    return fh.read(buf, 0, READ_CHUNK, at).then(({ bytesRead }) => ({ buf, n: bytesRead }));
  };
  let pos = 0;
  let pending = next(pos);
  try {
    for (;;) {
      const { buf, n } = await pending;
      if (n === 0) return;
      pos += n;
      pending = next(pos);
      yield buf.subarray(0, n);
    }
  } finally {
    // Stopped early or failed: the read still in flight must not surface as an unhandled rejection.
    await pending.catch(() => undefined);
  }
}

const isUp = (rel: string): boolean =>
  rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);

const inside = (root: string, p: string): boolean => !isUp(relative(root, p));

/** The path as shown in messages: relative to cwd, POSIX separators, never absolute. */
function display(cwd: string, abs: string): string {
  const rel = relative(resolve(cwd), abs);
  if (rel === "") return ".";
  return rel.split(sep).join("/");
}

function outside(path: string, cwd: string): MiravizError {
  return new MiravizError("E_PATH", `path "${path}" is outside the working directory`, {
    suggestion: `move the file under ${cwd} or use --out for outputs`,
    file: path,
  });
}

function notFound(path: string, unreadable: boolean | string = false): MiravizError {
  const why = unreadable === true ? "unreadable" : unreadable === false ? "" : unreadable;
  return new MiravizError(
    "E_FILE_NOT_FOUND",
    why !== "" ? `file "${path}" not found (${why})` : `file "${path}" not found`,
    { file: path },
  );
}

/** Node fs errors → contract errors; anything else is returned as is. */
function mapFsError(e: unknown, path: string, cwd: string): unknown {
  if (isMiravizError(e)) return e;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return e;
  if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return notFound(path);
  if (code === "ELOOP") return outside(path, cwd);
  return notFound(path, true); // EACCES, EPERM, EMFILE, EIO, ...
}

/** `metricType` on a snapshot `file` entry (D-135): fills an unknown type, may not contradict a recorded one. */
function applyTypeOverride(dataset: Dataset, override: MetricType | undefined): Dataset {
  if (override === undefined || dataset.kind !== "metric") return dataset;
  const recorded = dataset.meta.type;
  if (recorded === override) return dataset;
  if (recorded !== "unknown") {
    throw new MiravizError(
      "E_SCHEMA",
      `"metricType" is "${override}" but the snapshot records the type "${recorded}"`,
      {
        pointer: "/metricType",
        suggestion: `remove "metricType", or use "${recorded}"; a snapshot's recorded type cannot be overridden`,
      },
    );
  }
  return { ...dataset, meta: { ...dataset.meta, type: override } };
}

const NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
// C3 D-Q04: a FIFO (or other special file) must not block open(); it is rejected by the isFile() check below.
const NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;

/** Path rules (E_PATH, E_FILE_NOT_FOUND), size check by stat (E_FILE_TOO_LARGE), detect, parse. */
export const parseFile: ParseFileFn = async (rawPath, opts) => {
  if (rawPath.includes("\0")) {
    throw new MiravizError("E_PATH", "path contains a NUL byte", { suggestion: "check the path" });
  }
  const abs = resolve(opts.cwd, rawPath);
  const path = display(opts.cwd, abs);
  let rootReal: string;
  try {
    rootReal = await realpath(opts.cwd);
  } catch {
    rootReal = resolve(opts.cwd);
  }
  if (!inside(resolve(opts.cwd), abs) && !inside(rootReal, abs)) throw outside(path, opts.cwd);

  let real: string;
  try {
    real = await realpath(abs);
  } catch (e) {
    throw mapFsError(e, path, opts.cwd);
  }
  if (!inside(rootReal, real)) throw outside(path, opts.cwd);

  // One open: stat, head and the full stream all use the same descriptor (no check/use race).
  let fh: FileHandle;
  try {
    fh = await open(real, constants.O_RDONLY | NONBLOCK | NOFOLLOW);
  } catch (e) {
    throw mapFsError(e, path, opts.cwd);
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw notFound(path, st.isDirectory() ? false : "not a regular file");
    if (st.size > opts.maxBytes) {
      throw new MiravizError(
        "E_FILE_TOO_LARGE",
        `"${path}" is ${formatBytes(st.size)}; the limit is ${formatBytes(opts.maxBytes)}`,
        { suggestion: "export a shorter range or aggregate before exporting", file: path },
      );
    }
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    const head: Uint8Array = buf.subarray(0, bytesRead);
    const base = real.split(sep).pop() as string;
    const format = detectFormat({ name: base, head });
    if (format === null) {
      throw new MiravizError("E_FORMAT_UNKNOWN", `cannot detect the format of "${path}"`, {
        suggestion: `supported: ${supportedFormats()}`,
        file: path,
      });
    }

    const stream = readFrom(fh);
    // A fresh stream from byte 0 for adapters that read the input again (D-185), on the same descriptor.
    const reread = (): AsyncIterable<Uint8Array> => countBytes(readFrom(fh), opts.maxBytes);
    try {
      if (format === "miraviz-snapshot") {
        // A snapshot carries its own SourceProvenance (contracts §5.1, §7).
        const snap = await parseSnapshotStream(countBytes(stream, opts.maxBytes), opts.limits);
        const dataset = applyTypeOverride(deserializeDataset(snap.data), opts.metricTypeOverride);
        return { dataset, provenance: snap.provenance };
      }
      const parsed = await parseStream(format, stream, { ...opts, reread });
      return {
        dataset: parsed.dataset,
        provenance: { type: "file", file: path, format: parsed.format },
      };
    } catch (e) {
      throw rewrite(mapFsError(e, path, opts.cwd), path, format, opts.maxBytes);
    }
  } catch (e) {
    throw mapFsError(e, path, opts.cwd);
  } finally {
    await fh.close().catch(() => undefined);
  }
};

/** Adapters know neither the path nor (for helpers) the format: add them to the §8 message templates. */
export function rewrite(e: unknown, path: string, format: FormatId, maxBytes: number): unknown {
  if (!isMiravizError(e)) return e;
  const out = e.diagnostics.map((d) => {
    if (d.code === "E_PARSE") {
      return new MiravizError("E_PARSE", `"${path}" is not valid ${format}: ${d.message}`, {
        suggestion:
          format === "miraviz-snapshot" && d.pointer === "/miravizSnapshot"
            ? SNAPSHOT_VERSION_SUGGESTION
            : "check the export; re-export from the source",
        file: path,
        ...(d.pointer !== "" ? { pointer: d.pointer } : {}),
      }).diagnostics[0] as Diagnostic;
    }
    if (d.code === "E_FILE_TOO_LARGE") {
      return new MiravizError(
        "E_FILE_TOO_LARGE",
        `"${path}" exceeds the limit of ${formatBytes(maxBytes)}`,
        {
          suggestion: "export a shorter range or aggregate before exporting",
          file: path,
        },
      ).diagnostics[0] as Diagnostic;
    }
    return d;
  });
  return new MiravizError(out);
}
