// contracts §9: `miraviz validate <spec>`. Never touches the network.
import {
  canonicalJson,
  validateAll,
  exitCodeFor,
  sanitizeText,
  type ValidateResult,
} from "@miraviz/core";
import { createDeps } from "./pipeline-deps.js";
import { MAX_DIAGNOSTICS, diagLine, failFrom, usage, type Deps, type Io } from "./sources-cmd.js";

export const VALIDATE_USAGE = "validate <spec> [--json]";

const clean = (r: ValidateResult): ValidateResult => ({
  ...r,
  diagnostics: r.diagnostics.slice(0, MAX_DIAGNOSTICS).map((d) => ({
    ...d,
    pointer: sanitizeText(d.pointer, 300),
    message: sanitizeText(d.message, 300),
    ...(d.suggestion !== undefined ? { suggestion: sanitizeText(d.suggestion, 300) } : {}),
    ...(d.file !== undefined ? { file: sanitizeText(d.file, 128) } : {}),
  })),
});

/** `args` are the arguments after `validate`, without `--json`. */
export async function validateCommand(
  args: string[],
  json: boolean,
  io: Io,
  deps: Deps,
): Promise<number> {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(`Usage: miraviz ${VALIDATE_USAGE}\n`);
      return 0;
    }
    const flag = args.find((a) => a.startsWith("-"));
    if (flag !== undefined) {
      return usage(io, json, `unknown flag '${sanitizeText(flag, 100)}'`, "validate");
    }
    if (args.length !== 1) return usage(io, json, "validate needs exactly one spec", "validate");
    const cwd = deps.cwd ?? process.cwd();
    const full = await validateAll(createDeps(cwd, deps), args[0] as string);
    const result = clean(full.result);
    if (json) {
      io.out(
        `${canonicalJson({
          ok: result.valid,
          valid: result.valid,
          errorCount: result.errorCount,
          warningCount: result.warningCount,
          diagnostics: result.diagnostics,
          truncated: result.truncated,
        })}\n`,
      );
    } else {
      io.out(
        `${result.valid ? "valid" : "invalid"}: ${result.errorCount} errors, ${result.warningCount} warnings${result.truncated ? " (showing the first 50)" : ""}\n`,
      );
      for (const d of result.diagnostics) io.err(diagLine(d));
    }
    return exitCodeFor(full.all.filter((d) => d.severity === "error"));
  } catch (e) {
    return failFrom(e, io, json);
  }
}
