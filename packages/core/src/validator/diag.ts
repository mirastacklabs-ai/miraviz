import type { Diagnostic, DiagnosticCode, RuleContext } from "../contracts/index.js";
import { sanitizeText } from "../helpers/text.js";
import { ERROR_CODES } from "../registry.js";
import { didYouMean, didYouMeanText } from "../spec/did-you-mean.js";

const MAX = 300;
const MAX_LISTED = 10;

/** Builds a diagnostic: severity from the registry, `message`/`suggestion` sanitized and cut to 300 chars. */
export function makeDiagnostic(
  ctx: Pick<RuleContext, "specFile">,
  code: DiagnosticCode,
  pointer: string,
  message: string,
  suggestion?: string,
): Diagnostic {
  const d: Diagnostic = {
    code,
    severity: ERROR_CODES[code].severity,
    pointer,
    message: sanitizeText(message, MAX),
  };
  if (suggestion !== undefined) d.suggestion = sanitizeText(suggestion, MAX);
  d.file = sanitizeText(ctx.specFile, 128);
  return d;
}

/** RFC 6901 escaping of one reference token. */
export const ptr = (...tokens: Array<string | number>): string =>
  tokens.map((t) => `/${String(t).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** `did you mean "x"?` when a close candidate exists, else `fallback`. */
export function didYouMeanOr(
  input: string,
  candidates: readonly string[],
  fallback: string,
): string {
  const matches = didYouMean(input, candidates);
  return matches.length > 0 ? didYouMeanText(matches) : fallback;
}

/** `did you mean "x"?` when a close candidate exists, else `<fallback>: a, b, c`. */
export function suggestFrom(
  input: string,
  candidates: readonly string[],
  fallbackPrefix: string,
): string | undefined {
  const matches = didYouMean(input, candidates);
  if (matches.length > 0) return didYouMeanText(matches);
  if (candidates.length === 0) return undefined;
  const sorted = [...candidates].sort();
  const shown = sorted.slice(0, MAX_LISTED).join(", ");
  const more = sorted.length > MAX_LISTED ? ` (+${sorted.length - MAX_LISTED} more)` : "";
  return `${fallbackPrefix}: ${shown}${more}`;
}
