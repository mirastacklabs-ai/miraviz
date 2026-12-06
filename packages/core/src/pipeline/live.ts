// Owning task: P9 (live mode: builds the LiveSession handed to the server).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { LiveSession, PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export async function live(_deps: PipelineDeps, _specPath: string): Promise<LiveSession> {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
