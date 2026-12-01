import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAuthorized, startHttpServer } from "../../src/http.js";
import { loadConfig } from "../../src/config.js";
import { IxClient } from "../../src/ix/client.js";
import { createMcpServer } from "../../src/server.js";
import { VERSION } from "../../src/version.js";

let server: Server;
let base: string;

beforeAll(async () => {
  // IX is unreachable on purpose: /healthz, initialize and tools/list must not need it.
  const config = loadConfig({ IX_URL: "http://127.0.0.1:1/ix/rest", IX_USER: "x", IX_PASSWORD: "y", TRANSPORT: "http", ACCESS_TOKENS: "tok-a,tok-b" });
  const client = new IxClient({ url: config.ixUrl, user: "x", password: "y", language: "de", country: "DE", timeZone: "UTC", timeoutMs: 2000 });
  server = await startHttpServer({ port: 0, host: "127.0.0.1", accessTokens: config.accessTokens, createServer: () => createMcpServer(client, config) });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

const rpc = (body: unknown, token?: string) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };

describe("HTTP transport", () => {
  it("serves /healthz without auth and without IX", async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: "ok", version: VERSION });
  });

  it("rejects /mcp without or with a wrong token (401)", async () => {
    const none = await rpc(initialize);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    expect((await rpc(initialize, "wrong")).status).toBe(401);
    expect((await rpc(initialize, "tok-a-longer")).status).toBe(401);
    const get = await fetch(`${base}/mcp`);
    expect(get.status).toBe(401);
  });

  it("accepts each configured token: initialize and tools/list", async () => {
    const init = await rpc(initialize, "tok-b");
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(initBody.result.serverInfo.name).toBe("elo-mcp");
    expect(initBody.result.instructions).toContain("verbatim");

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, "tok-a");
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { result: { tools: { name: string }[] } };
    expect(listBody.result.tools).toHaveLength(7);
  });

  it("answers tool calls with an error result when ELO is unreachable", async () => {
    const r = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "archive_whoami", arguments: {} } }, "tok-a");
    const body = (await r.json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toContain("Cannot reach the ELO Indexserver");
  });

  it("returns 404 for other paths and 400 for invalid JSON", async () => {
    expect((await fetch(`${base}/other`)).status).toBe(404);
    const bad = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer tok-a", "content-type": "application/json" }, body: "{" });
    expect(bad.status).toBe(400);
  });
});

describe("isAuthorized", () => {
  it("compares bearer tokens", () => {
    expect(isAuthorized("Bearer abc", ["abc"])).toBe(true);
    expect(isAuthorized("bearer  abc ", ["x", "abc"])).toBe(true);
    expect(isAuthorized("Basic abc", ["abc"])).toBe(false);
    expect(isAuthorized("Bearer ab", ["abc"])).toBe(false);
    expect(isAuthorized(undefined, ["abc"])).toBe(false);
    expect(isAuthorized("Bearer ", ["abc"])).toBe(false);
  });
});
