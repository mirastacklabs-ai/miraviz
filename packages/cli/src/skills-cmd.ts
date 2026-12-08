// D3 (D-168, contracts §9): `miraviz skills install | uninstall | status`. The same installer as the npm postinstall
// (packages/cli/scripts/skills.mjs, bundled in); the fallback for `--ignore-scripts` installs and the only removal path.
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, sanitizeText, type Diagnostic } from "@miraviz/core";
import pkg from "../package.json" with { type: "json" };
import {
  SkillsError,
  installSkills,
  skillsStatus,
  uninstallSkills,
  type SkillEntry,
} from "../scripts/skills.mjs";
import { fail, failFrom, usage, type Deps, type Io } from "./sources-cmd.js";

export const SKILLS_USAGE = "skills install | uninstall | status [--json]";

/** The bundle sits in `plugin/bin`, the skills in `plugin/skills`; from source they are in `<repo>/plugin/skills`. */
export function defaultSkillsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const fromSource = basename(here) === "src" && basename(dirname(dirname(here))) === "packages";
  return fromSource ? resolve(here, "../../../plugin/skills") : resolve(here, "../skills");
}

const clean = (s: string): string => sanitizeText(s, 512);

function diagnostics(problems: SkillsError[]): Diagnostic[] {
  return problems.map((p) => ({
    code: p.code,
    severity: "error",
    pointer: "",
    message: clean(p.message),
    suggestion: clean(p.suggestion),
  }));
}

const entry = (s: SkillEntry): SkillEntry => ({ ...s, path: clean(s.path) });

const LABEL: Record<string, string> = {
  installed: "installed",
  updated: "updated",
  outdated: "outdated (run miraviz skills install)",
  missing: "not installed",
  unmanaged: "not managed by miraviz (left alone)",
  symlink: "symlink (left alone)",
  removed: "removed",
};

function lines(skills: SkillEntry[]): string {
  return skills
    .map((s) => {
      const v = s.version ? ` ${clean(s.version)}` : "";
      return `${s.name}  ${LABEL[s.state] ?? s.state}${v}  ${clean(s.path)}\n`;
    })
    .join("");
}

const PLUGIN_NOTE =
  "note: the miraviz plugin is also installed, so Claude sees both /miraviz:visualize and /miraviz-visualize; " +
  "run miraviz skills uninstall to keep only the plugin's.\n";

export function skillsCommand(args: string[], json: boolean, io: Io, deps: Deps): number {
  try {
    if (args.includes("--help") || args.includes("-h")) {
      io.out(
        json
          ? `${canonicalJson({ ok: true, usage: [`miraviz ${SKILLS_USAGE}`] })}\n`
          : `Usage: miraviz ${SKILLS_USAGE}\n`,
      );
      return 0;
    }
    const flag = args.find((a) => a.startsWith("-"));
    if (flag !== undefined) {
      return usage(io, json, `unknown flag '${sanitizeText(flag, 100)}'`, "skills");
    }
    const [sub, ...rest] = args;
    if (sub !== "install" && sub !== "uninstall" && sub !== "status") {
      return usage(
        io,
        json,
        sub === undefined
          ? "skills needs install, uninstall or status"
          : `unknown skills command '${sanitizeText(sub, 64)}'`,
        "skills",
      );
    }
    if (rest.length > 0) return usage(io, json, `skills ${sub} takes no arguments`, "skills");

    const env = deps.hostEnv ?? process.env;
    const home = deps.home ?? homedir();
    if (sub === "status") {
      const r = skillsStatus({ env, home, version: pkg.version });
      const skills = r.skills.map(entry);
      if (json)
        io.out(`${canonicalJson({ ok: true, dir: clean(r.dir), plugin: r.plugin, skills })}\n`);
      else {
        io.out(`skills dir: ${clean(r.dir)}\n${lines(skills)}`);
        if (r.plugin)
          io.out(
            "the miraviz plugin is installed (its skills: /miraviz:visualize, /miraviz:export)\n",
          );
      }
      return 0;
    }
    if (sub === "install") {
      const uid = deps.uid !== undefined ? deps.uid : (process.getuid?.() ?? null);
      const r = installSkills({
        src: deps.skillsSrc ?? defaultSkillsDir(),
        env,
        home,
        version: pkg.version,
        uid,
      });
      const skills = r.skills.map(entry);
      if (!json) for (const s of skills) io.out(`${s.state} /${s.name}  ${s.path}\n`);
      if (r.problems.length > 0) return fail(io, json, diagnostics(r.problems));
      if (json)
        io.out(`${canonicalJson({ ok: true, dir: clean(r.dir), plugin: r.plugin, skills })}\n`);
      else if (r.plugin) io.out(PLUGIN_NOTE);
      return 0;
    }
    const uid = deps.uid !== undefined ? deps.uid : (process.getuid?.() ?? null);
    const r = uninstallSkills({ env, home, uid });
    const skills = r.skills.map(entry);
    if (r.problems.length > 0) return fail(io, json, diagnostics(r.problems));
    if (json) io.out(`${canonicalJson({ ok: true, dir: clean(r.dir), skills })}\n`);
    else io.out(lines(skills));
    return 0;
  } catch (e) {
    // e.g. status with a relative CLAUDE_CONFIG_DIR: the installer's own code (E_PATH), not E_INTERNAL.
    if (e instanceof SkillsError) return fail(io, json, diagnostics([e]));
    return failFrom(e, io, json);
  }
}
