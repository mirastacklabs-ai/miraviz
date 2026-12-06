// Minimal DOM for driving the widget script: records elements, attributes, text and listeners.
export class FEl {
  textContent: string | null = null;
  children: FEl[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(ev?: unknown) => void>> = {};
  constructor(
    public tag: string,
    public ownerDocument: FDoc,
  ) {}
  appendChild(c: FEl): FEl {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: FEl[]): void {
    this.children = c;
  }
  setAttribute(n: string, v: string): void {
    this.attrs[n] = v;
  }
  addEventListener(t: string, l: (ev?: unknown) => void): void {
    (this.listeners[t] ??= []).push(l);
  }
  click(): void {
    for (const l of this.listeners["click"] ?? []) l({ stopPropagation() {} });
  }
  all(): FEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  text(): string {
    return this.all()
      .map((e) => e.textContent ?? "")
      .join("\n");
  }
}
export class FDoc {
  created: FEl[] = [];
  createElement(tag: string): FEl {
    const e = new FEl(tag, this);
    this.created.push(e);
    return e;
  }
}
export function runWidget(
  src: string,
  data: unknown,
  tokens: unknown,
): { body: FEl; doc: FDoc; win: { miravizWidgets?: Record<string, (...a: unknown[]) => void> } } {
  const doc = new FDoc();
  const body = doc.createElement("div");
  const win: { miravizWidgets?: Record<string, (...a: unknown[]) => void> } = {};
  new Function("window", src)(win);
  const fn = win.miravizWidgets?.["waterfall"];
  if (fn === undefined) throw new Error("waterfall widget did not register");
  fn(body, data, {}, tokens);
  return { body, doc, win };
}
