// Generates packages/core/src/contracts/spec.generated.ts from schema/v1.json (contracts §3.4).
// Run through the container: scripts/dev.sh schema:types
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schema = JSON.parse(readFileSync(resolve(root, "schema/v1.json"), "utf8"));
const out = resolve(root, "packages/core/src/contracts/spec.generated.ts");

// `allOf` lists made only of if/then members hold validation rules that produce no type (contracts §3.1, §3.6).
// json-schema-to-typescript would turn them into `& {...}` intersections, so strip them before generating.
function stripConditionalRules(node) {
  if (Array.isArray(node)) return node.forEach(stripConditionalRules);
  if (node === null || typeof node !== "object") return;
  if (
    Array.isArray(node.allOf) &&
    node.allOf.every((m) => m && typeof m === "object" && "if" in m)
  ) {
    delete node.allOf;
  }
  Object.values(node).forEach(stripConditionalRules);
}
stripConditionalRules(schema);

const ts = await compile(schema, "Spec", {
  ignoreMinAndMaxItems: true,
  bannerComment: "// Generated from schema/v1.json by `pnpm schema:types`. Generated, do not edit.",
  unreachableDefinitions: true,
  cwd: resolve(root, "schema"),
  additionalProperties: true,
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, ts);
