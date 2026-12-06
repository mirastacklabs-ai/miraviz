// contracts §5.2: every resolved secret value (and the basic-auth base64 form) is replaced by "***" in any text that
// reaches a FetchError, before the message is cut to 300 chars.

/** Builds a scrubber for the given secret values. Also matches their JSON-escaped (also Go-style) and URL-encoded forms. */
export function buildScrubber(secrets: readonly string[]): (text: string) => string {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (s === "") continue;
    forms.add(s);
    forms.add(JSON.stringify(s).slice(1, -1));
    forms.add(encodeURIComponent(s));
    // Go's encoding/json escapes <, > and & as \u003c, \u003e, \u0026 (lower-case hex).
    forms.add(
      JSON.stringify(s)
        .slice(1, -1)
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
        .replaceAll("&", "\\u0026"),
    );
  }
  // Longest first, so a secret that contains another is replaced whole.
  const list = [...forms]
    .filter((f) => f !== "")
    .sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  if (list.length === 0) return (t) => t;
  return (text: string): string => {
    let out = text;
    for (const f of list) out = out.split(f).join("***");
    return out;
  };
}
