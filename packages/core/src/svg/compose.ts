// contracts §5.9: multi-panel grid composition into one SVG (plan §10.2).
import type { ThemeTokens } from "@miraviz/themes";
import type { SvgElement, SvgNode } from "../contracts/render.js";
import { formatNumber } from "../format.js";

const HEADER_HEIGHT = 72;
const f = (n: number): string => formatNumber(n, 2);
const CHAR_WIDTH = 0.6; // estimated glyph width as a fraction of the font size (§5.7)

function fitText(text: string, maxPx: number, fontSize: number): string {
  const max = Math.floor(maxPx / (CHAR_WIDTH * fontSize));
  const cp = Array.from(text); // code points: never splits a surrogate pair (C-Q05)
  if (cp.length <= max) return text;
  return max < 1 ? "" : `${cp.slice(0, max - 1).join("")}…`;
}

const URL_REF = /url\(\s*(['"]?)#([^)\s'"]+)\1\s*\)/g;

/** Rewrites every `id="X"` in a panel body's SvgElement nodes to `p<panelIndex>-e<n>` (n counts first
 *  occurrences in document order from 0) and every `url(#X)` reference to match. SvgRaw nodes are untouched. */
function namespaceIds(body: SvgNode, panelIndex: number): SvgNode {
  const map = new Map<string, string>();
  const collect = (n: SvgNode): void => {
    if (!("tag" in n)) return;
    const id = n.attrs?.["id"];
    if (id !== undefined && !map.has(String(id)))
      map.set(String(id), `p${panelIndex}-e${map.size}`);
    n.children?.forEach(collect);
  };
  collect(body);
  const rewrite = (n: SvgNode): SvgNode => {
    if (!("tag" in n)) return n;
    const out: SvgElement = { tag: n.tag };
    if (n.attrs !== undefined) {
      const attrs: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(n.attrs)) {
        if (k === "id") attrs[k] = map.get(String(v)) as string;
        else if (typeof v === "string") {
          attrs[k] = v.replace(URL_REF, (m, _q: string, x: string) =>
            map.has(x) ? `url(#${map.get(x)})` : m,
          );
        } else attrs[k] = v;
      }
      out.attrs = attrs;
    }
    if (n.children !== undefined) out.children = n.children.map(rewrite);
    return out;
  };
  return rewrite(body);
}

/** Header band 72 px, gap `theme.space.gap`; cell width = (width − (columns+1)·gap)/columns. A panel cell holds
 *  title and rationale lines, then its body (`height` px tall, `cellWidth − 2·panelPadding` px wide), framed by
 *  `panelPadding`. Rows are as tall as their tallest cell. Panel body ids are namespaced (N7/Q14). */
export function composeSvg(input: {
  width: number;
  columns: 1 | 2 | 3 | 4;
  theme: ThemeTokens;
  header: { title: string; ask: string; meta: string };
  panels: Array<{ title: string; rationale: string; body: SvgNode; height: number }>;
}): SvgNode {
  const { width, columns, theme, header, panels } = input;
  const { color, font, space } = theme;
  const gap = space.gap;
  const pad = space.panelPadding;
  const cellW = (width - (columns + 1) * gap) / columns;
  const titleBlock = pad + font.sizeTitle + 4 + font.sizeSmall + 8;

  const cellHeights = panels.map((p) => titleBlock + p.height + pad);
  const rows = Math.ceil(panels.length / columns);
  const rowHeights: number[] = [];
  for (let r = 0; r < rows; r++) {
    rowHeights.push(Math.max(...cellHeights.slice(r * columns, (r + 1) * columns)));
  }
  const rowY: number[] = [];
  let y = HEADER_HEIGHT + gap;
  for (const h of rowHeights) {
    rowY.push(y);
    y += h + gap;
  }
  const height = y;

  const text = (content: string, attrs: Record<string, string | number>): SvgElement => ({
    tag: "text",
    attrs,
    children: [{ text: content }],
  });

  const innerW = width - 2 * gap;
  const children: SvgNode[] = [
    { tag: "rect", attrs: { x: 0, y: 0, width, height, fill: color.background } },
    {
      tag: "g",
      children: [
        text(fitText(header.title, innerW, font.sizeTitle + 3), {
          x: gap,
          y: 28,
          "font-size": font.sizeTitle + 3,
          "font-weight": 600,
          fill: color.text,
        }),
        text(fitText(header.ask, innerW, font.sizeBase), {
          x: gap,
          y: 48,
          "font-size": font.sizeBase,
          fill: color.textMuted,
        }),
        text(fitText(header.meta, innerW, font.sizeSmall), {
          x: gap,
          y: 64,
          "font-size": font.sizeSmall,
          fill: color.textMuted,
        }),
      ],
    },
  ];

  panels.forEach((p, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = gap + col * (cellW + gap);
    const textW = cellW - 2 * pad;
    children.push({
      tag: "g",
      attrs: { transform: `translate(${f(x)},${f(rowY[row] as number)})` },
      children: [
        {
          tag: "rect",
          attrs: {
            x: 0,
            y: 0,
            width: cellW,
            height: rowHeights[row] as number,
            rx: theme.radius,
            fill: color.surface,
            stroke: color.border,
          },
        },
        text(fitText(p.title, textW, font.sizeTitle), {
          x: pad,
          y: pad + font.sizeTitle,
          "font-size": font.sizeTitle,
          "font-weight": 600,
          fill: color.text,
        }),
        text(fitText(p.rationale, textW, font.sizeSmall), {
          x: pad,
          y: pad + font.sizeTitle + 4 + font.sizeSmall,
          "font-size": font.sizeSmall,
          fill: color.textMuted,
        }),
        {
          tag: "g",
          attrs: { transform: `translate(${f(pad)},${f(titleBlock)})` },
          children: [namespaceIds(p.body, i)],
        },
      ],
    });
  });

  return {
    tag: "svg",
    attrs: {
      width,
      height,
      viewBox: `0 0 ${f(width)} ${f(height)}`,
      "font-family": font.sans,
    },
    children,
  };
}
