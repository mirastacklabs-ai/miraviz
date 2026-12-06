// contracts §4: the loader for `<cwd>/miraviz.sources.json` (no upward search). `fetch`, `serve --live` and
// `sources list|test` call it with `required: true`; `validate` and `render` (P2/P3) call it with `required: false`
// and get `config: null` when the file is absent (D-06 share-snapshots flow).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  SOURCES_FILE,
  SOURCES_MAX_BYTES,
  parseSourcesConfig,
  sanitizeText,
  type Diagnostic,
  type SourcesConfig,
} from "@miraviz/core";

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

export function loadSourcesConfig(cwd: string, opts: { required: boolean }): LoadedSources {
  const path = join(cwd, SOURCES_FILE);
  let text: string;
  try {
    const st = statSync(path);
    if (!st.isFile()) return problem("is not a regular file");
    if (st.size > SOURCES_MAX_BYTES) {
      return problem(
        `is ${(st.size / 1024).toFixed(1)} KiB; the limit is 256 KiB`,
        "split or shorten the sources file",
      );
    }
    text = readFileSync(path, "utf8");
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
  }
  const { config, diagnostics } = parseSourcesConfig(text, SOURCES_FILE);
  return { config: config ?? null, diagnostics };
}
