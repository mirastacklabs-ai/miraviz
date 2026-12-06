// contracts §5.4 `messageTemplate`: collapse the variable parts of a log message so similar lines group together.
import { sanitizeText } from "@miraviz/core";

const QUOTED = /"[^"\n]*"/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const HEX = /\b[0-9a-f]{8,}\b/gi;
const NUMBER = /\d+(?:\.\d+)?/g;

/** Messages are sanitized and cut to this many UTF-16 units, then templated; the template is cut to 120 afterwards,
 * so a cut never splits a quoted string (D-83). */
export const TEMPLATE_INPUT_MAX = 10_000;
export const TEMPLATE_MAX = 120;

/**
 * Replaces `"…"` quoted strings, UUIDs, IPv4 addresses, hex runs of 8+ digits and numbers with `<*>`, then
 * sanitizes (controls, bidi and ANSI removed, whitespace collapsed) and cuts to 120 chars.
 */
export function messageTemplate(message: string): string {
  let m = sanitizeText(message, TEMPLATE_INPUT_MAX);
  m = m
    .replace(QUOTED, "<*>")
    .replace(UUID, "<*>")
    .replace(IPV4, "<*>")
    .replace(HEX, "<*>")
    .replace(NUMBER, "<*>");
  return sanitizeText(m, TEMPLATE_MAX);
}
