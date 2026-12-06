// contracts §5.9: deterministic SvgNode serializer.
import type { SvgElement, SvgNode, SvgTag } from "../contracts/render.js";
import { MiravizError } from "../errors.js";
import { formatNumber } from "../format.js";

const TAGS: ReadonlySet<string> = new Set<SvgTag>([
  "svg",
  "g",
  "defs",
  "clipPath",
  "rect",
  "line",
  "path",
  "circle",
  "polyline",
  "text",
  "tspan",
  "title",
  "linearGradient",
  "stop",
]);
const ATTR_NAME = /^[a-zA-Z][a-zA-Z0-9:-]*$/;
const SVG_NS = "http://www.w3.org/2000/svg";
// Characters that are not allowed in XML 1.0 are replaced, so output always parses.
// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g;

function fail(detail: string): never {
  throw new MiravizError("E_INTERNAL", `invalid SVG node: ${detail}`);
}

function escapeText(s: string): string {
  return s
    .replace(XML_INVALID, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function attrString(name: string, value: string | number): string {
  if (!ATTR_NAME.test(name)) fail(`bad attribute name "${name}"`);
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) fail(`event attribute "${name}" is not allowed`);
  if (lower === "href" || lower === "xlink:href") fail(`attribute "${name}" is not allowed`);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(`attribute "${name}" is not a finite number`);
    return `${name}="${formatNumber(value, 2)}"`;
  }
  if (typeof value !== "string") fail(`attribute "${name}" must be a string or number`);
  if (lower === "style" && /url\(/i.test(value)) fail('"style" must not contain url(');
  return `${name}="${escapeAttr(value)}"`;
}

function ser(node: SvgNode, isRoot: boolean): string {
  if ("raw" in node) return node.raw;
  if ("text" in node) return escapeText(node.text);
  const el: SvgElement = node;
  if (typeof el.tag !== "string" || !TAGS.has(el.tag))
    fail(`tag "${String(el.tag)}" is not allowed`);
  const attrs: Array<[string, string | number]> = Object.entries(el.attrs ?? {});
  if (isRoot && el.tag === "svg") {
    const i = attrs.findIndex(([k]) => k === "xmlns");
    if (i >= 0) attrs[i] = ["xmlns", SVG_NS];
    else attrs.push(["xmlns", SVG_NS]);
  }
  attrs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const open = `<${el.tag}${attrs.map(([k, v]) => ` ${attrString(k, v)}`).join("")}`;
  const children = el.children ?? [];
  if (children.length === 0) return `${open}/>`;
  return `${open}>${children.map((c) => ser(c, false)).join("")}</${el.tag}>`;
}

/** Deterministic serialization: attributes sorted by name, root `xmlns`, no whitespace between nodes, empty
 *  elements self-close, numbers via `formatNumber(n, 2)`. Throws MiravizError (E_INTERNAL) on a rule violation. */
export function serializeSvg(node: SvgNode): string {
  return ser(node, true);
}
