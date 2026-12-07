// contracts §4: the loader for `<cwd>/miraviz.sources.json` (no upward search). `fetch`, `serve --live` and
// `sources list|test` call it with `required: true`; `validate` and `render` (P2/P3) call it with `required: false`
// and get `config: null` when the file is absent (D-06 share-snapshots flow).
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import {
  SOURCES_FILE,
  SOURCES_MAX_BYTES,
  parseSourcesConfig,
  sanitizeText,
  type Diagnostic,
  type SourcesConfig,
} from "@miraviz/core";

const NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;

export interface LoadedSources {
  /** `null` only when the file is absent and not required. */
  config: SourcesConfig | null;
  diagnostics: Diagnostic[];
}

function problem(detail: string, suggestion?: string): LoadedSources {
  return {
    config: null,
    diagnostics: [
      {
        code: "E_SOURCES_CONFIG",
        severity: "error",
        pointer: "",
        message: sanitizeText(`${SOURCES_FILE}: ${detail}`, 300),
        ...(suggestion ? { suggestion } : {}),
        file: SOURCES_FILE,
      },
    ],
  };
}

/** True when `p` is `root` or inside it. */
function within(root: string, p: string): boolean {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

export function loadSourcesConfig(cwd: string, opts: { required: boolean }): LoadedSources {
  let fd: number | undefined;
  let text: string;
  try {
    // Symlinks are followed only when the target stays inside cwd.
    const real = realpathSync(join(cwd, SOURCES_FILE));
    if (!within(realpathSync(cwd), real))
      return problem("must not link outside the working directory");
    // C3 A2-Q06: O_NONBLOCK so a FIFO cannot block the open; fstat below then refuses anything but a regular file.
    fd = openSync(real, constants.O_RDONLY | NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile()) return problem("is not a regular file");
    if (st.size > SOURCES_MAX_BYTES) {
      return problem(
        `is ${(st.size / 1024).toFixed(1)} KiB; the limit is 256 KiB`,
        "split or shorten the sources file",
      );
    }
    // Read from the same fd with the byte cap (+1 to detect growth since fstat).
    const buf = Buffer.alloc(SOURCES_MAX_BYTES + 1);
    let n = 0;
    for (;;) {
      const r = readSync(fd, buf, n, buf.length - n, null);
      if (r === 0 || n + r >= buf.length) {
        n += r;
        break;
      }
      n += r;
    }
    if (n > SOURCES_MAX_BYTES) {
      return problem("is over the 256 KiB limit", "split or shorten the sources file");
    }
    text = buf.subarray(0, n).toString("utf8");
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "ENOENT") {
      if (!opts.required) return { config: null, diagnostics: [] };
      return problem(
        "not found in the working directory",
        "create miraviz.sources.json (see the sources reference)",
      );
    }
    return problem(`cannot be read${typeof code === "string" ? ` (${code})` : ""}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const { config, diagnostics } = parseSourcesConfig(text, SOURCES_FILE);
  return { config: config ?? null, diagnostics };
}
