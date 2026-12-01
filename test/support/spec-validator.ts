import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv, type ValidateFunction } from "ajv";
import addFormatsModule from "ajv-formats";

/**
 * Validates IX REST requests and responses against the official OpenAPI
 * document in spec/ix-rest-v25/openapi.json.
 *
 * - The operation path must exist and accept POST.
 * - The body must be valid against the requestBody / 200 response schema.
 * - Because the spec does not use additionalProperties:false, members that
 *   are not declared in the schema are reported as violations as well.
 */

type Schema = {
  $ref?: string;
  type?: string;
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  items?: Schema;
  allOf?: Schema[];
};

interface OpenApi {
  paths: Record<string, Record<string, { requestBody?: { content?: Record<string, { schema?: Schema }> }; responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }>>;
  components: { schemas: Record<string, Schema> };
}

const specPath = fileURLToPath(new URL("../../spec/ix-rest-v25/openapi.json", import.meta.url));
export const spec = JSON.parse(readFileSync(specPath, "utf8")) as OpenApi;

const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as unknown as (a: Ajv) => Ajv;
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: true });
addFormats(ajv);
ajv.addFormat("int32", { type: "number", validate: (n: number) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 });
ajv.addFormat("double", { type: "number", validate: () => true });
ajv.addFormat("float", { type: "number", validate: () => true });
ajv.addFormat("binary", () => true);
ajv.addSchema({ $id: "ix", components: spec.components });

const compiled = new Map<string, ValidateFunction>();
function validatorFor(ref: string): ValidateFunction {
  let v = compiled.get(ref);
  if (!v) {
    v = ajv.compile({ $ref: `ix${ref}` });
    compiled.set(ref, v);
  }
  return v;
}

function resolve(schema: Schema): Schema {
  let s = schema;
  const seen = new Set<string>();
  while (s.$ref) {
    if (seen.has(s.$ref)) break;
    seen.add(s.$ref);
    const name = s.$ref.replace("#/components/schemas/", "");
    const target = spec.components.schemas[name];
    if (!target) throw new Error(`unresolved $ref ${s.$ref}`);
    s = target;
  }
  return s;
}

/** Collects declared properties including those inherited through allOf. */
function flatten(schema: Schema): { properties: Record<string, Schema>; additional: boolean | Schema | undefined; items?: Schema } {
  const s = resolve(schema);
  let properties: Record<string, Schema> = { ...(s.properties ?? {}) };
  let additional = s.additionalProperties;
  for (const part of s.allOf ?? []) {
    const f = flatten(part);
    properties = { ...f.properties, ...properties };
    if (additional === undefined) additional = f.additional;
  }
  return s.items ? { properties, additional, items: s.items } : { properties, additional };
}

/** Reports members that are not declared in the schema (recursively). */
export function undeclaredMembers(value: unknown, schema: Schema, path = "$"): string[] {
  const s = resolve(schema);
  if (Array.isArray(value)) {
    const items = s.items;
    return items ? value.flatMap((v, i) => undeclaredMembers(v, items, `${path}[${i}]`)) : [];
  }
  if (value === null || typeof value !== "object") return [];
  const { properties, additional } = flatten(s);
  const out: string[] = [];
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const prop = properties[key];
    if (prop) {
      out.push(...undeclaredMembers(v, prop, `${path}.${key}`));
    } else if (additional && typeof additional === "object") {
      out.push(...undeclaredMembers(v, additional, `${path}.${key}`));
    } else if (additional !== true) {
      out.push(`${path}.${key} is not declared in the schema`);
    }
  }
  return out;
}

function schemaRef(op: string, kind: "request" | "response"): string | { error: string } {
  const path = spec.paths[`/IXServicePortIF/${op}`];
  if (!path) return { error: `operation /IXServicePortIF/${op} does not exist in openapi.json` };
  const post = path.post;
  if (!post) return { error: `operation ${op} does not accept POST` };
  const schema =
    kind === "request"
      ? post.requestBody?.content?.["application/json"]?.schema
      : post.responses?.["200"]?.content?.["application/json"]?.schema;
  if (!schema?.$ref) return { error: `operation ${op} has no ${kind} schema` };
  return schema.$ref;
}

function validate(op: string, body: unknown, kind: "request" | "response"): string[] {
  const ref = schemaRef(op, kind);
  if (typeof ref !== "string") return [ref.error];
  const v = validatorFor(ref);
  const errors: string[] = [];
  if (!v(body)) {
    for (const e of v.errors ?? []) errors.push(`${op} ${kind}: ${e.instancePath || "$"} ${e.message ?? ""}`.trim());
  }
  for (const u of undeclaredMembers(body, { $ref: ref })) errors.push(`${op} ${kind}: ${u}`);
  return errors;
}

export function operationExists(op: string, method: string): string | null {
  const path = spec.paths[`/IXServicePortIF/${op}`];
  if (!path) return `operation /IXServicePortIF/${op} does not exist in openapi.json`;
  if (!path[method.toLowerCase()]) return `operation ${op} does not accept ${method}`;
  return null;
}

export const validateRequest = (op: string, body: unknown) => validate(op, body, "request");
export const validateResponse = (op: string, body: unknown) => validate(op, body, "response");
