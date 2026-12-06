// Owning task: MT3 (profile command: summaries for data files and snapshots).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PipelineDeps, ShapeSummary } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function profile(_deps: PipelineDeps, _path: string): Promise<ShapeSummary> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
