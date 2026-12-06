// contracts §5.10 "Live panel": resolve the range from the request (default spec.time), check overrides (§10.2),
// fetch through connectors (file entries are read from the file), transform, downsample, build the PanelPayload.
// Semantic rules are not re-run.
import type { Dataset, PanelPayload, PanelRequest } from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { buildLivePanel } from "./live-build.js";
import {
  checkRequest,
  loadEntries,
  panelInputIds,
  panelTimeless,
  type LiveContext,
} from "./live-request.js";

export async function livePanel(
  ctx: LiveContext,
  panelId: string,
  req: PanelRequest,
  signal: AbortSignal,
): Promise<PanelPayload> {
  const panelIndex = ctx.spec.panels.findIndex((p) => p.id === panelId);
  const panel = ctx.spec.panels[panelIndex];
  if (panel === undefined) throw new MiravizError("E_NOT_FOUND", "not found");
  const checked = checkRequest(ctx, req, panel, ctx.deps.clock.nowMs());
  const loaded = await loadEntries(ctx, panelInputIds(panel), checked, signal);
  const entries: Record<string, Dataset> = Object.create(null) as Record<string, Dataset>;
  for (const [id, l] of loaded) entries[id] = l.dataset;
  const range =
    checked.range === null || panelTimeless(ctx, panel)
      ? null
      : { fromMs: checked.range.fromMs, toMs: checked.range.toMs };
  return buildLivePanel(ctx, panelIndex, entries, range, "live");
}
