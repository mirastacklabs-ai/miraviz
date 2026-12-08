// Types for packages/cli/scripts/skills.mjs (D3), imported by the CLI (`miraviz skills`) and the tests.
export type SkillsCode = "E_PATH" | "E_FILE_EXISTS" | "E_INTERNAL";
export declare class SkillsError extends Error {
  code: SkillsCode;
  suggestion: string;
  constructor(code: SkillsCode, message: string, suggestion: string);
}
export type SkillState =
  "installed" | "updated" | "outdated" | "missing" | "unmanaged" | "symlink" | "removed";
export interface SkillEntry {
  name: string;
  path: string;
  state: SkillState;
  version?: string;
}
type Env = Record<string, string | undefined>;
export declare const MANAGED_BY: string;
export declare const MARKER: string;
export declare const PREFIX: string;
export declare const SKILLS: readonly string[];
export declare function claudeConfigDir(env: Env, home: string | undefined): string;
export declare function installedName(name: string): string;
export declare function transformSkill(name: string, text: string): string;
export declare function readMarker(
  dir: string,
): { managedBy: string; skill?: string; version?: string } | null;
export declare function pluginInstalled(configDir: string): boolean;
export declare function skillsStatus(o: { env: Env; home: string | undefined; version: string }): {
  dir: string;
  plugin: boolean;
  skills: SkillEntry[];
};
export declare function installSkills(o: {
  src: string;
  env: Env;
  home: string | undefined;
  version: string;
  uid?: number | null;
  skipIfPlugin?: boolean;
}): {
  dir: string;
  plugin: boolean;
  skipped: boolean;
  skills: SkillEntry[];
  problems: SkillsError[];
};
export declare function uninstallSkills(o: {
  env: Env;
  home: string | undefined;
  uid?: number | null;
}): {
  dir: string;
  skills: SkillEntry[];
  problems: SkillsError[];
};
export declare function isGlobalInstall(env: Env): boolean;
export declare function isCI(env: Env): boolean;
export declare function isTopLevelPackage(pkgRoot: string): boolean;
export declare function oneLine(s: string): string;
export declare function runPostinstall(o: {
  env: Env;
  home: string | undefined;
  pkgRoot: string;
  uid?: number | null;
  log: (line: string) => void;
}): 0;
