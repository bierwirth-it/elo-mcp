#!/usr/bin/env node
import type { Server } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, loadConfig, type Config } from "./config.js";
import { startHttpServer } from "./http.js";
import { IxClient } from "./ix/client.js";
import { log } from "./log.js";
import { createMcpServer } from "./server.js";
import { VERSION } from "./version.js";

function createClient(config: Config): IxClient {
  return new IxClient({
    url: config.ixUrl,
    user: config.ixUser,
    password: config.ixPassword,
    language: config.ixLanguage,
    country: config.ixCountry,
    timeZone: config.ixTimeZone,
    ...(config.ixCa ? { ca: config.ixCa } : {}),
    ...(config.recordDir ? { recordDir: config.recordDir } : {}),
  });
}

async function main(): Promise<void> {
  let config: Config;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`elo-mcp: ${e.message}\n`);
      process.exit(2);
    }
    throw e;
  }

  const client = createClient(config);
  if (config.recordDir) log.warn(`record mode active: IX requests are written to ${config.recordDir}`);

  let httpServer: Server | null = null;
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, shutting down`);
    httpServer?.close();
    await client.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  if (config.transport === "http") {
    httpServer = await startHttpServer({
      port: config.port,
      accessTokens: config.accessTokens,
      createServer: () => createMcpServer(client, config),
    });
    log.info(`elo-mcp ${VERSION} listening on :${config.port} (POST /mcp, GET /healthz)`);
  } else {
    const server = createMcpServer(client, config);
    const transport = new StdioServerTransport();
    process.stdin.on("end", () => void shutdown("stdin closed"));
    await server.connect(transport);
    log.info(`elo-mcp ${VERSION} running on stdio`);
  }
}

main().catch((e: unknown) => {
  log.error("fatal", e);
  process.exit(1);
});
