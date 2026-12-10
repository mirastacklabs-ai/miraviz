/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { MiravizError, canonicalJson, formatTime, serializeSvg } from "@miraviz/core";
import type { LogData, LogEntry, PanelConfig, PanelData, TableData } from "@miraviz/core";
import { getTheme } from "@miraviz/themes";
import {
  TABLE_WIDGET_JS,
  logTableData,
  logTableNotice,
  renderPage,
  renderTableSvg,
} from "../src/index.js";
import { HOSTILE, config, pageData, widgetPanel } from "./fixtures.js";

const TR = { truncated: false, hits: [] } as unknown as LogData["truncation"];
const T0 = Date.UTC(2026, 0, 1);

function logs(n: number, over: (i: number) => Partial<LogEntry> = () => ({})): LogData {
  const levels = ["ERROR", "warning", "info", "debug", undefined];
  const entries: LogEntry[] = [];
  for (let i = 0; i < n; i++)
    entries.push({
      ts: T0 + (n - i) * 1000,
      ...(levels[i % 5] !== undefined ? { level: levels[i % 5] as string } : {}),
      labels: { svc: i % 2 ? "b" : "a", app: "x" },
      message: `line ${i}`,
      ...over(i),
    });
  return { kind: "log", entries, truncation: TR };
}

describe("logTableData", () => {
  it("columns, normalized level dict, label dict, newest first", () => {
    const t = logTableData(logs(4), { messageMax: 500 });
    expect(t.columns.map((c) => [c.key, c.type])).toEqual([
      ["ts", "time"],
      ["level", "level"],
      ["message", "text"],
      ["labels", "text"],
    ]);
    expect(t.columns[1]!.dict).toEqual(["debug", "error", "info", "warn"]);
    expect(t.columns[3]!.dict).toEqual(["app=x svc=a", "app=x svc=b"]);
    expect(t.rows[0]).toEqual([T0 + 4000, 1, "line 0", 0]);
    expect(t.rows[1]).toEqual([T0 + 3000, 3, "line 1", 1]);
    expect(t.totalRows).toBe(4);
    expect(t.truncated).toBe(false);
  });
  it("level dict contains 'unknown' for missing or odd levels", () => {
    const t = logTableData(logs(5), { messageMax: 500 });
    expect(t.columns[1]!.dict).toContain("unknown");
  });
  it("caps rows (newest kept), cuts messages, flags truncation", () => {
    const t = logTableData(
      logs(10, () => ({ message: "x".repeat(50) })),
      { maxRows: 3, messageMax: 10 },
    );
    expect(t.rows).toHaveLength(3);
    expect(t.rows[0]![0]).toBe(T0 + 10_000);
    expect(t.rows.every((r) => (r[2] as string).length === 10)).toBe(true);
    expect(t.totalRows).toBe(10);
    expect(t.truncated).toBe(true);
  });
  it("does not split a surrogate pair when cutting", () => {
    const t = logTableData(
      logs(1, () => ({ message: "ab\u{1F600}cd" })),
      { messageMax: 4 },
    );
    expect(t.rows[0]![2]).toBe("ab…");
  });
  it("maxBytes: canonical JSON stays within the cap, newest rows first", () => {
    const d = logs(2000, (i) => ({ message: `message number ${i} `.repeat(5) }));
    const cap = 40_000;
    const t = logTableData(d, { maxBytes: cap, messageMax: 2000 });
    expect(Buffer.byteLength(canonicalJson(t))).toBeLessThanOrEqual(cap);
    expect(t.rows.length).toBeGreaterThan(100);
    expect(t.rows.length).toBeLessThan(2000);
    expect(t.truncated).toBe(true);
    expect(t.rows[0]![0]).toBe(d.entries[0]!.ts);
  });
  it("empty log", () => {
    const t = logTableData(logs(0), { messageMax: 5 });
    expect(t.rows).toEqual([]);
    expect(t.totalRows).toBe(0);
    expect(t.truncated).toBe(false);
  });
  it("notice: 'showing <rows> of <total> lines' with thousands separators, only when capped", () => {
    const capped: TableData = { columns: [], rows: [], totalRows: 100000, truncated: true };
    capped.rows = new Array(10000).fill([]) as never;
    expect(logTableNotice(capped)).toBe("showing 10,000 of 100,000 lines");
    expect(logTableNotice({ ...capped, truncated: false })).toBeNull();
  });
  it("is deterministic", () => {
    const a = canonicalJson(logTableData(logs(300), { maxRows: 100, messageMax: 20 }));
    expect(canonicalJson(logTableData(logs(300), { maxRows: 100, messageMax: 20 }))).toBe(a);
  });
});

describe("size (D-11): 100k log lines", () => {
  it("snapshot table payload and page stay under 3 MB with the 10k cap", () => {
    const n = 100_000;
    const d = logs(n, (i) => ({
      message: `GET /api/v1/orders/${i} 200 ${i % 97}ms trace=abcdef0123456789abcdef${i}`,
      labels: { app: "checkout", pod: `checkout-${i % 20}`, ns: "prod" },
    }));
    const t = logTableData(d, { maxRows: 10_000, messageMax: 500 });
    expect(t.rows).toHaveLength(10_000);
    expect(t.totalRows).toBe(n);
    const panel = widgetPanel("t", "table");
    const pd = pageData([panel]);
    pd.panels["t"] = {
      truncation: TR as never,
      range: null,
      notices: [logTableNotice(t)!],
      warnings: [],
      widget: t,
    };
    const html = renderPage({
      mode: "snapshot",
      config: config([panel]),
      data: pd,
      version: "0.0.0-test",
    });
    console.log(`100k lines: table JSON ${canonicalJson(t).length} B, page ${html.length} B`);
    expect(Buffer.byteLength(html)).toBeLessThan(3 * 1024 * 1024);
    expect(html).toContain("showing 10,000 of 100,000 lines");
    expect(
      renderPage({ mode: "snapshot", config: config([panel]), data: pd, version: "0.0.0-test" }),
    ).toBe(html);
  });
});

describe("renderTableSvg", () => {
  const theme = getTheme("light");
  const t = logTableData(logs(80), { messageMax: 500 });
  it("renders header plus at most maxRows rows (default 50), deterministic, serializable", () => {
    const n = renderTableSvg(t, theme, 600);
    const s = serializeSvg(n);
    expect(s).toBe(serializeSvg(renderTableSvg(t, theme, 600)));
    const texts = (s.match(/<text/g) ?? []).length;
    expect(texts).toBe(4 + 50 * 4 - countEmpty(t, 50));
    expect(s).toContain("line 0");
    expect(s).not.toContain("line 50<");
    const few = serializeSvg(renderTableSvg(t, theme, 600, 5));
    expect(few).toContain("line 4");
    expect(few).not.toContain("line 5<");
  });
  it("level cells use level colours; time is formatTime(ms)", () => {
    const s = serializeSvg(renderTableSvg(t, theme, 600, 5));
    expect(s).toContain(theme.levels.error);
    expect(s).toContain(formatTime(t.rows[0]![0] as number, "ms"));
  });
  it("hostile text is escaped and no element is injected", () => {
    const h = logTableData(
      logs(2, () => ({ message: HOSTILE, labels: { [HOSTILE]: HOSTILE }, level: HOSTILE })),
      { messageMax: 500 },
    );
    const s = serializeSvg(renderTableSvg(h, theme, 2000));
    expect(s).not.toContain("<img");
    expect(s).not.toContain("</script>");
    expect(s).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(s.match(/<[a-zA-Z]+/g)!.every((m) => /^<(svg|g|rect|text|clipPath|line)$/.test(m))).toBe(
      true,
    );
  });
  it("empty table renders a header only", () => {
    const e = logTableData(logs(0), { messageMax: 5 });
    expect(() => serializeSvg(renderTableSvg(e, theme, 600))).not.toThrow();
  });
});

function countEmpty(t: TableData, max: number): number {
  let n = 0;
  for (const r of t.rows.slice(0, max)) for (const v of r) if (v === null || v === "") n++;
  return n;
}

// ---------- fake DOM for the widget ----------
class WEl {
  textContent: string | null = null;
  className = "";
  value = "";
  scrollTop = 0;
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: WEl[] = [];
  handlers: Record<string, Array<(e: any) => void>> = {};
  constructor(public tag: string) {}
  appendChild(c: WEl): WEl {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: WEl[]): void {
    this.children = c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs[n] = v;
  }
  addEventListener(t: string, h: (e: any) => void): void {
    (this.handlers[t] ??= []).push(h);
  }
  fire(t: string, e: any = {}): void {
    for (const h of this.handlers[t] ?? []) h({ preventDefault() {}, ...e });
  }
  find(cls: string): WEl | null {
    for (const c of this.children) {
      if (c.className.split(" ").includes(cls)) return c;
      const r = c.find(cls);
      if (r) return r;
    }
    return null;
  }
  all(): WEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
}

function mount(t: TableData, height = 300, tokens = getTheme("light")) {
  const created: WEl[] = [];
  const doc = {
    createElement(tag: string) {
      const e = new WEl(tag);
      created.push(e);
      return e;
    },
  };
  const win: any = {};
  new Function("window", "document", TABLE_WIDGET_JS)(win, doc);
  const el = new WEl("div");
  const cfg = { id: "t", height } as unknown as PanelConfig;
  const data = { widget: t, notices: ["showing x"] } as unknown as PanelData;
  win.miravizWidgets.table(el, data, cfg, tokens);
  const vp = el.find("mv-table-viewport")!;
  const rowEls = () => el.all().filter((e) => e.className.split(" ").includes("mv-table-row"));
  return { el, vp, rowEls, created, tokens };
}

describe("table widget (fake DOM)", () => {
  const big = logTableData(logs(10_000), { messageMax: 500 });
  it("registers window.miravizWidgets.table", () => {
    const win: any = {};
    new Function("window", "document", TABLE_WIDGET_JS)(win, {});
    expect(typeof win.miravizWidgets.table).toBe("function");
  });
  it("renders only the visible rows (windowed), not all 10 000", () => {
    const { vp, rowEls, el, tokens } = mount(big, 300);
    const n = rowEls().length;
    expect(n).toBeGreaterThan(5);
    expect(n).toBeLessThan(60);
    expect(el.all().length).toBeLessThan(600);
    const inner = vp.children[0]!;
    expect(inner.style["height"] ?? inner.attrs["style"]).toContain(
      `${10_000 * tokens.size.tableRowHeight}px`,
    );
    const first = rowEls()[0]!
      .all()
      .map((c) => c.textContent);
    expect(first).toContain("line 0");
  });
  it("scrolling moves the window; far rows appear, early rows go away", () => {
    const { vp, rowEls, tokens } = mount(big, 300);
    vp.scrollTop = 5000 * tokens.size.tableRowHeight;
    vp.fire("scroll");
    const texts = rowEls().flatMap((r) => r.all().map((c) => c.textContent));
    expect(texts).toContain("line 5000");
    expect(texts).not.toContain("line 0");
    expect(rowEls().length).toBeLessThan(60);
  });
  it("keyboard: arrows, page, home, end", () => {
    const { vp, tokens } = mount(big, 300);
    const rh = tokens.size.tableRowHeight;
    expect(vp.attrs["tabindex"]).toBe("0");
    vp.fire("keydown", { key: "ArrowDown" });
    expect(vp.scrollTop).toBe(rh);
    vp.fire("keydown", { key: "ArrowUp" });
    expect(vp.scrollTop).toBe(0);
    vp.fire("keydown", { key: "PageDown" });
    expect(vp.scrollTop).toBeGreaterThan(rh);
    vp.fire("keydown", { key: "End" });
    expect(vp.scrollTop).toBeGreaterThan(9_000 * rh);
    vp.fire("keydown", { key: "Home" });
    expect(vp.scrollTop).toBe(0);
    vp.fire("keydown", { key: "ArrowUp" });
    expect(vp.scrollTop).toBe(0);
  });
  it("level cells use level colours", () => {
    const { rowEls, tokens } = mount(big, 300);
    const cells = rowEls()[0]!.children;
    expect(cells[1]!.textContent).toBe("error");
    expect(cells[1]!.attrs["style"]).toContain(tokens.levels.error);
    expect(cells[0]!.textContent).toBe(formatTime(big.rows[0]![0] as number, "ms"));
  });
  it("filter: case-insensitive substring over text columns; scroll resets; clear restores", () => {
    const { el, vp, rowEls } = mount(big, 300);
    const box = el.find("mv-table-filter")!;
    vp.scrollTop = 2000;
    box.value = "LINE 77";
    box.fire("input");
    expect(vp.scrollTop).toBe(0);
    const texts = rowEls().map((r) => r.children[2]!.textContent);
    expect(texts[0]).toBe("line 77");
    expect(texts.every((x) => x!.includes("line 77"))).toBe(true);
    box.value = "WARN"; // level column is searched too
    box.fire("input");
    expect(rowEls()[0]!.children[1]!.textContent).toBe("warn");
    box.value = "zzz-no-match";
    box.fire("input");
    expect(rowEls()).toHaveLength(0);
    box.value = "";
    box.fire("input");
    expect(rowEls().length).toBeGreaterThan(5);
  });
  it("does not render notices (the shell does, D-28)", () => {
    const { el } = mount(big, 300);
    expect(el.all().some((e) => (e.textContent ?? "").includes("showing x"))).toBe(false);
  });
  it("empty table renders without rows and without throwing", () => {
    const { rowEls } = mount({ columns: big.columns, rows: [], totalRows: 0, truncated: false });
    expect(rowEls()).toHaveLength(0);
  });
  it("hostile messages, labels and levels land only in textContent / title (no element injected)", () => {
    const h = logTableData(
      logs(3, () => ({ message: HOSTILE, labels: { k: HOSTILE }, level: HOSTILE })),
      { messageMax: 500 },
    );
    const { el, created, rowEls } = mount(h, 300);
    expect(rowEls()).toHaveLength(3);
    const texts = el.all().map((e) => e.textContent);
    expect(texts).toContain(HOSTILE);
    expect(texts).toContain(`k=${HOSTILE}`);
    const tags = new Set(created.map((c) => c.tag));
    expect([...tags].every((x) => ["div", "input", "span", "p"].includes(x))).toBe(true);
    for (const e of created)
      for (const a of Object.keys(e.attrs)) expect(a).not.toMatch(/^on|^href$|^src$/);
    // level text outside the fixed level list never reaches a style attribute
    expect(created.every((c) => !(c.attrs["style"] ?? "").includes("<"))).toBe(true);
  });
  it("is deterministic: same input gives the same script text and rows", () => {
    expect(TABLE_WIDGET_JS).toBe(TABLE_WIDGET_JS);
    const a = mount(big, 300)
      .rowEls()
      .map((r) => r.all().map((c) => c.textContent));
    const b = mount(big, 300)
      .rowEls()
      .map((r) => r.all().map((c) => c.textContent));
    expect(a).toEqual(b);
  });
});

describe("page with a table panel", () => {
  it("inlines only the table widget script, safely", () => {
    const panel = widgetPanel("t", "table");
    const html = renderPage({
      mode: "snapshot",
      config: config([panel]),
      data: pageData([panel]),
      version: "0.0.0-test",
    });
    expect(html).toContain("miravizWidgets.table");
    expect(html).not.toContain("miravizWidgets.flame");
    expect(TABLE_WIDGET_JS).not.toMatch(/<\/script|<!--/i);
  });
});

// ---------- LG3 review fixes (Q01-Q11, D-75, D-76) ----------
describe("logTableData caps (Q01)", () => {
  it("defaults to the snapshot caps: 10k rows, 500-unit messages", () => {
    const t = logTableData(logs(10_050, () => ({ message: "x" })));
    expect(t.rows).toHaveLength(10_000);
    expect(t.truncated).toBe(true);
    const long = logTableData(logs(2, () => ({ message: "x".repeat(900) })));
    expect((long.rows[0]![2] as string).length).toBe(500);
    expect(long.rows[0]![2]).toBe(`${"x".repeat(499)}…`); // D-188
    const fit = logTableData(logs(1, () => ({ message: "y".repeat(500) })));
    expect(fit.rows[0]![2]).toBe("y".repeat(500));
    expect(logTableData(logs(3)).rows).toHaveLength(3);
  });
  it("live messages cut to 2000 units end with an ellipsis (D-188)", () => {
    const t = logTableData(
      logs(1, () => ({ message: "z".repeat(2500) })),
      {
        maxBytes: 16_777_216,
        messageMax: 2000,
      },
    );
    expect(t.rows[0]![2]).toBe(`${"z".repeat(1999)}…`);
  });
  it("rejects NaN, negative and non-integer caps with E_INTERNAL", () => {
    for (const caps of [
      { maxRows: Number.NaN },
      { maxRows: -1 },
      { maxRows: 1.5 },
      { maxBytes: -5 },
      { maxPageBytes: Number.NaN },
      { messageMax: -1 },
      { messageMax: 2.5 },
    ]) {
      let code = "";
      try {
        logTableData(logs(2), caps);
      } catch (e) {
        code = (e as MiravizError).diagnostics[0]?.code ?? "";
      }
      expect(code).toBe("E_INTERNAL");
    }
  });
  it("a live cap (maxBytes) has no default row cap", () => {
    const t = logTableData(
      logs(10_500, () => ({ message: "m" })),
      { maxBytes: 16_777_216 },
    );
    expect(t.rows).toHaveLength(10_500);
  });
});

describe("logTableData ordering and cut (Q05, Q06)", () => {
  it("keeps the newest rows in input order (input is newest first)", () => {
    const d = logs(10, (i) => ({ message: `m${i}` }));
    const t = logTableData(d, { maxRows: 3, messageMax: 500 });
    expect(t.rows.map((r) => r[2])).toEqual(["m0", "m1", "m2"]);
    expect(t.rows.map((r) => r[0])).toEqual(d.entries.slice(0, 3).map((e) => e.ts));
    expect(t.totalRows).toBe(10);
  });
  it("the message cut ends with an ellipsis (D-188) and never splits a surrogate pair", () => {
    const t = logTableData(
      logs(1, () => ({ message: "ab\u{1F600}cd" })),
      { messageMax: 4 },
    );
    expect(t.rows[0]![2]).toBe("ab…");
    const u = logTableData(
      logs(1, () => ({ message: "abcdef" })),
      { messageMax: 3 },
    );
    expect(u.rows[0]![2]).toBe("ab…");
  });
});

describe("snapshot page budget (Q02, D-75)", () => {
  it("10k rows of 500 '<' stay within the budget and the page is under 3 MB", () => {
    const d = logs(10_000, () => ({ message: "<".repeat(500) }));
    const t = logTableData(d, { messageMax: 500 });
    expect(t.rows.length).toBeLessThan(10_000);
    expect(t.rows.length).toBeGreaterThan(500);
    const panel = widgetPanel("t", "table");
    const pd = pageData([panel]);
    pd.panels["t"] = {
      truncation: TR as never,
      range: null,
      notices: [logTableNotice(t)!],
      warnings: [],
      widget: t,
    };
    const html = renderPage({
      mode: "snapshot",
      config: config([panel]),
      data: pd,
      version: "0.0.0-test",
    });
    expect(Buffer.byteLength(html)).toBeLessThan(3 * 1024 * 1024);
    expect(html).toMatch(/showing [\d,]+ of 10,000 lines/);
    expect(logTableNotice(t)).toBe(
      `showing ${String(t.rows.length).replace(/\B(?=(\d{3})+$)/, ",")} of 10,000 lines`,
    );
  });
  it("maxPageBytes counts U+2028 and ampersands as six bytes each", () => {
    const d = logs(100, () => ({ message: " &".repeat(100) }));
    const t = logTableData(d, { maxPageBytes: 20_000 });
    expect(t.rows.length).toBeGreaterThan(0);
    expect(t.rows.length).toBeLessThan(20);
  });
});

describe("logTableNotice (Q03, Q04, D-76)", () => {
  const cutTable = logTableData(logs(20), { maxRows: 5 });
  it("is null when nothing was cut", () => {
    expect(logTableNotice(logTableData(logs(2)))).toBeNull();
  });
  it("shows shown/total, and says when the fetch itself hit a limit", () => {
    expect(logTableNotice(cutTable)).toBe("showing 5 of 20 lines");
    expect(logTableNotice(cutTable, true)).toBe("showing 5 of 20 lines (fetch hit a limit)");
  });
});

describe("renderTableSvg narrow width (Q07)", () => {
  it("the rest columns keep a positive width when width is below the fixed columns", () => {
    const t = logTableData(logs(3, () => ({ message: "hello world" })));
    const s = serializeSvg(renderTableSvg(t, getTheme("light"), 100, 3));
    expect(s).toContain("hello");
  });
});

describe("table widget DOM (Q09-Q11)", () => {
  const big = logTableData(logs(10_000), { messageMax: 500 });
  it("visible window = ceil(viewport/rowH) + 2 * overscan 8 at the top, and End shows the last row", () => {
    const { vp, rowEls, tokens } = mount(big, 300);
    const rh = tokens.size.tableRowHeight;
    const vh = Math.max(rh, 300 - 28 - rh);
    expect(rowEls().length).toBe(Math.ceil(vh / rh) + 8);
    vp.fire("keydown", { key: "End" });
    expect(vp.scrollTop).toBe(10_000 * rh - vh);
    const texts = rowEls().map((r) => r.children[2]!.textContent);
    expect(texts[texts.length - 1]).toBe("line 9999");
    expect(rowEls().length).toBeLessThanOrEqual(Math.ceil(vh / rh) + 8 + 1);
    vp.fire("keydown", { key: "ArrowDown" });
    expect(vp.scrollTop).toBe(10_000 * rh - vh);
    vp.fire("keydown", { key: "Home" });
    expect(vp.scrollTop).toBe(0);
  });
  it("ARIA: rows, cells, rowindex and rowcount", () => {
    const { vp, rowEls, el } = mount(big, 300);
    const r = rowEls()[1]!;
    expect(r.attrs["role"]).toBe("row");
    expect(r.attrs["aria-rowindex"]).toBe("3");
    expect(r.children[0]!.attrs["role"]).toBe("cell");
    expect(vp.attrs["aria-rowcount"]).toBe("10001");
    expect(el.find("mv-table-head")!.attrs["role"]).toBe("row");
  });
  it("header and body reserve the same scrollbar gutter", () => {
    const { vp, el } = mount(big, 300);
    expect(vp.attrs["style"]).toContain("scrollbar-gutter:stable");
    expect(el.find("mv-table-head")!.attrs["style"]).toContain("scrollbar-gutter:stable");
  });
  it("hostile message never becomes markup: only textContent, title or a safe style", () => {
    const h = logTableData(logs(2, () => ({ message: HOSTILE.repeat(5) })));
    const { el, created } = mount(h, 300);
    const texts = el.all().map((e) => e.textContent);
    expect(texts).toContain(HOSTILE.repeat(5));
    const tags = new Set(created.map((c) => c.tag));
    expect([...tags].every((x) => ["div", "input", "span", "p"].includes(x))).toBe(true);
    for (const c of created)
      for (const [k, v] of Object.entries(c.attrs)) if (v.includes("<")) expect(k).toBe("title");
  });
});

describe("renderTableSvg duration cells (C2-Q07)", () => {
  it("never prints exponent notation", () => {
    const t = {
      columns: [{ key: "d", label: "Duration", type: "duration" as const }],
      rows: [[1e21], [1.5e-7], [12.5]],
      totalRows: 3,
      truncated: false,
    };
    const s = serializeSvg(renderTableSvg(t, getTheme("light"), 600));
    const texts = [...s.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1] as string);
    expect(texts.length).toBeGreaterThan(3);
    for (const x of texts) expect(x, x).not.toMatch(/\de[+-]?\d/);
  });
});
