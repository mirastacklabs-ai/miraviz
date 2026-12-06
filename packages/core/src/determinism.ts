// contracts §11: small deterministic helpers.

/** FNV-1a 32-bit over UTF-16 code units (colour picks only). */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h;
}

const ESCAPED = new Set([0x3c, 0x3e, 0x26, 0x2028, 0x2029]); // < > & LINE SEPARATOR PARAGRAPH SEPARATOR

/** Replaces `<`, `>`, `&`, LINE SEPARATOR and PARAGRAPH SEPARATOR in JSON text with JSON unicode escapes
 *  (safe inside a script element). */
export function escapeJsonForScript(json: string): string {
  let out = "";
  for (let i = 0; i < json.length; i++) {
    const code = json.charCodeAt(i);
    out += ESCAPED.has(code) ? `\\u${code.toString(16).padStart(4, "0")}` : (json[i] as string);
  }
  return out;
}
