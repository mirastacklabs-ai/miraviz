// Minimal structural DOM / ECharts types for the page bootstraps (the project compiles without the DOM lib, and the
// tests drive the bootstraps with small fakes). Browser-safe; no Node APIs.

export interface El {
  textContent: string | null;
  className: string;
  disabled?: boolean;
  value?: string;
  type?: string;
  placeholder?: string;
  style: { height?: string };
  appendChild(child: El): El;
  insertBefore(child: El, ref: El | null): El;
  replaceChildren(...children: El[]): void;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): El | null;
  addEventListener(type: string, listener: () => void): void;
}

export interface Doc {
  getElementById(id: string): El | null;
  createElement(tag: string): El;
  hidden?: boolean;
}

export interface Win {
  location: { search: string; pathname: string };
  history: { replaceState(state: unknown, title: string, url: string): void };
  addEventListener(type: string, listener: () => void): void;
  miravizWidgets?: Record<
    string,
    ((el: El, data: unknown, config: unknown, tokens: unknown) => void) | undefined
  >;
  echarts?: EchartsApi;
}

export interface EchartsInstance {
  group: string;
  setOption(option: unknown): void;
  resize(): void;
  dispose(): void;
  on?(event: string, handler: (params: unknown) => void): void;
  getOption?(): unknown;
  dispatchAction?(payload: Record<string, unknown>, opts?: { silent?: boolean }): void;
}

export interface EchartsApi {
  init(el: El, theme: null, opts: { renderer: "canvas" }): EchartsInstance;
  connect(group: string): void;
}

export type FetchFn = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    signal?: unknown;
  },
) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;

export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}
