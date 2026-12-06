// Owning task: P9. LiveSession.liveHtml: renderPage({ mode: 'live', ... }).
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import type { PipelineDeps } from "../contracts/index.js";
import { MiravizError } from "../errors.js";

export function liveHtml(_deps: PipelineDeps): string {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
