#!/usr/bin/env node
// Read-only smoke test against a real ELO Indexserver.
//
// Starts the built server (dist/index.js) over STDIO with the current environment
// (IX_URL, IX_USER, IX_PASSWORD, optional PROJECT_FIELD, LINK_TEMPLATE, IX_RECORD_DIR ...)
// and calls every tool once. Prints a short summary per step and writes the full
// tool results to --out (default: ./smoke-out, ignored by git).
//
// Usage:
//   node scripts/smoke.mjs [--query <text>] [--folder <id>] [--project <number>] [--out <dir>]
//
// Only read operations are used; nothing in ELO is changed.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outDir = resolve(arg("out", join(root, "smoke-out")));
const query = arg("query", "Rechnung");
const startFolder = arg("folder", "1");
const project = arg("project", undefined);
mkdirSync(outDir, { recursive: true });

for (const key of ["IX_URL", "IX_USER", "IX_PASSWORD"]) {
  if (!process.env[key]) {
    console.error(`${key} is not set`);
    process.exit(2);
  }
}

const env = { ...process.env, TRANSPORT: "stdio", LOG_LEVEL: process.env.LOG_LEVEL ?? "info" };
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist/index.js")], env, stderr: "pipe" });
transport.stderr?.on("data", (d) => process.stderr.write(`  [server] ${d}`));
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

let step = 0;
let failures = 0;
async function call(name, args, summarize) {
  step += 1;
  const started = Date.now();
  let result;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (e) {
    result = { isError: true, content: [{ type: "text", text: String(e) }] };
  }
  const ms = Date.now() - started;
  const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
  writeFileSync(join(outDir, `${String(step).padStart(2, "0")}-${name}.json`), JSON.stringify({ args, ms, result }, null, 2));
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (result.isError) {
    failures += 1;
    console.log(`✗ ${name} ${JSON.stringify(args)} (${ms} ms)\n    ${text.slice(0, 400)}`);
    return undefined;
  }
  console.log(`✓ ${name} ${JSON.stringify(args)} (${ms} ms)${summarize && data ? `\n    ${summarize(data)}` : ""}`);
  return data;
}

const list = (items, n = 5) =>
  (items ?? [])
    .slice(0, n)
    .map((o) => `${o.type === "folder" ? "📁" : "📄"} ${o.id} ${o.path ?? o.name}`)
    .join("\n    ");

const tools = await client.listTools();
console.log(`tools/list: ${tools.tools.map((t) => t.name).join(", ")}`);

await call("archive_whoami", {}, (d) => JSON.stringify(d).slice(0, 300));

const browse = await call("archive_browse", { folder: startFolder, depth: 1, limit: 20 }, (d) => `${(d.results ?? []).length} Einträge, moreResults=${d.moreResults}\n    ${list(d.results)}`);

const search = await call("archive_search", { query, limit: 10 }, (d) => `${(d.results ?? []).length} Treffer, moreResults=${d.moreResults}, incomplete=${d.incomplete ?? false}\n    ${list(d.results)}`);
await call("archive_search", { query, kind: "folders", limit: 5 }, (d) => `${(d.results ?? []).length} Ordner\n    ${list(d.results)}`);

const candidates = [...(search?.results ?? []), ...(browse?.results ?? [])];
const doc = candidates.find((o) => o.type === "document");
const folder = candidates.find((o) => o.type === "folder");

if (folder) {
  await call("archive_browse", { folder: folder.id, depth: 2, limit: 10, sort: "name_asc" }, (d) => `${(d.results ?? []).length} Einträge unter ${folder.path}`);
}

if (doc) {
  const details = await call("archive_details", { id: doc.id }, (d) => {
    return `Pfad=${d.object?.path}, Maske=${d.mask?.name ?? "-"}, Indexfelder=${(d.indexFields ?? []).length}, Versionen=${d.versionCount ?? 0}, Link=${d.object?.link}`;
  });
  await call("archive_link", { id: doc.id }, (d) => JSON.stringify(d).slice(0, 300));
  await call("archive_read_text", { id: doc.id, maxChars: 2000 }, (d) => `${d.format} ${d.totalChars} Zeichen gesamt: ${String(d.text ?? "").replace(/\s+/g, " ").slice(0, 200)}`);
  const older = (details?.versions ?? []).find((v) => v.current === false);
  if (older?.versionId) {
    await call("archive_read_text", { id: doc.id, versionId: String(older.versionId), maxChars: 500 }, (d) => `ältere Version ${older.versionId}: ${String(d.text ?? "").length} Zeichen`);
  }
} else {
  console.log("– kein Dokument gefunden; --query oder --folder anpassen");
}

if (project) {
  await call("archive_find_project", { query: project, limit: 5 }, (d) => `${JSON.stringify(d).slice(0, 400)}`);
}

await client.close();
console.log(`\n${step} Aufrufe, ${failures} Fehler. Vollständige Ergebnisse: ${outDir}`);
process.exit(failures ? 1 : 0);
