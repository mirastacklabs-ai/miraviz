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

  it("allows a style without url(", () => {
    expect(serializeSvg({ tag: "rect", attrs: { style: "fill:red" } })).toBe(
      '<rect style="fill:red"/>',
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
    const node = composeSvg(input(3));
    const attrs = (node as SvgElement).attrs ?? {};
    const t = themes.dark;
    const gap = t.space.gap;
    const titleBlock = t.space.panelPadding + t.font.sizeTitle + 4 + t.font.sizeSmall + 8;
    const rowH = (h: number): number => titleBlock + h + t.space.panelPadding;
    expect(attrs["width"]).toBe(1200);
    expect(attrs["height"]).toBe(72 + gap + rowH(150) + gap + rowH(100) + gap);
    const svg = serializeSvg(node);
    const cell = (1200 - 3 * gap) / 2;
    expect(svg).toContain(`translate(${gap},${72 + gap})`);
    expect(svg).toContain(`translate(${gap + cell + gap},${72 + gap})`);
    expect(svg).toContain(`translate(${gap},${72 + gap + rowH(150) + gap})`);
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

  it("cuts over-long text with an ellipsis", () => {
    const i = input(1, 4);
    i.panels[0]!.title = "x".repeat(500);
    expect(serializeSvg(composeSvg(i))).toContain("…");
  });
});
