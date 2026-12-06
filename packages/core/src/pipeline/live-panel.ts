// Owning task: P9. LiveSession.panel: resolve range, fetch, transform, downsample, build the PanelPayload.
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PanelPayload, PanelRequest, PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function livePanel(
  _deps: PipelineDeps,
  _panelId: string,
  _req: PanelRequest,
  _signal: AbortSignal,
): Promise<PanelPayload> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
