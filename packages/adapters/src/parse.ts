import { createReadStream } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { MiravizError, isMiravizError } from "@miraviz/core";
import type { FormatId, ParseFileFn, ParseStreamFn } from "@miraviz/core";
import { detectFormat } from "./detect.js";
import { ADAPTERS } from "./registry.js";
import { countBytes, formatBytes } from "./util/bytes.js";

const HEAD_BYTES = 65536;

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

const inside = (root: string, p: string): boolean => {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

function outside(path: string, cwd: string): MiravizError {
  return new MiravizError("E_PATH", `path "${path}" is outside the working directory`, {
    suggestion: `move the file under ${cwd} or use --out for outputs`,
    file: path,
  });
}

function notFound(path: string): MiravizError {
  return new MiravizError("E_FILE_NOT_FOUND", `file "${path}" not found`, { file: path });
}

/** Path rules (E_PATH, E_FILE_NOT_FOUND), size check by stat (E_FILE_TOO_LARGE), detect, parse. */
export const parseFile: ParseFileFn = async (path, opts) => {
  const abs = resolve(opts.cwd, path);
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
  } catch {
    throw notFound(path);
  }
  if (!inside(rootReal, real)) throw outside(path, opts.cwd);

  const st = await stat(real).catch(() => null);
  if (st === null || !st.isFile()) throw notFound(path);
  if (st.size > opts.maxBytes) {
    throw new MiravizError(
      "E_FILE_TOO_LARGE",
      `"${path}" is ${formatBytes(st.size)}; the limit is ${formatBytes(opts.maxBytes)}`,
      { suggestion: "export a shorter range or aggregate before exporting", file: path },
    );
  }

  const fh = await open(real, "r");
  let head: Uint8Array;
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
  const base = real.split(sep).pop() as string;
  const format = detectFormat({ name: base, head });
  if (format === null) {
    throw new MiravizError("E_FORMAT_UNKNOWN", `cannot detect the format of "${path}"`, {
      suggestion: `supported: ${supportedFormats()}`,
      file: path,
    });
  }

  const stream = createReadStream(real);
  try {
    const parsed = await parseStream(format, stream, opts);
    return {
      dataset: parsed.dataset,
      provenance: { type: "file", file: toPosixRel(opts.cwd, abs, path), format: parsed.format },
    };
  } catch (e) {
    throw rewrite(e, path, format);
  } finally {
    stream.destroy();
  }
};

function toPosixRel(cwd: string, abs: string, fallback: string): string {
  const rel = relative(resolve(cwd), abs);
  const p = rel === "" || rel.startsWith("..") ? fallback : rel;
  return p.split(sep).join("/");
}

/** Adapters know neither the path nor (for helpers) the format: add them to the §8 message templates. */
function rewrite(e: unknown, path: string, format: FormatId): unknown {
  if (!isMiravizError(e) || e.diagnostics.length !== 1) return e;
  const d = e.diagnostics[0];
  if (d === undefined) return e;
  if (d.code === "E_PARSE") {
    return new MiravizError("E_PARSE", `"${path}" is not valid ${format}: ${d.message}`, {
      suggestion: "check the export; re-export from the source",
      file: path,
    });
  }
  if (d.code === "E_FILE_TOO_LARGE") {
    return new MiravizError("E_FILE_TOO_LARGE", `"${path}" is larger than the limit`, {
      suggestion: "export a shorter range or aggregate before exporting",
      file: path,
    });
  }
  return e;
}
