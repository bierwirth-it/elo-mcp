import { describe, expect, it } from "vitest";
import { CONSTANTS } from "./fixtures/archive.js";
import { operationExists, spec, validateRequest, validateResponse } from "./support/spec-validator.js";

/** Operations this read-only server is allowed to call. */
const USED_OPERATIONS = [
  "login",
  "logout",
  "getConstants",
  "findFirstSords",
  "findNextSords",
  "findClose",
  "checkoutSord",
  "checkoutDoc",
  "checkoutDocMask",
  "checkoutUsers",
  "checkoutSordPath",
];

describe("OpenAPI contract", () => {
  it("all used operations exist in openapi.json as POST", () => {
    for (const op of USED_OPERATIONS) expect(operationExists(op, "POST"), op).toBeNull();
  });

  it("no used operation writes, locks or deletes", () => {
    for (const op of USED_OPERATIONS) expect(op).not.toMatch(/^(checkin|create|delete|lock|unlock|ref|copy|move)/i);
  });

  it("the source only calls whitelisted operations", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name));
        else if (e.name.endsWith(".ts")) files.push(join(dir, e.name));
      }
    };
    walk("src");
    const called = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/\.(?:call|post)(?:<[^>]*>)?\(\s*"(\w+)"/g)) called.add(m[1] as string);
    }
    expect([...called].sort()).toEqual([...USED_OPERATIONS].sort());
  });

  it("detects unknown operations and wrong methods", () => {
    expect(operationExists("doesNotExist", "POST")).toContain("does not exist");
    expect(operationExists("checkoutSord", "GET")).toContain("does not accept GET");
  });

  it("detects wrong types in request bodies", () => {
    expect(validateRequest("checkoutSord", { objId: 1 })).toEqual([expect.stringContaining("/objId must be string")]);
    expect(validateRequest("findFirstSords", { max: "10" })).toEqual([expect.stringContaining("/max must be integer")]);
  });

  it("detects undeclared members, also nested and through allOf", () => {
    // The guide example uses "runAs"; the schema declares "runAsUser".
    expect(validateRequest("login", { userName: "a", userPwd: "b", runAs: "" })).toEqual([
      "login request: $.runAs is not declared in the schema",
    ]);
    expect(validateRequest("findFirstSords", { findInfo: { findChildren: { parentId: "1", depth: 2 } } })).toEqual([
      "findFirstSords request: $.findInfo.findChildren.depth is not declared in the schema",
    ]);
    expect(validateRequest("findFirstSords", { findInfo: { findByESearch: { searchOptions: { x: 1 } } } })).toEqual([
      "findFirstSords request: $.findInfo.findByESearch.searchOptions.x is not declared in the schema",
    ]);
  });

  it("accepts valid requests", () => {
    expect(
      validateRequest("checkoutDoc", { objId: "1", docId: "-1", editInfoZ: CONSTANTS.EDIT_INFO.mbDocument, lockZ: CONSTANTS.LOCK.NO }),
    ).toEqual([]);
  });

  it("validates responses including the getConstants fixture", () => {
    expect(validateResponse("getConstants", { result: CONSTANTS })).toEqual([]);
    expect(validateResponse("findFirstSords", { result: { sords: [{ id: "1" }] } })).toEqual([
      expect.stringContaining("/result/sords/0/id must be integer"),
    ]);
    expect(validateResponse("findClose", { result: 1 })).toEqual(["findClose response: $.result is not declared in the schema"]);
  });

  it("uses the bundled spec version 25", () => {
    expect((spec as unknown as { info: { version: string } }).info.version).toMatch(/^25\./);
  });
});
