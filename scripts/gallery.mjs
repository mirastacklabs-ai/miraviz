// `pnpm gallery` (C1, D-118): renders every examples/<name>/spec.miraviz.json to gallery/<name>.html with the built CLI.
// `render` never touches the network. Run after `pnpm build`. Exits 1 if any example fails to render.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = join(root, "plugin/bin/miraviz.mjs");
const examples = join(root, "examples");
const out = join(root, "gallery");

if (!existsSync(bundle)) {
  console.error("gallery: plugin/bin/miraviz.mjs is missing: run `pnpm build` first");
  process.exit(1);
}
const names = readdirSync(examples, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(examples, d.name, "spec.miraviz.json")))
  .map((d) => d.name)
  .sort();

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let failed = 0;
for (const name of names) {
  const tmp = join("gallery", `.${name}`); // relative to the repo root, which is the working directory
  const r = spawnSync(
    process.execPath,
    [bundle, "render", `examples/${name}/spec.miraviz.json`, "--html", "--out", tmp, "--json"],
    { cwd: root, encoding: "utf8" },
  );
  // The output name comes from the CLI's own `--json` result, never from a guess.
  let produced = "";
  try {
    const file = JSON.parse(r.stdout).outputs?.find((o) => o.format === "html")?.file;
    if (typeof file === "string") produced = isAbsolute(file) ? file : join(root, file);
  } catch {
    // unparsable stdout: reported as a failure below
  }
  if (r.status !== 0 || produced === "" || !existsSync(produced)) {
    failed++;
    console.error(`FAIL ${name}: exit ${r.status}\n${r.stdout}${r.stderr}`);
    rmSync(join(root, tmp), { recursive: true, force: true });
    continue;
  }
  renameSync(produced, join(out, `${name}.html`));
  rmSync(join(root, tmp), { recursive: true, force: true });
  console.log(`ok ${name}.html ${statSync(join(out, `${name}.html`)).size} bytes`);
}
console.log(`gallery: ${names.length - failed}/${names.length} examples rendered to gallery/`);
process.exit(failed > 0 ? 1 : 0);
