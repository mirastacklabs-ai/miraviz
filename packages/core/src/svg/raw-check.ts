// D-151: raw SVG from the echarts stage must be inert (§11): no scripts, event attributes or external references.
// A small quote-aware scanner walks the markup once; whole-string regexes stopped at the first raw ">" inside an
// attribute value (XML allows it) and also matched label text. Anything it does not understand is refused.

/** Tags ECharts' SVG renderer emits (an allowlist: `<set>`, `<animate>`, `<a>`, `<image>`, `<script>` etc. fail). */
const TAGS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "path",
  "text",
  "tspan",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "defs",
  "clipPath",
  "linearGradient",
  "radialGradient",
  "stop",
  "title",
  "use",
  "mask",
  "pattern",
  "style", // class rules only: its content is checked below
]);

const NAME_START = /[A-Za-z]/;
const NAME_CHAR = /[\w:.-]/;
const ATTR_NAME = /^[A-Za-z_][\w:.-]*$/;
const WS = /[ \t\r\n]/;
/** CSS/URL constructs that can load, run or hide something. `&#` is a character reference: the XML parser decodes it
 *  before CSS or URL handling, so `u&#114;l(` would be `url(`; `\` is a CSS escape (`u\72l(`). */
const ACTIVE = /javascript\s*:|expression\s*\(|image(?:-set)?\s*\(|@import|&#|\\/i;

function valueProblem(name: string, value: string): string | null {
  if (/(?:^|:)on/i.test(name)) return `event attribute ${name}`;
  if (value.includes("<")) return "'<' in an attribute value";
  if (ACTIVE.test(value)) return `active content in ${name}`;
  if ((name === "href" || name.endsWith(":href")) && !value.startsWith("#")) {
    return `external ${name}`;
  }
  for (const m of value.matchAll(/url\s*\(/gi)) {
    if (!/^\s*["']?\s*#/.test(value.slice((m.index as number) + m[0].length))) {
      return `external url() in ${name}`;
    }
  }
  return null;
}

/** `<style>` content: ECharts writes class rules, optionally as one CDATA section. */
function styleProblem(content: string): string | null {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(content);
  const css = cdata === null ? content : (cdata[1] as string);
  if (css.includes("<") || css.includes("]]>")) return "markup in <style>";
  if (ACTIVE.test(css) || /url\s*\(/i.test(css)) return "active content in <style>";
  return null;
}

/** Returns null when `svg` is inert, else a short reason (internal: the caller reports a fixed message). */
export function rawSvgProblem(svg: string): string | null {
  const n = svg.length;
  let i = 0;
  const skipWs = (): void => {
    while (i < n && WS.test(svg[i] as string)) i++;
  };
  while (i < n) {
    const lt = svg.indexOf("<", i);
    const textEnd = lt === -1 ? n : lt;
    // Text: zrender encodes "<" and ">" (`&lt;`, `&gt;`); a raw ">" means the markup is not what it emits.
    const gt = svg.indexOf(">", i);
    if (gt !== -1 && gt < textEnd) return "raw '>' in text";
    if (lt === -1) break;
    i = lt + 1;
    const closing = svg[i] === "/";
    if (closing) i++;
    // Comments, CDATA (outside <style>), processing instructions and doctypes are refused: zrender emits none.
    if (!NAME_START.test(svg[i] ?? "")) return "not an element tag";
    const nameStart = i;
    while (i < n && NAME_CHAR.test(svg[i] as string)) i++;
    const name = svg.slice(nameStart, i);
    if (!TAGS.has(name)) return `tag ${name}`;
    if (closing) {
      skipWs();
      if (svg[i] !== ">") return "malformed closing tag";
      i++;
      continue;
    }
    let selfClosing = false;
    for (;;) {
      const before = i;
      skipWs();
      if (i >= n) return "unterminated tag";
      if (svg[i] === ">") {
        i++;
        break;
      }
      if (svg.startsWith("/>", i)) {
        i += 2;
        selfClosing = true;
        break;
      }
      if (i === before) return "attribute without separating space";
      const attrStart = i;
      while (i < n && !WS.test(svg[i] as string) && !"=/>\"'<".includes(svg[i] as string)) i++;
      const attr = svg.slice(attrStart, i);
      if (!ATTR_NAME.test(attr)) return "malformed attribute name";
      skipWs();
      if (svg[i] !== "=") return `attribute ${attr} without a value`;
      i++;
      skipWs();
      const q = svg[i];
      if (q !== '"' && q !== "'") return `unquoted attribute ${attr}`;
      const end = svg.indexOf(q, i + 1);
      if (end === -1) return "unterminated attribute value";
      const bad = valueProblem(attr, svg.slice(i + 1, end));
      if (bad !== null) return bad;
      i = end + 1;
    }
    if (name === "style" && !selfClosing) {
      const close = svg.indexOf("</style", i);
      if (close === -1) return "unterminated <style>";
      const bad = styleProblem(svg.slice(i, close));
      if (bad !== null) return bad;
      i = close; // the closing tag is scanned next
    }
  }
  return null;
}
