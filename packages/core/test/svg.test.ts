import { describe, expect, it } from "vitest";
import { themes } from "@miraviz/themes";
import { composeSvg, serializeSvg, type SvgElement, type SvgNode } from "../src/index.js";
import { expectGolden } from "../../../tests/support/golden.js";

const sample = (): SvgNode => ({
  tag: "svg",
  attrs: { width: 120.005, viewBox: "0 0 120 40", height: 40 },
  children: [
    { tag: "rect", attrs: { y: 1.239, x: 0, fill: "#fff", width: 10, height: 10 } },
    {
      tag: "text",
      attrs: { x: 4, y: 20, "font-size": 11, fill: "#000" },
      children: [{ text: `a & b < c > "d" 'e'` }],
    },
    { tag: "g", children: [] },
    { raw: '<path d="M0 0L1 1" id="p0-0"/>' },
  ],
});

describe("serializeSvg", () => {
  it("emits sorted attributes, root xmlns, self-closing empties and no whitespace", () => {
    expect(serializeSvg(sample())).toBe(
      '<svg height="40" viewBox="0 0 120 40" width="120.01" xmlns="http://www.w3.org/2000/svg">' +
        '<rect fill="#fff" height="10" width="10" x="0" y="1.24"/>' +
        '<text fill="#000" font-size="11" x="4" y="20">a &amp; b &lt; c &gt; "d" \'e\'</text>' +
        "<g/>" +
        '<path d="M0 0L1 1" id="p0-0"/>' +
        "</svg>",
    );
  });

  it("replaces a caller-supplied root xmlns with the SVG namespace", () => {
    const out = serializeSvg({ tag: "svg", attrs: { xmlns: "javascript:x", width: 1 } });
    expect(out).toBe('<svg width="1" xmlns="http://www.w3.org/2000/svg"/>');
  });

  it("does not add xmlns to nested svg or non-root elements", () => {
    const out = serializeSvg({ tag: "g", children: [{ tag: "svg" }] });
    expect(out).toBe("<g><svg/></g>");
  });

  it("escapes & < > \" ' in attribute values", () => {
    const out = serializeSvg({ tag: "text", attrs: { "data-x": `&<>"'` } });
    expect(out).toBe('<text data-x="&amp;&lt;&gt;&quot;&#39;"/>');
  });

  it("replaces characters that are invalid in XML", () => {
    expect(serializeSvg({ text: "a\u0000b\u0007c" })).toBe("a�b�c");
  });

  it("throws on rule violations", () => {
    const bad: SvgNode[] = [
      { tag: "rect", attrs: { onclick: "x()" } },
      { tag: "rect", attrs: { onLoad: "x()" } },
      { tag: "rect", attrs: { href: "#a" } },
      { tag: "rect", attrs: { "xlink:href": "#a" } },
      { tag: "rect", attrs: { style: "fill:URL(http://x/a)" } },
      { tag: "rect", attrs: { "1bad": "x" } },
      { tag: "rect", attrs: { 'a"b': "x" } },
      { tag: "script" as never },
      { tag: "rect", attrs: { width: Number.NaN } },
      { tag: "rect", attrs: { width: Infinity } },
    ];
    for (const n of bad) expect(() => serializeSvg(n)).toThrowError(/invalid SVG node/);
  });

  it("rejects a backslash in any string attribute (CSS escape bypass, C-Q04)", () => {
    for (const attrs of <Array<Record<string, string>>>[
      { style: "fill:u\\72l(http://x/a)" },
      { fill: "u\\72l(#a)" },
      { "stroke-dasharray": "1\\2" },
    ]) {
      expect(() => serializeSvg({ tag: "rect", attrs })).toThrowError(/invalid SVG node/);
    }
  });

  it("allows a style without url(", () => {
    expect(serializeSvg({ tag: "rect", attrs: { style: "fill:red" } })).toBe(
      '<rect style="fill:red"/>',
    );
  });

  it("throws on a style containing any url(, even url(#id)", () => {
    for (const style of ["fill:url(#a)", "background:URL(#a)"]) {
      expect(() => serializeSvg({ tag: "rect", attrs: { style } })).toThrowError(
        /invalid SVG node/,
      );
    }
    expect(serializeSvg({ tag: "rect", attrs: { fill: "url(#a)" } })).toBe(
      '<rect fill="url(#a)"/>',
    );
  });

  it("is byte-identical across two runs in one process", () => {
    const a = serializeSvg(sample());
    const b = serializeSvg(sample());
    expect(b).toBe(a);
    const input = {
      width: 1200,
      columns: 2 as const,
      theme: themes.light,
      header: { title: "T", ask: "A", meta: "M" },
      panels: [
        { title: "p0", rationale: "r0", body: sample(), height: 100 },
        { title: "p1", rationale: "r1", body: sample(), height: 150 },
      ],
    };
    expect(serializeSvg(composeSvg(input))).toBe(serializeSvg(composeSvg(input)));
  });

  it("matches the golden file", () => {
    expectGolden("svg-basic.svg", serializeSvg(sample()));
  });
});

describe("composeSvg", () => {
  const body = (id: string): SvgNode => ({
    tag: "g",
    children: [
      {
        tag: "defs",
        children: [
          { tag: "clipPath", attrs: { id }, children: [{ tag: "rect", attrs: { width: 5 } }] },
        ],
      },
      { tag: "rect", attrs: { "clip-path": `url(#${id})`, fill: "url(#other)" } },
      { tag: "g", attrs: { id: "second", mask: `url( #${id} )` } },
      { raw: '<g id="p0-0" clip-path="url(#p0-0)"/>' },
    ],
  });
  const input = (n: number, columns: 1 | 2 | 3 | 4 = 2) => ({
    width: 1200,
    columns,
    theme: themes.dark,
    header: { title: "Title", ask: "Ask", meta: "Meta" },
    panels: Array.from({ length: n }, (_, i) => ({
      title: `panel ${i}`,
      rationale: "why",
      body: body("clip"),
      height: 100 + 50 * (i % 2),
    })),
  });

  it("computes the grid: header 72, gap, cell width, rows as tall as the tallest cell", () => {
    // Hand-computed for themes.dark (gap 16, panelPadding 12, title 15, small 11), width 1200, 2 columns,
    // panel bodies 100 / 150 / 100 px tall. These literals are NOT derived with compose.ts's formulas.
    //   title block = 12 + 15 + 4 + 11 + 8 = 50          cell width = (1200 - 3*16) / 2 = 576
    //   cells: 50+100+12 = 162, 50+150+12 = 212, 162   -> row 0 = 212, row 1 = 162
    //   row 0 y = 72 + 16 = 88; row 1 y = 88 + 212 + 16 = 316; height = 316 + 162 + 16 = 494
    expect(themes.dark.space).toEqual({ gap: 16, panelPadding: 12 });
    const node = composeSvg(input(3));
    const attrs = (node as SvgElement).attrs ?? {};
    expect(attrs["width"]).toBe(1200);
    expect(attrs["height"]).toBe(494);
    const svg = serializeSvg(node);
    expect(svg).toContain('viewBox="0 0 1200 494"');
    // header band: the first row starts 72 px + one gap down
    expect(svg).toContain('<g transform="translate(16,88)">');
    expect(svg).toContain('<g transform="translate(608,88)">');
    expect(svg).toContain('<g transform="translate(16,316)">');
    // the cell frames: 576 wide, as tall as their row
    expect(
      svg.match(/<rect fill="#[0-9a-f]{6}" height="212" rx="6"[^>]* width="576"/g),
    ).toHaveLength(2);
    expect(
      svg.match(/<rect fill="#[0-9a-f]{6}" height="162" rx="6"[^>]* width="576"/g),
    ).toHaveLength(1);
    // the body sits below the title block, inside the padding
    expect(svg.match(/<g transform="translate\(12,50\)">/g)).toHaveLength(3);
  });

  it("lays out three and four columns", () => {
    // 3 columns: cell = (1200 - 4*16)/3 = 378.67 -> second cell x = 16 + 378.67 + 16 = 410.67
    const three = serializeSvg(composeSvg(input(3, 3)));
    expect(three).toContain('<g transform="translate(16,88)">');
    expect(three).toContain('<g transform="translate(410.67,88)">');
    expect(three).toContain('<g transform="translate(805.33,88)">');
    expect((composeSvg(input(3, 3)) as SvgElement).attrs?.["height"]).toBe(72 + 16 + 212 + 16);
    // 1 column: panels stack: 88, 88 + 162 + 16, ...
    const one = serializeSvg(composeSvg(input(2, 1)));
    expect(one).toContain('<g transform="translate(16,88)">');
    expect(one).toContain('<g transform="translate(16,266)">'); // 88 + 162 + 16
  });

  it("composes a document with zero panels: header band plus one gap, and it serializes", () => {
    const node = composeSvg(input(0));
    expect((node as SvgElement).attrs?.["height"]).toBe(88); // 72 + 16
    const svg = serializeSvg(node);
    expect(svg).toContain('height="88"');
    expect(svg).toContain("Title");
    expect(svg).not.toContain("translate(");
  });

  it("keeps duplicate ids in one body equal (first-occurrence rule) and rewrites their references", () => {
    const dup: SvgNode = {
      tag: "g",
      children: [
        { tag: "rect", attrs: { id: "a", fill: "url(#b)" } },
        { tag: "rect", attrs: { id: "b" } },
        { tag: "rect", attrs: { id: "a", "clip-path": "url(#a)" } },
      ],
    };
    const svg = serializeSvg(
      composeSvg({ ...input(1), panels: [{ title: "t", rationale: "r", body: dup, height: 10 }] }),
    );
    expect(svg).toContain('<rect fill="url(#p0-e1)" id="p0-e0"/>');
    expect(svg).toContain('<rect id="p0-e1"/>');
    expect(svg).toContain('<rect clip-path="url(#p0-e0)" id="p0-e0"/>');
    expect(svg).not.toContain("p0-e2");
  });

  it("rewrites a url(#X) that comes before the element that defines X", () => {
    const body: SvgNode = {
      tag: "g",
      children: [
        { tag: "rect", attrs: { fill: "url(#late)" } },
        { tag: "linearGradient", attrs: { id: "late" } },
      ],
    };
    const svg = serializeSvg(
      composeSvg({ ...input(1), panels: [{ title: "t", rationale: "r", body, height: 10 }] }),
    );
    expect(svg).toContain('<rect fill="url(#p0-e0)"/>');
    expect(svg).toContain('<linearGradient id="p0-e0"/>');
  });

  it("namespaces a numeric id and its references", () => {
    const body: SvgNode = {
      tag: "g",
      children: [
        { tag: "clipPath", attrs: { id: 7 } },
        { tag: "rect", attrs: { "clip-path": "url(#7)" } },
      ],
    };
    const svg = serializeSvg(
      composeSvg({ ...input(1), panels: [{ title: "t", rationale: "r", body, height: 10 }] }),
    );
    expect(svg).toContain('<clipPath id="p0-e0"/>');
    expect(svg).toContain('<rect clip-path="url(#p0-e0)"/>');
    expect(svg).not.toContain('id="7"');
  });

  it("rewrites panel-body ids to p<panelIndex>-e<n> and url(#…) references, leaving SvgRaw alone", () => {
    const svg = serializeSvg(composeSvg(input(2)));
    expect(svg).toContain('<clipPath id="p0-e0">');
    expect(svg).toContain('<clipPath id="p1-e0">');
    expect(svg).toContain('clip-path="url(#p0-e0)"');
    expect(svg).toContain('clip-path="url(#p1-e0)"');
    expect(svg).toContain('id="p0-e1"');
    expect(svg).toContain('mask="url(#p1-e0)"');
    // unknown references are untouched; raw ids keep the renderOptionSvg namespace
    expect(svg).toContain('fill="url(#other)"');
    expect(
      svg.match(
        /<g clip-path="url\(#p0-0\)" id="p0-0"\/>|<g id="p0-0" clip-path="url\(#p0-0\)"\/>/g,
      ),
    ).toHaveLength(2);
    expect(svg).not.toContain('id="clip"');
    expect(svg).not.toContain('id="second"');
  });

  it("does not mutate its input", () => {
    const i = input(1);
    const before = JSON.stringify(i);
    composeSvg(i);
    expect(JSON.stringify(i)).toBe(before);
  });

  it("matches the golden file", () => {
    expectGolden("svg-compose.svg", serializeSvg(composeSvg(input(3))));
  });

  it("cuts over-long text with an ellipsis at a pinned length", () => {
    // 4 columns: cell = (1200 - 5*16)/4 = 280, text width = 280 - 24 = 256; title font 15 px at 0.6 em per
    // glyph = 9 px -> floor(256/9) = 28 glyphs fit; a longer title keeps 27 glyphs plus the ellipsis.
    const cut = (len: number): string => {
      const i = input(1, 4);
      i.panels[0]!.title = "x".repeat(len);
      return serializeSvg(composeSvg(i));
    };
    expect(cut(500)).toContain(`>${"x".repeat(27)}…</text>`);
    expect(cut(29)).toContain(`>${"x".repeat(27)}…</text>`);
    expect(cut(28)).toContain(`>${"x".repeat(28)}</text>`);
    expect(cut(500)).not.toContain("x".repeat(28));
  });

  it("cuts by code point, never splitting a surrogate pair (C-Q05)", () => {
    const i = input(1, 4);
    i.panels[0]!.title = "😀".repeat(40);
    const out = serializeSvg(composeSvg(i));
    expect(out).toContain(`>${"😀".repeat(27)}…</text>`);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});
