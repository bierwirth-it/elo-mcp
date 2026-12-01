import { existsSync, readFileSync } from "node:fs";

export type Transport = "stdio" | "http";

export interface Config {
  ixUrl: string;
  ixUser: string;
  ixPassword: string;
  ixLanguage: string;
  ixCountry: string;
  ixTimeZone: string;
  ixCaFile?: string;
  ixCa?: string;
  linkTemplate: string;
  projectField?: string;
  projectMask?: string;
  transport: Transport;
  port: number;
  accessTokens: string[];
  maxTextChars: number;
  recordDir?: string;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

export const DEFAULT_LINK_TEMPLATE = "elodms://{guid}";

function trimmed(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) return undefined;
  const t = value.trim();
  return t === "" ? undefined : t;
}

function parsePositiveInt(raw: string | undefined, key: string, fallback: number, problems: string[], max?: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    problems.push(`${key} must be a positive integer (got "${raw}")`);
    return fallback;
  }
  const n = Number(raw);
  if (n <= 0 || (max !== undefined && n > max)) {
    problems.push(`${key} must be between 1 and ${max ?? Number.MAX_SAFE_INTEGER} (got ${n})`);
    return fallback;
  }
  return n;
}

/**
 * Reads and validates the configuration from environment variables.
 * All problems are collected and reported together.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];

  const ixUrlRaw = trimmed(env, "IX_URL");
  let ixUrl = "";
  if (!ixUrlRaw) {
    problems.push("IX_URL is required (base URL of the Indexserver REST API, e.g. https://elo.example.local/ix-Archive/rest)");
  } else {
    try {
      const u = new URL(ixUrlRaw);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        problems.push(`IX_URL must use http or https (got "${u.protocol}")`);
      }
      ixUrl = ixUrlRaw.replace(/\/+$/, "");
    } catch {
      problems.push(`IX_URL is not a valid URL: "${ixUrlRaw}"`);
    }
  }

  const ixUser = trimmed(env, "IX_USER") ?? "";
  if (!ixUser) problems.push("IX_USER is required (technical read-only ELO user)");
  // Passwords are not trimmed: leading/trailing spaces may be intentional.
  const ixPassword = env.IX_PASSWORD ?? "";
  if (ixPassword === "") problems.push("IX_PASSWORD is required");

  const ixCaFile = trimmed(env, "IX_CA_FILE");
  let ixCa: string | undefined;
  if (ixCaFile) {
    if (!existsSync(ixCaFile)) {
      problems.push(`IX_CA_FILE does not exist: ${ixCaFile}`);
    } else {
      try {
        ixCa = readFileSync(ixCaFile, "utf8");
        if (!ixCa.includes("-----BEGIN CERTIFICATE-----")) {
          problems.push(`IX_CA_FILE does not contain a PEM certificate: ${ixCaFile}`);
        }
      } catch (e) {
        problems.push(`IX_CA_FILE cannot be read: ${(e as Error).message}`);
      }
    }
  }

  const linkTemplate = trimmed(env, "LINK_TEMPLATE") ?? DEFAULT_LINK_TEMPLATE;
  if (!linkTemplate.includes("{guid}") && !linkTemplate.includes("{id}")) {
    problems.push(`LINK_TEMPLATE must contain {guid} or {id} (got "${linkTemplate}")`);
  }

  const transportRaw = (trimmed(env, "TRANSPORT") ?? "stdio").toLowerCase();
  let transport: Transport = "stdio";
  if (transportRaw === "stdio" || transportRaw === "http") {
    transport = transportRaw;
  } else {
    problems.push(`TRANSPORT must be "stdio" or "http" (got "${transportRaw}")`);
  }

  const port = parsePositiveInt(trimmed(env, "PORT"), "PORT", 8080, problems, 65535);

  const accessTokens = (env.ACCESS_TOKENS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
  if (transport === "http" && accessTokens.length === 0) {
    problems.push("ACCESS_TOKENS is required for TRANSPORT=http (comma-separated list of bearer tokens)");
  }

  const maxTextChars = parsePositiveInt(trimmed(env, "MAX_TEXT_CHARS"), "MAX_TEXT_CHARS", 100000, problems);

  if (problems.length > 0) throw new ConfigError(problems);

  const config: Config = {
    ixUrl,
    ixUser,
    ixPassword,
    ixLanguage: trimmed(env, "IX_LANGUAGE") ?? "de",
    ixCountry: trimmed(env, "IX_COUNTRY") ?? "DE",
    ixTimeZone: trimmed(env, "IX_TIMEZONE") ?? "Europe/Berlin",
    linkTemplate,
    transport,
    port,
    accessTokens,
    maxTextChars,
  };
  if (ixCaFile) config.ixCaFile = ixCaFile;
  if (ixCa) config.ixCa = ixCa;
  const projectField = trimmed(env, "PROJECT_FIELD");
  if (projectField) config.projectField = projectField;
  const projectMask = trimmed(env, "PROJECT_MASK");
  if (projectMask) config.projectMask = projectMask;
  const recordDir = trimmed(env, "IX_RECORD_DIR");
  if (recordDir) config.recordDir = recordDir;
  return config;
}
