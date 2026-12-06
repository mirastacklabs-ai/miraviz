// Owning task: P3 (render: validate, load, transforms, downsample, payload, outputs).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PipelineDeps, RenderOptions, RenderResult } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function render(
  _deps: PipelineDeps,
  _specPath: string,
  _opts: RenderOptions,
): Promise<RenderResult> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
