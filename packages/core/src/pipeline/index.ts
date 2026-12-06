// contracts §5.10: render pipeline skeleton. Core imports no stage package; the stages arrive as PipelineDeps.
import type { Pipeline, PipelineDeps } from "../contracts/index.js";
import { fetch } from "./fetch.js";
import { init } from "./init.js";
import { live } from "./live.js";
import { profile } from "./profile.js";
import { render } from "./render.js";
import { validate } from "./validate.js";

export { validateAll } from "./validate.js";
export { profile as profileFile, type ProfileDeps } from "./profile.js";

export function createPipeline(deps: PipelineDeps): Pipeline {
  return {
    profile: (path) => profile(deps, path),
    validate: (specPath) => validate(deps, specPath),
    fetch: (specPath, opts) => fetch(deps, specPath, opts),
    render: (specPath, opts) => render(deps, specPath, opts),
    init: (specPath, from) => init(deps, specPath, from),
    live: (specPath) => live(deps, specPath),
  };
}
