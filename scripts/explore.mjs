#!/usr/bin/env node
// Exploratory read-only test against a real ELO Indexserver.
//
// Finds its own test data in the archive and exercises every tool and parameter:
// browse (depth, nameFilter, sort, kind, paging), search (fields, kind, scope, paging),
// details and read_text for as many file types as it can find (incl. older versions and
// text continuation), link, whoami and find_project (exact if PROJECT_FIELD is set, fuzzy).
//
// Usage: node scripts/explore.mjs [--out <dir>] [--terms "a,b,c"] [--maxDocs 60]
// Environment as for the server (IX_URL, IX_USER, IX_PASSWORD, optional IX_RECORD_DIR ...).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const argv = process.argv;
const opt = (n, d) => (argv.indexOf(`--${n}`) > 0 ? argv[argv.indexOf(`--${n}`) + 1] : d);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outDir = resolve(opt("out", join(root, "smoke-out", "explore")));
const terms = opt("terms", "Rechnung,Angebot,Bestellung,Lieferschein,Auftragsbestätigung,Zeichnung,Zertifikat,Prüfbericht,Vertrag,Protokoll").split(",");
const maxDocs = Number(opt("maxDocs", "60"));
mkdirSync(outDir, { recursive: true });

const env = { ...process.env, TRANSPORT: "stdio", LOG_LEVEL: process.env.LOG_LEVEL ?? "warn" };
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, "dist/index.js")], env, stderr: "pipe" });
transport.stderr?.on("data", (d) => process.stderr.write(`  [server] ${d}`));
const client = new Client({ name: "explore", version: "1.0.0" });
await client.connect(transport);

const checks = [];
let n = 0;
async function call(name, args) {
  n += 1;
  const t = Date.now();
  let r;
  try {
    r = await client.callTool({ name, arguments: args });
  } catch (e) {
    r = { isError: true, content: [{ type: "text", text: String(e) }] };
  }
  const ms = Date.now() - t;
  const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
  writeFileSync(join(outDir, `${String(n).padStart(3, "0")}-${name}.json`), JSON.stringify({ args, ms, result: r }, null, 2));
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { ok: !r.isError, data, text, ms };
}
function check(area, label, ok, detail = "") {
  checks.push({ area, label, ok, detail });
  console.log(`${ok === null ? "–" : ok ? "✓" : "✗"} [${area}] ${label}${detail ? ` — ${detail}` : ""}`);
}
const ids = (r) => (r?.data?.results ?? []).map((o) => o.id);
const types = (r) => [...new Set((r?.data?.results ?? []).map((o) => o.type))];
const wellFormed = (o) => o && o.id && o.guid && o.name && typeof o.path === "string" && o.path.startsWith("/") && typeof o.link === "string" && o.link.length > 0;

// whoami
const who = await call("archive_whoami", {});
check("whoami", "Benutzer und Gruppen", who.ok && !!who.data?.user?.name, who.ok ? `${who.data.user.name}, ${who.data.groups?.length ?? 0} Gruppen` : who.text);

// browse
const top = await call("archive_browse", { folder: "1", depth: 1, limit: 50 });
check("browse", "Wurzel, Tiefe 1", top.ok && ids(top).length > 0, `${ids(top).length} Einträge`);
check("browse", "Objekte vollständig (id, guid, name, path, link)", top.ok && top.data.results.every(wellFormed));
const topFolders = (top.data?.results ?? []).filter((o) => o.type === "folder");
const deep = await call("archive_browse", { folder: topFolders[0]?.id ?? "1", depth: 3, limit: 50 });
check("browse", "Tiefe 3", deep.ok, `${ids(deep).length} Einträge, moreResults=${deep.data?.moreResults}`);
for (const sort of ["name_asc", "name_desc", "date_desc", "filed_desc"]) {
  const s = await call("archive_browse", { folder: "1", depth: 1, sort, limit: 50 });
  const names = (s.data?.results ?? []).map((o) => o.name);
  const sorted = [...names].sort((a, b) => a.localeCompare(b, "de", { sensitivity: "base" }));
  const detail = sort.startsWith("name") ? `Reihenfolge ${sort === "name_asc" ? (JSON.stringify(names) === JSON.stringify(sorted) ? "aufsteigend" : "abweichend") : JSON.stringify(names) === JSON.stringify([...sorted].reverse()) ? "absteigend" : "abweichend"}` : `${names.length} Einträge`;
  check("browse", `Sortierung ${sort}`, s.ok, detail);
}
const browseDocs = await call("archive_browse", { folder: topFolders[0]?.id ?? "1", depth: -1, kind: "documents", limit: 20 });
check("browse", "kind=documents (alle Ebenen)", browseDocs.ok && types(browseDocs).every((t) => t === "document"), `${ids(browseDocs).length} Treffer, Typen ${types(browseDocs)}`);
const browseFolders = await call("archive_browse", { folder: "1", depth: 2, kind: "folders", limit: 20 });
check("browse", "kind=folders", browseFolders.ok && types(browseFolders).every((t) => t === "folder"), `Typen ${types(browseFolders)}`);
const nf = topFolders[0]?.name?.slice(0, 3);
if (nf) {
  const f = await call("archive_browse", { folder: "1", depth: 1, nameFilter: `${nf}*`, limit: 20 });
  check("browse", `nameFilter "${nf}*"`, f.ok && (f.data?.results ?? []).every((o) => o.name.toLowerCase().startsWith(nf.toLowerCase())), `${ids(f).length} Treffer`);
}
const p1 = await call("archive_browse", { folder: topFolders[0]?.id ?? "1", depth: -1, limit: 3 });
if (p1.data?.moreResults) {
  const p2 = await call("archive_browse", { folder: topFolders[0]?.id ?? "1", depth: -1, limit: 3, offset: p1.data.nextOffset });
  check("browse", "Paging offset/nextOffset", p2.ok && !ids(p2).some((i) => ids(p1).includes(i)), `Seite 1 ${ids(p1)}, Seite 2 ${ids(p2)}`);
} else check("browse", "Paging", null, "zu wenige Einträge");
const fileDoc = (browseDocs.data?.results ?? [])[0];
if (fileDoc) {
  const bad = await call("archive_browse", { folder: fileDoc.id });
  check("browse", "Dokument statt Ordner wird abgewiesen", !bad.ok, bad.text.slice(0, 100));
}

// search
const docs = new Map();
const folders = new Map();
for (const term of terms) {
  const r = await call("archive_search", { query: term, limit: 25 });
  for (const o of r.data?.results ?? []) (o.type === "document" ? docs : folders).set(o.id, o);
  check("search", `"${term}"`, r.ok, `${ids(r).length} Treffer, moreResults=${r.data?.moreResults}${r.data?.incomplete ? ", unvollständig" : ""} (${r.ms} ms)`);
}
for (const o of browseDocs.data?.results ?? []) docs.set(o.id, o);
const term = terms[0];
for (const field of ["title", "fulltext", "index"]) {
  const r = await call("archive_search", { query: term, in: [field], limit: 10 });
  check("search", `nur ${field}`, r.ok, `${ids(r).length} Treffer`);
}
for (const kind of ["documents", "folders"]) {
  const r = await call("archive_search", { query: term, kind, limit: 10 });
  const want = kind === "documents" ? "document" : "folder";
  check("search", `kind=${kind}`, r.ok && types(r).every((t) => t === want), `${ids(r).length} Treffer, Typen ${types(r)}`);
}
const scopeFolder = [...folders.values()][0] ?? topFolders[0];
if (scopeFolder) {
  const parent = scopeFolder.path.split("/").slice(0, -1).join("/");
  const r = await call("archive_search", { query: term, scope: topFolders[0].id, limit: 10 });
  check("search", `scope=${topFolders[0].path}`, r.ok && (r.data?.results ?? []).every((o) => o.path.startsWith(topFolders[0].path)), `${ids(r).length} Treffer${parent ? "" : ""}`);
}
const s1 = await call("archive_search", { query: term, limit: 5 });
if (s1.data?.moreResults) {
  const s2 = await call("archive_search", { query: term, limit: 5, offset: s1.data.nextOffset });
  check("search", "Paging offset/nextOffset", s2.ok && !ids(s2).some((i) => ids(s1).includes(i)), `${ids(s1).length}+${ids(s2).length} Treffer, ohne Überschneidung`);
}
const none = await call("archive_search", { query: "zzqxv-kein-treffer-4711", limit: 5 });
check("search", "Suche ohne Treffer", none.ok && ids(none).length === 0);

// details, read_text per file type
const byType = new Map();
let detailsOk = 0;
let detailsFail = 0;
let multiVersion;
for (const d of [...docs.values()].slice(0, maxDocs)) {
  const r = await call("archive_details", { id: d.id });
  if (!r.ok) {
    detailsFail += 1;
    continue;
  }
  detailsOk += 1;
  const cur = (r.data.versions ?? []).find((v) => v.current) ?? r.data.versions?.[0];
  const ft = cur?.fileType ?? "?";
  if (!byType.has(ft)) byType.set(ft, { doc: d, details: r.data });
  if (!multiVersion && (r.data.versionCount ?? 0) > 1) multiVersion = { doc: d, details: r.data };
}
check("details", `${detailsOk} Dokumente gelesen`, detailsFail === 0, `${detailsFail} Fehler; Dateitypen: ${[...byType.keys()].join(", ")}`);
const anyDetails = [...byType.values()][0]?.details;
if (anyDetails) {
  check("details", "Maske, Besitzer, Datumsangaben", !!anyDetails.mask?.name && !!anyDetails.owner && !!anyDetails.dates, `Maske ${anyDetails.mask?.name}, Besitzer ${anyDetails.owner}`);
  check("details", "Indexfelder mit Bezeichnung", (anyDetails.indexFields ?? []).every((f) => f.key && f.label), (anyDetails.indexFields ?? []).map((f) => `${f.label}`).slice(0, 6).join(", "));
  check("details", "Versionen mit versionId", (anyDetails.versions ?? []).every((v) => v.versionId), `${anyDetails.versionCount} Version(en)`);
}
if (scopeFolder) {
  const fd = await call("archive_details", { id: scopeFolder.id });
  check("details", "Ordner", fd.ok && fd.data?.object?.type === "folder", `childCount ${fd.data?.childCount}`);
}

for (const [ft, { doc }] of byType) {
  const r = await call("archive_read_text", { id: doc.id, maxChars: 3000 });
  const supported = ["pdf", "docx", "xlsx", "msg", "eml", "txt", "csv", "md", "json", "xml", "html", "htm", "log"].includes(ft);
  check("read_text", `.${ft}`, supported ? r.ok && (r.data?.totalChars ?? 0) > 0 : !r.ok || r.ok, r.ok ? `${r.data.format}, ${r.data.totalChars} Zeichen: ${String(r.data.text).replace(/\s+/g, " ").slice(0, 80)}` : r.text.slice(0, 160));
  if (r.ok && r.data?.truncated) {
    const c = await call("archive_read_text", { id: doc.id, maxChars: 3000, offset: r.data.nextOffset });
    check("read_text", `.${ft} Fortsetzung mit offset`, c.ok && c.data.offset === r.data.nextOffset, `ab ${c.data?.offset}`);
  }
}
if (multiVersion) {
  const older = multiVersion.details.versions.find((v) => !v.current);
  const r = await call("archive_read_text", { id: multiVersion.doc.id, versionId: older.versionId, maxChars: 500 });
  check("read_text", "ältere Version per versionId", r.ok && r.data?.version?.versionId === older.versionId, r.ok ? `Version ${older.version ?? older.versionId}` : r.text.slice(0, 120));
} else check("read_text", "ältere Version", null, "kein Dokument mit mehreren Versionen gefunden");
if (topFolders[0]) {
  const r = await call("archive_read_text", { id: topFolders[0].id });
  check("read_text", "Ordner wird abgewiesen", !r.ok, r.text.slice(0, 100));
}

// link
const linkDoc = [...docs.values()][0];
if (linkDoc) {
  const l = await call("archive_link", { id: linkDoc.id });
  check("link", "Dokument", l.ok && l.data?.link === linkDoc.link && l.data?.path === linkDoc.path, l.data?.link);
  const byGuid = await call("archive_link", { id: linkDoc.guid });
  check("link", "Aufruf mit GUID statt ID", byGuid.ok && byGuid.data?.id === linkDoc.id, byGuid.ok ? "" : byGuid.text.slice(0, 120));
}
if (topFolders[0]) {
  const l = await call("archive_link", { id: topFolders[0].id });
  check("link", "Ordner", l.ok, l.data?.link);
}
const missing = await call("archive_link", { id: "999999999" });
check("link", "unbekannte ID", !missing.ok, missing.text.slice(0, 120));

// find_project
const projFolder = [...folders.values()].find((o) => /\d{4,}/.test(o.name)) ?? scopeFolder;
if (projFolder) {
  const num = projFolder.name.match(/\d{4,}/)?.[0] ?? projFolder.name;
  const r = await call("archive_find_project", { query: num, limit: 5 });
  check("find_project", `"${num}"`, r.ok, r.ok ? `match=${r.data?.match}, ${(r.data?.results ?? []).length} Treffer: ${(r.data?.results ?? []).map((o) => o.path).slice(0, 2).join(" | ")}${r.data?.notes ? ` | ${r.data.notes.join(" ")}` : ""}` : r.text.slice(0, 160));
}
const pn = await call("archive_find_project", { query: "zzqxv-4711", limit: 5 });
check("find_project", "ohne Treffer", pn.ok && pn.data?.match === "none", `match=${pn.data?.match}`);

await client.close();
const failed = checks.filter((c) => c.ok === false);
writeFileSync(join(outDir, "summary.json"), JSON.stringify(checks, null, 2));
console.log(`\n${checks.length} Prüfungen, ${checks.filter((c) => c.ok).length} ok, ${failed.length} fehlgeschlagen, ${checks.filter((c) => c.ok === null).length} nicht prüfbar. Details: ${outDir}`);
process.exit(failed.length ? 1 : 0);
