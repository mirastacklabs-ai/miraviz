// contracts §5.2 (FetchError), §5.6 (MiravizError).
import type { Diagnostic, DiagnosticCode } from "./contracts/diagnostics.js";
import type { FetchErrorCode } from "./contracts/connectors.js";
import { ERROR_CODES } from "./registry.js";
import { sanitizeText } from "./helpers/text.js";

/** An error carrying one or more diagnostics. `new MiravizError(code, message)` builds a single diagnostic
 *  (severity from the registry, pointer ""); pass a `Diagnostic[]` to carry several. */
export class MiravizError extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(
    code: DiagnosticCode,
    message: string,
    extra?: { pointer?: string; suggestion?: string; file?: string },
  );
  constructor(diagnostics: Diagnostic[]);
  constructor(
    first: DiagnosticCode | Diagnostic[],
    message?: string,
    extra: { pointer?: string; suggestion?: string; file?: string } = {},
  ) {
    if (typeof first === "string") {
      const text = sanitizeText(message ?? "", 300);
      super(text);
      const d: Diagnostic = {
        code: first,
        severity: ERROR_CODES[first]?.severity ?? "error",
        pointer: extra.pointer ?? "",
        message: text,
      };
      if (extra.suggestion !== undefined) d.suggestion = sanitizeText(extra.suggestion, 300);
      if (extra.file !== undefined) d.file = sanitizeText(extra.file, 128);
      this.diagnostics = [d];
    } else {
      super(first[0]?.message ?? "miraviz error");
      this.diagnostics = first;
    }
    this.name = "MiravizError";
  }
}

export function isMiravizError(e: unknown): e is MiravizError {
  return e instanceof MiravizError;
}

/** A backend or transport failure. The message is `sanitizeText(…, 300)`; secret scrubbing is the caller's job. */
export class FetchError extends Error {
  readonly code: FetchErrorCode;
  readonly status?: number;

  constructor(code: FetchErrorCode, message: string, opts: { status?: number } = {}) {
    super(sanitizeText(message, 300));
    this.name = "FetchError";
    this.code = code;
    if (opts.status !== undefined) this.status = opts.status;
  }
}

export function isFetchError(e: unknown): e is FetchError {
  return e instanceof FetchError;
}
