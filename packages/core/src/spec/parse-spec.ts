import type { Diagnostic, DiagnosticCode, Spec } from "../contracts/index.js";
import { sanitizeText } from "../helpers/text.js";
import { comparePointers } from "./compare.js";
import { parseJsonStrict } from "./json-parse.js";
import { mapErrors, type Issue } from "./map-errors.js";
import { filterRegexProblem } from "./filter-regex.js";
import { validatorAt } from "./schema.js";

/** 256 KiB (contracts §3.2). */
const SPEC_MAX_BYTES = 262144;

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

/** All diagnostics here are errors; order by pointer (segment-wise), then code, then text (contracts §5.6). */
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
  // RFC 8259 permits ignoring a leading byte-order mark.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > SPEC_MAX_BYTES) {
    return {
      diagnostics: [
        diagnostic(
          "E_FILE_TOO_LARGE",
          "",
          `"${file}" is ${(bytes / 1024).toFixed(1)} KiB; the limit is 256 KiB`,
          "export a shorter range or aggregate before exporting",
          file,
        ),
      ],
    };
  }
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
  const valid = validate(parsed.value);
  const issues = valid ? [] : mapErrors([...(validate.errors ?? [])], parsed.value);
  issues.push(...filterRegexIssues(parsed.value));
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
  if (diagnostics.length === 0) return { spec: parsed.value as Spec, diagnostics };
  return { diagnostics: sorted(diagnostics) };
}

/** `filter` transforms with a regex operator: the value must compile and stay linear-time safe (contracts §3.7). */
function filterRegexIssues(spec: unknown): Issue[] {
  const out: Issue[] = [];
  const panels = (spec as { panels?: unknown } | null)?.panels;
  if (!Array.isArray(panels)) return out;
  panels.forEach((panel: unknown, i) => {
    const transforms = (panel as { transform?: unknown } | null)?.transform;
    if (!Array.isArray(transforms)) return;
    transforms.forEach((t: unknown, j) => {
      const f = t as { op?: unknown; operator?: unknown; value?: unknown } | null;
      if (f?.op !== "filter" || (f.operator !== "=~" && f.operator !== "!~")) return;
      if (typeof f.value !== "string") return;
      const problem = filterRegexProblem(f.value);
      if (problem) {
        out.push({
          kind: "schema",
          pointer: `/panels/${i}/transform/${j}/value`,
          message: problem,
        });
      }
    });
  });
  return out;
}
