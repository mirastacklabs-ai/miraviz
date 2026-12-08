import pkg from "../package.json" with { type: "json" };

export const VERSION: string = pkg.version;

export const ExitCode = {
  OK: 0,
  VALIDATION: 1,
  INPUT: 2,
  INTERNAL: 3,
  BACKEND: 4,
} as const;

import { discoverCommand } from "./discover-cmd.js";
import { examplesCommand } from "./examples-cmd.js";
import { initCommand } from "./init-cmd.js";
import { fetchCommand } from "./fetch-cmd.js";
import { profileCommand } from "./profile-cmd.js";
import { serveCommand } from "./serve-cmd.js";
import { renderCommand } from "./render-cmd.js";
import { validateCommand } from "./validate-cmd.js";
import { SKILLS_USAGE, skillsCommand } from "./skills-cmd.js";
import { canonicalJson, sanitizeText } from "@miraviz/core";
import { fail, sourcesCommand, type Deps, type Io } from "./sources-cmd.js";

export type { Io, Deps } from "./sources-cmd.js";

const COMMANDS: Record<string, string> = {
  profile: "profile <data-file|snapshot> [--json]",
  sources:
    "sources list | test <name> | discover <source> [--kind <kind>] [--label <name>] [--service <name>] [--match <selector>] [--from <t> --to <t>] [--limit <n>] [--json]",
  fetch: "fetch <spec> [--data <id>] [--from <t> --to <t>] [--source <dataId>=<name>]",
  validate: "validate <spec> [--json]",
  render: "render <spec> [--html] [--svg] [--png] [--theme light|dark] [--out <dir>]",
  init: "init <spec> [--from <data-file|source>]",
  examples: "examples list | show <name> | copy <name>",
  serve: "serve <file.html> | serve --live <spec> [--port <n>] [--no-open]",
  skills: SKILLS_USAGE,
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
    "A path that starts with '-' must be written with a prefix, e.g. ./-x.json (there is no '--').",
    "",
    "Exit codes: 0 ok, 1 validation error, 2 input error, 3 internal, 4 backend error.",
    "",
  ].join("\n");
}

function helpJson(command?: string): string {
  const usage = command === undefined ? Object.values(COMMANDS) : [COMMANDS[command]];
  return `${canonicalJson({ ok: true, usage: usage.map((u) => `miraviz ${u}`) })}\n`;
}

export async function run(argv: string[], io: Io, deps: Deps = {}): Promise<number> {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const first = args[0];

  if (first === "--version" || first === "-v") {
    io.out(json ? `${canonicalJson({ ok: true, version: VERSION })}\n` : `${VERSION}\n`);
    return ExitCode.OK;
  }
  const wantsHelp = args.some((a) => a === "--help" || a === "-h");
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    io.out(json ? helpJson() : helpText());
    return ExitCode.OK;
  }
  // With --json, stdout is exactly one JSON document (contracts §9): help is `{ ok: true, usage }`.
  if (json && wantsHelp && Object.hasOwn(COMMANDS, first)) {
    io.out(helpJson(first));
    return ExitCode.OK;
  }
  if (!Object.hasOwn(COMMANDS, first)) {
    return fail(io, json, [
      {
        code: "E_USAGE",
        severity: "error",
        pointer: "",
        message: `unknown command '${sanitizeText(first, 100)}'`,
        suggestion: "run miraviz --help",
      },
    ]);
  }
  if (first === "profile") return profileCommand(args.slice(1), json, io, deps);
  if (first === "sources") {
    // D-168: `sources discover` is a network command with its own flags (contracts §9).
    if (args[1] === "discover" && !wantsHelp) return discoverCommand(args.slice(2), json, io, deps);
    return sourcesCommand(args.slice(1), json, io, deps);
  }
  if (first === "fetch") return fetchCommand(args.slice(1), json, io, deps);
  if (first === "serve") return serveCommand(args.slice(1), json, io, deps);
  if (first === "render") return renderCommand(args.slice(1), json, io, deps);
  if (first === "validate") return validateCommand(args.slice(1), json, io, deps);
  if (first === "init") return initCommand(args.slice(1), json, io, deps);
  if (first === "examples") return examplesCommand(args.slice(1), json, io, deps);
  if (first === "skills") return skillsCommand(args.slice(1), json, io, deps);
  return fail(io, json, [
    { code: "E_INTERNAL", severity: "error", pointer: "", message: "unreachable command" },
  ]);
}
