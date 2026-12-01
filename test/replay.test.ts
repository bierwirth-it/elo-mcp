import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness } from "./support/harness.js";
import { MockIx } from "./support/mock-ix.js";
import { validateRequest, validateResponse } from "./support/spec-validator.js";

interface Fixture {
  anonymized: boolean;
  calls: { op: string; request: unknown; status: number; response: unknown }[];
}

const recordedDir = fileURLToPath(new URL("./fixtures/recorded/", import.meta.url));
const script = fileURLToPath(new URL("../scripts/recordings-to-fixtures.mjs", import.meta.url));

function specErrors(f: Fixture): string[] {
  return f.calls
    .filter((c) => c.op !== "download")
    .flatMap((c) => [...validateRequest(c.op, c.request), ...validateResponse(c.op, c.response)]);
}

describe("recorded fixtures (replay)", () => {
  const files = existsSync(recordedDir) ? readdirSync(recordedDir).filter((f) => f.endsWith(".json")) : [];

  it("has at least one committed recording", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s matches openapi.json and contains no secrets", (file) => {
    const text = readFileSync(join(recordedDir, file), "utf8");
    const fixture = JSON.parse(text) as Fixture;
    expect(specErrors(fixture)).toEqual([]);
    expect(text).not.toMatch(/"userPwd":\s*"(?!\*\*\*)/);
    expect(text).not.toMatch(/"ticket":\s*"(?!\*\*\*)/);
  });
});

describe("record -> fixture pipeline", () => {
  const mock = new MockIx();
  beforeAll(async () => {
    await mock.start();
  });
  afterAll(async () => {
    await mock.stop();
  });

  it("records a tool session and converts it into an anonymized, spec-valid fixture", async () => {
    const dir = mkdtempSync(join(tmpdir(), "elo-mcp-rec-"));
    const h = await harness(mock, { IX_RECORD_DIR: dir });
    await h.call("archive_find_project", { query: "P-2024-017" });
    await h.call("archive_details", { id: "1000" });
    await h.call("archive_read_text", { id: "1010" });
    await h.close();

    const out = join(dir, "out", "session.json");
    execFileSync(process.execPath, [script, dir, out, "--anonymize"], { stdio: "pipe" });
    const text = readFileSync(out, "utf8");
    const fixture = JSON.parse(text) as Fixture;
    expect(fixture.anonymized).toBe(true);
    expect(fixture.calls.map((c) => c.op)).toEqual([
      "login",
      "getConstants",
      "findFirstSords",
      "findClose",
      "checkoutSord",
      "checkoutDocMask",
      "checkoutDoc",
      "checkoutDoc",
      "download",
    ]);
    expect(specErrors(fixture)).toEqual([]);
    for (const secretOrData of ["fixture-password", "mock-ticket-1", "Treppe Huber", "Erika Muster", "svc-read", "Aufmaß"]) {
      expect(text).not.toContain(secretOrData);
    }
    expect(text).toContain("anon-");
  });
});
