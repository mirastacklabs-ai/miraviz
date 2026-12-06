// Owning task: X1 (init command: starter spec).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { InitResult, PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function init(
  _deps: PipelineDeps,
  _specPath: string,
  _from?: string,
): Promise<InitResult> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
