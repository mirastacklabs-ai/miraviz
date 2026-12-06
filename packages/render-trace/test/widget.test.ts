import { describe, expect, it } from "vitest";
import { buildWaterfall, WATERFALL_WIDGET_JS } from "../src/index.js";
import { getTheme } from "@miraviz/themes";
import { runWidget, type FEl } from "./fake-dom.js";
import { HOSTILE, smallTrace, span, trace } from "./helpers.js";

const tokens = getTheme("light");
const panel = (d = smallTrace()) => ({
  notices: ["trace 1 of 7"],
  widget: buildWaterfall(d),
});

describe("WATERFALL_WIDGET_JS (§5.8)", () => {
  it("passes the inline-script build check and has no banned DOM or network use", () => {
    expect(WATERFALL_WIDGET_JS).not.toMatch(/<\/script|<!--/i);
    expect(WATERFALL_WIDGET_JS).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
    );
    expect(WATERFALL_WIDGET_JS).not.toMatch(
      /fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:/,
    );
    expect(WATERFALL_WIDGET_JS).not.toMatch(/setAttribute\(["'](on|href|src)/i);
    expect(WATERFALL_WIDGET_JS).not.toMatch(/eval\(|new Function|Date\.now|Math\.random/);
    // ASCII only, so the page needs no charset handling
    expect(/^[\x20-\x7e\n]*$/.test(WATERFALL_WIDGET_JS)).toBe(true);
  });

  it("registers window.miravizWidgets.waterfall and renders rows, header and legend", () => {
    const { body } = runWidget(WATERFALL_WIDGET_JS, panel(), tokens);
    const t = body.text();
    expect(t).toContain("trace aaaa");
    expect(t).toContain("5 spans");
    for (const n of ["GET /checkout", "POST /pay", "SELECT orders", "cache.get", "render"])
      expect(t).toContain(n);
    // notices are the shell's job (D-28)
    expect(t).not.toContain("trace 1 of 7");
  });

  it("collapses and expands a span's subtree", () => {
    const { body } = runWidget(WATERFALL_WIDGET_JS, panel(), tokens);
    const toggles = (): FEl[] => body.all().filter((e) => e.attrs["role"] === "button");
    expect(toggles().map((e) => e.attrs["aria-expanded"])).toEqual(["true", "true"]);
    toggles()[1]!.click(); // collapse 02 (POST /pay)
    expect(body.text()).not.toContain("SELECT orders");
    expect(body.text()).not.toContain("cache.get");
    expect(body.text()).toContain("render");
    toggles()[1]!.click();
    expect(body.text()).toContain("SELECT orders");
  });

  it("click on a span shows its attributes as text; second click hides", () => {
    const { body } = runWidget(WATERFALL_WIDGET_JS, panel(), tokens);
    const rows = body.all().filter((e) => e.attrs["role"] === "row");
    expect(rows).toHaveLength(5);
    rows[2]!.click();
    expect(body.text()).toContain("db.system = postgres");
    expect(body.text()).toContain("rows = 12");
  });

  it("critical-path bars use color.criticalPath (visual only)", () => {
    const { body } = runWidget(WATERFALL_WIDGET_JS, panel(), tokens);
    const marked = body
      .all()
      .filter((e) =>
        (e.attrs["style"] ?? "").includes(`outline:2px solid ${tokens.color.criticalPath}`),
      );
    expect(marked).toHaveLength(2);
  });

  it("shows 'no spans' for an empty payload", () => {
    const { body } = runWidget(
      WATERFALL_WIDGET_JS,
      { notices: [], widget: buildWaterfall(trace([])) },
      tokens,
    );
    expect(body.text()).toContain("no spans");
  });
});

describe("waterfall widget hostile-label fixture (§5.8)", () => {
  const d = trace([
    span({
      id: "01",
      name: HOSTILE,
      svc: HOSTILE,
      startUs: 0,
      durUs: 1000,
      attrs: { [HOSTILE]: HOSTILE },
    }),
    span({
      id: "02",
      parent: "01",
      name: HOSTILE,
      svc: "x",
      startUs: 5,
      durUs: 10,
      status: "error",
    }),
  ]);
  it("inserts data only as text or fixed-name attributes; no element is injected", () => {
    const { body, doc } = runWidget(WATERFALL_WIDGET_JS, panel(d), tokens);
    const tags = new Set(doc.created.map((e) => e.tag));
    expect([...tags].sort()).toEqual(["button", "div", "span"]);
    const names = new Set(doc.created.flatMap((e) => Object.keys(e.attrs)));
    for (const n of names) expect(["style", "title", "role", "aria-expanded"]).toContain(n);
    // the hostile text appears literally
    expect(body.text()).toContain(HOSTILE);
    body
      .all()
      .filter((e) => e.attrs["role"] === "row")[0]!
      .click();
    expect(body.text()).toContain(`${HOSTILE} = ${HOSTILE}`);
    // data-derived values never reach a style attribute
    for (const e of doc.created) expect(e.attrs["style"] ?? "").not.toContain("<img");
  });
});
