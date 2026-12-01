import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { log } from "./log.js";
import { VERSION } from "./version.js";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Checks a bearer token against the configured tokens in constant time.
 * Comparing SHA-256 digests keeps the comparison length independent.
 */
export function isAuthorized(header: string | undefined, tokens: string[]): boolean {
  if (!header) return false;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m || !m[1]) return false;
  const given = digest(m[1].trim());
  let ok = false;
  for (const t of tokens) {
    if (timingSafeEqual(given, digest(t))) ok = true;
  }
  return ok;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data), ...headers });
  res.end(data);
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Parse error: invalid JSON"), { status: 400 });
  }
}

export interface HttpOptions {
  port: number;
  host?: string;
  accessTokens: string[];
  /** Creates a fresh MCP server per request (stateless Streamable HTTP). */
  createServer: () => McpServer;
}

/**
 * Streamable HTTP endpoint on /mcp (stateless: one transport per request, as
 * recommended by the MCP SDK for horizontally scalable deployments) and an
 * unauthenticated health check on /healthz that never contacts ELO.
 */
export function startHttpServer(options: HttpOptions): Promise<Server> {
  const server = createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      log.error("HTTP request failed", e);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error");
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "method not allowed" }, { allow: "GET, HEAD" });
        return;
      }
      sendJson(res, 200, { status: "ok", version: VERSION });
      return;
    }
    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    if (!isAuthorized(req.headers.authorization, options.accessTokens)) {
      jsonRpcError(res, 401, -32001, "Unauthorized: missing or invalid bearer token", { "www-authenticate": 'Bearer realm="elo-mcp"' });
      return;
    }
    let body: unknown;
    if (req.method === "POST") {
      try {
        body = await readBody(req);
      } catch (e) {
        const err = e as Error & { status?: number };
        jsonRpcError(res, err.status ?? 400, -32700, err.message);
        return;
      }
    }
    // GET and DELETE are answered by the SDK transport (stateless mode: no
    // standalone streams, no sessions to delete).
    const mcp = options.createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  // Listen dual-stack ("::") by default so health checks against "localhost" work whether it
  // resolves to ::1 or 127.0.0.1; fall back to IPv4 only where IPv6 is unavailable.
  const listen = (host: string) =>
    new Promise<Server>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve(server);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(options.port, host);
    });

  if (options.host) return listen(options.host);
  return listen("::").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "EAFNOSUPPORT" || err.code === "EADDRNOTAVAIL") return listen("0.0.0.0");
    throw err;
  });
}
