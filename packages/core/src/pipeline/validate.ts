// Owning task: P2 (validator: parse, schema, reference, data and semantic phases).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PipelineDeps, ValidateResult } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function validate(_deps: PipelineDeps, _specPath: string): Promise<ValidateResult> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
