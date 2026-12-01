/**
 * Minimal logger. Always writes to stderr so that stdout stays reserved for
 * the MCP protocol when the STDIO transport is used.
 */
type Level = "debug" | "info" | "warn" | "error";

const order: Record<Level | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function threshold(): number {
  const env = (process.env.LOG_LEVEL ?? "info").toLowerCase() as Level | "silent";
  return order[env] ?? order.info;
}

/** Removes ticket fragments that the Indexserver embeds in exception texts. */
export function maskSecrets(text: string): string {
  return text
    .replace(/\[TICKET:[^\]]*\]/g, "[TICKET:***]")
    .replace(/([?&]ticket=)[^&\s"]*/gi, "$1***")
    .replace(/(Bearer\s+)[^\s"]+/gi, "$1***");
}

function write(level: Level, message: string, extra?: unknown): void {
  if (order[level] < threshold()) return;
  let line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}`;
  if (extra !== undefined) {
    const detail = extra instanceof Error ? extra.message : JSON.stringify(extra);
    line += ` ${detail}`;
  }
  process.stderr.write(`${maskSecrets(line)}\n`);
}

export const log = {
  debug: (m: string, e?: unknown) => write("debug", m, e),
  info: (m: string, e?: unknown) => write("info", m, e),
  warn: (m: string, e?: unknown) => write("warn", m, e),
  error: (m: string, e?: unknown) => write("error", m, e),
};
