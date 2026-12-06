import pkg from "../package.json" with { type: "json" };

export const VERSION: string = pkg.version;

export const ExitCode = {
  OK: 0,
  VALIDATION: 1,
  INPUT: 2,
  INTERNAL: 3,
  BACKEND: 4,
} as const;

import { profileCommand } from "./profile-cmd.js";
import { sourcesCommand, type Deps, type Io } from "./sources-cmd.js";

export type { Io, Deps } from "./sources-cmd.js";

const COMMANDS: Record<string, string> = {
  profile: "profile <data-file|snapshot> [--json]",
  sources: "sources list | test <name> [--json]",
  fetch: "fetch <spec> [--data <id>] [--from <t> --to <t>] [--source <dataId>=<name>]",
  validate: "validate <spec> [--json]",
  render: "render <spec> [--html] [--svg] [--png] [--theme light|dark] [--out <dir>]",
  init: "init <spec> [--from <data-file|source>]",
  examples: "examples list | show <name> | copy <name>",
  serve: "serve <file.html> | serve --live <spec> [--port <n>] [--no-open]",
};

function helpText(): string {
  const lines = Object.values(COMMANDS).map((u) => `  miraviz ${u}`);
  return [
    "miraviz: turn observability data into interactive HTML, SVG and PNG.",
    "",
    "Usage:",
    ...lines,
    "",
    "Global options:",
    "  --json       machine-readable output",
    "  --version    print version",
    "  --help       print this help",
    "",
    "Exit codes: 0 ok, 1 validation error, 2 input error, 3 internal, 4 backend error.",
    "",
  ].join("\n");
}

export async function run(argv: string[], io: Io, deps: Deps = {}): Promise<number> {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const first = args[0];

  if (first === "--version" || first === "-v") {
    io.out(json ? `${JSON.stringify({ version: VERSION })}\n` : `${VERSION}\n`);
    return ExitCode.OK;
  }
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    io.out(helpText());
    return ExitCode.OK;
  }
  if (!Object.hasOwn(COMMANDS, first)) {
    const message = `unknown command '${first}'. Run 'miraviz --help'.`;
    if (json) io.out(`${JSON.stringify({ error: { code: ExitCode.INPUT, message } })}\n`);
    else io.err(`miraviz: ${message}\n`);
    return ExitCode.INPUT;
  }
  if (first === "profile") return profileCommand(args.slice(1), json, io, deps);
  if (first === "sources") return sourcesCommand(args.slice(1), json, io, deps);
  const message = "not implemented yet";
  if (json) io.out(`${JSON.stringify({ error: { code: ExitCode.INTERNAL, message } })}\n`);
  else io.err(`miraviz ${first}: ${message}\n`);
  return ExitCode.INTERNAL;
}
