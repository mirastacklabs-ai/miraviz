// Owning task: P9. LiveSession.saveSnapshot: all-or-nothing re-fetch, render in memory, rename temp files.
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PanelRequest, PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function liveSaveSnapshot(
  _deps: PipelineDeps,
  _req: PanelRequest,
  _signal: AbortSignal,
): Promise<{ files: string[] }> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
