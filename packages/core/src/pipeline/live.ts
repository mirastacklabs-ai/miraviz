// contracts §5.10: live mode builds the LiveSession handed to the server (§5.11). Startup runs the parse, schema and
// reference checks (`serve --live` exit 1 on spec errors, §9); nothing is fetched until the page asks.
import { resolve } from "node:path";
import type { LiveSession, PipelineDeps, SourcesConfig } from "../contracts/index.js";
import { MiravizError } from "../errors.js";
import { SOURCES_FILE } from "../sources/index.js";
import { parseSpec } from "../spec/parse-spec.js";
import { runRules } from "../validator/run.js";
import { liveHtml } from "./live-html.js";
import { livePanel } from "./live-panel.js";
import type { LiveContext } from "./live-request.js";
import { liveSaveSnapshot } from "./live-save-snapshot.js";
import { readUnderCwd } from "./paths.js";

const SPEC_MAX_BYTES = 262144;

export async function live(deps: PipelineDeps, specPath: string): Promise<LiveSession> {
  const { text, rel: specFile } = await readUnderCwd(deps.cwd, specPath, SPEC_MAX_BYTES);
  const parsed = parseSpec(text, specFile);
  if (parsed.spec === undefined) throw new MiravizError(parsed.diagnostics);
  const spec = parsed.spec;
  const needsSources = Object.values(spec.data).some((e) => "source" in e);
  let sources: SourcesConfig | null = deps.loadSources();
  if (sources === null) {
    if (needsSources) {
      throw new MiravizError(
        "E_SOURCES_CONFIG",
        `${SOURCES_FILE}: not found in the working directory`,
        {
          suggestion: "create miraviz.sources.json (see the sources reference)",
          file: SOURCES_FILE,
        },
      );
    }
    sources = { sources: {} };
  }
  const issues = runRules({ spec, specFile, sources, entries: {}, panels: [] }, "reference");
  if (issues.some((d) => d.severity === "error")) throw new MiravizError(issues);

  const config = sources;
  let runtime: ReturnType<PipelineDeps["connectors"]> | undefined;
  const ctx: LiveContext = {
    deps,
    spec,
    specFile,
    specAbs: resolve(deps.cwd, specPath),
    sources: config,
    runtime: () => (runtime ??= deps.connectors(config)),
  };
  let html: string | undefined;
  // One save at a time: two concurrent saves would race on the same targets.
  let saving: Promise<unknown> = Promise.resolve();
  return Object.freeze({
    spec,
    sources: config,
    liveHtml: () => (html ??= liveHtml(ctx)),
    panel: (panelId, req, signal) => livePanel(ctx, panelId, req, signal),
    saveSnapshot: (req, signal) => {
      const run = saving.then(() => liveSaveSnapshot(ctx, req, signal));
      saving = run.catch(() => undefined);
      return run;
    },
  } satisfies LiveSession);
}
