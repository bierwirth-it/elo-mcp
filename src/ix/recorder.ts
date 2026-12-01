import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskSecrets } from "../log.js";

/** Keys whose values are always replaced in recordings. */
const SECRET_KEYS = new Set(["userpwd", "pwd", "ticket", "authorization", "cookie", "set-cookie", "elo-approved"]);

export const REDACTED = "***";

/** Deep copy with secrets replaced. Strings are scanned for embedded tickets. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.has(k.toLowerCase()) && v !== undefined && v !== null ? REDACTED : redact(v);
    }
    return out;
  }
  if (typeof value === "string") return maskSecrets(value);
  return value;
}

export interface Recording {
  op: string;
  request: unknown;
  status: number;
  response: unknown;
}

/**
 * Record mode: writes each IX request/response pair as one JSON file.
 * Secrets are redacted; document content bytes are never written.
 */
export class Recorder {
  private seq = 0;
  private readonly prefix: string;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.prefix = new Date().toISOString().replace(/[:.]/g, "-");
  }

  record(entry: Recording): string {
    this.seq += 1;
    const file = join(this.dir, `${this.prefix}-${String(this.seq).padStart(5, "0")}-${entry.op.replace(/[^\w.-]/g, "_")}.json`);
    const data = {
      op: entry.op,
      request: redact(entry.request),
      status: entry.status,
      response: redact(entry.response),
    };
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return file;
  }
}
