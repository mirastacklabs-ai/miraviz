import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchemaObject, ValidateFunction } from "ajv/dist/2020.js";
import specSchema from "../../../../schema/v1.json";

/** `schema/v1.json`, the source of truth for spec v1 (contracts §3). */
export const rootSchema = specSchema as unknown as AnySchemaObject;

export const SCHEMA_ID = rootSchema.$id as string;

let ajv: Ajv2020 | undefined;
const validators = new Map<string, ValidateFunction | undefined>();
const locations = new WeakMap<object, string>();

function escapeToken(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

function index(node: unknown, pointer: string): void {
  if (node === null || typeof node !== "object") return;
  locations.set(node, pointer);
  if (Array.isArray(node)) node.forEach((child, k) => index(child, `${pointer}/${k}`));
  else for (const [k, child] of Object.entries(node)) index(child, `${pointer}/${escapeToken(k)}`);
}

function instance(): Ajv2020 {
  if (!ajv) {
    // Options fixed by contracts §3.1; `verbose` only adds `parentSchema` to errors (allowed field names)
    // and `logger: false` mutes Ajv's deprecation notice for `unicode`.
    ajv = new Ajv2020({
      strict: true,
      allErrors: true,
      discriminator: true,
      unicode: false,
      verbose: true,
      logger: false,
    });
    ajv.addSchema(rootSchema);
    index(rootSchema, "#");
  }
  return ajv;
}

/** Validator for the schema node at `pointer` (`"#"` is the whole spec; `"#/$defs/query~1loki"` a query shape). */
export function validatorAt(pointer: string): ValidateFunction | undefined {
  if (!validators.has(pointer)) {
    validators.set(pointer, instance().getSchema(`${SCHEMA_ID}${pointer === "#" ? "" : pointer}`));
  }
  return validators.get(pointer);
}

/** JSON pointer (`#/…`) of a node of `schema/v1.json`, by identity. */
export function locate(node: object | undefined): string | undefined {
  instance();
  return node ? locations.get(node) : undefined;
}

/** Resolve a local `#/…` reference. */
export function deref(node: AnySchemaObject | undefined): AnySchemaObject | undefined {
  let cur = node;
  for (let n = 0; cur && typeof cur.$ref === "string" && n < 8; n++) {
    let target: unknown = rootSchema;
    for (const raw of cur.$ref.replace(/^#\/?/, "").split("/").filter(Boolean)) {
      const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
      target = (target as Record<string, unknown> | undefined)?.[key];
    }
    cur = target as AnySchemaObject | undefined;
  }
  return cur;
}
