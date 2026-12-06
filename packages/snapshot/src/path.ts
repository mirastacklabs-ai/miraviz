// contracts §7: snapshot path naming.
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { MiravizError } from "@miraviz/core";
import type { SnapshotPathFn } from "@miraviz/core";

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SUFFIX = ".miraviz.json";

/** `<cwd>/.miraviz/snapshots/<spec path relative to cwd, POSIX, minus a trailing ".miraviz.json" only>/<dataId>.json`.
 *  Other extensions are kept, so `a/x.json` and `a/x.miraviz.json` never share a directory. */
export const snapshotPath: SnapshotPathFn = (cwd, specPath, dataId) => {
  if (!ID.test(dataId) || dataId.length > 48) {
    throw new MiravizError("E_PATH", `invalid data id "${dataId}" for a snapshot path`, {
      suggestion: "use a kebab-case id of at most 48 characters",
    });
  }
  const root = resolve(cwd);
  const rel = relative(root, resolve(root, specPath));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new MiravizError("E_PATH", `path "${specPath}" is outside the working directory`, {
      suggestion: `move the file under ${cwd} or use --out for outputs`,
    });
  }
  const posix = rel.split(sep).join("/");
  const base = posix.slice(posix.lastIndexOf("/") + 1);
  const dir =
    base.endsWith(SUFFIX) && base.length > SUFFIX.length ? posix.slice(0, -SUFFIX.length) : posix;
  return join(root, ".miraviz", "snapshots", ...dir.split("/"), `${dataId}.json`);
};
