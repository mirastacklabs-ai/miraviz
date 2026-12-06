import type { Doc, El, EchartsApi, EchartsInstance, FetchFn, Win } from "../src/browser/types.js";

export class FakeEl implements El {
  textContent: string | null = null;
  className = "";
  style: { height?: string } = {};
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<() => void>> = {};
  constructor(public tag: string) {}
  appendChild(c: El): El {
    this.children.push(c as FakeEl);
    return c;
  }
  insertBefore(c: El, ref: El | null): El {
    const i = ref === null ? -1 : this.children.indexOf(ref as FakeEl);
    if (i < 0) this.children.push(c as FakeEl);
    else this.children.splice(i, 0, c as FakeEl);
    return c;
  }
  replaceChildren(...c: El[]): void {
    this.children = c as FakeEl[];
  }
  setAttribute(n: string, v: string): void {
    this.attrs[n] = v;
  }
  querySelector(sel: string): El | null {
    const cls = sel.slice(1);
    const walk = (e: FakeEl): FakeEl | null => {
      for (const c of e.children) {
        if (c.className.split(" ").includes(cls)) return c;
        const r = walk(c);
        if (r) return r;
      }
      return null;
    };
    return walk(this);
  }
  addEventListener(t: string, l: () => void): void {
    (this.listeners[t] ??= []).push(l);
  }
  /** All text below this element, depth first. */
  text(): string {
    return [this.textContent ?? "", ...this.children.map((c) => c.text())].join("|");
  }
}

export class FakeDoc implements Doc {
  byId = new Map<string, FakeEl>();
  created: FakeEl[] = [];
  createElement(tag: string): El {
    const e = new FakeEl(tag);
    this.created.push(e);
    return e;
  }
  getElementById(id: string): El | null {
    return this.byId.get(id) ?? null;
  }
  json(id: string, value: unknown): void {
    const e = new FakeEl("script");
    e.textContent = JSON.stringify(value);
    this.byId.set(id, e);
  }
  panel(id: string): { section: FakeEl; body: FakeEl } {
    const section = new FakeEl("section");
    const body = new FakeEl("div");
    body.className = "mv-body";
    section.appendChild(body);
    this.byId.set(`mv-panel-${id}`, section);
    return { section, body };
  }
}

export interface Calls {
  init: Array<{ el: El; theme: null; opts: unknown; chart: FakeChart }>;
  connect: string[];
}
export class FakeChart implements EchartsInstance {
  group = "";
  options: unknown[] = [];
  disposed = 0;
  resized = 0;
  setOption(o: unknown): void {
    this.options.push(o);
  }
  resize(): void {
    this.resized++;
  }
  dispose(): void {
    this.disposed++;
  }
}
export function fakeEcharts(): { api: EchartsApi; calls: Calls } {
  const calls: Calls = { init: [], connect: [] };
  const api: EchartsApi = {
    init(el, theme, opts) {
      const chart = new FakeChart();
      calls.init.push({ el, theme, opts, chart });
      return chart;
    },
    connect(g) {
      calls.connect.push(g);
    },
  };
  return { api, calls };
}

export function fakeWin(search = "", echarts?: EchartsApi) {
  const replaced: string[] = [];
  const listeners: Record<string, Array<() => void>> = {};
  const win: Win = {
    location: { search, pathname: "/" },
    history: { replaceState: (_s, _t, url) => void replaced.push(url) },
    addEventListener: (t, l) => void (listeners[t] ??= []).push(l),
    miravizWidgets: {},
    ...(echarts ? { echarts } : {}),
  };
  return { win, replaced, listeners };
}

export type { FetchFn };
