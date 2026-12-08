// Live page client (contracts §5.8, §10). Classic script, no eval, untrusted text only via textContent.
// Network: fetch() to this origin's /api/panels/:id/data and /api/snapshot only, with the session token (held in
// memory) in X-Miraviz-Token. Bodies carry only { from?, to?, source? } (§10.2): TimeExpr strings and source names
// chosen from LiveConfig, never query text, URLs, headers or credentials. The clock is never read: presets are
// relative TimeExprs resolved by the server, and the brushed range comes from chart axis values.
import type { LiveConfig, PageConfig, PanelConfig, PanelPayload } from "@miraviz/core";
import { createEnv, readJson, renderPanel, showState } from "./panels.js";
import type { Env } from "./panels.js";
import { zoomWindowMs } from "./zoomsync.js";
import type { Doc, El, EchartsInstance, FetchFn, Timers, Win } from "./types.js";

interface ErrorBody {
  error?: { code?: unknown; message?: unknown };
}
interface Range {
  from: string;
  to: string;
}

const EMPTY_LIVE: LiveConfig = {
  apiBase: "/api",
  initialRange: null,
  timePresets: [],
  refreshIntervalsSec: [],
  entries: {},
  panels: {},
};
/** contracts §3.1: now, now-<Duration> or IsoTime (the server applies the semantic bounds). */
const TIME_EXPR =
  /^(now|now-[1-9][0-9]{0,8}(ms|s|m|h|d|w)|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))$/;

function errorText(body: unknown, fallback: string): string {
  const e = (body as ErrorBody | null)?.error;
  const code = typeof e?.code === "string" ? e.code : fallback;
  const message = typeof e?.message === "string" ? e.message : "request failed";
  return `${code}: ${message}`;
}

function isPayload(body: unknown, id: string): body is PanelPayload {
  if (typeof body !== "object" || body === null) return false;
  const { config, data } = body as { config?: unknown; data?: unknown };
  if (typeof config !== "object" || config === null) return false;
  if ((config as { id?: unknown }).id !== id) return false;
  if (typeof data !== "object" || data === null) return false;
  return Array.isArray((data as { notices?: unknown }).notices);
}

function defaultTimers(): Timers {
  const g = globalThis as unknown as {
    setInterval(fn: () => void, ms: number): unknown;
    clearInterval(h: unknown): void;
  };
  return {
    setInterval: (fn, ms) => g.setInterval(fn, ms),
    clearInterval: (h) => g.clearInterval(h),
  };
}

function presetLabel(p: string): string {
  return p.startsWith("now-") ? `Last ${p.slice(4)}` : p;
}

function truncationText(data: PanelPayload["data"]): string {
  const t = data.truncation as { truncated?: unknown; hits?: unknown } | undefined;
  if (t === undefined || t === null || t.truncated !== true) return "";
  return "Truncated";
}

function zoomRange(chart: EchartsInstance, params: unknown): Range | "reset" | null {
  const p = params as { batch?: unknown[] } | null;
  const item = (Array.isArray(p?.batch) ? p?.batch[0] : params) as {
    start?: unknown;
    end?: unknown;
    startValue?: unknown;
    endValue?: unknown;
  } | null;
  if (item?.start === 0 && item?.end === 100) return "reset";
  let a = item?.startValue;
  let b = item?.endValue;
  const w = zoomWindowMs(chart, params);
  if (w !== null)
    [a, b] = w; // epoch ms, also for a heatmap's column range (D-169)
  else if (typeof a !== "number" || typeof b !== "number") {
    type Z = { xAxisIndex?: unknown; startValue?: unknown; endValue?: unknown };
    const zs = (chart.getOption?.() as { dataZoom?: Z[] } | undefined)?.dataZoom ?? [];
    const dz =
      zs.find(
        (z) => z.xAxisIndex === 0 || (Array.isArray(z.xAxisIndex) && z.xAxisIndex.includes(0)),
      ) ?? zs[0];
    a = dz?.startValue;
    b = dz?.endValue;
  }
  if (typeof a !== "number" || typeof b !== "number") return null;
  const from = Math.round(a);
  const to = Math.round(b);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
  try {
    return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  } catch {
    return null;
  }
}

export function mountLive(
  doc: Doc,
  win: Win,
  fetchFn: FetchFn,
  timers: Timers = defaultTimers(),
): Promise<void[]> {
  // The token leaves the URL first, so a broken config never leaves it there.
  const token = new URLSearchParams(win.location.search).get("token") ?? "";
  win.history.replaceState(null, "", win.location.pathname);
  const config = readJson<PageConfig>(doc, "miraviz-config");
  const live = config.live ?? EMPTY_LIVE;
  const env: Env = createEnv(doc, win, win.echarts, config);

  const state = {
    range: null as Range | null,
    sources: {} as Record<string, string>,
    brushed: null as Range | null,
    timer: undefined as unknown,
  };
  const latest = new Map<string, number>();
  const inflight = new Map<string, { abort(): void }>();

  const timeless = (id: string): boolean => live.panels[id]?.timeless === true;
  const hasPprof = (p: PanelConfig): boolean =>
    p.dataIds.some((d) => live.entries[d]?.type === "pprof-http");
  // File-only panels (timeless, no pprof-http entry) get no "capture again" button; the page-wide time picker never
  // re-queries them.
  const timePanels = (): PanelConfig[] => config.panels.filter((p) => !timeless(p.id));

  /** The only request body shape the server accepts (§10.2): keys from, to, source; nothing else. */
  function bodyFor(ids: readonly string[] | null, withRange: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (withRange && state.range !== null) {
      body["from"] = state.range.from;
      body["to"] = state.range.to;
    }
    const source: Record<string, string> = {};
    for (const id of Object.keys(state.sources).sort()) {
      if (ids === null || ids.includes(id)) source[id] = state.sources[id] as string;
    }
    if (Object.keys(source).length > 0) body["source"] = source;
    return body;
  }

  function post(path: string, body: unknown, signal?: unknown) {
    return fetchFn(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Miraviz-Token": token },
      body: JSON.stringify(body),
      ...(signal !== undefined ? { signal } : {}),
    });
  }

  // ----- panel chrome (truncated badge, "capture again") -----
  const badges = new Map<string, El>();
  function mountPanelRow(p: PanelConfig): void {
    const section = doc.getElementById(`mv-panel-${p.id}`);
    const body = section?.querySelector(".mv-body") ?? null;
    if (section === null || body === null) return;
    const row = doc.createElement("div");
    row.className = "mv-panel-controls";
    const badge = doc.createElement("span");
    badge.className = "mv-truncated";
    badge.textContent = "";
    row.appendChild(badge);
    badges.set(p.id, badge);
    if (timeless(p.id) && hasPprof(p)) {
      const b = doc.createElement("button");
      b.className = "mv-capture";
      b.textContent = "Capture again";
      b.addEventListener("click", () => {
        b.disabled = true;
        void loadPanel(p.id, false).finally(() => {
          b.disabled = false;
        });
      });
      row.appendChild(b);
    }
    section.insertBefore(row, body);
  }

  async function loadPanel(id: string, quiet: boolean): Promise<void> {
    const cfg = config.panels.find((p) => p.id === id);
    if (cfg === undefined) return;
    inflight.get(id)?.abort();
    const mine = (latest.get(id) ?? 0) + 1;
    latest.set(id, mine);
    const stale = (): boolean => latest.get(id) !== mine;
    const AC = (
      globalThis as unknown as { AbortController?: new () => { signal: unknown; abort(): void } }
    ).AbortController;
    const ctl = AC === undefined ? undefined : new AC();
    inflight.set(id, { abort: () => ctl?.abort() });
    if (!quiet) showState(env, id, "mv-loading", "Loading…");
    const badge = badges.get(id);
    try {
      const res = await post(
        `/api/panels/${encodeURIComponent(id)}/data`,
        bodyFor(cfg.dataIds, !timeless(id)),
        ctl?.signal,
      );
      if (!res.ok) {
        let text: string;
        try {
          text = errorText(await res.json(), "E_INTERNAL");
        } catch {
          text = `E_INTERNAL: HTTP ${res.status ?? 0}`;
        }
        if (stale()) return;
        showState(env, id, "mv-error", text);
        if (badge) badge.textContent = "";
        authFailure(text);
        return;
      }
      const body = await res.json();
      if (stale()) return;
      if (!isPayload(body, id)) {
        showState(env, id, "mv-error", "E_INTERNAL: invalid panel payload");
        if (badge) badge.textContent = "";
        return;
      }
      renderPanel(env, body.config, body.data);
      if (badge) badge.textContent = truncationText(body.data);
    } catch (e) {
      if (stale()) return;
      showState(
        env,
        id,
        "mv-error",
        `F_NETWORK: ${e instanceof Error ? e.message : "request failed"}`,
      );
      if (badge) badge.textContent = "";
    } finally {
      if (!stale()) inflight.delete(id);
    }
  }

  const loadAll = (panels: PanelConfig[], quiet: boolean): Promise<void[]> =>
    Promise.all(panels.map((p) => loadPanel(p.id, quiet)));
  /** Panels whose request depends on one of the given data ids. */
  const affected = (dataId: string): PanelConfig[] =>
    config.panels.filter((p) => p.dataIds.includes(dataId));

  // E_TOKEN / E_HOST never recover: stop auto-refresh and say so.
  function authFailure(text: string): void {
    if (!/^E_(TOKEN|HOST):/.test(text)) return;
    if (state.timer !== undefined) timers.clearInterval(state.timer);
    state.timer = undefined;
    if (autoSel !== null) autoSel.value = "off";
    status.textContent = `Auto-refresh stopped: ${text}`;
  }

  // ----- controls -----
  const controls = doc.getElementById("mv-controls");
  const status = doc.createElement("span");
  status.className = "mv-status";
  status.textContent = "";
  let queryBrush: El | null = null;
  const presetButtons: Array<{ el: El; value: string }> = [];
  let autoSel: El | null = null;
  let fromInput: El | null = null;
  let toInput: El | null = null;

  function markPreset(): void {
    const current = state.range ?? live.initialRange;
    for (const b of presetButtons) {
      b.el.className =
        current !== null && current.to === "now" && current.from === b.value
          ? "mv-preset mv-active"
          : "mv-preset";
    }
  }
  function hideBrush(): void {
    state.brushed = null;
    if (queryBrush !== null) {
      queryBrush.disabled = true;
      queryBrush.className = "mv-query-range mv-hidden";
      queryBrush.textContent = "Query this range";
    }
  }
  function setRange(r: Range): Promise<void[]> {
    state.range = r;
    if (fromInput !== null) fromInput.value = r.from;
    if (toInput !== null) toInput.value = r.to;
    status.textContent = "";
    markPreset();
    hideBrush();
    return loadAll(timePanels(), false);
  }

  if (controls !== null) {
    const mk = (tag: string, cls: string, text?: string): El => {
      const e = doc.createElement(tag);
      e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const refresh = mk("button", "mv-refresh", "Refresh");
    refresh.addEventListener("click", () => {
      hideBrush();
      void loadAll(timePanels(), false);
    });
    controls.appendChild(refresh);

    // time picker: presets + absolute from/to
    for (const p of live.timePresets) {
      const b = mk("button", "mv-preset", presetLabel(p));
      b.addEventListener("click", () => void setRange({ from: p, to: "now" }));
      controls.appendChild(b);
      presetButtons.push({ el: b, value: p });
    }
    if (live.timePresets.length > 0 || live.initialRange !== null) {
      fromInput = mk("input", "mv-from");
      fromInput.type = "text";
      fromInput.placeholder = "from (ISO, now, now-1h)";
      fromInput.value = live.initialRange?.from ?? "";
      toInput = mk("input", "mv-to");
      toInput.type = "text";
      toInput.placeholder = "to (ISO, now)";
      toInput.value = live.initialRange?.to ?? "";
      const apply = mk("button", "mv-apply", "Apply");
      const fi = fromInput;
      const ti = toInput;
      apply.addEventListener("click", () => {
        const from = (fi.value ?? "").trim();
        const to = (ti.value ?? "").trim();
        if (!TIME_EXPR.test(from) || !TIME_EXPR.test(to)) {
          status.textContent =
            "E_REQUEST: enter from and to as ISO times with a time zone, now or now-<duration>";
          return;
        }
        const iso = (v: string): boolean => /^\d{4}-/.test(v);
        if (iso(from) && iso(to) && !(Date.parse(from) < Date.parse(to))) {
          status.textContent = "E_REQUEST: from must be before to";
          return;
        }
        void setRange({ from, to });
      });
      controls.appendChild(fromInput);
      controls.appendChild(toInput);
      controls.appendChild(apply);
    }

    // zoom-to-query
    queryBrush = mk("button", "mv-query-range mv-hidden", "Query this range");
    queryBrush.disabled = true;
    queryBrush.addEventListener("click", () => {
      if (state.brushed !== null) void setRange(state.brushed);
    });
    controls.appendChild(queryBrush);

    // auto-refresh
    if (live.refreshIntervalsSec.length > 0) {
      const sel = mk("select", "mv-auto-refresh");
      autoSel = sel;
      const opts: Array<[string, string]> = [["off", "Auto-refresh: off"]];
      for (const s of live.refreshIntervalsSec) opts.push([String(s), `Auto-refresh: ${s} s`]);
      for (const [v, label] of opts) {
        const o = doc.createElement("option");
        o.value = v;
        o.textContent = label;
        sel.appendChild(o);
      }
      sel.value = "off";
      sel.addEventListener("change", () => {
        if (state.timer !== undefined) timers.clearInterval(state.timer);
        state.timer = undefined;
        const sec = Number(sel.value);
        if (!live.refreshIntervalsSec.includes(sec)) return;
        state.timer = timers.setInterval(() => {
          if (doc.hidden === true) return; // paused while the tab is hidden
          hideBrush(); // a re-query replaces the charts, so a pending brush no longer applies
          // skip panels that are still loading: requests never overlap
          const idle = timePanels().filter((p) => !inflight.has(p.id));
          void loadAll(idle, true);
        }, sec * 1000);
      });
      controls.appendChild(sel);
    }

    // source dropdowns (one per source-backed data entry used by a panel)
    for (const id of Object.keys(live.entries).sort()) {
      const entry = live.entries[id];
      if (entry === undefined || entry.type === "file" || entry.options.length < 2) continue;
      if (affected(id).length === 0) continue;
      const wrap = mk("label", "mv-source");
      wrap.textContent = id;
      const sel = mk("select", "mv-source-select");
      for (const name of entry.options) {
        const o = doc.createElement("option");
        o.value = name;
        o.textContent = name;
        sel.appendChild(o);
      }
      sel.value = entry.source ?? entry.options[0] ?? "";
      sel.addEventListener("change", () => {
        const v = sel.value ?? "";
        if (!entry.options.includes(v)) return;
        if (v === entry.source) delete state.sources[id];
        else state.sources[id] = v;
        void loadAll(affected(id), false);
      });
      wrap.appendChild(sel);
      controls.appendChild(wrap);
    }

    // save snapshot
    const save = mk("button", "mv-save", "Save snapshot");
    save.addEventListener("click", () => {
      save.disabled = true;
      status.textContent = "Saving…";
      void (async () => {
        try {
          const res = await post("/api/snapshot", bodyFor(null, true));
          const body = (await res.json()) as { files?: unknown } | null;
          if (!res.ok) {
            status.textContent = errorText(body, "E_INTERNAL");
          } else {
            const files = Array.isArray(body?.files) ? (body.files as unknown[]) : [];
            status.textContent = `Saved: ${files.map((f) => String(f)).join(", ")}`;
          }
        } catch (e) {
          status.textContent = `F_NETWORK: ${e instanceof Error ? e.message : "request failed"}`;
        } finally {
          save.disabled = false;
        }
      })();
    });
    controls.appendChild(save);
    controls.appendChild(status);
  }

  // zoom brush on any time panel -> offer "query this range" (zoom is synced across the mv-time group)
  env.onChart = (_id, chart) => {
    chart.on?.("datazoom", (params) => {
      const r = zoomRange(chart, params);
      if (r === "reset" || r === null) {
        if (r === "reset") hideBrush();
        return;
      }
      state.brushed = r;
      if (queryBrush !== null) {
        queryBrush.disabled = false;
        queryBrush.className = "mv-query-range";
        queryBrush.textContent = `Query this range: ${r.from} – ${r.to}`;
      }
    });
  };

  markPreset();
  for (const p of config.panels) mountPanelRow(p);
  return loadAll(config.panels, false);
}
