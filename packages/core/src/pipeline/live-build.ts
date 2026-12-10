// contracts §6: one live-session panel (transforms, downsample, then P3's shared `buildPanel`). Used by the live panel
// and by the in-memory page of "Save snapshot".
import { LIVE_LOG_TABLE_MAX_BYTES } from "../constants.js";
import type { Dataset, Panel, PanelPayload } from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { buildPanel, type PanelInput } from "./panel-payload.js";
import type { LiveContext } from "./live-request.js";
import { asArray } from "./live-request.js";

/** Live log messages are cut at 2000 chars (§6); snapshots keep the snapshot caps. */
const LIVE_LOG_MESSAGE_MAX = 2000;

export function buildLivePanel(
  ctx: LiveContext,
  panelIndex: number,
  entries: Readonly<Record<string, Dataset>>,
  range: { fromMs: number; toMs: number } | null,
  mode: "live" | "snapshot",
): PanelPayload {
  const { deps, spec, specFile } = ctx;
  const panel = spec.panels[panelIndex] as Panel;
  const theme = deps.themes[spec.theme ?? "light"];
  const columns = spec.layout?.columns ?? 1;
  const tctx = range === null ? { entries } : { entries, range };
  const inputs: PanelInput[] = asArray(panel.data).map((id) => {
    const d = entries[id];
    if (d === undefined) throw new MiravizError("E_INTERNAL", `data entry "${id}" is not loaded`);
    const out = deps.transform.apply(d, panel.transform ?? [], tctx);
    if (!out.ok) throw new MiravizError([{ ...out.error, file: out.error.file ?? specFile }]);
    return {
      dataId: id,
      data: deps.transform.downsample(out.output, panel.chart),
      range,
      ...(out.notices !== undefined ? { notices: out.notices } : {}),
    };
  });
  const bodyWidth =
    (theme.size.pageWidth - (columns + 1) * theme.space.gap) / columns -
    2 * theme.space.panelPadding;
  return buildPanel(deps, theme, panel, inputs, {
    target: "html",
    panelIndex,
    bodyWidth,
    ...(mode === "live"
      ? { logCaps: { maxBytes: LIVE_LOG_TABLE_MAX_BYTES, messageMax: LIVE_LOG_MESSAGE_MAX } }
      : {}),
  }).payload;
}
