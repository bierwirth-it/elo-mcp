import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/server.js";
import { testEnv } from "./support/harness.js";
import { MockIx } from "./support/mock-ix.js";

/**
 * End-to-end: starts the built server (dist/index.js) as a child process over
 * STDIO with the MCP SDK client and calls all tools against the mock IX.
 */
const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const mock = new MockIx();
let client: Client;
let stderr = "";

beforeAll(async () => {
  if (!existsSync(entry)) throw new Error("dist/index.js missing: run `npm run build` first (npm test does this)");
  await mock.start();
  const env = { ...testEnv(mock), PATH: process.env.PATH ?? "", LOG_LEVEL: "info" } as Record<string, string>;
  const transport = new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "pipe" });
  transport.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString();
  });
  client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  await mock.stop();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]?.text ?? "";
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

describe("e2e over STDIO", () => {
  it("lists the seven tools and the instructions", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(client.getInstructions()).toContain("verbatim");
    expect(client.getServerVersion()?.name).toBe("elo-mcp");
  });

  it("calls all tools", async () => {
    const who = await call("archive_whoami");
    expect((who.user as { name: string }).name).toBe("svc-read");

    const project = await call("archive_find_project", { query: "P-2024-017" });
    const folder = (project.results as { id: string; match: string }[])[0];
    expect(folder).toMatchObject({ id: "100", match: "exact" });

    const listing = await call("archive_browse", { folder: folder?.id });
    expect((listing.results as unknown[]).length).toBe(4);

    const search = await call("archive_search", { query: "Edelstahl", scope: folder?.id });
    const doc = (search.results as { id: string; guid: string; link: string; path: string }[])[0];
    expect(doc?.id).toBe("1000");

    const text = await call("archive_read_text", { id: doc?.guid });
    expect(text.text).toContain("Gewährleistung");

    const details = await call("archive_details", { id: doc?.id });
    expect(details.versionCount).toBe(2);

    const link = await call("archive_link", { id: doc?.id });
    expect(link.link).toBe(doc?.link);
    expect(link.path).toBe(doc?.path);

    expect(mock.violations).toEqual([]);
    expect(mock.openSearches).toBe(0);
  });

  it("keeps stdout clean: logs go to stderr", () => {
    expect(stderr).toContain("running on stdio");
    expect(stderr).toContain("IX login ok");
    expect(stderr).not.toContain("fixture-password");
  });
});
