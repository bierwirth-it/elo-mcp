import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig, type Config } from "../../src/config.js";
import { IxClient } from "../../src/ix/client.js";
import { createMcpServer } from "../../src/server.js";
import { USER } from "../fixtures/archive.js";
import type { LoggedRequest, MockIx } from "./mock-ix.js";

export function testEnv(mock: MockIx, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    IX_URL: mock.baseUrl,
    IX_USER: USER.name,
    IX_PASSWORD: USER.password,
    PROJECT_FIELD: "PROJNR",
    PROJECT_MASK: "Projekt",
    LINK_TEMPLATE: "https://elo.example.test/web/#/archive/{guid}?id={id}",
    MAX_TEXT_CHARS: "100000",
    ...extra,
  };
}

export function clientFor(config: Config): IxClient {
  return new IxClient({
    url: config.ixUrl,
    user: config.ixUser,
    password: config.ixPassword,
    language: config.ixLanguage,
    country: config.ixCountry,
    timeZone: config.ixTimeZone,
    sessionIdleMs: config.ixSessionIdleMinutes * 60_000,
    ...(config.recordDir ? { recordDir: config.recordDir } : {}),
  });
}

export interface Harness {
  config: Config;
  ix: IxClient;
  mcp: Client;
  /** Calls a tool and returns the parsed JSON result (throws on isError). */
  call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Calls a tool and returns the error text (throws if the call succeeded). */
  callError: (name: string, args?: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

export async function harness(mock: MockIx, extra: Record<string, string> = {}): Promise<Harness> {
  const config = loadConfig(testEnv(mock, extra));
  const ix = clientFor(config);
  const server = createMcpServer(ix, config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.callTool({ name, arguments: args });
    const content = r.content as { type: string; text: string }[];
    return { isError: Boolean(r.isError), text: content[0]?.text ?? "", structured: r.structuredContent };
  };
  return {
    config,
    ix,
    mcp,
    call: async (name, args) => {
      const r = await raw(name, args);
      if (r.isError) throw new Error(`${name} failed: ${r.text}`);
      const parsed = JSON.parse(r.text) as Record<string, unknown>;
      return parsed;
    },
    callError: async (name, args) => {
      const r = await raw(name, args);
      if (!r.isError) throw new Error(`${name} unexpectedly succeeded: ${r.text}`);
      return r.text;
    },
    close: async () => {
      await mcp.close();
      await server.close();
    },
  };
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === "userPwd" ? "***" : normalize(v);
    }
    return out;
  }
  return value;
}

/** Request sequence (operation + normalized body) for snapshots. */
export function requestSequence(requests: LoggedRequest[]): { op: string; body: unknown }[] {
  return requests.map((r) => ({ op: r.op, body: normalize(r.body) }));
}
