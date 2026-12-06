// Live bootstrap shell (contracts §5.8, §10). The only network calls are POST /api/panels/:id/data on the page's own
// origin, with the session token held in memory. The time picker, source dropdowns and the rest of the live controls
// are task P10; this shell loads every panel, shows loading/error states, and offers refresh.
import type { PageConfig, PanelPayload } from "@miraviz/core";
import { createEnv, readJson, renderPanel, showState } from "./panels.js";
import type { Env } from "./panels.js";
import type { Doc, FetchFn, Win } from "./types.js";

interface ErrorBody {
  error?: { code?: unknown; message?: unknown };
}

function errorText(body: unknown, fallback: string): string {
  const e = (body as ErrorBody | null)?.error;
  const code = typeof e?.code === "string" ? e.code : fallback;
  const message = typeof e?.message === "string" ? e.message : "request failed";
  return `${code}: ${message}`;
}

async function loadPanel(
  env: Env,
  fetchFn: FetchFn,
  token: string,
  id: string,
  range?: { from: string; to: string },
) {
  showState(env, id, "mv-loading", "Loading…");
  try {
    const res = await fetchFn(`/api/panels/${encodeURIComponent(id)}/data`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Miraviz-Token": token },
      body: JSON.stringify(range ?? {}),
    });
    const body = await res.json();
    if (!res.ok) {
      showState(env, id, "mv-error", errorText(body, "E_INTERNAL"));
      return;
    }
    const payload = body as PanelPayload;
    renderPanel(env, payload.config, payload.data);
  } catch (e) {
    showState(
      env,
      id,
      "mv-error",
      `F_NETWORK: ${e instanceof Error ? e.message : "request failed"}`,
    );
  }
}

export function mountLive(doc: Doc, win: Win, fetchFn: FetchFn): Promise<void[]> {
  const config = readJson<PageConfig>(doc, "miraviz-config");
  const env = createEnv(doc, win, win.echarts, config);
  const token = new URLSearchParams(win.location.search).get("token") ?? "";
  win.history.replaceState(null, "", win.location.pathname);

  const refreshAll = (): Promise<void[]> =>
    Promise.all(config.panels.map((p) => loadPanel(env, fetchFn, token, p.id)));

  const controls = doc.getElementById("mv-controls");
  if (controls !== null) {
    const refresh = doc.createElement("button");
    refresh.className = "mv-refresh";
    refresh.textContent = "Refresh";
    refresh.addEventListener("click", () => void refreshAll());
    controls.appendChild(refresh);
  }
  return refreshAll();
}
