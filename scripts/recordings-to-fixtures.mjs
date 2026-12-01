// Converts IX_RECORD_DIR recordings into a test fixture file.
//
// Usage:
//   node scripts/recordings-to-fixtures.mjs <recordDir> <outFile.json> [--anonymize]
//
// Every recording (one JSON file per IX call, already free of secrets) is
// merged in call order into one fixture file. With --anonymize, personal and
// business data (names, descriptions, index values, comments, user names) is
// replaced by stable placeholders, so the same value always maps to the same
// placeholder and paths stay consistent. The replay test validates all files
// in test/fixtures/recorded/ against openapi.json.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ANON_KEYS = new Set([
  "name",
  "desc",
  "displayName",
  "comment",
  "ownerName",
  "userName",
  "lockName",
  "maskName",
  "maskDisplayName",
  "hiddenText",
  "data",
  "displayData",
  "pathAsString",
  "query",
  "physPath",
]);

const placeholder = (value) => `anon-${createHash("sha256").update(value).digest("hex").slice(0, 8)}`;

function anonString(key, value) {
  if (value === "" || value === "*") return value;
  if (key === "pathAsString") return value.split("\u00b6").map((s) => (s ? placeholder(s) : s)).join("\u00b6");
  // keep wildcards so search semantics stay visible
  const m = /^(\*?)(.*?)(\*?)$/.exec(value);
  return `${m[1]}${placeholder(m[2])}${m[3]}`;
}

export function anonymize(value, key = "") {
  if (Array.isArray(value)) return value.map((v) => anonymize(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, anonymize(v, k)]));
  }
  if (typeof value === "string" && ANON_KEYS.has(key)) return anonString(key, value);
  return value;
}

export function convert(recordDir, { anonymize: anon = false } = {}) {
  const files = readdirSync(recordDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const calls = files.map((f) => {
    const r = JSON.parse(readFileSync(join(recordDir, f), "utf8"));
    if (!r.op || !("request" in r) || !("response" in r)) throw new Error(`${f} is not a recording`);
    const call = { op: r.op, request: r.request, status: r.status, response: r.response };
    // getConstants holds no business data; keep it unchanged.
    return anon && r.op !== "getConstants" ? { ...call, request: anonymize(call.request), response: anonymize(call.response) } : call;
  });
  return { source: "IX_RECORD_DIR", anonymized: anon, calls };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const [recordDir, outFile] = args.filter((a) => !a.startsWith("--"));
  if (!recordDir || !outFile) {
    console.error("usage: node scripts/recordings-to-fixtures.mjs <recordDir> <outFile.json> [--anonymize]");
    process.exit(2);
  }
  const fixture = convert(recordDir, { anonymize: flags.has("--anonymize") });
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(fixture, null, 2)}\n`);
  console.error(`${fixture.calls.length} calls written to ${outFile}`);
}
