// Owning task: P8 (fetch command: connectors to snapshots).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { FetchOptions, FetchResult, PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function fetch(
  _deps: PipelineDeps,
  _specPath: string,
  _opts: FetchOptions,
): Promise<FetchResult> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
