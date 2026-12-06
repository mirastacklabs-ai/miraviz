import type { Diagnostic, DiagnosticCode, Spec } from "../contracts/index.js";
import { sanitizeText } from "../contracts/index.js";
import { comparePointers } from "./compare.js";
import { parseJsonStrict } from "./json-parse.js";
import { mapErrors } from "./map-errors.js";
import { validatorAt } from "./schema.js";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function diagnostic(
  code: DiagnosticCode,
  pointer: string,
  message: string,
  suggestion: string | undefined,
  file: string,
): Diagnostic {
  return {
    code,
    severity: "error",
    pointer,
    message: sanitizeText(message, 300),
    ...(suggestion ? { suggestion: sanitizeText(suggestion, 300) } : {}),
    file,
  };
}

/** Errors first, then pointer (segment-wise), then code, then text (contracts §5.6). */
function sorted(list: Diagnostic[]): Diagnostic[] {
  return list.sort(
    (a, b) =>
      comparePointers(a.pointer, b.pointer) ||
      cmp(a.code, b.code) ||
      cmp(a.message, b.message) ||
      cmp(a.suggestion ?? "", b.suggestion ?? ""),
  );
}

/**
 * Phases 1 and 2 of contracts §5.6: JSON parse (`E_SPEC_PARSE`, duplicate keys included), then `schema/v1.json`
 * (`E_UNKNOWN_FIELD`, `E_SCHEMA`). Returns `spec` only when there are no diagnostics.
 */
export function parseSpec(text: string, file: string): { spec?: Spec; diagnostics: Diagnostic[] } {
  const parsed = parseJsonStrict(text);
  if (parsed.issues.length > 0) {
    return {
      diagnostics: sorted(
        parsed.issues.map((i) =>
          i.kind === "duplicate"
            ? diagnostic(
                "E_SPEC_PARSE",
                "",
                `duplicate key ${JSON.stringify(i.detail)} at ${i.line}:${i.col}`,
                "remove one of the duplicate keys",
                file,
              )
            : diagnostic(
                "E_SPEC_PARSE",
                "",
                `spec is not valid JSON: ${i.detail} at ${i.line}:${i.col}`,
                "fix the JSON syntax",
                file,
              ),
        ),
      ),
    };
  }
  const validate = validatorAt("#");
  if (!validate) throw new Error("schema/v1.json failed to compile");
  if (validate(parsed.value)) return { spec: parsed.value as Spec, diagnostics: [] };
  const issues = mapErrors([...(validate.errors ?? [])], parsed.value);
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const i of issues) {
    const d =
      i.kind === "unknown-field"
        ? diagnostic("E_UNKNOWN_FIELD", i.pointer, i.message, i.suggestion, file)
        : diagnostic(
            "E_SCHEMA",
            i.pointer,
            `${i.pointer === "" ? "(root)" : i.pointer}: ${i.message}`,
            i.suggestion,
            file,
          );
    const key = `${d.code}\u0000${d.pointer}\u0000${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push(d);
    }
  }
  return { diagnostics: sorted(diagnostics) };
}
